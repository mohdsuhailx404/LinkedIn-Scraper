import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ExportablePostRecord } from "../services/csvExporter.ts";
import type {
  CheckExistsInput,
  CheckExistsResult,
  ListPostsFilter,
  PostRepository,
  SavePostParams,
} from "./repository.ts";

interface LocalStoreFile {
  posts: Array<
    ExportablePostRecord & {
      content_hash: string;
      entity_dedup_key: string;
      author_headline: string | null;
      image_count: number;
    }
  >;
  runs: Array<{
    id: string;
    raw_post_id: string | null;
    model: string;
    latency_ms: number;
    input_tokens: number | null;
    output_tokens: number | null;
    success: boolean;
    error_message: string | null;
    created_at: string;
  }>;
}

/**
 * Zero-config JSON file repository used automatically when SUPABASE_URL is unset,
 * or during automated integration testing.
 */
export class LocalFileRepository implements PostRepository {
  readonly kind = "local" as const;
  private readonly filePath: string;
  private writeLock: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async checkExists(input: CheckExistsInput): Promise<CheckExistsResult> {
    const store = await this.readStore();
    const urnSet = new Set(input.postUrns.filter(Boolean));
    const hashSet = new Set((input.contentHashes ?? []).filter(Boolean));

    const existingUrns: string[] = [];
    const existingHashes: string[] = [];

    for (const p of store.posts) {
      if (p.post_urn && urnSet.has(p.post_urn)) existingUrns.push(p.post_urn);
      if (hashSet.has(p.content_hash)) existingHashes.push(p.content_hash);
    }

    return {
      existingUrns: [...new Set(existingUrns)],
      existingHashes: [...new Set(existingHashes)],
    };
  }

  async findByUrnOrHash(
    postUrn: string | null,
    contentHash: string
  ): Promise<ExportablePostRecord | null> {
    const store = await this.readStore();
    const found = store.posts.find(
      (p) => (postUrn && p.post_urn === postUrn) || p.content_hash === contentHash
    );
    return found ? toExportable(found) : null;
  }

  async savePost(params: SavePostParams): Promise<ExportablePostRecord> {
    return this.withLock(async () => {
      const store = await this.readStore();
      const existing = store.posts.find(
        (p) =>
          (params.postUrn && p.post_urn === params.postUrn) ||
          p.content_hash === params.contentHash
      );
      if (existing) {
        return toExportable(existing);
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const record: LocalStoreFile["posts"][number] = {
        id,
        post_urn: params.postUrn,
        post_url: params.postUrl,
        content_hash: params.contentHash,
        entity_dedup_key: params.entityDedupKey,
        author_name: params.authorName,
        author_url: params.authorUrl,
        author_headline: params.authorHeadline,
        post_text: params.postText,
        image_count: params.imageCount,
        captured_by: params.capturedBy,
        captured_mode: params.capturedMode,
        requested_focus: params.requestedFocus,
        captured_at: now,
        extraction: params.extraction,
        emails: params.emails,
        phones_e164: params.phonesE164,
      };

      store.posts.unshift(record);
      store.runs.unshift({
        id: crypto.randomUUID(),
        raw_post_id: id,
        model: params.runMetadata.model,
        latency_ms: params.runMetadata.latencyMs,
        input_tokens: params.runMetadata.inputTokens,
        output_tokens: params.runMetadata.outputTokens,
        success: true,
        error_message: null,
        created_at: now,
      });

      await this.writeStore(store);
      return toExportable(record);
    });
  }

  async logFailedRun(params: {
    model: string;
    latencyMs: number;
    errorMessage: string;
  }): Promise<void> {
    await this.withLock(async () => {
      const store = await this.readStore();
      store.runs.unshift({
        id: crypto.randomUUID(),
        raw_post_id: null,
        model: params.model,
        latency_ms: params.latencyMs,
        input_tokens: null,
        output_tokens: null,
        success: false,
        error_message: params.errorMessage,
        created_at: new Date().toISOString(),
      });
      await this.writeStore(store);
    });
  }

  async listPosts(filter: ListPostsFilter): Promise<ExportablePostRecord[]> {
    const store = await this.readStore();
    let items = store.posts;

    if (filter.category && filter.category !== "all") {
      const cat = filter.category.toLowerCase();
      items = items.filter(
        (p) =>
          p.extraction.primary_category === cat ||
          p.extraction.categories.includes(cat as never)
      );
    }

    if (filter.onlyFocusMatches) {
      items = items.filter((p) => p.extraction.matches_requested_focus);
    }

    if (filter.search?.trim()) {
      const q = filter.search.trim().toLowerCase();
      items = items.filter((p) => {
        const hay = JSON.stringify({
          title: p.extraction.title,
          summary: p.extraction.summary,
          author: p.author_name,
          orgs: p.extraction.organizations,
          emails: p.emails,
          phones: p.phones_e164,
          text: p.post_text,
          ocr: p.extraction.flyer_ocr_text,
        }).toLowerCase();
        return hay.includes(q);
      });
    }

    const offset = Math.max(0, filter.offset ?? 0);
    const limit = Math.min(1000, Math.max(1, filter.limit ?? 100));
    return items.slice(offset, offset + limit).map(toExportable);
  }

  async getStats() {
    const store = await this.readStore();
    const byCategory: Record<string, number> = {};
    let withEmail = 0;
    let withPhone = 0;

    for (const p of store.posts) {
      const cat = p.extraction.primary_category;
      byCategory[cat] = (byCategory[cat] ?? 0) + 1;
      if (p.emails.length > 0) withEmail += 1;
      if (p.phones_e164.length > 0) withPhone += 1;
    }

    return {
      totalPosts: store.posts.length,
      byCategory,
      withEmail,
      withPhone,
    };
  }

  private async readStore(): Promise<LocalStoreFile> {
    try {
      const raw = await fs.readFile(this.filePath, "utf-8");
      const parsed = JSON.parse(raw) as Partial<LocalStoreFile>;
      return {
        posts: Array.isArray(parsed.posts) ? parsed.posts : [],
        runs: Array.isArray(parsed.runs) ? parsed.runs : [],
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return { posts: [], runs: [] };
      }
      throw err;
    }
  }

  private async writeStore(store: LocalStoreFile): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(store, null, 2), "utf-8");
  }

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeLock.then(fn, fn);
    this.writeLock = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }
}

function toExportable(
  row: LocalStoreFile["posts"][number]
): ExportablePostRecord {
  return {
    id: row.id,
    post_urn: row.post_urn,
    post_url: row.post_url,
    author_name: row.author_name,
    author_url: row.author_url,
    captured_by: row.captured_by,
    captured_mode: row.captured_mode,
    requested_focus: row.requested_focus,
    captured_at: row.captured_at,
    post_text: row.post_text,
    extraction: row.extraction,
    emails: row.emails,
    phones_e164: row.phones_e164,
  };
}
