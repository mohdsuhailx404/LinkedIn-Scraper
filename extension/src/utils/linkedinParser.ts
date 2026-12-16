export interface ParsedLinkedInPost {
  postUrn: string | null;
  postUrl: string;
  authorName: string | null;
  authorUrl: string | null;
  authorHeadline: string | null;
  postText: string;
  imageUrls: string[];
}

export interface DomDiagnostics {
  url: string;
  isIframe: boolean;
  primaryMatches: number;
  urnNodes: number;
  postLinks: number;
  socialButtons: number;
  mediaImages: number;
  listItems: number;
}

const PRIMARY_POST_SELECTORS = [
  'div[data-urn^="urn:li:activity:"]',
  'div[data-id^="urn:li:activity:"]',
  'div[data-urn^="urn:li:ugcPost:"]',
  'div[data-chameleon-result-urn^="urn:li:"]',
  '[data-view-name="feed-full-update"]',
  '[data-testid="main-feed-activity-card"]',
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
      if (el.offsetHeight > 0 && el.offsetHeight < 80) continue;
      if (!seen.has(el)) {
        seen.add(el);
        results.push(el);
      }
    }
  }

  if (results.length > 0) return deduplicateNested(results);

  // Fallback 1: listitem / search result cards
  const listItems = root.querySelectorAll<HTMLElement>(
    'div[role="listitem"], li.reusable-search__result-container, div[componentkey*="FeedType"]'
  );
  for (const item of listItems) {
    if (isLikelyPostCard(item)) {
      results.push(item);
    }
  }
  if (results.length > 0) return deduplicateNested(results);

  // Fallback 2: social action buttons (matching either aria-label OR visible text Like/Comment/Repost)
  const socialCards = findCardsFromSocialButtons(root);
  if (socialCards.length > 0) return deduplicateNested(socialCards);

  // Fallback 3: post permalinks (/feed/update/ or /posts/) or embedded [data-urn]
  const linkCards = findCardsFromPostLinksOrUrns(root);
  if (linkCards.length > 0) return deduplicateNested(linkCards);

  // Fallback 4: large media flyer images inside LinkedIn feed/search
  const mediaCards = findCardsFromMediaImages(root);
  return deduplicateNested(mediaCards);
}

export function getDomDiagnostics(root: ParentNode = document): DomDiagnostics {
  const primaryMatches = root.querySelectorAll(PRIMARY_POST_SELECTORS.join(",")).length;
  const urnNodes = root.querySelectorAll('[data-urn*="urn:li:"], [data-id*="urn:li:"]').length;
  const postLinks = root.querySelectorAll('a[href*="/feed/update/"], a[href*="/posts/"]').length;
  const socialButtons = findSocialActionElements(root).length;
  const mediaImages = [...root.querySelectorAll<HTMLImageElement>('img[src*="media.licdn.com/dms/image"]')].filter(
    (img) => {
      const r = img.getBoundingClientRect();
      return (img.naturalWidth || r.width) >= 180;
    }
  ).length;
  const listItems = root.querySelectorAll('div[role="listitem"], li').length;

  return {
    url: window.location.pathname,
    isIframe: window.self !== window.top,
    primaryMatches,
    urnNodes,
    postLinks,
    socialButtons,
    mediaImages,
    listItems,
  };
}

function findSocialActionElements(root: ParentNode): HTMLElement[] {
  const matches: HTMLElement[] = [];
  const interactive = root.querySelectorAll<HTMLElement>('button, [role="button"]');
  for (const el of interactive) {
    const aria = (el.getAttribute("aria-label") || "").trim().toLowerCase();
    const txt = (el.innerText || "").trim().toLowerCase();
    if (
      aria.includes("like") ||
      aria.includes("react") ||
      aria.includes("comment") ||
      aria.includes("repost") ||
      txt === "like" ||
      txt === "comment" ||
      txt === "repost" ||
      txt === "send"
    ) {
      matches.push(el);
    }
  }
  return matches;
}

function findCardsFromSocialButtons(root: ParentNode): HTMLElement[] {
  const cards: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();
  const buttons = findSocialActionElements(root);

  for (const btn of buttons) {
    let cur: HTMLElement | null = btn.parentElement;
    for (let depth = 0; depth < 12 && cur; depth++) {
      if (
        cur.tagName === "MAIN" ||
        cur.tagName === "BODY" ||
        cur.getAttribute("role") === "main"
      ) {
        break;
      }

      const commentBtns = findSocialActionElements(cur).filter((b) => {
        const a = (b.getAttribute("aria-label") || "").toLowerCase();
        const t = (b.innerText || "").trim().toLowerCase();
        return a.includes("comment") || t === "comment";
      });
      if (commentBtns.length > 1) break;

      const hasActor = Boolean(
        cur.querySelector('a[href*="/in/"], a[href*="/company/"], a[href*="/school/"]')
      );
      const hasBody =
        cur.innerText.trim().length > 30 ||
        Boolean(cur.querySelector('img[src*="media.licdn.com"]'));

      if (hasActor && hasBody && cur.getBoundingClientRect().height >= 120) {
        // Climb one level if parent is an explicit listitem/card wrapping solely this post
        const p = cur.parentElement;
        if (
          p &&
          p.tagName !== "MAIN" &&
          p.getAttribute("role") !== "main" &&
          (p.getAttribute("role") === "listitem" ||
            p.tagName === "LI" ||
            p.tagName === "ARTICLE" ||
            p.hasAttribute("data-view-name")) &&
          findSocialActionElements(p).filter((b) => {
            const a = (b.getAttribute("aria-label") || "").toLowerCase();
            const t = (b.innerText || "").trim().toLowerCase();
            return a.includes("comment") || t === "comment";
          }).length <= 1
        ) {
          cur = p;
        }
        if (!seen.has(cur)) {
          seen.add(cur);
          cards.push(cur);
        }
        break;
      }
      cur = cur.parentElement;
    }
  }
  return cards;
}

