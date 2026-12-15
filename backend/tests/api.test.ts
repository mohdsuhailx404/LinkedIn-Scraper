import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { LocalFileRepository } from "../src/db/localFileRepo.ts";
import { PostExtractionSchema } from "../src/schemas/postExtraction.ts";
import { createApp } from "../src/server.ts";
import type { ExtractorService } from "../src/routes/api.ts";

test("API ingests post, deduplicates repeat submission, lists posts, and exports CSV", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "li-extractor-test-"));
  const repo = new LocalFileRepository(path.join(tmpDir, "store.json"));

  let aiCalls = 0;
  const mockExtractor: ExtractorService = {
    getRateLimiterStats: () => ({
      dailyCount: aiCalls,
      maxRpd: 1400,
      maxRpm: 12,
      configuredKeys: 1,
      dayBucketPacific: "2026-12-14",
    }),
    extract: async () => {
      aiCalls += 1;
      return {
        extraction: PostExtractionSchema.parse({
          primary_category: "hiring",
          categories: ["hiring"],
          matches_requested_focus: true,
          confidence: 0.94,
          language: "en",
          title: "Acme Hiring Founding Engineer",
          summary: "Acme is hiring a Founding Engineer in Bengaluru.",
          flyer_ocr_text: "Apply at jobs@acme.in or 9811122233",
          organizations: [{ name: "Acme AI", role_in_post: "hiring_company" }],
          job_openings: [
            {
              role_title: "Founding Engineer",
              compensation: "30 LPA",
              work_mode: "Hybrid",
              location: "Bengaluru",
              skills: ["TypeScript", "PostgreSQL"],
            },
          ],
          inferred_country_code: "IN",
        }),
        metadata: {
          model: "gemini-3.5-flash-lite",
          latencyMs: 120,
          inputTokens: 450,
          outputTokens: 180,
        },
      };
    },
  };

  const app = createApp({
    repo,
    extractor: mockExtractor,
    apiAuthKey: "test-key",
    defaultPhoneCountry: "IN",
    modelName: "gemini-3.5-flash-lite",
  });

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    // Unauthorized request rejected
    const unauth = await fetch(`${base}/api/v1/posts`);
    assert.equal(unauth.status, 401);

    // First ingest saves record & invokes AI once
    const ingestPayload = {
      post_url: "https://www.linkedin.com/feed/update/urn:li:activity:777888999/",
      post_text: "We're hiring! See attached flyer.",
      author_name: "Rohan Mehta",
      captured_mode: "click",
      requested_focus: "all",
      images: [],
    };
    const res1 = await fetch(`${base}/api/v1/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": "test-key" },
      body: JSON.stringify(ingestPayload),
    });
    assert.equal(res1.status, 201);
    const body1 = (await res1.json()) as {
      status: string;
      record: { emails: string[]; phones_e164: string[] };
    };
    assert.equal(body1.status, "saved");
    assert.deepEqual(body1.record.emails, ["jobs@acme.in"]);
    assert.deepEqual(body1.record.phones_e164, ["+919811122233"]);
    assert.equal(aiCalls, 1);

    // Second ingest of same URN returns duplicate WITHOUT calling AI again
    const res2 = await fetch(`${base}/api/v1/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": "test-key" },
      body: JSON.stringify(ingestPayload),
    });
    assert.equal(res2.status, 200);
    const body2 = (await res2.json()) as { status: string };
    assert.equal(body2.status, "duplicate");
    assert.equal(aiCalls, 1);

    // check-exists finds URN
    const checkRes = await fetch(`${base}/api/v1/posts/check-exists`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": "test-key" },
      body: JSON.stringify({
        post_urns: ["urn:li:activity:777888999", "urn:li:activity:000"],
      }),
    });
    assert.equal(checkRes.status, 200);
    const checkBody = (await checkRes.json()) as { existing_urns: string[] };
    assert.deepEqual(checkBody.existing_urns, ["urn:li:activity:777888999"]);

    // CSV export works
    const csvRes = await fetch(
      `${base}/api/v1/posts/export.csv?api_key=test-key`
    );
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes("Founding Engineer"));
    assert.ok(csvText.includes("jobs@acme.in"));
    assert.ok(csvText.includes("+919811122233"));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
