import { fail, json, withKeys } from "@/lib/http";
import { createUploadUrl, MAX_FILE_BYTES, newFileId } from "@/lib/storage";

/** Step one for files too big to post directly: returns a short-lived upload URL. */
export function POST(request: Request) {
  return withKeys(request, { name: "uploads", perMinute: 20, verify: true }, async (caller) => {
    const fileId = newFileId(caller.id);
    const uploadUrl = await createUploadUrl(fileId);
    if (!uploadUrl) return fail(501, "NO_BLOB_STORE", "Connect a Blob store, or post the PDF to /api/v1/parse.");
    return json({
      fileId, uploadUrl, method: "PUT",
      headers: { "Content-Type": "application/pdf" }, maxBytes: MAX_FILE_BYTES,
    }, 201);
  });
}
