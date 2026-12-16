import {
  findPostElements,
  getDomDiagnostics,
  parsePostElement,
} from "./utils/linkedinParser";
import { shouldProcessPost, type TopicFilterRule } from "./utils/preFilter";

const BUTTON_ATTR = "data-li-ai-extractor-attached";

let collectorRunning = false;
let collectorStats = {
  scanned: 0,
  saved: 0,
  skipped: 0,
  errors: 0,
  lastError: "",
};

function injectButtons() {
  const posts = findPostElements(document);
  for (const postEl of posts) {
    if (postEl.getAttribute(BUTTON_ATTR) === "true") continue;
    postEl.setAttribute(BUTTON_ATTR, "true");

    if (getComputedStyle(postEl).position === "static") {
      postEl.style.position = "relative";
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Extract";
    btn.title = "Extract all post & flyer details with Gemini AI";
    Object.assign(btn.style, {
      position: "absolute",
      top: "12px",
      right: "52px",
      zIndex: "9999",
      padding: "5px 12px",
      borderRadius: "999px",
      border: "1px solid #0a66c2",
      background: "#ffffff",
      color: "#0a66c2",
      fontSize: "12px",
      fontWeight: "600",
      cursor: "pointer",
      boxShadow: "0 2px 6px rgba(0,0,0,0.18)",
    });

    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      await handleSingleExtract(postEl, btn);
    });

    postEl.appendChild(btn);
  }
}

async function handleSingleExtract(
  postEl: HTMLElement,
  btn: HTMLButtonElement
): Promise<void> {
  btn.disabled = true;
  btn.textContent = "Extracting...";
  btn.style.background = "#e0f2fe";

  try {
    const post = await parsePostElement(postEl);
    const resp = (await chrome.runtime.sendMessage({
      type: "INGEST_POST",
      payload: { post, capturedMode: "click" },
    })) as {
      ok: boolean;
      error?: string;
      result?: { status?: string; record?: { extraction?: { primary_category?: string } } };
    };

    if (!resp.ok) {
      throw new Error(resp.error || "Extraction failed");
    }

    const status = resp.result?.status;
    if (status === "duplicate") {
      btn.textContent = "Duplicate";
      btn.style.background = "#f1f5f9";
      btn.style.color = "#475569";
      btn.style.borderColor = "#94a3b8";
    } else {
      const cat = resp.result?.record?.extraction?.primary_category;
      btn.textContent = cat ? `Saved (${cat})` : "Saved ✓";
      btn.style.background = "#dcfce7";
      btn.style.color = "#166534";
      btn.style.borderColor = "#16a34a";
    }
  } catch (err) {
    btn.disabled = false;
    btn.textContent = "Retry";
    btn.title = err instanceof Error ? err.message : String(err);
    btn.style.background = "#fee2e2";
    btn.style.color = "#991b1b";
    btn.style.borderColor = "#dc2626";
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const isIframe = window.self !== window.top;
  if (isIframe && findPostElements(document).length === 0) {
    // Let the main LinkedIn frame (or the frame actually containing posts) respond
    return false;
  }

  if (message.type === "PARSE_PRIMARY_POST") {
    const posts = findPostElements(document);
    const target = posts[0];
    if (!target) {
      sendResponse({ ok: false, error: "No post element found" });
      return false;
    }
    parsePostElement(target, message.pageUrl || window.location.href)
      .then((post) => sendResponse({ ok: true, post }))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    return true;
  }

  if (message.type === "START_AUTO_COLLECT") {
    if (!collectorRunning) {
      void runSafeCollector(message.payload as {
        maxPosts: number;
        rule: TopicFilterRule | null;
      });
    }
    sendResponse({ ok: true, running: true, stats: collectorStats });
    return false;
  }

  if (message.type === "STOP_AUTO_COLLECT") {
    collectorRunning = false;
    sendResponse({ ok: true, running: false, stats: collectorStats });
    return false;
  }

  if (message.type === "GET_COLLECTOR_STATE") {
    const detectedPosts = findPostElements(document).length;
    const diagnostics = detectedPosts === 0 ? getDomDiagnostics(document) : null;
    sendResponse({
      ok: true,
      running: collectorRunning,
      stats: collectorStats,
      detectedPosts,
      diagnostics,
    });
    return false;
  }

  return false;
});

