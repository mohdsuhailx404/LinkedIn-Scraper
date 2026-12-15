# LinkedIn AI Data Extractor

Extracts **all structured details** from LinkedIn posts and attached image flyers (jobs, funding rounds, events, agency/sales leads, organizations, people, emails, phone numbers, URLs, and full flyer OCR text) using Google Gemini Free Tier (`gemini-3.5-flash-lite`) via a Chrome Extension + Node/Express Backend, storing records in **Supabase** (with a local JSON fallback for zero-config dev) and exporting to **CSV**.

---

## Architecture

```
Chrome Extension (MV3)
  ├── Floating "Extract" button on every post (click-to-capture)
  ├── Direct Post URL(s) background-tab extractor
  ├── Topic Focus & LinkedIn Boolean Search launcher
  └── Optional throttled Auto-Scroll collector (with pre-AI dedup)
        │  (Compressed <=1280px images + text + URN)
        ▼
Backend API (Express + TypeScript)
  ├── Pre-AI Dedup (URN + content hash)
  ├── Free-Tier Rate Limiter & Backoff (gemini-3.5-flash-lite)
  ├── Multimodal JSON Schema Extraction (all post + flyer details)
  ├── Deterministic Validation (libphonenumber-js E.164, emails, URLs)
  └── Built-in Web Viewer & RFC 4180 CSV Export
        │
        ▼
Supabase (PostgreSQL: raw_posts, extracted_records, extraction_runs)
```

---

## 1. Setup Environment & Supabase

1. Copy `.env.example` to `.env`:
   ```powershell
   Copy-Item .env.example .env
   ```
2. Get a free Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey) and set `GEMINI_API_KEY` in `.env`.
   - Default model: `gemini-3.5-flash-lite` (Free Tier multimodal + structured JSON outputs).
   - Rate limiter defaults (`GEMINI_MAX_RPM=12`, `GEMINI_MAX_RPD=1400`) smooth bursts cleanly.
3. **(Optional for local testing; required for Supabase):**
   - Open your Supabase project -> **SQL Editor** -> run [`supabase/schema.sql`](supabase/schema.sql).
   - Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in `.env`.
   - If left blank, the backend automatically saves to `backend/data/store.json` so you can test immediately.

---

## 2. Run Backend, Tests & CLI Evaluation

```powershell
# Install dependencies (first time)
npm --prefix backend install
npm --prefix extension install

# Run unit & integration tests
npm run test:backend

# Typecheck & build backend + Chrome extension
npm run typecheck
npm run build:backend
npm run build:extension

# Start backend server (http://127.0.0.1:8787)
npm run dev:backend
```

### Test Gemini Extraction on a Sample Post / Flyer Image via CLI
```powershell
npm --prefix backend run eval -- --text "Hiring React Dev! Email hr@example.org" --image ./flyer.jpg
```

---

## 3. Load the Chrome Extension

1. Run `npm run build:extension` (bundles TypeScript into `extension/dist/`).
2. Open Chrome -> `chrome://extensions` -> enable **Developer mode**.
3. Click **Load unpacked** and select the `extension/dist` folder.
4. Click the extension icon:
   - Open **Backend Settings** and confirm `Backend URL` (`http://127.0.0.1:8787`) and `API Key` match `.env`.
   - Browse LinkedIn and click **Extract** on any post, OR paste specific post URLs into **Direct Post URL(s)**, OR open **Dashboard** / **Export CSV** directly.

---

## API Endpoints (`/api/v1/*` requires `x-api-key` header or `?api_key=` for CSV download)

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/health` | Server, storage mode, and Gemini configuration check |
| `GET` | `/` | Built-in web viewer + 1-click CSV export |
| `GET` | `/api/v1/topics` | Topic presets, boolean queries, and pre-filter rules |
| `GET` | `/api/v1/stats` | Saved counts by category + Free Tier rate-limiter counters |
| `POST` | `/api/v1/posts/check-exists` | Batch check post URNs/hashes before uploading images |
| `POST` | `/api/v1/ingest` | Deduplicate, extract with Gemini, validate contacts, save |
| `GET` | `/api/v1/posts` | Query saved posts (`?category=...&search=...`) |
| `GET` | `/api/v1/posts/export.csv` | Download filtered records as Excel-safe CSV |
