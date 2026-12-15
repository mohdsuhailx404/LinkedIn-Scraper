import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { PostExtractionSchema } from "../schemas/postExtraction.ts";
import type { ExportablePostRecord } from "../services/csvExporter.ts";
import type {
  CheckExistsInput,
  CheckExistsResult,
  ListPostsFilter,
  PostRepository,
  SavePostParams,
} from "./repository.ts";

interface JoinedViewRow {
  id: string;
  post_urn: string | null;
  post_url: string;
  author_name: string | null;
  author_url: string | null;
  captured_by: string | null;
  captured_mode: string;
  requested_focus: string;
  captured_at: string;
  post_text: string;
  emails: string[];
  phones_e164: string[];
  full_payload: unknown;
}

export class SupabaseRepository implements PostRepository {
  readonly kind = "supabase" as const;
  private readonly client: SupabaseClient;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.client = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async checkExists(input: CheckExistsInput): Promise<CheckExistsResult> {
    const existingUrns: string[] = [];
    const existingHashes: string[] = [];

    if (input.postUrns.length > 0) {
      const { data, error } = await this.client
        .from("raw_posts")
        .select("post_urn")
        .in("post_urn", input.postUrns);
      if (error) throw new Error(`Supabase checkExists URN failed: ${error.message}`);
      for (const row of data ?? []) {
        if (row.post_urn) existingUrns.push(row.post_urn);
      }
    }

    if (input.contentHashes && input.contentHashes.length > 0) {
      const { data, error } = await this.client
        .from("raw_posts")
        .select("content_hash")
        .in("content_hash", input.contentHashes);
      if (error) throw new Error(`Supabase checkExists hash failed: ${error.message}`);
      for (const row of data ?? []) {
        if (row.content_hash) existingHashes.push(row.content_hash);
      }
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
    const orFilter = postUrn
      ? `post_urn.eq.${postUrn},content_hash.eq.${contentHash}`
      : `content_hash.eq.${contentHash}`;

    const { data: rawPost, error: rawErr } = await this.client
      .from("raw_posts")
      .select("id")
      .or(orFilter)
      .limit(1)
      .maybeSingle();

    if (rawErr) throw new Error(`Supabase lookup failed: ${rawErr.message}`);
    if (!rawPost) return null;

    const { data: fullRow, error: viewErr } = await this.client
      .from("v_posts_full")
      .select("*")
      .eq("id", rawPost.id)
      .maybeSingle();

    if (viewErr) throw new Error(`Supabase view fetch failed: ${viewErr.message}`);
    return fullRow ? mapViewRow(fullRow as JoinedViewRow) : null;
  }

  async savePost(params: SavePostParams): Promise<ExportablePostRecord> {
    const existing = await this.findByUrnOrHash(params.postUrn, params.contentHash);
    if (existing) return existing;

    const { data: insertedRaw, error: rawErr } = await this.client
      .from("raw_posts")
      .insert({
        post_urn: params.postUrn,
        post_url: params.postUrl,
        content_hash: params.contentHash,
        author_name: params.authorName,
        author_url: params.authorUrl,
        author_headline: params.authorHeadline,
        post_text: params.postText,
        image_count: params.imageCount,
        captured_by: params.capturedBy,
        captured_mode: params.capturedMode,
        requested_focus: params.requestedFocus,
        status: "processed",
      })
      .select("*")
      .single();

    if (rawErr || !insertedRaw) {
      throw new Error(`Supabase raw_posts insert failed: ${rawErr?.message}`);
    }

    const ext = params.extraction;
    const { error: extErr } = await this.client.from("extracted_records").insert({
      raw_post_id: insertedRaw.id,
      entity_dedup_key: params.entityDedupKey,
      primary_category: ext.primary_category,
      categories: ext.categories,
      matches_requested_focus: ext.matches_requested_focus,
      confidence: ext.confidence,
      title: ext.title,
      summary: ext.summary,
      flyer_ocr_text: ext.flyer_ocr_text,
      organization_names: ext.organizations.map((o) => o.name),
      emails: params.emails,
      phones_e164: params.phonesE164,
      locations: ext.locations,
      hashtags: ext.hashtags,
      skills_and_technologies: ext.skills_and_technologies,
      full_payload: ext,
    });

    if (extErr) {
      throw new Error(`Supabase extracted_records insert failed: ${extErr.message}`);
    }

    await this.client.from("extraction_runs").insert({
      raw_post_id: insertedRaw.id,
      model: params.runMetadata.model,
      latency_ms: params.runMetadata.latencyMs,
      input_tokens: params.runMetadata.inputTokens,
      output_tokens: params.runMetadata.outputTokens,
      success: true,
    });

    return {
      id: insertedRaw.id,
      post_urn: insertedRaw.post_urn,
      post_url: insertedRaw.post_url,
      author_name: insertedRaw.author_name,
      author_url: insertedRaw.author_url,
      captured_by: insertedRaw.captured_by,
      captured_mode: insertedRaw.captured_mode,
      requested_focus: insertedRaw.requested_focus,
      captured_at: insertedRaw.captured_at,
      post_text: insertedRaw.post_text,
      extraction: ext,
      emails: params.emails,
      phones_e164: params.phonesE164,
    };
  }

  async logFailedRun(params: {
    model: string;
    latencyMs: number;
    errorMessage: string;
  }): Promise<void> {
    await this.client.from("extraction_runs").insert({
      raw_post_id: null,
      model: params.model,
      latency_ms: params.latencyMs,
      success: false,
      error_message: params.errorMessage,
    });
  }

  async listPosts(filter: ListPostsFilter): Promise<ExportablePostRecord[]> {
    let query = this.client
      .from("v_posts_full")
      .select("*")
      .order("captured_at", { ascending: false });

    if (filter.category && filter.category !== "all") {
      query = query.or(
        `primary_category.eq.${filter.category},categories.cs.{${filter.category}}`
      );
    }

    if (filter.onlyFocusMatches) {
      query = query.eq("matches_requested_focus", true);
    }

    if (filter.search?.trim()) {
      const q = filter.search.trim().replace(/[,%()]/g, " ");
      query = query.or(
        `title.ilike.%${q}%,summary.ilike.%${q}%,author_name.ilike.%${q}%,flyer_ocr_text.ilike.%${q}%`
      );
    }

    const offset = Math.max(0, filter.offset ?? 0);
    const limit = Math.min(1000, Math.max(1, filter.limit ?? 100));
    query = query.range(offset, offset + limit - 1);

    const { data, error } = await query;
    if (error) throw new Error(`Supabase listPosts failed: ${error.message}`);
    return (data ?? []).map((r) => mapViewRow(r as JoinedViewRow));
  }

  async getStats() {
    const { data, error } = await this.client
      .from("extracted_records")
      .select("primary_category, emails, phones_e164");

    if (error) throw new Error(`Supabase stats failed: ${error.message}`);

    const byCategory: Record<string, number> = {};
    let withEmail = 0;
    let withPhone = 0;

    for (const row of data ?? []) {
      const cat = String(row.primary_category ?? "other");
      byCategory[cat] = (byCategory[cat] ?? 0) + 1;
      if (Array.isArray(row.emails) && row.emails.length > 0) withEmail += 1;
      if (Array.isArray(row.phones_e164) && row.phones_e164.length > 0) withPhone += 1;
    }

    return {
      totalPosts: (data ?? []).length,
      byCategory,
      withEmail,
      withPhone,
    };
  }
}

function mapViewRow(row: JoinedViewRow): ExportablePostRecord {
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
    extraction: PostExtractionSchema.parse(row.full_payload),
    emails: row.emails ?? [],
    phones_e164: row.phones_e164 ?? [],
  };
}
