import type { PostExtraction } from "../schemas/postExtraction.ts";

export interface ExportablePostRecord {
  id: string;
  post_urn: string | null;
  post_url: string;
  author_name: string | null;
  author_url: string | null;
  captured_by: string | null;
  captured_mode: string;
  requested_focus: string;
  captured_at: string;
  post_text: string;
  extraction: PostExtraction;
  emails: string[];
  phones_e164: string[];
}

const CSV_HEADERS = [
  "id",
  "captured_at",
  "captured_mode",
  "requested_focus",
  "matches_requested_focus",
  "primary_category",
  "categories",
  "confidence",
  "title",
  "summary",
  "author_name",
  "author_url",
  "post_url",
  "post_urn",
  "organizations",
  "people",
  "emails",
  "phones_e164",
  "urls",
  "locations",
  "job_roles",
  "job_details_json",
  "funding_details_json",
  "event_details_json",
  "lead_or_offer_json",
  "skills_and_technologies",
  "hashtags",
  "dates_and_deadlines",
  "key_points",
  "extra_details_json",
  "flyer_ocr_text",
  "post_text",
] as const;

export function recordsToCsv(records: ExportablePostRecord[]): string {
  const lines: string[] = [CSV_HEADERS.join(",")];

  for (const r of records) {
    const ext = r.extraction;
    const row = [
      r.id,
      r.captured_at,
      r.captured_mode,
      r.requested_focus,
      String(ext.matches_requested_focus),
      ext.primary_category,
      ext.categories.join(" | "),
      ext.confidence.toFixed(2),
      ext.title,
      ext.summary,
      r.author_name ?? "",
      r.author_url ?? "",
      r.post_url,
      r.post_urn ?? "",
      ext.organizations
        .map((o) => (o.role_in_post ? `${o.name} (${o.role_in_post})` : o.name))
        .join(" | "),
      ext.people
        .map((p) =>
          [p.name, p.role_or_title, p.organization].filter(Boolean).join(" - ")
        )
        .join(" | "),
      r.emails.join(" | "),
      r.phones_e164.join(" | "),
      ext.urls.map((u) => (u.label ? `${u.label}: ${u.url}` : u.url)).join(" | "),
      ext.locations.join(" | "),
      ext.job_openings.map((j) => j.role_title).join(" | "),
      ext.job_openings.length > 0 ? JSON.stringify(ext.job_openings) : "",
      ext.funding_details ? JSON.stringify(ext.funding_details) : "",
      ext.event_details ? JSON.stringify(ext.event_details) : "",
      ext.lead_or_offer_details ? JSON.stringify(ext.lead_or_offer_details) : "",
      ext.skills_and_technologies.join(" | "),
      ext.hashtags.join(" "),
      ext.dates_and_deadlines.join(" | "),
      ext.key_points.join(" | "),
      ext.extra_details.length > 0 ? JSON.stringify(ext.extra_details) : "",
      ext.flyer_ocr_text ?? "",
      r.post_text,
    ].map(escapeCsvCell);

    lines.push(row.join(","));
  }

  // Include UTF-8 BOM for clean Excel opening with emojis/INR symbols
  return "\uFEFF" + lines.join("\r\n");
}

function escapeCsvCell(value: string): string {
  const safe = value ?? "";
  // Prevent CSV formula injection when opened in Excel/Google Sheets
  const neutralized = /^[=+\-@\t\r]/.test(safe) ? `'${safe}` : safe;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}
