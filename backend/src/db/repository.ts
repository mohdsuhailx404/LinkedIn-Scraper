import type { PostExtraction } from "../schemas/postExtraction.ts";
import type { ExtractionMetadata } from "../services/geminiExtractor.ts";
import type { ExportablePostRecord } from "../services/csvExporter.ts";

export interface SavePostParams {
  postUrn: string | null;
  postUrl: string;
  contentHash: string;
  authorName: string | null;
  authorUrl: string | null;
  authorHeadline: string | null;
  postText: string;
  imageCount: number;
  capturedBy: string | null;
  capturedMode: string;
  requestedFocus: string;
  extraction: PostExtraction;
  emails: string[];
  phonesE164: string[];
  entityDedupKey: string;
  runMetadata: ExtractionMetadata;
}

export interface ListPostsFilter {
  category?: string;
  search?: string;
  onlyFocusMatches?: boolean;
  limit?: number;
  offset?: number;
}

export interface CheckExistsInput {
  postUrns: string[];
  contentHashes?: string[];
}

export interface CheckExistsResult {
  existingUrns: string[];
  existingHashes: string[];
}

export interface PostRepository {
  readonly kind: "supabase" | "local";
  checkExists(input: CheckExistsInput): Promise<CheckExistsResult>;
  findByUrnOrHash(
    postUrn: string | null,
    contentHash: string
  ): Promise<ExportablePostRecord | null>;
  savePost(params: SavePostParams): Promise<ExportablePostRecord>;
  logFailedRun(params: {
    model: string;
    latencyMs: number;
    errorMessage: string;
  }): Promise<void>;
  listPosts(filter: ListPostsFilter): Promise<ExportablePostRecord[]>;
  getStats(): Promise<{
    totalPosts: number;
    byCategory: Record<string, number>;
    withEmail: number;
    withPhone: number;
  }>;
}
