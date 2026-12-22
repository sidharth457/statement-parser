import { createHash } from "node:crypto";
import { type Caller, readCaller } from "./auth";
import { checkKeys } from "./model";

const WINDOW_MS = 60_000;
const hits = new Map<string, number[]>();

/**
 * Counted per server instance, so it slows a runaway client but is not a hard
 * cap.
 */
function overLimit(id: string, limit: number): boolean {
  const now = Date.now();
  const recent = (hits.get(id) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= limit) return true;
  hits.set(id, [...recent, now]);
  return false;
}

export function fail(status: number, error: string, message: string): Response {
  return json({ error, message }, status);
}

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

const CHECK_TTL_MS = 10 * 60_000;
const checked = new Map<string, number>();

async function rejectedKey(caller: Caller) {
  const cacheKey = `${caller.id}:${caller.keys.openai ? createHash("sha256").update(caller.keys.openai).digest("hex") : ""}`;
  if ((checked.get(cacheKey) ?? 0) > Date.now()) return null;
  const rejected = await checkKeys(caller.keys);
  if (!rejected) checked.set(cacheKey, Date.now() + CHECK_TTL_MS);
  return rejected;
}

/** Every public route goes through here: no working AI key, no work. */
export async function withKeys(
  request: Request,
  options: { name: string; perMinute: number; verify: boolean },
  handle: (caller: Caller) => Promise<Response>,
): Promise<Response> {
  try {
    const caller = readCaller(request);
    if (!caller) {
      return fail(401, "AI_KEY_REQUIRED", "Add your Anthropic API key (X-Anthropic-Key). An OpenAI key (X-OpenAI-Key) is optional.");
    }
    if (overLimit(`${options.name}:${caller.id}`, options.perMinute)) {
      return fail(429, "RATE_LIMITED", "Too many requests. Try again in a minute.");
    }
    const rejected = options.verify ? await rejectedKey(caller) : null;
    if (rejected) {
      return fail(401, "AI_KEY_REJECTED", `${rejected === "openai" ? "OpenAI" : "Anthropic"} rejected this API key. Check it and try again.`);
    }
    return await handle(caller);
  } catch (error) {
    // Name only: messages can carry keys, file paths or statement content.
    console.error("request failed", error instanceof Error ? error.name : "unknown");
    return fail(500, "INTERNAL", "Something went wrong. Try again.");
  }
}