function findCardsFromPostLinksOrUrns(root: ParentNode): HTMLElement[] {
  const anchors = root.querySelectorAll<HTMLElement>(
    'a[href*="/feed/update/"], a[href*="/posts/"], [data-urn*="urn:li:activity:"], [data-urn*="urn:li:ugcPost:"]'
  );
  return climbToCards(anchors);
}

function findCardsFromMediaImages(root: ParentNode): HTMLElement[] {
  const imgs = [...root.querySelectorAll<HTMLImageElement>('img[src*="media.licdn.com/dms/image"]')].filter(
    (img) => {
      if (img.closest('a[href*="/in/"]')) return false;
      const r = img.getBoundingClientRect();
      return (img.naturalWidth || r.width) >= 200 && (img.naturalHeight || r.height) >= 150;
    }
  );
  return climbToCards(imgs);
}

function climbToCards(seeds: Iterable<HTMLElement>): HTMLElement[] {
  const cards: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();

  for (const seed of seeds) {
    let cur: HTMLElement | null = seed.parentElement;
    for (let depth = 0; depth < 10 && cur; depth++) {
      if (
        cur.tagName === "MAIN" ||
        cur.tagName === "BODY" ||
        cur.getAttribute("role") === "main"
      ) {
        break;
      }
      const rect = cur.getBoundingClientRect();
      const hasActor = Boolean(
        cur.querySelector('a[href*="/in/"], a[href*="/company/"], a[href*="/school/"]')
      );
      if (
        hasActor &&
        rect.height >= 140 &&
        rect.height <= 4000 &&
        (cur.getAttribute("role") === "listitem" ||
          cur.tagName === "LI" ||
          cur.tagName === "ARTICLE" ||
          cur.hasAttribute("data-view-name") ||
          cur.className.includes("card") ||
          depth >= 3)
      ) {
        if (!seen.has(cur)) {
          seen.add(cur);
          cards.push(cur);
        }
        break;
      }
      cur = cur.parentElement;
    }
  }
  return cards;
}

function isLikelyPostCard(el: HTMLElement): boolean {
  const height = el.getBoundingClientRect().height;
  if (height < 120) return false;
  const hasActor = Boolean(
    el.querySelector('a[href*="/in/"], a[href*="/company/"], a[href*="/school/"]')
  );
  const hasMediaOrSocial =
    findSocialActionElements(el).length > 0 ||
    Boolean(el.querySelector('img[src*="media.licdn.com"]'));
  return hasActor && hasMediaOrSocial;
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
  const buttons = postEl.querySelectorAll<HTMLElement>("button, a[role='button']");
  for (const btn of buttons) {
    const label = (btn.innerText || btn.getAttribute("aria-label") || "")
      .trim()
      .toLowerCase();
    if (
      label === "…see more" ||
      label === "...see more" ||
      label === "see more" ||
      label === "more" ||
      label === "…more" ||
      label === "...more"
    ) {
      btn.click();
      await sleep(150);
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

  return extractUrnFromString(postEl.innerHTML);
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
    actorContainer.querySelector<HTMLAnchorElement>('a[href*="/company/"]') ||
    actorContainer.querySelector<HTMLAnchorElement>('a[href*="/school/"]');

  const nameEl =
    actorContainer.querySelector<HTMLElement>(
      '.update-components-actor__title span[aria-hidden="true"]'
    ) ||
    actorContainer.querySelector<HTMLElement>('.update-components-actor__name span') ||
    actorContainer.querySelector<HTMLElement>(
      'a[href*="/in/"] span, a[href*="/company/"] span'
    ) ||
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

  const textBlocks = postEl.querySelectorAll<HTMLElement>("p, span[dir='ltr'], div[dir='ltr']");
  let best = "";
  for (const block of textBlocks) {
    if (block.closest("button, [data-view-name='feed-actor'], .update-components-actor")) {
      continue;
    }
    const text = cleanText(block.innerText);
    if (text.length > best.length && text.length >= 8) {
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

    const rect = img.getBoundingClientRect();
    const naturalW = img.naturalWidth || rect.width;
    const naturalH = img.naturalHeight || rect.height;
    if (naturalW > 0 && naturalW < 120 && naturalH > 0 && naturalH < 120) {
      continue;
    }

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
