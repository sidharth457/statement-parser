import {
  createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual,
} from "node:crypto";
import type { AiKeys } from "./models";

/**
 * Callers bring their own AI keys. The keys are never stored readable: the only
 * copy that leaves the request is encrypted, for the background job to use.
 */
export interface Caller {
  keys: AiKeys;
  /** One-way id made from the Anthropic key. Owns the caller's files and jobs. */
  id: string;
}

function derive(purpose: string, value = ""): Buffer {
  const secret = process.env.APP_SECRET;
  if (!secret || secret.length < 32) throw new Error("APP_SECRET must be at least 32 characters");
  return createHmac("sha256", secret).update(`${purpose}:${value}`).digest();
}

const clean = (value: string | null) => (value && /^[\w-]{20,300}$/.test(value) ? value : null);

export function readCaller(request: Request): Caller | null {
  const anthropic = clean(request.headers.get("x-anthropic-key"));
  if (!anthropic) return null;
  const openai = clean(request.headers.get("x-openai-key"));
  if (request.headers.get("x-openai-key") && !openai) return null;
  return { keys: { anthropic, openai }, id: derive("caller", anthropic).toString("hex").slice(0, 32) };
}

/** Bound to one file, so a sealed copy is useless with any other job. */
export function sealKeys(keys: AiKeys, fileId: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derive("seal"), iv).setAAD(Buffer.from(fileId));
  const body = Buffer.concat([cipher.update(JSON.stringify(keys), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function openKeys(sealed: string, fileId: string): AiKeys {
  const raw = Buffer.from(sealed, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", derive("seal"), raw.subarray(0, 12), { authTagLength: 16 })
    .setAAD(Buffer.from(fileId))
    .setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8"));
}

const sign = (caller: Caller, runId: string) => derive("job", `${caller.id}:${runId}`).toString("base64url");

/** Job ids are signed for one caller, so nobody else can read the result. */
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
