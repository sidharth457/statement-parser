import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export interface Caller {
  name: string;
  /** SHA-256 of the API key. Server-side only, so it also signs job ids. */
  keyHash: string;
  /** Short public id, used in storage paths. */
  id: string;
}

/** API_KEYS holds "name:sha256" pairs, so the server never stores a usable key. */
export function authenticate(request: Request): Caller | null {
  const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  const presented = createHash("sha256").update(token).digest();

  let caller: Caller | null = null;
  for (const entry of (process.env.API_KEYS ?? "").split(",")) {
    const [name, hash] = entry.trim().split(":");
    if (!name || !/^[0-9a-f]{64}$/.test(hash ?? "")) continue;
    if (timingSafeEqual(presented, Buffer.from(hash, "hex"))) {
      const id = createHash("sha256").update(`id:${hash}`).digest("hex").slice(0, 16);
      caller = { name, keyHash: hash, id };
    }
  }
  return caller;
}

const sign = (caller: Caller, runId: string) =>
  createHmac("sha256", caller.keyHash).update(runId).digest("base64url");

/** Job ids are signed with the caller's key, so one customer cannot read another's job. */
export function toJobId(caller: Caller, runId: string): string {
  return `${runId}.${sign(caller, runId)}`;
}

export function fromJobId(caller: Caller, jobId: string): string | null {
  const split = jobId.lastIndexOf(".");
  if (split < 1) return null;
  const runId = jobId.slice(0, split);
  const given = Buffer.from(jobId.slice(split + 1));
  const expected = Buffer.from(sign(caller, runId));
  return given.length === expected.length && timingSafeEqual(given, expected) ? runId : null;
}
