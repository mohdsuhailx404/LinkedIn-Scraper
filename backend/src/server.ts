import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { fileURLToPath } from "node:url";
import { config } from "./config.ts";
import { LocalFileRepository } from "./db/localFileRepo.ts";
import type { PostRepository } from "./db/repository.ts";
import { SupabaseRepository } from "./db/supabaseRepo.ts";
import { createApiRouter, type ExtractorService } from "./routes/api.ts";
import { GeminiExtractor } from "./services/geminiExtractor.ts";

export function createRepository(): PostRepository {
  if (config.supabaseUrl && config.supabaseServiceRoleKey) {
    return new SupabaseRepository(config.supabaseUrl, config.supabaseServiceRoleKey);
  }
  return new LocalFileRepository(config.localStorePath);
}

export function createApp(options?: {
  repo?: PostRepository;
  extractor?: ExtractorService;
  apiAuthKey?: string;
  defaultPhoneCountry?: string;
  modelName?: string;
}) {
  const repo = options?.repo ?? createRepository();
  const extractor = options?.extractor ?? new GeminiExtractor();
  const apiAuthKey = options?.apiAuthKey ?? config.apiAuthKey;

  const app = express();
  app.use(
    cors({
      origin: true,
      credentials: false,
    })
  );
  // Allow base64 compressed flyer images (up to 6 images per post)
  app.use(express.json({ limit: "20mb" }));

  app.get("/health", (_req: Request, res: Response) => {
    res.json({
      ok: true,
      storage: repo.kind,
      model: options?.modelName ?? config.geminiModel,
      geminiConfigured: config.geminiApiKeys.length > 0,
    });
  });

  // Minimal built-in review & CSV export page for quick local inspection
  app.get("/", (_req: Request, res: Response) => {
    res.type("html").send(renderDashboardHtml());
  });

  // Auth middleware for /api/v1/*
  app.use("/api/v1", (req: Request, res: Response, next: NextFunction) => {
    if (!apiAuthKey) return next();
    const headerKey =
      req.header("x-api-key") ??
      req.header("authorization")?.replace(/^Bearer\s+/i, "") ??
      (typeof req.query.api_key === "string" ? req.query.api_key : undefined);

    if (headerKey !== apiAuthKey) {
      res.status(401).json({ error: "Unauthorized: invalid or missing X-API-Key" });
      return;
    }
    next();
  });

  app.use(
    "/api/v1",
    createApiRouter({
      repo,
      extractor,
      defaultPhoneCountry: options?.defaultPhoneCountry ?? config.defaultPhoneCountry,
      modelName: options?.modelName ?? config.geminiModel,
    })
  );

  return app;
}

function renderDashboardHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>LinkedIn AI Extractor — Records & CSV Export</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 2rem; background: #f8fafc; color: #0f172a; }
    header { display: flex; flex-wrap: wrap; gap: 1rem; align-items: center; justify-content: space-between; margin-bottom: 1.5rem; }
    .controls { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
    input, select, button { padding: 0.5rem 0.75rem; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 0.9rem; }
    button { background: #0a66c2; color: #fff; border-color: #0a66c2; cursor: pointer; font-weight: 600; }
    button.secondary { background: #fff; color: #0f172a; border-color: #cbd5e1; }
    table { width: 100%; border-collapse: collapse; background: #fff; border-radius: 8px; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
    th, td { text-align: left; padding: 0.65rem 0.8rem; border-bottom: 1px solid #e2e8f0; vertical-align: top; font-size: 0.85rem; }
    th { background: #f1f5f9; font-weight: 600; }
    .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; background: #e0f2fe; color: #0369a1; font-size: 0.75rem; font-weight: 600; }
    .muted { color: #64748b; font-size: 0.8rem; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1 style="margin:0;">LinkedIn AI Extractor</h1>
      <div class="muted" id="meta">Enter your API key to load extracted posts & export CSV.</div>
    </div>
    <div class="controls">
      <input id="apiKey" type="password" placeholder="API_AUTH_KEY" />
      <select id="category">
        <option value="all">All categories</option>
        <option value="hiring">hiring</option>
        <option value="funding">funding</option>
        <option value="agency_or_sales_lead">agency_or_sales_lead</option>
        <option value="event">event</option>
        <option value="partnership_or_launch">partnership_or_launch</option>
        <option value="thought_leadership">thought_leadership</option>
        <option value="achievement">achievement</option>
        <option value="other">other</option>
      </select>
      <input id="search" type="search" placeholder="Search title, org, email, OCR..." />
      <button onclick="loadPosts()">Refresh</button>
      <button class="secondary" onclick="downloadCsv()">Export CSV</button>
    </div>
  </header>
  <table>
    <thead>
      <tr>
        <th>Category</th>
        <th>Title & Summary</th>
        <th>Organizations / People</th>
        <th>Contacts & Links</th>
        <th>Captured</th>
      </tr>
    </thead>
    <tbody id="rows">
      <tr><td colspan="5" class="muted">Click Refresh after entering your API key.</td></tr>
    </tbody>
  </table>
  <script>
    const keyInput = document.getElementById('apiKey');
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const hashKey = hashParams.get('api_key');
    if (hashKey) {
      localStorage.setItem('li_ext_api_key', hashKey);
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    keyInput.value = localStorage.getItem('li_ext_api_key') || '';
    async function loadPosts() {
      const key = keyInput.value.trim();
      if (!key) {
        document.getElementById('meta').textContent = 'Enter your Render API_AUTH_KEY above and click Refresh.';
        return;
      }
      localStorage.setItem('li_ext_api_key', key);
      const cat = document.getElementById('category').value;
      const search = document.getElementById('search').value.trim();
      const params = new URLSearchParams({ category: cat, search, limit: '100' });
      const res = await fetch('/api/v1/posts?' + params.toString(), { headers: { 'x-api-key': key } });
      if (!res.ok) {
        document.getElementById('meta').textContent = 'Error ' + res.status + ': check API key';
        return;
      }
      const data = await res.json();
      document.getElementById('meta').textContent = 'Showing ' + data.count + ' extracted posts';
      const tbody = document.getElementById('rows');
      if (!data.posts.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="muted">No records yet.</td></tr>';
        return;
      }
      tbody.innerHTML = data.posts.map(p => {
        const ext = p.extraction;
        const orgs = (ext.organizations || []).map(o => esc(o.name)).join(', ');
        const contacts = [...(p.emails || []), ...(p.phones_e164 || [])].map(esc).join('<br>');
        const link = '<a href="' + esc(p.post_url) + '" target="_blank" rel="noreferrer">View Post</a>';
        return '<tr>' +
          '<td><span class="pill">' + esc(ext.primary_category) + '</span></td>' +
          '<td><strong>' + esc(ext.title) + '</strong><br><span class="muted">' + esc(ext.summary) + '</span></td>' +
          '<td>' + (orgs || '<span class="muted">—</span>') + '</td>' +
          '<td>' + (contacts || '<span class="muted">None</span>') + '<br>' + link + '</td>' +
          '<td class="muted">' + esc(p.captured_at.slice(0, 16).replace('T', ' ')) + '<br>' + esc(p.captured_mode) + '</td>' +
        '</tr>';
      }).join('');
    }
    function downloadCsv() {
      const key = keyInput.value.trim();
      if (!key) {
        document.getElementById('meta').textContent = 'Enter your Render API_AUTH_KEY above before exporting CSV.';
        return;
      }
      localStorage.setItem('li_ext_api_key', key);
      const cat = document.getElementById('category').value;
      const search = document.getElementById('search').value.trim();
      const params = new URLSearchParams({ category: cat, search, api_key: key });
      window.location.href = '/api/v1/posts/export.csv?' + params.toString();
    }
    function esc(s) {
      return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }
    loadPosts();
  </script>
</body>
</html>`;
}

const isMainModule =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isMainModule) {
  const app = createApp();
  app.listen(config.port, config.host, () => {
    const repoKind =
      config.supabaseUrl && config.supabaseServiceRoleKey ? "supabase" : "local-json";
    console.log(
      `[linkedin-ai-extractor] Listening on http://${config.host}:${config.port} (storage=${repoKind}, model=${config.geminiModel})`
    );
  });
}
