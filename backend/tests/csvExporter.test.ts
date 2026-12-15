import assert from "node:assert/strict";
import test from "node:test";
import { PostExtractionSchema } from "../src/schemas/postExtraction.ts";
import { recordsToCsv } from "../src/services/csvExporter.ts";

test("recordsToCsv exports all fields and neutralizes CSV formula injection", () => {
  const extraction = PostExtractionSchema.parse({
    primary_category: "funding",
    categories: ["funding", "hiring"],
    matches_requested_focus: true,
    confidence: 0.92,
    language: "en",
    title: "=HYPERLINK(\"http://evil\") FinPay Raises $4M Seed",
    summary: "FinPay raised $4M led by Peak Ventures and is hiring engineers.",
    flyer_ocr_text: "FinPay Seed Round $4M",
    organizations: [{ name: "FinPay", role_in_post: "startup" }],
    funding_details: {
      round_type: "Seed",
      amount_raised: "4M",
      currency: "USD",
      investors: ["Peak Ventures"],
    },
    extra_details: [{ key: "team_size", value: "18" }],
  });

  const csv = recordsToCsv([
    {
      id: "rec-1",
      post_urn: "urn:li:activity:999",
      post_url: "https://www.linkedin.com/feed/update/urn:li:activity:999/",
      author_name: "Asha Rao",
      author_url: "https://www.linkedin.com/in/asharao",
      captured_by: "intern-1",
      captured_mode: "click",
      requested_focus: "all",
      captured_at: "2026-12-14T12:00:00.000Z",
      post_text: "Thrilled to share our Seed round!",
      extraction,
      emails: ["jobs@finpay.io"],
      phones_e164: ["+919876543210"],
    },
  ]);

  assert.ok(csv.startsWith("\uFEFFid,captured_at,"));
  assert.ok(csv.includes("'=HYPERLINK("));
  assert.ok(csv.includes("jobs@finpay.io"));
  assert.ok(csv.includes("+919876543210"));
  assert.ok(csv.includes("Peak Ventures"));
  assert.ok(csv.includes("FinPay Seed Round $4M"));
});
