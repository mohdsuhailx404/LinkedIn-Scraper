export interface TopicFilterRule {
  id: string;
  keywords: string[];
  requireKeywordsWhenNoMedia: boolean;
}

/**
 * Topic-aware and media-preserving pre-filter.
 * - Focus 'all': accepts every post.
 * - Specific focus with keywords: ALWAYS keeps posts that have attached flyer/carousel images
 *   (since many flyer posts have short captions without keywords), and filters text-only posts.
 */
export function shouldProcessPost(params: {
  postText: string;
  imageCount: number;
  rule: TopicFilterRule | null;
}): { pass: boolean; reason: string } {
  const { postText, imageCount, rule } = params;

  if (!postText.trim() && imageCount === 0) {
    return { pass: false, reason: "empty_post" };
  }

  if (!rule || rule.id === "all" || rule.keywords.length === 0) {
    return { pass: true, reason: "all_mode" };
  }

  // Never discard media-bearing posts on text regex alone (flyers hold the details)
  if (imageCount > 0) {
    return { pass: true, reason: "has_media_flyer" };
  }

  if (!rule.requireKeywordsWhenNoMedia) {
    return { pass: true, reason: "no_keyword_gate" };
  }

  const lower = postText.toLowerCase();
  const matched = rule.keywords.find((kw) => lower.includes(kw.toLowerCase()));
  if (matched) {
    return { pass: true, reason: `matched_keyword:${matched}` };
  }

  return { pass: false, reason: "filtered_out_text_only" };
}
