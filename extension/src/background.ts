import type { ParsedLinkedInPost } from "./utils/linkedinParser";

export interface ExtensionSettings {
  backendUrl: string;
  apiKey: string;
  capturedBy: string;
  requestedFocus: string;
  autoScrollLimit: number;
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  backendUrl: "http://127.0.0.1:8787",
  apiKey: "dev-local-secret-change-me",
  capturedBy: "team-member",
  requestedFocus: "all",
  autoScrollLimit: 100,
};

interface CompressedImage {
  data: string;
  mime_type: "image/jpeg" | "image/png" | "image/webp" | "image/gif";
}

export async function getSettings(): Promise<ExtensionSettings> {
  const stored = await chrome.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...(stored.settings ?? {}) };
}

export async function saveSettings(
  partial: Partial<ExtensionSettings>
): Promise<ExtensionSettings> {
  const merged = { ...(await getSettings()), ...partial };
  await chrome.storage.local.set({ settings: merged });
  return merged;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message)
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((err) =>
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      })
    );
  return true; // keep async response channel open
});

async function handleMessage(message: {
  type: string;
  payload?: unknown;
}): Promise<Record<string, unknown>> {
  switch (message.type) {
    case "GET_SETTINGS": {
      return { settings: await getSettings() };
    }
    case "SAVE_SETTINGS": {
      const settings = await saveSettings(
        (message.payload ?? {}) as Partial<ExtensionSettings>
      );
      return { settings };
    }
    case "CHECK_EXISTS": {
      const { postUrns } = (message.payload ?? {}) as { postUrns: string[] };
      return await callBackendCheckExists(postUrns ?? []);
    }
    case "INGEST_POST": {
      const payload = message.payload as {
        post: ParsedLinkedInPost;
        capturedMode: "click" | "direct_url" | "auto_scroll";
        requestedFocus?: string;
      };
      const result = await ingestParsedPost(
        payload.post,
        payload.capturedMode,
        payload.requestedFocus
      );
      return { result };
    }
    case "EXTRACT_DIRECT_URLS": {
      const { urls, requestedFocus } = message.payload as {
        urls: string[];
        requestedFocus?: string;
      };
      const results = await extractDirectUrls(urls, requestedFocus);
      return { results };
    }
    default:
      throw new Error(`Unknown message type: ${message.type}`);
  }
}

async function callBackendCheckExists(
  postUrns: string[]
): Promise<{ existing_urns: string[] }> {
  if (postUrns.length === 0) return { existing_urns: [] };
  const settings = await getSettings();
  const res = await fetch(`${cleanBaseUrl(settings.backendUrl)}/api/v1/posts/check-exists`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": settings.apiKey,
    },
    body: JSON.stringify({ post_urns: postUrns }),
  });

  if (!res.ok) {
    throw new Error(`check-exists failed (${res.status})`);
  }
  return (await res.json()) as { existing_urns: string[] };
}

async function ingestParsedPost(
  post: ParsedLinkedInPost,
  capturedMode: "click" | "direct_url" | "auto_scroll",
  requestedFocusOverride?: string
): Promise<Record<string, unknown>> {
  const settings = await getSettings();
  const compressedImages: CompressedImage[] = [];

  for (const imgUrl of post.imageUrls.slice(0, 6)) {
    try {
      const img = await fetchAndCompressImage(imgUrl);
      if (img) compressedImages.push(img);
    } catch {
      // Skip failing media while preserving remaining images/text
    }
  }

  const res = await fetch(`${cleanBaseUrl(settings.backendUrl)}/api/v1/ingest`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": settings.apiKey,
    },
    body: JSON.stringify({
      post_url: post.postUrl,
      post_urn: post.postUrn,
      post_text: post.postText,
      author_name: post.authorName,
      author_url: post.authorUrl,
      author_headline: post.authorHeadline,
      captured_by: settings.capturedBy,
      captured_mode: capturedMode,
      requested_focus: requestedFocusOverride ?? settings.requestedFocus,
      images: compressedImages,
    }),
  });

  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(body.error ?? `Backend returned HTTP ${res.status}`));
  }

  await incrementTodayStats(String(body.status ?? "saved"));
  return body;
}

