import crypto from "node:crypto";
import {
  parsePhoneNumberFromString,
  type CountryCode,
} from "libphonenumber-js";
import type { PostExtraction } from "../schemas/postExtraction.ts";

export interface ValidatedContacts {
  emails: string[];
  phonesE164: string[];
  urls: Array<{ url: string; label: string | null }>;
}

export interface ValidatedPostResult {
  extraction: PostExtraction;
  contacts: ValidatedContacts;
  contentHash: string;
  entityDedupKey: string;
}

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const PHONE_CANDIDATE_REGEX =
  /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?)?\d{3,5}[\s.-]?\d{3,5}(?:[\s.-]?\d{2,4})?/g;
const TRACKING_QUERY_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "trk",
  "trkinfo",
  "lipi",
  "refid",
  "rcm",
]);

const PLACEHOLDER_EMAILS = new Set([
  "email@example.com",
  "user@example.com",
  "name@company.com",
  "example@gmail.com",
  "test@test.com",
]);

/**
 * Deterministic validation, normalization, and deduplication layer.
 * Combines Gemini-extracted contacts with regex backstops on raw text + flyer OCR text.
 */
export function validateAndNormalizeExtraction(params: {
  extraction: PostExtraction;
  rawPostText: string;
  authorUrl?: string | null;
  postUrl?: string | null;
  imageHashes?: string[];
  defaultPhoneCountry?: string;
}): ValidatedPostResult {
  const { extraction, rawPostText } = params;
  const countryHint = normalizeCountryCode(
    extraction.inferred_country_code ?? params.defaultPhoneCountry ?? "IN"
  );

  const combinedCorpus = [rawPostText, extraction.flyer_ocr_text ?? ""]
    .filter(Boolean)
    .join("\n");

  // 1. Emails: AI output + person emails + deterministic regex sweep
  const emailCandidates = [
    ...extraction.emails,
    ...extraction.people.map((p) => p.email ?? "").filter(Boolean),
    ...extractEmailsFromText(combinedCorpus),
  ];
  const emails = deduplicateStrings(
    emailCandidates.map(normalizeEmail).filter((e): e is string => e !== null)
  );

  // 2. Phones: AI output + person phones + deterministic candidate sweep
  const phoneCandidates = [
    ...extraction.phones,
    ...extraction.people.map((p) => p.phone ?? "").filter(Boolean),
    ...extractPhoneCandidatesFromText(combinedCorpus),
  ];
  const phonesE164 = deduplicateStrings(
    phoneCandidates
      .map((raw) => normalizePhoneToE164(raw, countryHint))
      .filter((p): p is string => p !== null)
  );

  // 3. URLs: AI URLs + organization websites + event registration URLs
  const urlCandidates: Array<{ url: string; label: string | null }> = [
    ...extraction.urls,
    ...extraction.organizations
      .filter((o) => o.website)
      .map((o) => ({ url: o.website!, label: "organization_website" })),
    ...(extraction.event_details?.registration_url
      ? [
          {
            url: extraction.event_details.registration_url,
            label: "event_registration",
          },
        ]
      : []),
  ];
  const urls = deduplicateUrls(urlCandidates);

  // Reflect normalized values back into extraction copy
  const normalizedExtraction: PostExtraction = {
    ...extraction,
    emails,
    phones: phonesE164,
    urls,
    hashtags: deduplicateStrings(
      extraction.hashtags.map((h) => (h.startsWith("#") ? h : `#${h}`))
    ),
  };

  const contentHash = computeContentHash({
    authorUrl: params.authorUrl ?? "",
    postText: rawPostText,
    imageHashes: params.imageHashes ?? [],
  });

  const entityDedupKey = computeEntityDedupKey({
    emails,
    phonesE164,
    organizations: normalizedExtraction.organizations.map((o) => o.name),
    title: normalizedExtraction.title,
    postUrl: params.postUrl ?? "",
  });

  return {
    extraction: normalizedExtraction,
    contacts: { emails, phonesE164, urls },
    contentHash,
    entityDedupKey,
  };
}

export function normalizeEmail(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/\s*\[\s*at\s*\]\s*/gi, "@")
    .replace(/\s*\(\s*at\s*\)\s*/gi, "@")
    .replace(/\s*\[\s*dot\s*\]\s*/gi, ".")
    .replace(/^mailto:/i, "")
    .replace(/[),;:'"<>]+$/g, "")
    .toLowerCase();

  if (!cleaned || cleaned.length > 254 || PLACEHOLDER_EMAILS.has(cleaned)) {
    return null;
  }

  const match = cleaned.match(/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/);
  if (!match) return null;
  if (cleaned.startsWith("noreply@") || cleaned.startsWith("no-reply@")) {
    return null;
  }
  return cleaned;
}

