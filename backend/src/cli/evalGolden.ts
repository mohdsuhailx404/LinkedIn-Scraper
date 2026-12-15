import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config.ts";
import { GeminiExtractor, type ImageInput } from "../services/geminiExtractor.ts";
import { validateAndNormalizeExtraction } from "../services/validator.ts";

/**
 * CLI tool to test Gemini Free Tier extraction on a local text + optional image flyer.
 * Usage:
 *   node --experimental-strip-types src/cli/evalGolden.ts --text "..." [--image ./flyer.jpg] [--focus all]
 */
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const text = args.text ?? SAMPLE_POST_TEXT;
  const focus = args.focus ?? "all";
  const images: ImageInput[] = [];

  if (args.image) {
    const absPath = path.resolve(args.image);
    const bytes = await fs.readFile(absPath);
    const ext = path.extname(absPath).toLowerCase();
    const mime_type: ImageInput["mime_type"] =
      ext === ".png"
        ? "image/png"
        : ext === ".webp"
          ? "image/webp"
          : ext === ".gif"
            ? "image/gif"
            : "image/jpeg";
    images.push({ data: bytes.toString("base64"), mime_type });
  }

  if (config.geminiApiKeys.length === 0) {
    console.error("Missing GEMINI_API_KEY in .env — cannot call Gemini API.");
    process.exit(1);
  }

  const extractor = new GeminiExtractor();
  const res = await extractor.extract({
    postText: text,
    images,
    requestedFocus: focus,
  });

  const validated = validateAndNormalizeExtraction({
    extraction: res.extraction,
    rawPostText: text,
    defaultPhoneCountry: config.defaultPhoneCountry,
  });

  console.log(
    JSON.stringify(
      {
        metadata: res.metadata,
        validatedContacts: validated.contacts,
        extraction: validated.extraction,
      },
      null,
      2
    )
  );
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg?.startsWith("--") && i + 1 < argv.length) {
      out[arg.slice(2)] = argv[i + 1]!;
      i += 1;
    }
  }
  return out;
}

const SAMPLE_POST_TEXT = `We're hiring at NovaStack Labs (Bengaluru / Hybrid)!
Looking for a Backend Engineer (Node.js + PostgreSQL, 2-4 yrs exp, 18-24 LPA).
Send your CV to talent@novastack.io or WhatsApp Priya Sharma at 98765 43210.
Apply link: https://novastack.io/careers?utm_source=linkedin #hiring #nodejs #bengaluru`;

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
