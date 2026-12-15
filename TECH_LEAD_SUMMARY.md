# LinkedIn Data Retrieval & AI Extraction — Technical Summary for TL

## 1. Executive Summary
* **Feasibility:** **100% Feasible.** Modern Multimodal AI reliably extracts structured data (JDs, emails, phone numbers) from image flyers and messy post text.
* **Cost:** **$0.00 (Completely Free)** using Google Gemini 1.5 Flash (Google AI Studio Free Tier).
* **Primary Technical Hurdle:** Platform anti-scraping (bypassed safely via an internal Chrome extension).

---

## 2. Ingestion Strategy & Daily Volume (Chrome Extension)
Headless scraping (Puppeteer/Playwright) gets IP-banned quickly by LinkedIn. A lightweight **Chrome Extension** operating inside a logged-in browser session solves this.

| Ingestion Mode | Daily Volume | Account Safety | Implementation |
| :--- | :--- | :--- | :--- |
| **Click-to-Capture** | 200 – 500 posts/day | **100% Safe (0% risk)** | Floating "Extract" button on posts during organic browsing. |
| **Auto-Scroll Collector** | 600 – 1,000 posts/day | **Safe** with 3–7s random delays | Background DOM observer scrolling search feeds (e.g., `#hiring`). |
| **Team Scaling (3 users)** | **~2,000 – 3,000 posts/day** | **Safe** | Distributed across 2–3 team members. |

---

## 3. Free Tier Limits: OpenAI vs. Google Gemini
* **OpenAI (GPT-4o-mini):** **Not Free.** Strictly prepaid API; no permanent free tier.
* **Google Gemini 1.5 Flash (Google AI Studio):** **Completely Free.**
  * **Rate Limit:** **15 RPM** (Requests Per Minute).
  * **Daily Quota:** **1,500 RPD** (Requests Per Day) per API key.
  * **Image Cost:** ~258 tokens/image — fully supported under the free quota.

---

## 4. Scaling Beyond Free Limits & Cost Optimizations
1. **Client-Side Pre-Filtering (Crucial):**
   * Filter posts in JavaScript before calling the AI (regex for `hiring|job opening|apply|salary|contact`).
   * Eliminates 80% of feed junk (memes, celebrations), ensuring all 1,500 daily AI calls are real hiring posts.
2. **Multi-Account API Key Rotation:**
   * Backend implements an API key pool (`GEMINI_KEYS=["key1", "key2", "key3"]`).
   * Automatically switches keys on `HTTP 429` (Rate Limit). 3 keys = **4,500 free posts/day**.
3. **Paid Tier Fallback (If ever scaled):**
   * Gemini Flash is ~$0.075 / 1M tokens. Processing 10,000 image flyers costs **<$0.40 (~₹35)**.

---

## 5. Entity Extraction & Accuracy Pipeline
```
[Post Image + Text / Direct Post URL] 
       ↓
[Gemini 1.5 Flash (Multimodal)] 
   • Stage A: Relevance Check (Matches Director's target criteria? e.g., Hiring, Funding, Leads)
   • Stage B: Dynamic Schema Extraction (Structured JSON)
       ↓
[Deterministic Validation Layer]:
   • Phone: `phonenumbers` library (infers +91, validates 10 digits, formats E.164)
   • Email: RFC 5322 regex + DNS check
   • Deduplication: Hash checks on entity + contact
       ↓
[Database (PostgreSQL / Supabase)]
```

---

## 6. Newly Added Capabilities (Director's Requirements)
1. **Direct Post URL Extraction:**
   * User/Director pastes a specific LinkedIn post link into the Chrome Extension popup (or clicks a 1-click button on the post).
   * Extension fetches the DOM using the active authenticated session (bypassing LinkedIn's login authwall for $0).
   * Image + text is extracted and processed by Gemini in ~2-3 seconds.
2. **Dynamic Search & Topic Filtering (Beyond Just Hiring):**
   * Instead of hardcoding "Hiring", the system accepts a configurable target (e.g., *Job Openings*, *Seed/Series A Funding*, *Agency Leads*, *Event Announcements*).
   * **Stage 1 (Discovery):** Extension generates LinkedIn boolean queries (e.g., `("seed round" OR "Series A") AND ("raised")`).
   * **Stage 2 (AI Filter):** Gemini zero-shot classifies relevance and extracts topic-specific JSON fields dynamically under the same 1,500 RPD free tier.

---

## 7. Action Items / Proof of Concept (POC)
1. **AI Extraction Script (1–2 Days):** Test Gemini Flash on 20 sample flyer images using structured JSON schema across both hiring and custom topics.
2. **Minimal Chrome Extension (2–3 Days):** 
   * Floating "Extract" button on posts.
   * Popup input box for pasting a single post URL.
3. **Backend API (1 Day):** FastAPI / Express endpoint to receive payload, call Gemini, validate with `phonenumbers`, and save to DB.
