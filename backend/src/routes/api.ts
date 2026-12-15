import crypto from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import type { PostRepository } from "../db/repository.ts";
import type { ExtractPostInput, ExtractPostResult } from "../services/geminiExtractor.ts";
import { RateLimitExhaustedError } from "../services/rateLimiter.ts";
import { recordsToCsv } from "../services/csvExporter.ts";
import {
  canonicalizeLinkedInPostUrl,
  computeContentHash,
  validateAndNormalizeExtraction,
} from "../services/validator.ts";

export interface ExtractorService {
  extract(input: ExtractPostInput): Promise<ExtractPostResult>;
  getRateLimiterStats(): ReturnType<
    import("../services/rateLimiter.ts").GeminiRateLimiter["getStats"]
  >;
}

export const TOPIC_PRESETS = [
  {
    id: "all",
    label: "All Posts (Save Everything)",
    description: "Captures and structures all details from any post or flyer.",
    booleanQuery: "",
    keywords: [] as string[],
    requireKeywordsWhenNoMedia: false,
  },
  {
    id: "hiring",
    label: "Hiring & Job Openings",
    description: "Job descriptions, internships, recruiter emails, apply links, salaries.",
    booleanQuery: '("hiring" OR "we are looking for" OR "job opening") AND ("apply" OR "resume" OR "email")',
    keywords: ["hiring", "job", "opening", "vacancy", "role", "intern", "apply", "resume", "cv", "ctc", "salary", "recruiter", "join our team"],
    requireKeywordsWhenNoMedia: true,
  },
  {
    id: "funding",
    label: "Seed / Series A Funding",
    description: "Funding announcements, round sizes, investors, startup websites.",
    booleanQuery: '("raised" OR "seed round" OR "series a" OR "pre-seed") AND ("funding" OR "led by" OR "investors")',
    keywords: ["raised", "funding", "seed", "pre-seed", "series a", "series b", "venture", "backed by", "investors", "valuation"],
    requireKeywordsWhenNoMedia: true,
  },
  {
    id: "agency_or_sales_lead",
    label: "Agency & Sales Leads",
    description: "RFPs, vendor requests, freelance needs, B2B service offers.",
    booleanQuery: '("looking for an agency" OR "looking for recommendations" OR "rfp" OR "freelance")',
    keywords: ["looking for", "recommendations", "agency", "freelancer", "contractor", "vendor", "partner", "rfp", "budget", "dm me"],
    requireKeywordsWhenNoMedia: true,
  },
  {
    id: "event",
    label: "Events & Webinars",
    description: "Conferences, meetups, hackathons, speakers, registration URLs.",
    booleanQuery: '("register" OR "webinar" OR "hackathon" OR "summit") AND ("date" OR "join us" OR "speakers")',
    keywords: ["webinar", "summit", "conference", "hackathon", "meetup", "workshop", "register", "rsvp", "speakers", "tickets"],
    requireKeywordsWhenNoMedia: true,
  },
];

const IngestBodySchema = z.object({
  post_url: z.string().min(1),
  post_urn: z.string().nullable().optional(),
  post_text: z.string().default(""),
  author_name: z.string().nullable().optional(),
  author_url: z.string().nullable().optional(),
  author_headline: z.string().nullable().optional(),
  captured_by: z.string().nullable().optional(),
  captured_mode: z.enum(["click", "direct_url", "auto_scroll"]).default("click"),
  requested_focus: z.string().default("all"),
  images: z
    .array(
      z.object({
        data: z.string().min(1),
        mime_type: z
          .enum(["image/png", "image/jpeg", "image/webp", "image/gif"])
          .default("image/jpeg"),
      })
    )
    .max(6)
    .default([]),
});

const CheckExistsSchema = z.object({
  post_urns: z.array(z.string()).max(200).default([]),
  content_hashes: z.array(z.string()).max(200).default([]),
});

