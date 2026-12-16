import {
  buildLinkedInContentSearchUrl,
  normalizeLinkedInPostUrlInput,
} from "./utils/booleanQuery";
import type { TopicFilterRule } from "./utils/preFilter";

interface TopicPreset {
  id: string;
  label: string;
  booleanQuery: string;
  keywords: string[];
  requireKeywordsWhenNoMedia: boolean;
}

const FALLBACK_TOPICS: TopicPreset[] = [
  {
    id: "all",
    label: "All Posts (Save Everything)",
    booleanQuery: "",
    keywords: [],
    requireKeywordsWhenNoMedia: false,
  },
  {
    id: "hiring",
    label: "Hiring & Job Openings",
    booleanQuery:
      '("hiring" OR "we are looking for" OR "job opening") AND ("apply" OR "resume" OR "email")',
    keywords: [
      "hiring",
      "job",
      "opening",
      "vacancy",
      "role",
      "intern",
      "apply",
      "resume",
      "cv",
      "ctc",
      "salary",
      "recruiter",
    ],
    requireKeywordsWhenNoMedia: true,
  },
  {
    id: "funding",
    label: "Seed / Series A Funding",
    booleanQuery:
      '("raised" OR "seed round" OR "series a" OR "pre-seed") AND ("funding" OR "led by" OR "investors")',
    keywords: [
      "raised",
      "funding",
      "seed",
      "pre-seed",
      "series a",
      "series b",
      "venture",
      "backed by",
      "investors",
      "valuation",
    ],
    requireKeywordsWhenNoMedia: true,
  },
  {
    id: "agency_or_sales_lead",
    label: "Agency & Sales Leads",
    booleanQuery:
      '("looking for an agency" OR "looking for recommendations" OR "rfp" OR "freelance")',
    keywords: [
      "looking for",
      "recommendations",
      "agency",
      "freelancer",
      "contractor",
      "vendor",
      "partner",
      "rfp",
      "budget",
    ],
    requireKeywordsWhenNoMedia: true,
  },
  {
    id: "event",
    label: "Events & Webinars",
    booleanQuery:
      '("register" OR "webinar" OR "hackathon" OR "summit") AND ("date" OR "join us" OR "speakers")',
    keywords: [
      "webinar",
      "summit",
      "conference",
      "hackathon",
      "meetup",
      "workshop",
      "register",
      "rsvp",
      "speakers",
    ],
    requireKeywordsWhenNoMedia: true,
  },
];

let topics: TopicPreset[] = FALLBACK_TOPICS;

const focusSelect = document.getElementById("focusSelect") as HTMLSelectElement;
const directUrls = document.getElementById("directUrls") as HTMLTextAreaElement;
const extractUrlsBtn = document.getElementById("extractUrlsBtn") as HTMLButtonElement;
const directStatus = document.getElementById("directStatus") as HTMLDivElement;
const searchQuery = document.getElementById("searchQuery") as HTMLInputElement;
const openSearchBtn = document.getElementById("openSearchBtn") as HTMLButtonElement;
const toggleCollectorBtn = document.getElementById(
  "toggleCollectorBtn"
) as HTMLButtonElement;
const collectorStatus = document.getElementById("collectorStatus") as HTMLDivElement;
const openDashboardBtn = document.getElementById("openDashboardBtn") as HTMLButtonElement;
const downloadCsvBtn = document.getElementById("downloadCsvBtn") as HTMLButtonElement;
const dailyStatsBadge = document.getElementById("dailyStats") as HTMLSpanElement;

const backendUrlInput = document.getElementById("backendUrl") as HTMLInputElement;
const apiKeyInput = document.getElementById("apiKey") as HTMLInputElement;
const capturedByInput = document.getElementById("capturedBy") as HTMLInputElement;
const autoScrollLimitInput = document.getElementById(
  "autoScrollLimit"
) as HTMLInputElement;
const saveSettingsBtn = document.getElementById("saveSettingsBtn") as HTMLButtonElement;
const settingsStatus = document.getElementById("settingsStatus") as HTMLDivElement;