export function normalizePhoneToE164(
  raw: string,
  defaultCountry: CountryCode = "IN"
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Reject things that look like dates or years (e.g. 2024-2026, 12/14/2026)
  if (/^\d{4}[-/]\d{1,2}([-/]\d{1,4})?$/.test(trimmed)) return null;

  const digitsOnly = trimmed.replace(/\D/g, "");
  if (digitsOnly.length < 8 || digitsOnly.length > 15) return null;

  // Try parsing as-is with default country, then with '+' prefix if international digits
  const parsed =
    parsePhoneNumberFromString(trimmed, defaultCountry) ??
    (digitsOnly.length >= 11
      ? parsePhoneNumberFromString(`+${digitsOnly}`)
      : undefined);

  if (!parsed || !parsed.isValid()) {
    return null;
  }
  return parsed.number;
}

export function normalizeUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/[),.;'"]+$/g, "");
  if (!trimmed) return null;

  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.includes(".") && !trimmed.includes(" ")
      ? `https://${trimmed}`
      : null;

  if (!withScheme) return null;

  try {
    const parsed = new URL(withScheme);
    for (const key of [...parsed.searchParams.keys()]) {
      if (TRACKING_QUERY_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function canonicalizeLinkedInPostUrl(rawUrl: string): {
  canonicalUrl: string;
  postUrn: string | null;
} {
  const trimmed = rawUrl.trim();
  const urnMatch = trimmed.match(/urn:li:(?:activity|ugcPost|share):\d+/i);
  if (urnMatch) {
    const urn = urnMatch[0];
    return {
      canonicalUrl: `https://www.linkedin.com/feed/update/${urn}/`,
      postUrn: urn,
    };
  }

  const activityInPath = trimmed.match(/activity-(\d+)/i);
  if (activityInPath?.[1]) {
    const urn = `urn:li:activity:${activityInPath[1]}`;
    return {
      canonicalUrl: `https://www.linkedin.com/feed/update/${urn}/`,
      postUrn: urn,
    };
  }

  const cleaned = normalizeUrl(trimmed) ?? trimmed;
  return { canonicalUrl: cleaned, postUrn: null };
}

export function computeContentHash(params: {
  authorUrl: string;
  postText: string;
  imageHashes: string[];
}): string {
  const normalizedText = params.postText.toLowerCase().replace(/\s+/g, " ").trim();
  const payload = JSON.stringify({
    author: params.authorUrl.trim().toLowerCase(),
    text: normalizedText,
    images: [...params.imageHashes].sort(),
  });
  return crypto.createHash("sha256").update(payload).digest("hex");
}

function computeEntityDedupKey(params: {
  emails: string[];
  phonesE164: string[];
  organizations: string[];
  title: string;
  postUrl: string;
}): string {
  const primaryContact = params.emails[0] ?? params.phonesE164[0] ?? "";
  const org = (params.organizations[0] ?? "").toLowerCase().trim();
  const title = params.title.toLowerCase().replace(/\s+/g, " ").trim();

  const seed = primaryContact
    ? `${org}|${primaryContact}|${title.slice(0, 60)}`
    : `${org}|${title}|${params.postUrl}`;

  return crypto.createHash("sha256").update(seed).digest("hex").slice(0, 32);
}

function extractEmailsFromText(text: string): string[] {
  const normalized = text
    .replace(/\s*\[\s*at\s*\]\s*/gi, "@")
    .replace(/\s*\(\s*at\s*\)\s*/gi, "@");
  return normalized.match(EMAIL_REGEX) ?? [];
}

function extractPhoneCandidatesFromText(text: string): string[] {
  const matches = text.match(PHONE_CANDIDATE_REGEX) ?? [];
  return matches.filter((m) => {
    const digits = m.replace(/\D/g, "");
    return digits.length >= 10 && digits.length <= 15;
  });
}

function deduplicateStrings(items: string[]): string[] {
  return [...new Set(items)];
}

function deduplicateUrls(
  items: Array<{ url: string; label: string | null }>
): Array<{ url: string; label: string | null }> {
  const seen = new Map<string, string | null>();
  for (const item of items) {
    const norm = normalizeUrl(item.url);
    if (!norm) continue;
    if (!seen.has(norm) || (!seen.get(norm) && item.label)) {
      seen.set(norm, item.label ?? null);
    }
  }
  return [...seen.entries()].map(([url, label]) => ({ url, label }));
}

function normalizeCountryCode(code: string): CountryCode {
  const upper = code.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(upper) ? (upper as CountryCode) : "IN";
}
