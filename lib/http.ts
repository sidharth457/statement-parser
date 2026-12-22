import { authenticate, type Caller } from "./auth";

const WINDOW_MS = 60_000;
const hits = new Map<string, number[]>();

/**
 * Counted per server instance, so it slows a runaway client but is not a hard
 * cap. Set a spend limit with the model providers as well.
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

/** Every public route goes through here: no valid key, no work. */
export async function withKey(
  request: Request,
  bucket: { name: string; perMinute: number },
  handle: (caller: Caller) => Promise<Response>,
): Promise<Response> {
  const caller = authenticate(request);
  if (!caller) return fail(401, "UNAUTHORIZED", "Send a valid API key: Authorization: Bearer <key>");
  if (overLimit(`${bucket.name}:${caller.id}`, bucket.perMinute)) {
    return fail(429, "RATE_LIMITED", "Too many requests. Try again in a minute.");
  }
  try {
    return await handle(caller);
  } catch (error) {
    // Name only: messages can carry file paths or statement content.
    console.error("request failed", error instanceof Error ? error.name : "unknown");
    return fail(500, "INTERNAL", "Something went wrong.");
  }
}