async function init() {
  const settingsResp = (await chrome.runtime.sendMessage({
    type: "GET_SETTINGS",
  })) as {
    ok: boolean;
    settings: {
      backendUrl: string;
      apiKey: string;
      capturedBy: string;
      requestedFocus: string;
      autoScrollLimit: number;
    };
  };

  if (settingsResp.ok) {
    const s = settingsResp.settings;
    backendUrlInput.value = s.backendUrl;
    apiKeyInput.value = s.apiKey;
    capturedByInput.value = s.capturedBy;
    autoScrollLimitInput.value = String(s.autoScrollLimit);
    focusSelect.value = s.requestedFocus || "all";
  }

  await syncTopicsFromBackend();
  updateBooleanQueryPreview();
  await refreshDailyStats();
  await refreshCollectorState();
}

async function syncTopicsFromBackend() {
  try {
    const base = backendUrlInput.value.trim().replace(/\/+$/, "");
    const res = await fetch(`${base}/api/v1/topics`, {
      headers: { "x-api-key": apiKeyInput.value.trim() },
    });
    if (!res.ok) return;
    const data = (await res.json()) as { topics?: TopicPreset[] };
    if (Array.isArray(data.topics) && data.topics.length > 0) {
      topics = data.topics;
      const current = focusSelect.value;
      focusSelect.innerHTML = topics
        .map((t) => `<option value="${t.id}">${t.label}</option>`)
        .join("");
      if (topics.some((t) => t.id === current)) {
        focusSelect.value = current;
      }
    }
  } catch {
    // Fallback presets already loaded
  }
}

function updateBooleanQueryPreview() {
  const selected = topics.find((t) => t.id === focusSelect.value);
  if (selected && selected.booleanQuery && !searchQuery.value.trim()) {
    searchQuery.value = selected.booleanQuery;
  }
}

focusSelect.addEventListener("change", async () => {
  await chrome.runtime.sendMessage({
    type: "SAVE_SETTINGS",
    payload: { requestedFocus: focusSelect.value },
  });
  const selected = topics.find((t) => t.id === focusSelect.value);
  if (selected) {
    searchQuery.value = selected.booleanQuery;
  }
});

extractUrlsBtn.addEventListener("click", async () => {
  const urls = normalizeLinkedInPostUrlInput(directUrls.value);
  if (urls.length === 0) {
    directStatus.textContent = "Please paste at least one valid linkedin.com post URL.";
    return;
  }

  extractUrlsBtn.disabled = true;
  directStatus.textContent = `Extracting ${urls.length} post(s) in background tab...`;
  try {
    const resp = (await chrome.runtime.sendMessage({
      type: "EXTRACT_DIRECT_URLS",
      payload: { urls, requestedFocus: focusSelect.value },
    })) as {
      ok: boolean;
      error?: string;
      results?: Array<{ url: string; status: string; title?: string; error?: string }>;
    };

    if (!resp.ok || !resp.results) {
      throw new Error(resp.error || "Extraction failed");
    }

    directStatus.textContent = resp.results
      .map((r) =>
        r.status === "error"
          ? `✗ ${r.error}`
          : `✓ [${r.status}] ${r.title ?? r.url}`
      )
      .join("\n");
    await refreshDailyStats();
  } catch (err) {
    directStatus.textContent =
      err instanceof Error ? err.message : "Failed to extract URLs.";
  } finally {
    extractUrlsBtn.disabled = false;
  }
});

openSearchBtn.addEventListener("click", async () => {
  const q = searchQuery.value.trim();
  if (!q) {
    collectorStatus.textContent = "Enter keywords or select a topic preset first.";
    return;
  }
  const url = buildLinkedInContentSearchUrl({ query: q, sortByLatest: true });
  await chrome.tabs.create({ url });
});

