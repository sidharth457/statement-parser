import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { del, get, issueSignedToken, list, presignUrl, put } from "@vercel/blob";

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
const PDF = "application/pdf";
const UPLOAD_TTL_MS = 10 * 60_000;

/** Without a Blob store, files go to a git-ignored folder. Never on Vercel. */
const isLocal = () =>
  !process.env.VERCEL && !process.env.BLOB_STORE_ID && !process.env.BLOB_READ_WRITE_TOKEN;
const localPath = (fileId: string) => path.join(process.cwd(), ".data", fileId);

export const newFileId = (callerId: string) => `uploads/${callerId}/${randomUUID()}.pdf`;

export function ownsFile(callerId: string, fileId: string): boolean {
  return new RegExp(`^uploads/${callerId}/[0-9a-f-]{36}\\.pdf$`).test(fileId);
}

export async function createUploadUrl(fileId: string): Promise<string | null> {
  if (isLocal()) return null;
  const limits = { allowedContentTypes: [PDF], maximumSizeInBytes: MAX_FILE_BYTES };
  const validUntil = Date.now() + UPLOAD_TTL_MS;
  const token = await issueSignedToken({
    pathname: fileId, operations: ["put"], validUntil, ...limits,
  });
  const { presignedUrl } = await presignUrl(token, {
    operation: "put", pathname: fileId, access: "private",
    addRandomSuffix: false, allowOverwrite: false, ...limits,
  });
  return presignedUrl;
}

export async function saveFile(fileId: string, bytes: Uint8Array): Promise<void> {
  if (isLocal()) {
    await mkdir(path.dirname(localPath(fileId)), { recursive: true });
    await writeFile(localPath(fileId), bytes);
    return;
  }
  await put(fileId, Buffer.from(bytes), { access: "private", contentType: PDF, addRandomSuffix: false });
}

export async function readStoredFile(fileId: string): Promise<Uint8Array | null> {
  if (isLocal()) {
    return readFile(localPath(fileId)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
  }
  const found = await get(fileId, { access: "private" });
  if (found?.statusCode !== 200) return null;
  return new Uint8Array(await new Response(found.stream).arrayBuffer());
}

export async function deleteFile(fileId: string): Promise<void> {
  if (isLocal()) await rm(localPath(fileId), { force: true });
  else await del(fileId);
}

/** Removes uploads that were never parsed. */
export async function deleteOlderThan(ageMs: number): Promise<number> {
  if (isLocal()) return 0;
  let cursor: string | undefined;
  let removed = 0;
  do {
    const page = await list({ prefix: "uploads/", cursor });
    const stale = page.blobs.filter((b) => Date.now() - b.uploadedAt.getTime() > ageMs);
    if (stale.length > 0) await del(stale.map((b) => b.pathname));
    removed += stale.length;
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return removed;
}