/**
 * Opens each pasted LinkedIn post URL in a background tab using the user's active
 * authenticated Chrome session, waits for hydration, extracts DOM + images, closes tab.
 */
async function extractDirectUrls(
  urls: string[],
  requestedFocus?: string
): Promise<Array<{ url: string; status: string; title?: string; error?: string }>> {
  const results: Array<{
    url: string;
    status: string;
    title?: string;
    error?: string;
  }> = [];

  for (const url of urls) {
    let tabId: number | undefined;
    try {
      const tab = await chrome.tabs.create({ url, active: false });
      tabId = tab.id;
      if (!tabId) throw new Error("Failed to open background tab");

      await waitForTabComplete(tabId, 15_000);
      const parsed = await requestDomParseWithRetry(tabId, url, 10_000);
      if (!parsed || (!parsed.postText && parsed.imageUrls.length === 0)) {
        throw new Error(
          "Could not locate post content on page (check LinkedIn login or post visibility)."
        );
      }

      const ingested = await ingestParsedPost(parsed, "direct_url", requestedFocus);
      const record = ingested.record as
        | { extraction?: { title?: string } }
        | undefined;
      results.push({
        url,
        status: String(ingested.status ?? "saved"),
        title: record?.extraction?.title,
      });
    } catch (err) {
      results.push({
        url,
        status: "error",
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (tabId !== undefined) {
        await chrome.tabs.remove(tabId).catch(() => undefined);
      }
    }
  }

  return results;
}

async function waitForTabComplete(tabId: number, timeoutMs: number): Promise<void> {
  const existing = await chrome.tabs.get(tabId);
  if (existing.status === "complete") return;

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error("Timed out loading LinkedIn post tab"));
    }, timeoutMs);

    const listener = (
      updatedId: number,
      changeInfo: { status?: string }
    ) => {
      if (updatedId === tabId && changeInfo.status === "complete") {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function requestDomParseWithRetry(
  tabId: number,
  pageUrl: string,
  timeoutMs: number
): Promise<ParsedLinkedInPost | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = (await chrome.tabs.sendMessage(tabId, {
        type: "PARSE_PRIMARY_POST",
        pageUrl,
      })) as { ok?: boolean; post?: ParsedLinkedInPost } | undefined;

      if (resp?.ok && resp.post && (resp.post.postText || resp.post.imageUrls.length > 0)) {
        return resp.post;
      }
    } catch {
      // Content script might still be initializing
    }
    await sleep(600);
  }
  return null;
}

/**
 * Fetches LinkedIn media inside the extension worker and compresses to <=1280px JPEG
 * so signed licdn.com URLs don't expire and Gemini inline payloads stay lean.
 */
async function fetchAndCompressImage(url: string): Promise<CompressedImage | null> {
  const res = await fetch(url);
  if (!res.ok) return null;

  const blob = await res.blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const maxDim = 1280;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, width, height);

    const outBlob = await canvas.convertToBlob({
      type: "image/jpeg",
      quality: 0.85,
    });
    const buf = await outBlob.arrayBuffer();
    return {
      data: arrayBufferToBase64(buf),
      mime_type: "image/jpeg",
    };
  } finally {
    bitmap.close();
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function incrementTodayStats(status: string): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const stored = await chrome.storage.local.get("dailyStats");
  const stats =
    stored.dailyStats?.date === today
      ? stored.dailyStats
      : { date: today, saved: 0, duplicate: 0, errors: 0 };

  if (status === "saved") stats.saved += 1;
  else if (status === "duplicate") stats.duplicate += 1;
  else stats.errors += 1;

  await chrome.storage.local.set({ dailyStats: stats });
}

function cleanBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
