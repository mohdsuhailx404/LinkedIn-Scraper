export interface ParsedLinkedInPost {
  postUrn: string | null;
  postUrl: string;
  authorName: string | null;
  authorUrl: string | null;
  authorHeadline: string | null;
  postText: string;
  imageUrls: string[];
}

const POST_CONTAINER_SELECTORS = [
  'div[data-urn^="urn:li:activity:"]',
  'div[data-id^="urn:li:activity:"]',
  'div[data-urn^="urn:li:ugcPost:"]',
  'article[data-urn]',
  ".feed-shared-update-v2",
];

/**
 * Finds all rendered post card elements on a LinkedIn feed, search, or single-post page.
 */
export function findPostElements(root: ParentNode = document): HTMLElement[] {
  const seen = new Set<HTMLElement>();
  const results: HTMLElement[] = [];

  for (const selector of POST_CONTAINER_SELECTORS) {
    const nodes = root.querySelectorAll<HTMLElement>(selector);
    for (const el of nodes) {
      // Avoid nested duplicate post containers (e.g. repost inside outer post)
      if (el.parentElement?.closest(POST_CONTAINER_SELECTORS.join(","))) {
        continue;
      }
      if (!seen.has(el)) {
        seen.add(el);
        results.push(el);
      }
    }
  }
  return results;
}

/**
 * Expands "...see more" truncation inside a post element if present.
 */
export async function expandSeeMore(postEl: HTMLElement): Promise<void> {
  const buttons = postEl.querySelectorAll<HTMLButtonElement>("button");
  for (const btn of buttons) {
    const label = (btn.innerText || btn.getAttribute("aria-label") || "")
      .trim()
      .toLowerCase();
    if (
      label === "…see more" ||
      label === "...see more" ||
      label === "see more" ||
      label.includes("see more")
    ) {
      btn.click();
      await sleep(250);
    }
  }
}

export async function parsePostElement(
  postEl: HTMLElement,
  fallbackPageUrl = window.location.href
): Promise<ParsedLinkedInPost> {
  await expandSeeMore(postEl);

  const rawUrn =
    postEl.getAttribute("data-urn") ||
    postEl.getAttribute("data-id") ||
    extractUrnFromLinks(postEl) ||
    extractUrnFromString(fallbackPageUrl);

  const postUrn = rawUrn && /^urn:li:/i.test(rawUrn) ? rawUrn : null;
  const postUrl = postUrn
    ? `https://www.linkedin.com/feed/update/${postUrn}/`
    : findPostPermalink(postEl) || fallbackPageUrl;

  const { authorName, authorUrl, authorHeadline } = extractAuthor(postEl);
  const postText = extractPostText(postEl);
  const imageUrls = extractMediaImageUrls(postEl);

  return {
    postUrn,
    postUrl,
    authorName,
    authorUrl,
    authorHeadline,
    postText,
    imageUrls,
  };
}

function extractUrnFromLinks(postEl: HTMLElement): string | null {
  const links = postEl.querySelectorAll<HTMLAnchorElement>("a[href]");
  for (const a of links) {
    const found = extractUrnFromString(a.href);
    if (found) return found;
  }
  return null;
}

function extractUrnFromString(value: string): string | null {
  const urnMatch = value.match(/urn:li:(?:activity|ugcPost|share):\d+/i);
  if (urnMatch) return urnMatch[0];
  const activityMatch = value.match(/activity-(\d+)/i);
  if (activityMatch?.[1]) return `urn:li:activity:${activityMatch[1]}`;
  return null;
}

function findPostPermalink(postEl: HTMLElement): string | null {
  const links = postEl.querySelectorAll<HTMLAnchorElement>("a[href]");
  for (const a of links) {
    if (
      a.href.includes("/feed/update/") ||
      a.href.includes("/posts/")
    ) {
      return a.href.split("?")[0] ?? a.href;
    }
  }
  return null;
}

function extractAuthor(postEl: HTMLElement): {
  authorName: string | null;
  authorUrl: string | null;
  authorHeadline: string | null;
} {
  const actorContainer =
    postEl.querySelector<HTMLElement>(".update-components-actor") ||
    postEl.querySelector<HTMLElement>('[class*="actor__container"]') ||
    postEl;

  const authorLink =
    actorContainer.querySelector<HTMLAnchorElement>('a[href*="/in/"]') ||
    actorContainer.querySelector<HTMLAnchorElement>('a[href*="/company/"]');

  const nameEl =
    actorContainer.querySelector<HTMLElement>(
      '.update-components-actor__title span[aria-hidden="true"]'
    ) ||
    actorContainer.querySelector<HTMLElement>('.update-components-actor__name span') ||
    authorLink;

  const headlineEl = actorContainer.querySelector<HTMLElement>(
    '.update-components-actor__description span[aria-hidden="true"], .update-components-actor__description'
  );

  const authorName = cleanText(nameEl?.innerText) || null;
  const authorUrl = authorLink?.href ? authorLink.href.split("?")[0] ?? authorLink.href : null;
  const authorHeadline = cleanText(headlineEl?.innerText) || null;

  return { authorName, authorUrl, authorHeadline };
}

function extractPostText(postEl: HTMLElement): string {
  const textCandidates = [
    postEl.querySelector<HTMLElement>(".update-components-text"),
    postEl.querySelector<HTMLElement>(".feed-shared-update-v2__description"),
    postEl.querySelector<HTMLElement>('[data-test-id="main-feed-activity-card__commentary"]'),
    postEl.querySelector<HTMLElement>('div[dir="ltr"] span[dir="ltr"]'),
  ];

  for (const candidate of textCandidates) {
    const cleaned = cleanText(candidate?.innerText);
    if (cleaned) return cleaned;
  }

  return "";
}

function extractMediaImageUrls(postEl: HTMLElement): string[] {
  const imgs = postEl.querySelectorAll<HTMLImageElement>("img[src]");
  const urls: string[] = [];
  const seen = new Set<string>();

  for (const img of imgs) {
    const src = img.currentSrc || img.src;
    if (!src || !src.startsWith("http")) continue;
    if (src.includes("data:image/")) continue;

    // Exclude tiny UI icons, emojis, reaction icons, and small profile avatars
    const rect = img.getBoundingClientRect();
    const naturalW = img.naturalWidth || rect.width;
    const naturalH = img.naturalHeight || rect.height;
    if (naturalW > 0 && naturalW < 140 && naturalH > 0 && naturalH < 140) {
      continue;
    }

    // Skip profile headshots / company logos in actor header
    if (
      img.closest(".update-components-actor") ||
      img.closest('[class*="actor__avatar"]') ||
      src.includes("profile-displayphoto-shrink_100_100") ||
      src.includes("company-logo_100_100")
    ) {
      continue;
    }

    if (!seen.has(src)) {
      seen.add(src);
      urls.push(src);
      if (urls.length >= 6) break;
    }
  }

  return urls;
}

function cleanText(text: string | undefined | null): string {
  if (!text) return "";
  return text
    .replace(/\u200b/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
