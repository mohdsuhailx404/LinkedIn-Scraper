export function buildLinkedInContentSearchUrl(params: {
  query: string;
  sortByLatest?: boolean;
}): string {
  const url = new URL("https://www.linkedin.com/search/results/content/");
  url.searchParams.set("keywords", params.query.trim());
  url.searchParams.set("origin", "FACETED_SEARCH");
  if (params.sortByLatest !== false) {
    url.searchParams.set("sortBy", '"date_posted"');
  }
  return url.toString();
}

export function normalizeLinkedInPostUrlInput(raw: string): string[] {
  return raw
    .split(/[\n,\s]+/)
    .map((s) => s.trim())
    .filter((s) => {
      if (!s) return false;
      try {
        const u = new URL(s);
        return u.hostname.endsWith("linkedin.com");
      } catch {
        return false;
      }
    });
}