async function runSafeCollector(options: {
  maxPosts: number;
  rule: TopicFilterRule | null;
}) {
  collectorRunning = true;
  collectorStats = { scanned: 0, saved: 0, skipped: 0, errors: 0, lastError: "" };
  const processedKeys = new Set<string>();
  const maxPosts = Math.min(250, Math.max(1, options.maxPosts || 100));
  let consecutiveErrors = 0;
  let emptyScrollCycles = 0;

  while (collectorRunning && collectorStats.saved < maxPosts) {
    if (
      window.location.pathname.includes("/checkpoint/") ||
      window.location.pathname.includes("/login")
    ) {
      collectorRunning = false;
      break;
    }

    const elements = findPostElements(document);
    const parsedBatch: Array<{
      el: HTMLElement;
      post: Awaited<ReturnType<typeof parsePostElement>>;
    }> = [];

    for (const el of elements) {
      if (!collectorRunning) break;
      const post = await parsePostElement(el);
      const hasSpecificUrl =
        post.postUrl && post.postUrl !== window.location.href;
      const key =
        post.postUrn ||
        (hasSpecificUrl ? post.postUrl : "") ||
        `${post.authorName ?? ""}|${post.postText.slice(0, 100)}|${post.imageUrls[0] ?? ""}`;

      if (!key || key === "||" || processedKeys.has(key)) continue;
      processedKeys.add(key);
      collectorStats.scanned += 1;

      const filterCheck = shouldProcessPost({
        postText: post.postText,
        imageCount: post.imageUrls.length,
        rule: options.rule,
      });
      if (!filterCheck.pass) {
        collectorStats.skipped += 1;
        setCardBadge(el, "Skipped", "#f1f5f9", "#64748b", "#cbd5e1");
        continue;
      }

      parsedBatch.push({ el, post });
    }

    if (parsedBatch.length === 0) {
      emptyScrollCycles += 1;
      if (emptyScrollCycles >= 6) {
        collectorStats.lastError = "No more new posts loaded on this page.";
        collectorRunning = false;
        break;
      }
    } else {
      emptyScrollCycles = 0;
    }

    // Batch check existing URNs before uploading/calling Gemini
    const urns = parsedBatch
      .map((item) => item.post.postUrn)
      .filter((u): u is string => Boolean(u));

    let existingSet = new Set<string>();
    if (urns.length > 0) {
      try {
        const checkResp = (await chrome.runtime.sendMessage({
          type: "CHECK_EXISTS",
          payload: { postUrns: urns },
        })) as { ok: boolean; existing_urns?: string[] };
        if (checkResp.ok && Array.isArray(checkResp.existing_urns)) {
          existingSet = new Set(checkResp.existing_urns);
        }
      } catch {
        // Proceed without pre-check if transient error
      }
    }

    for (const item of parsedBatch) {
      if (!collectorRunning || collectorStats.saved >= maxPosts) break;
      if (item.post.postUrn && existingSet.has(item.post.postUrn)) {
        collectorStats.skipped += 1;
        setCardBadge(item.el, "Duplicate", "#f1f5f9", "#475569", "#94a3b8");
        continue;
      }

      setCardBadge(item.el, "Extracting...", "#e0f2fe", "#0a66c2", "#0a66c2");
      let wasDuplicate = false;
      try {
        const resp = (await chrome.runtime.sendMessage({
          type: "INGEST_POST",
          payload: {
            post: item.post,
            capturedMode: "auto_scroll",
            requestedFocus: options.rule?.id ?? "all",
          },
        })) as {
          ok: boolean;
          error?: string;
          result?: { status?: string; record?: { extraction?: { primary_category?: string } } };
        };

        if (!resp.ok) {
          throw new Error(resp.error || "Ingest failed");
        }

        consecutiveErrors = 0;
        if (resp.result?.status === "duplicate") {
          wasDuplicate = true;
          collectorStats.skipped += 1;
          setCardBadge(item.el, "Duplicate", "#f1f5f9", "#475569", "#94a3b8");
        } else {
          collectorStats.saved += 1;
          const cat = resp.result?.record?.extraction?.primary_category;
          setCardBadge(
            item.el,
            cat ? `Saved (${cat})` : "Saved ✓",
            "#dcfce7",
            "#166534",
            "#16a34a"
          );
        }
      } catch (err) {
        collectorStats.errors += 1;
        collectorStats.lastError =
          err instanceof Error ? err.message : String(err);
        setCardBadge(item.el, "Retry", "#fee2e2", "#991b1b", "#dc2626");
        consecutiveErrors += 1;
        if (consecutiveErrors >= 5) {
          collectorRunning = false;
          break;
        }
      }

      // Backend GeminiRateLimiter already enforces RPM; keep a short polite gap on new saves
      await sleep(wasDuplicate ? 150 : 1000 + Math.floor(Math.random() * 800));
    }

    if (!collectorRunning || collectorStats.saved >= maxPosts) break;

    // Scroll to bottom of last post card and click "Show more results" if LinkedIn shows it
    const lastEl = elements[elements.length - 1];
    if (lastEl) {
      lastEl.scrollIntoView({ behavior: "smooth", block: "end" });
    }
    window.scrollBy({ top: Math.max(800, window.innerHeight), behavior: "smooth" });
    clickShowMoreResultsIfPresent();
    await sleep(2200 + Math.floor(Math.random() * 1200));
  }

  collectorRunning = false;
}

function setCardBadge(
  postEl: HTMLElement,
  text: string,
  background: string,
  color: string,
  borderColor: string
) {
  const buttons = postEl.querySelectorAll<HTMLButtonElement>("button");
  for (const b of buttons) {
    if (
      b.title === "Extract all post & flyer details with Gemini AI" ||
      ["Extract", "Extracting...", "Duplicate", "Retry", "Skipped"].includes(b.textContent || "") ||
      (b.textContent || "").startsWith("Saved")
    ) {
      b.textContent = text;
      b.style.background = background;
      b.style.color = color;
      b.style.borderColor = borderColor;
      return;
    }
  }
}

function clickShowMoreResultsIfPresent() {
  const buttons = document.querySelectorAll<HTMLButtonElement>("button");
  for (const btn of buttons) {
    const txt = (btn.innerText || "").trim().toLowerCase();
    if (txt === "show more results" || txt === "see more results") {
      btn.click();
      return;
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function initContentScript() {
  if (!document.body) return;
  let debounceTimer: number | undefined;
  const observer = new MutationObserver(() => {
    if (debounceTimer) window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(injectButtons, 500);
  });

  injectButtons();
  observer.observe(document.body, { childList: true, subtree: true });
}

initContentScript();
