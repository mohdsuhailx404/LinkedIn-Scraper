import { GoogleGenAI } from "@google/genai";
import { config } from "../config.ts";
import {
  POST_EXTRACTION_JSON_SCHEMA,
  PostExtractionSchema,
  type PostExtraction,
} from "../schemas/postExtraction.ts";
import { GeminiRateLimiter } from "./rateLimiter.ts";

export interface ImageInput {
  /** Base64 encoded bytes (without data:...;base64, prefix) */
  data: string;
  mime_type: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
}

export interface ExtractPostInput {
  postText: string;
  authorName?: string | null;
  authorHeadline?: string | null;
  postUrl?: string | null;
  images?: ImageInput[];
  requestedFocus?: string | null;
}

export interface ExtractionMetadata {
  model: string;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface ExtractPostResult {
  extraction: PostExtraction;
  metadata: ExtractionMetadata;
}

const SYSTEM_INSTRUCTION = `You are a precision LinkedIn Post & Flyer Data Extraction engine.
Your job is to inspect BOTH the post text AND every attached image (flyers, banners, carousels, screenshots, slides) and extract ALL meaningful details into the required JSON schema.

Rules:
1. Extract EVERYTHING present: transcribe flyer/image text into 'flyer_ocr_text', capture all organizations, people, roles, emails, phone/WhatsApp numbers, URLs, locations, job openings, funding details, event details, agency/sales offers, dates/deadlines, skills, hashtags, and any miscellaneous facts in 'extra_details'.
2. ZERO HALLUCINATION: Never invent or guess an email, phone number, salary, investor, or URL that is not explicitly present in the post text or images. If absent, omit or return null/empty array.
3. Preserve contact accuracy: transcribe phone digits and email characters carefully from images.
4. Topic focus evaluation: If 'requested_focus' is provided and not 'all', set 'matches_requested_focus' accordingly and explain briefly in 'focus_match_reason', while STILL extracting all details present in the post.
5. For 'inferred_country_code', output a 2-letter ISO code (e.g. 'IN', 'US', 'GB', 'AE') when clear from phone country codes, cities, currency (INR/₹ -> IN, $ -> US unless specified), or domain context; otherwise null.`;

export class GeminiExtractor {
  private readonly limiter: GeminiRateLimiter;
  private readonly model: string;

  constructor(options?: {
    apiKeys?: string[];
    model?: string;
    maxRpm?: number;
    maxRpd?: number;
  }) {
    this.limiter = new GeminiRateLimiter({
      keys: options?.apiKeys ?? config.geminiApiKeys,
      maxRpm: options?.maxRpm ?? config.geminiMaxRpm,
      maxRpd: options?.maxRpd ?? config.geminiMaxRpd,
    });
    this.model = options?.model ?? config.geminiModel;
  }

  getRateLimiterStats() {
    return this.limiter.getStats();
  }

  async extract(input: ExtractPostInput): Promise<ExtractPostResult> {
    const focus = input.requestedFocus?.trim() || "all";
    const images = (input.images ?? []).slice(0, 6);

    const promptLines = [
      `Requested focus filter: ${focus}`,
      input.authorName ? `Post author: ${input.authorName}` : null,
      input.authorHeadline ? `Author headline: ${input.authorHeadline}` : null,
      input.postUrl ? `Post URL: ${input.postUrl}` : null,
      `Attached images count: ${images.length}`,
      "",
      "--- POST TEXT START ---",
      input.postText.trim() || "(No caption text; extract from attached images)",
      "--- POST TEXT END ---",
    ]
      .filter((line) => line !== null)
      .join("\n");

    const contentParts: Array<
      | { type: "text"; text: string }
      | { type: "image"; data: string; mime_type: ImageInput["mime_type"] }
    > = [{ type: "text", text: promptLines }];

    for (const img of images) {
      contentParts.push({
        type: "image",
        data: stripDataUriPrefix(img.data),
        mime_type: img.mime_type,
      });
    }

    const startedAt = Date.now();
    const interaction = await this.limiter.schedule(async (apiKey) => {
      const client = new GoogleGenAI({ apiKey });
      return client.interactions.create({
        model: this.model,
        system_instruction: SYSTEM_INSTRUCTION,
        input: contentParts,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: POST_EXTRACTION_JSON_SCHEMA,
        },
      });
    });

    const latencyMs = Date.now() - startedAt;
    const rawOutputText = extractOutputText(interaction);
    if (!rawOutputText) {
      throw new Error("Gemini returned empty output text for post extraction.");
    }

    const parsedJson = JSON.parse(rawOutputText);
    const extraction = PostExtractionSchema.parse(parsedJson);

    const usage = (interaction as unknown as {
      usage?: {
        total_input_tokens?: number;
        total_output_tokens?: number;
        initial_input_tokens?: number;
      };
    }).usage;

    return {
      extraction,
      metadata: {
        model: this.model,
        latencyMs,
        inputTokens: usage?.total_input_tokens ?? usage?.initial_input_tokens ?? null,
        outputTokens: usage?.total_output_tokens ?? null,
      },
    };
  }
}

function stripDataUriPrefix(raw: string): string {
  const commaIdx = raw.indexOf(",");
  if (raw.startsWith("data:") && commaIdx !== -1) {
    return raw.slice(commaIdx + 1);
  }
  return raw;
}

function extractOutputText(interaction: unknown): string {
  const obj = interaction as {
    output_text?: string;
    outputs?: Array<{ type?: string; text?: string }>;
    steps?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
  };

  if (typeof obj.output_text === "string" && obj.output_text.trim()) {
    return obj.output_text;
  }

  if (Array.isArray(obj.outputs)) {
    const text = obj.outputs
      .filter((o) => o.type === "text" && typeof o.text === "string")
      .map((o) => o.text)
      .join("\n")
      .trim();
    if (text) return text;
  }

  if (Array.isArray(obj.steps)) {
    for (const step of obj.steps) {
      const text = (step.content ?? [])
        .filter((c) => c.type === "text" && typeof c.text === "string")
        .map((c) => c.text)
        .join("\n")
        .trim();
      if (text) return text;
    }
  }

  return "";
}