export function createApiRouter(deps: {
  repo: PostRepository;
  extractor: ExtractorService;
  defaultPhoneCountry: string;
  modelName: string;
}): Router {
  const router = Router();
  const { repo, extractor, defaultPhoneCountry, modelName } = deps;

  router.get("/topics", (_req: Request, res: Response) => {
    res.json({ topics: TOPIC_PRESETS });
  });

  router.get("/stats", async (_req: Request, res: Response) => {
    try {
      const dbStats = await repo.getStats();
      res.json({
        storage: repo.kind,
        rateLimiter: extractor.getRateLimiterStats(),
        ...dbStats,
      });
    } catch (err) {
      res.status(500).json({ error: errorMessage(err) });
    }
  });

  router.post("/posts/check-exists", async (req: Request, res: Response) => {
    const parsed = CheckExistsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await repo.checkExists({
        postUrns: parsed.data.post_urns,
        contentHashes: parsed.data.content_hashes,
      });
      res.json({
        existing_urns: result.existingUrns,
        existing_hashes: result.existingHashes,
      });
    } catch (err) {
      res.status(500).json({ error: errorMessage(err) });
    }
  });

  router.post("/ingest", async (req: Request, res: Response) => {
    const parsed = IngestBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid ingest payload", details: parsed.error.flatten() });
      return;
    }

    const body = parsed.data;
    if (!body.post_text.trim() && body.images.length === 0) {
      res.status(400).json({ error: "Post has neither text nor images to analyze." });
      return;
    }

    const { canonicalUrl, postUrn: urlUrn } = canonicalizeLinkedInPostUrl(body.post_url);
    const postUrn = body.post_urn?.trim() || urlUrn;
    const imageHashes = body.images.map((img) =>
      crypto.createHash("sha256").update(img.data).digest("hex").slice(0, 16)
    );
    const preHash = computeContentHash({
      authorUrl: body.author_url ?? "",
      postText: body.post_text,
      imageHashes,
    });

    try {
      // 1. Pre-AI deduplication (saves Free Tier RPD quota)
      const existing = await repo.findByUrnOrHash(postUrn, preHash);
      if (existing) {
        res.status(200).json({
          status: "duplicate",
          message: "Post already extracted and saved.",
          record: existing,
        });
        return;
      }

      // 2. Multimodal Gemini Extraction
      const startedAt = Date.now();
      let aiResult: ExtractPostResult;
      try {
        aiResult = await extractor.extract({
          postText: body.post_text,
          authorName: body.author_name ?? null,
          authorHeadline: body.author_headline ?? null,
          postUrl: canonicalUrl,
          images: body.images,
          requestedFocus: body.requested_focus,
        });
      } catch (aiErr) {
        await repo
          .logFailedRun({
            model: modelName,
            latencyMs: Date.now() - startedAt,
            errorMessage: errorMessage(aiErr),
          })
          .catch(() => undefined);

        if (aiErr instanceof RateLimitExhaustedError) {
          res.status(429).json({ error: aiErr.message });
          return;
        }
        throw aiErr;
      }

      // 3. Deterministic Validation & Normalization
      const validated = validateAndNormalizeExtraction({
        extraction: aiResult.extraction,
        rawPostText: body.post_text,
        authorUrl: body.author_url ?? null,
        postUrl: canonicalUrl,
        imageHashes,
        defaultPhoneCountry,
      });

      // 4. Persist to Supabase (or local JSON store)
      const saved = await repo.savePost({
        postUrn,
        postUrl: canonicalUrl,
        contentHash: validated.contentHash,
        authorName: body.author_name ?? null,
        authorUrl: body.author_url ?? null,
        authorHeadline: body.author_headline ?? null,
        postText: body.post_text,
        imageCount: body.images.length,
        capturedBy: body.captured_by ?? null,
        capturedMode: body.captured_mode,
        requestedFocus: body.requested_focus,
        extraction: validated.extraction,
        emails: validated.contacts.emails,
        phonesE164: validated.contacts.phonesE164,
        entityDedupKey: validated.entityDedupKey,
        runMetadata: aiResult.metadata,
      });

      res.status(201).json({
        status: "saved",
        record: saved,
        metadata: aiResult.metadata,
      });
    } catch (err) {
      res.status(500).json({ error: errorMessage(err) });
    }
  });

  router.get("/posts", async (req: Request, res: Response) => {
    try {
      const posts = await repo.listPosts({
        category: queryString(req.query.category),
        search: queryString(req.query.search),
        onlyFocusMatches: req.query.only_focus_matches === "true",
        limit: queryInt(req.query.limit, 100),
        offset: queryInt(req.query.offset, 0),
      });
      res.json({ count: posts.length, posts });
    } catch (err) {
      res.status(500).json({ error: errorMessage(err) });
    }
  });

  router.get("/posts/export.csv", async (req: Request, res: Response) => {
    try {
      const posts = await repo.listPosts({
        category: queryString(req.query.category),
        search: queryString(req.query.search),
        onlyFocusMatches: req.query.only_focus_matches === "true",
        limit: queryInt(req.query.limit, 1000),
        offset: 0,
      });

      const csv = recordsToCsv(posts);
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="linkedin-extracted-posts-${stamp}.csv"`
      );
      res.send(csv);
    } catch (err) {
      res.status(500).json({ error: errorMessage(err) });
    }
  });

  return router;
}

function queryString(val: unknown): string | undefined {
  return typeof val === "string" ? val : undefined;
}

function queryInt(val: unknown, fallback: number): number {
  if (typeof val !== "string") return fallback;
  const n = Number.parseInt(val, 10);
  return Number.isFinite(n) ? n : fallback;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
