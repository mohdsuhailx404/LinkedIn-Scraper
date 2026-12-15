import assert from "node:assert/strict";
import test from "node:test";
import { PostExtractionSchema } from "../src/schemas/postExtraction.ts";
import {
  canonicalizeLinkedInPostUrl,
  normalizeEmail,
  normalizePhoneToE164,
  normalizeUrl,
  validateAndNormalizeExtraction,
} from "../src/services/validator.ts";

test("normalizePhoneToE164 infers +91 for Indian 10-digit numbers and rejects dates", () => {
  assert.equal(normalizePhoneToE164("98765 43210", "IN"), "+919876543210");
  assert.equal(normalizePhoneToE164("+1 (415) 555-2671", "IN"), "+14155552671");
  assert.equal(normalizePhoneToE164("2026-12-14", "IN"), null);
  assert.equal(normalizePhoneToE164("12345", "IN"), null);
});

test("normalizeEmail handles obfuscation, trailing punctuation, and rejects placeholders", () => {
  assert.equal(normalizeEmail("Talent [at] NovaStack.io,"), "talent@novastack.io");
  assert.equal(normalizeEmail("mailto:hr(at)acme.com"), "hr@acme.com");
  assert.equal(normalizeEmail("email@example.com"), null);
  assert.equal(normalizeEmail("no-reply@company.com"), null);
});

test("normalizeUrl strips tracking parameters", () => {
  assert.equal(
    normalizeUrl("https://acme.io/jobs?role=backend&utm_source=linkedin&trk=feed"),
    "https://acme.io/jobs?role=backend"
  );
});

test("canonicalizeLinkedInPostUrl extracts activity URN from varied LinkedIn URLs", () => {
  const fromSlug = canonicalizeLinkedInPostUrl(
    "https://www.linkedin.com/posts/jane-doe_hiring-activity-7281920192837468160-abCd?utm_source=share"
  );
  assert.equal(fromSlug.postUrn, "urn:li:activity:7281920192837468160");
  assert.equal(
    fromSlug.canonicalUrl,
    "https://www.linkedin.com/feed/update/urn:li:activity:7281920192837468160/"
  );
});

test("validateAndNormalizeExtraction sweeps missed contacts from flyer OCR text", () => {
  const extraction = PostExtractionSchema.parse({
    primary_category: "hiring",
    categories: ["hiring"],
    matches_requested_focus: true,
    confidence: 0.95,
    language: "en",
    title: "NovaStack Hiring Backend Engineer",
    summary: "Hiring a Node.js engineer in Bengaluru.",
    flyer_ocr_text: "Walk-in / WhatsApp: 9876543210 | Email: careers@novastack.io",
    inferred_country_code: "IN",
    emails: [],
    phones: [],
    urls: [{ url: "novastack.io/careers?utm_medium=social", label: "apply" }],
  });

  const result = validateAndNormalizeExtraction({
    extraction,
    rawPostText: "Check our flyer below!",
    authorUrl: "https://www.linkedin.com/in/recruiter",
    postUrl: "https://www.linkedin.com/feed/update/urn:li:activity:123456/",
  });

  assert.deepEqual(result.contacts.emails, ["careers@novastack.io"]);
  assert.deepEqual(result.contacts.phonesE164, ["+919876543210"]);
  assert.equal(result.contacts.urls[0]?.url, "https://novastack.io/careers");
  assert.equal(result.contentHash.length, 64);
});
