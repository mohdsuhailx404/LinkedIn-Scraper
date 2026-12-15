export interface ParsedLinkedInPost {
  postUrn: string | null;
  postUrl: string;
  authorName: string | null;
  authorUrl: string | null;
  authorHeadline: string | null;
  postText: string;
  imageUrls: string[];
}

const PRIMARY_POST_SELECTORS = [
  'div[data-urn^="urn:li:activity:"]',
  'div[data-id^="urn:li:activity:"]',
  'div[data-urn^="urn:li:ugcPost:"]',
  'div[data-chameleon-result-urn^="urn:li:"]',
  '[data-view-name="feed-full-update"]',
  'article[data-urn]',
  ".feed-shared-update-v2",
];

/**
 * Finds all rendered post card elements across classic Ember LinkedIn and modern SDUI/React Search & Feed views.
 */
export function findPostElements(root: ParentNode = document): HTMLElement[] {
  const seen = new Set<HTMLElement>();
  const results: HTMLElement[] = [];

  const combinedPrimary = PRIMARY_POST_SELECTORS.join(",");
  for (const selector of PRIMARY_POST_SELECTORS) {
    const nodes = root.querySelectorAll<HTMLElement>(selector);
    for (const el of nodes) {
      if (el.parentElement?.closest(combinedPrimary)) continue;
      if (el.offsetHeight < 80) continue;
      if (!seen.has(el)) {
        seen.add(el);
        results.push(el);
      }
    }
  }

  // Structural fallback for LinkedIn SDUI search/feed cards that omit data-urn & legacy classes
  if (results.length === 0) {
    const fallbackCards = findPostCardsByStructure(root);
    for (const card of fallbackCards) {
      if (!seen.has(card)) {
        seen.add(card);
        results.push(card);
      }
    }
  }

  return results;
}

function findPostCardsByStructure(root: ParentNode): HTMLElement[] {
  const candidates: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();

  // First check semantic list items / search result cards
  const listItems = root.querySelectorAll<HTMLElement>(
    'div[role="listitem"], li.reusable-search__result-container, div[componentkey*="FeedType"]'
  );
  for (const item of listItems) {
    if (isLikelyPostCard(item)) {
      candidates.push(item);
      seen.add(item);
    }
  }
  if (candidates.length > 0) return deduplicateNested(candidates);

  // Second fallback: locate Comment/Repost/Like social buttons and walk up to the card root
  const socialButtons = root.querySelectorAll<HTMLElement>(
    'button[aria-label*="Like" i], button[aria-label*="React" i], button[aria-label*="Comment" i], button[aria-label*="Repost" i]'
  );

  for (const btn of socialButtons) {
    let cur: HTMLElement | null = btn.parentElement;
    for (let depth = 0; depth < 10 && cur; depth++) {
      if (
        cur.tagName === "MAIN" ||
        cur.tagName === "BODY" ||
        cur.getAttribute("role") === "main"
      ) {
        break;
      }

      const hasActor = Boolean(
        cur.querySelector('a[href*="/in/"], a[href*="/company/"]')
      );
      const socialBarCount = cur.querySelectorAll(
        'button[aria-label*="Comment" i]'
      ).length;

      // Stop if we climbed into a wrapper containing multiple posts
      if (socialBarCount > 1) break;

      if (hasActor && cur.offsetHeight >= 140 && cur.offsetHeight <= 3000) {
        // Prefer role="listitem" or card-styled container if one more parent wraps just this single post
        const parent = cur.parentElement;
        if (
          parent &&
          parent.tagName !== "MAIN" &&
          parent.querySelectorAll('button[aria-label*="Comment" i]').length === 1 &&
          (parent.getAttribute("role") === "listitem" ||
            parent.hasAttribute("data-view-name") ||
            parent.className.includes("card"))
        ) {
          cur = parent;
        }
        if (!seen.has(cur)) {
          seen.add(cur);
          candidates.push(cur);
        }
        break;
      }
      cur = cur.parentElement;
    }
  }

  return deduplicateNested(candidates);
}

function isLikelyPostCard(el: HTMLElement): boolean {
  if (el.offsetHeight < 120) return false;
  const hasActor = Boolean(el.querySelector('a[href*="/in/"], a[href*="/company/"]'));
  const hasSocialOrMedia = Boolean(
    el.querySelector(
      'button[aria-label*="Like" i], button[aria-label*="React" i], button[aria-label*="Comment" i], img[src*="media.licdn.com"]'
    )
  );
  const socialCount = el.querySelectorAll('button[aria-label*="Comment" i]').length;
  return hasActor && hasSocialOrMedia && socialCount <= 1;
}

