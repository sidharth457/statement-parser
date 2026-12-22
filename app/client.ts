import type { AiKeys } from "@/lib/models";
import type { ProgressEvent } from "@/lib/progress";
import type { ParseResult } from "@/lib/result";

/** Vercel functions accept bodies up to 4.5 MB; bigger files go straight to storage. */
const DIRECT_LIMIT = 4 * 1024 * 1024;
export const MAX_BYTES = 20 * 1024 * 1024;
const POLL_MS = 1200;
/** Long parses survive a brief loss of connection. */
const MAX_MISSED_POLLS = 8;

const ERRORS: Record<string, string> = {
  INVALID_PDF: "This file could not be read as a PDF.",
  PASSWORD_PROTECTED: "This PDF is password protected. Remove the password and try again.",
  TOO_MANY_PAGES: "This PDF has more than 60 pages. Split it and try again.",
  FILE_NOT_FOUND: "The upload did not finish. Try again.",
  AI_KEY_REJECTED: "Your AI provider rejected the API key. Check it under API keys.",
  AI_NO_CREDIT: "Your AI provider account is out of credit. Add credit there and try again.",
  EXTRACTION_FAILED: "The statement could not be read. Try again, or use a clearer copy.",
};

class Refused extends Error {}

async function call(url: string, keys: AiKeys, init: RequestInit = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...init.headers,
      "X-Anthropic-Key": keys.anthropic,
      ...(keys.openai ? { "X-OpenAI-Key": keys.openai } : {}),
    },
  });
  const body = await response.json().catch(() => null);
  if (response.ok) return body;
  const message = body?.message ?? "The request failed. Try again.";
  throw response.status >= 500 || response.status === 429 ? new Error(message) : new Refused(message);
}

export async function parse(
  file: File,
  keys: AiKeys,
  onProgress: (events: ProgressEvent[], uploaded: boolean) => void,
): Promise<ParseResult> {
  let init: RequestInit = { method: "POST", headers: { "Content-Type": "application/pdf" }, body: file };
  if (file.size > DIRECT_LIMIT) {
    const upload = await call("/api/v1/uploads", keys, { method: "POST" });
    const sent = await fetch(upload.uploadUrl, { method: "PUT", headers: upload.headers, body: file });
    if (!sent.ok) throw new Error("The upload failed. Try again.");
    init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileId: upload.fileId }),
    };
  }

  let job = await call("/api/v1/parse", keys, init);
  const jobUrl = `/api/v1/jobs/${job.jobId}`;
  let events: ProgressEvent[] = [];
  let missed = 0;
  onProgress(events, true);
  while (job.status === "processing") {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    try {
      job = await call(`${jobUrl}?after=${events.length}`, keys);
      missed = 0;
    } catch (error) {
      if (error instanceof Refused || ++missed > MAX_MISSED_POLLS) throw error;
      continue;
    }
    if (job.events?.length) onProgress((events = [...events, ...job.events]), true);
  }
  if (job.status === "failed") throw new Error(ERRORS[job.error] ?? ERRORS.EXTRACTION_FAILED);
  return job.result;
}
