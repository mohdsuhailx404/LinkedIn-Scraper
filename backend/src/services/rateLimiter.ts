/**
 * Free-tier aware rate limiter & retry helper for Gemini API calls.
 * - Enforces minimum spacing between requests to smooth RPM bursts.
 * - Tracks daily UTC/Pacific-window request count with a configurable cap.
 * - Rotates across configured API keys (only helpful when keys belong to separate GCP projects)
 *   and performs exponential backoff on HTTP 429 / 503 transient failures.
 */
export class RateLimitExhaustedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RateLimitExhaustedError";
  }
}

export class GeminiRateLimiter {
  private readonly maxRpm: number;
  private readonly maxRpd: number;
  private readonly keys: string[];
  private keyIndex = 0;

  private lastRequestAt = 0;
  private dayBucket = "";
  private dailyCount = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: { keys: string[]; maxRpm: number; maxRpd: number }) {
    this.keys = options.keys;
    this.maxRpm = Math.max(1, options.maxRpm);
    this.maxRpd = Math.max(1, options.maxRpd);
    this.dayBucket = currentPacificDate();
  }

  getStats() {
    this.rolloverIfNeeded();
    return {
      dailyCount: this.dailyCount,
      maxRpd: this.maxRpd,
      maxRpm: this.maxRpm,
      configuredKeys: this.keys.length,
      dayBucketPacific: this.dayBucket,
    };
  }

  currentKey(): string {
    if (this.keys.length === 0) {
      throw new Error(
        "GEMINI_API_KEY is not configured. Set it in .env before running AI extraction."
      );
    }
    return this.keys[this.keyIndex % this.keys.length]!;
  }

  rotateKey(): boolean {
    if (this.keys.length <= 1) return false;
    this.keyIndex = (this.keyIndex + 1) % this.keys.length;
    return true;
  }

  async schedule<T>(fn: (apiKey: string) => Promise<T>, maxAttempts = 4): Promise<T> {
    // Serialize slot acquisition so concurrent requests don't stampede RPM
    const run = async (): Promise<T> => {
      this.rolloverIfNeeded();
      if (this.dailyCount >= this.maxRpd * Math.max(1, this.keys.length)) {
        throw new RateLimitExhaustedError(
          `Configured daily safety cap (${this.dailyCount} requests) reached for today.`
        );
      }

      const minGapMs = Math.ceil(60_000 / this.maxRpm);
      const elapsed = Date.now() - this.lastRequestAt;
      if (elapsed < minGapMs) {
        await sleep(minGapMs - elapsed);
      }

      let lastErr: unknown;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const apiKey = this.currentKey();
        this.lastRequestAt = Date.now();
        this.dailyCount += 1;

        try {
          return await fn(apiKey);
        } catch (err) {
          lastErr = err;
          if (!isRetryableError(err) || attempt === maxAttempts) {
            throw err;
          }
          this.rotateKey();
          const backoffMs = Math.min(15_000, 1000 * 2 ** (attempt - 1)) + Math.random() * 400;
          await sleep(backoffMs);
        }
      }
      throw lastErr;
    };

    const next = this.queue.then(run, run);
    this.queue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private rolloverIfNeeded() {
    const today = currentPacificDate();
    if (today !== this.dayBucket) {
      this.dayBucket = today;
      this.dailyCount = 0;
    }
  }
}

function currentPacificDate(): string {
  // Gemini RPD quotas reset at midnight Pacific time
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function isRetryableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const anyErr = err as { status?: number; code?: number; message?: string };
  const status = anyErr.status ?? anyErr.code;
  if (status === 429 || status === 500 || status === 503 || status === 504) return true;
  const msg = (anyErr.message ?? "").toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("resource_exhausted") ||
    msg.includes("rate limit") ||
    msg.includes("temporarily unavailable")
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