toggleCollectorBtn.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url?.includes("linkedin.com")) {
    collectorStatus.textContent = "Open a LinkedIn feed or search results tab first.";
    return;
  }

  const stateResp = (await chrome.tabs
    .sendMessage(tab.id, { type: "GET_COLLECTOR_STATE" })
    .catch(() => null)) as { ok?: boolean; running?: boolean } | null;

  if (stateResp?.running) {
    const stopResp = (await chrome.tabs.sendMessage(tab.id, {
      type: "STOP_AUTO_COLLECT",
    })) as { stats?: { scanned: number; saved: number; skipped: number; errors: number; lastError?: string } };
    toggleCollectorBtn.textContent = "Start Auto-Scroll";
    const s = stopResp.stats;
    collectorStatus.textContent = s
      ? `Stopped. Scanned ${s.scanned}, saved ${s.saved}, skipped ${s.skipped}, errors ${s.errors}${s.lastError ? `\nLast error: ${s.lastError}` : ""}`
      : "Stopped.";
    return;
  }

  const selected = topics.find((t) => t.id === focusSelect.value);
  const rule: TopicFilterRule | null = selected
    ? {
        id: selected.id,
        keywords: selected.keywords,
        requireKeywordsWhenNoMedia: selected.requireKeywordsWhenNoMedia,
      }
    : null;

  const maxPosts = Number.parseInt(autoScrollLimitInput.value, 10) || 100;
  await chrome.tabs.sendMessage(tab.id, {
    type: "START_AUTO_COLLECT",
    payload: { maxPosts, rule },
  });
  toggleCollectorBtn.textContent = "Stop Auto-Scroll";
  collectorStatus.textContent = `Auto-collector running (cap=${maxPosts}, 4-8s delays)...`;
});

openDashboardBtn.addEventListener("click", async () => {
  const base = backendUrlInput.value.trim().replace(/\/+$/, "");
  const key = encodeURIComponent(apiKeyInput.value.trim());
  await chrome.tabs.create({ url: key ? `${base}/#api_key=${key}` : `${base}/` });
});

downloadCsvBtn.addEventListener("click", async () => {
  const base = backendUrlInput.value.trim().replace(/\/+$/, "");
  const key = encodeURIComponent(apiKeyInput.value.trim());
  await chrome.tabs.create({
    url: `${base}/api/v1/posts/export.csv?api_key=${key}`,
  });
});

saveSettingsBtn.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({
    type: "SAVE_SETTINGS",
    payload: {
      backendUrl: backendUrlInput.value.trim(),
      apiKey: apiKeyInput.value.trim(),
      capturedBy: capturedByInput.value.trim(),
      autoScrollLimit: Number.parseInt(autoScrollLimitInput.value, 10) || 100,
    },
  });
  settingsStatus.textContent = "Settings saved.";
  await syncTopicsFromBackend();
});

async function refreshDailyStats() {
  const today = new Date().toISOString().slice(0, 10);
  const stored = await chrome.storage.local.get("dailyStats");
  const stats =
    stored.dailyStats?.date === today ? stored.dailyStats : { saved: 0, duplicate: 0 };
  dailyStatsBadge.textContent = `Today: ${stats.saved} saved`;
}

async function refreshCollectorState() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url?.includes("linkedin.com")) return;
  const resp = (await chrome.tabs
    .sendMessage(tab.id, { type: "GET_COLLECTOR_STATE" })
    .catch(() => null)) as {
    ok?: boolean;
    running?: boolean;
    detectedPosts?: number;
    diagnostics?: Record<string, unknown> | null;
    stats?: {
      scanned: number;
      saved: number;
      skipped: number;
      errors: number;
      lastError?: string;
    };
  } | null;

  if (resp?.ok && resp.running) {
    toggleCollectorBtn.textContent = "Stop Auto-Scroll";
    collectorStatus.textContent = `Running: scanned ${resp.stats?.scanned ?? 0}, saved ${resp.stats?.saved ?? 0}, errors ${resp.stats?.errors ?? 0}${resp.stats?.lastError ? `\nLast error: ${resp.stats.lastError}` : ""}`;
  } else if (resp?.ok) {
    const count = resp.detectedPosts ?? 0;
    collectorStatus.textContent =
      count > 0
        ? `Detected ${count} post card(s) on this LinkedIn tab.`
        : `Detected 0 posts. Debug: ${JSON.stringify(resp.diagnostics ?? {})}`;
  } else {
    collectorStatus.textContent = "Refresh this LinkedIn tab once after reloading the extension.";
  }
}

setInterval(() => {
  void refreshCollectorState();
  void refreshDailyStats();
}, 1500);

void init();