function deduplicateNested(elements: HTMLElement[]): HTMLElement[] {
  return elements.filter(
    (el) => !elements.some((other) => other !== el && other.contains(el))
  );
}

/**
 * Expands "...see more" truncation inside a post element if present.
 */
export async function expandSeeMore(postEl: HTMLElement): Promise<void> {
  const buttons = postEl.querySelectorAll<HTMLButtonElement>("button, a[role='button']");
  for (const btn of buttons) {
    const label = (btn.innerText || btn.getAttribute("aria-label") || "")
      .trim()
      .toLowerCase();
    if (
      label === "…see more" ||
      label === "...see more" ||
      label === "see more" ||
      label === "more" ||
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
    postEl.getAttribute("data-chameleon-result-urn") ||
    extractUrnFromString(postEl.getAttribute("componentkey") || "") ||
    extractUrnFromDescendants(postEl) ||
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

function extractUrnFromDescendants(postEl: HTMLElement): string | null {
  const urnEl = postEl.querySelector<HTMLElement>("[data-urn], [data-id]");
  if (urnEl) {
    const val = urnEl.getAttribute("data-urn") || urnEl.getAttribute("data-id") || "";
    const found = extractUrnFromString(val);
    if (found) return found;
  }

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
  const activityMatch = value.match(/activity[:-](\d+)/i);
  if (activityMatch?.[1]) return `urn:li:activity:${activityMatch[1]}`;
  return null;
}

function findPostPermalink(postEl: HTMLElement): string | null {
  const links = postEl.querySelectorAll<HTMLAnchorElement>("a[href]");
  for (const a of links) {
    if (a.href.includes("/feed/update/") || a.href.includes("/posts/")) {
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
    postEl.querySelector<HTMLElement>('[data-view-name="feed-actor"]') ||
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
    actorContainer.querySelector<HTMLElement>('a[href*="/in/"] span, a[href*="/company/"] span') ||
    authorLink;

  const headlineEl = actorContainer.querySelector<HTMLElement>(
    '.update-components-actor__description span[aria-hidden="true"], .update-components-actor__description'
  );

  const authorName = cleanText(nameEl?.innerText)?.split("\n")[0]?.trim() || null;
  const authorUrl = authorLink?.href
    ? authorLink.href.split("?")[0] ?? authorLink.href
    : null;
  const authorHeadline = cleanText(headlineEl?.innerText) || null;

  return { authorName, authorUrl, authorHeadline };
}

function extractPostText(postEl: HTMLElement): string {
  const textCandidates = [
    postEl.querySelector<HTMLElement>('[data-view-name="feed-commentary"]'),
    postEl.querySelector<HTMLElement>('[data-testid="expandable-text-box"]'),
    postEl.querySelector<HTMLElement>(".update-components-text"),
    postEl.querySelector<HTMLElement>(".feed-shared-update-v2__description"),
    postEl.querySelector<HTMLElement>('[data-test-id="main-feed-activity-card__commentary"]'),
    postEl.querySelector<HTMLElement>('div[dir="ltr"] span[dir="ltr"]'),
  ];

  for (const candidate of textCandidates) {
    const cleaned = cleanText(candidate?.innerText);
    if (cleaned) return cleaned;
  }

  // Fallback for SDUI posts with obfuscated classes: pick longest text paragraph outside actor/buttons
  const textBlocks = postEl.querySelectorAll<HTMLElement>("p, span[dir='ltr'], div[dir='ltr']");
  let best = "";
  for (const block of textBlocks) {
    if (block.closest("button, [data-view-name='feed-actor'], .update-components-actor")) {
      continue;
    }
    const text = cleanText(block.innerText);
    if (text.length > best.length && text.length >= 25) {
      best = text;
    }
  }
  return best;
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
    if (naturalW > 0 && naturalW < 120 && naturalH > 0 && naturalH < 120) {
      continue;
    }

    // Skip profile headshots / company logos in actor header
    if (
      img.closest('[data-view-name="feed-actor"]') ||
      img.closest(".update-components-actor") ||
      img.closest('[class*="actor__avatar"]') ||
      img.closest('a[href*="/in/"]') ||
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
