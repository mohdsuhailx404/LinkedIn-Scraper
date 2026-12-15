import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");

// Load root .env first, then backend/.env if present
dotenv.config({ path: path.join(repoRoot, ".env") });
dotenv.config({ path: path.join(repoRoot, "backend", ".env") });

function parsePositiveInt(val: string | undefined, fallback: number): number {
  if (!val) return fallback;
  const parsed = Number.parseInt(val, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseApiKeys(): string[] {
  const multi = process.env.GEMINI_API_KEYS?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (multi && multi.length > 0) return multi;

  const single = process.env.GEMINI_API_KEY?.trim();
  return single ? [single] : [];
}

export const config = {
  port: parsePositiveInt(process.env.PORT, 8787),
  host: process.env.HOST?.trim() || "127.0.0.1",
  apiAuthKey: process.env.API_AUTH_KEY?.trim() || "dev-local-secret-change-me",

  geminiApiKeys: parseApiKeys(),
  geminiModel: process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite",
  geminiMaxRpm: parsePositiveInt(process.env.GEMINI_MAX_RPM, 12),
  geminiMaxRpd: parsePositiveInt(process.env.GEMINI_MAX_RPD, 1400),

  defaultPhoneCountry: (process.env.DEFAULT_PHONE_COUNTRY?.trim() || "IN").toUpperCase(),

  supabaseUrl: process.env.SUPABASE_URL?.trim() || "",
  supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "",

  localStorePath: path.resolve(
    repoRoot,
    "backend",
    process.env.LOCAL_STORE_PATH?.trim() || "./data/store.json"
  ),
} as const;
