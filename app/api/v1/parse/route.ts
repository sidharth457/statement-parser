import { start } from "workflow/api";
import { sealKeys, toJobId } from "@/lib/auth";
import { fail, json, withKeys } from "@/lib/http";
import { MAX_FILE_BYTES, newFileId, ownsFile, saveFile } from "@/lib/storage";
import { parseStatement } from "@/workflows/parse-statement";

/** Takes a PDF body, or {"fileId"} from /uploads. Returns a job to poll. */
export function POST(request: Request) {
  return withKeys(request, { name: "parse", perMinute: 10, verify: true }, async (caller) => {
    const type = request.headers.get("content-type")?.split(";")[0].trim();
    let fileId: string;

    if (type === "application/pdf") {
      if (Number(request.headers.get("content-length")) > MAX_FILE_BYTES) {
        return fail(413, "FILE_TOO_LARGE", "The PDF is over 20 MB.");
      }
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (bytes.length > MAX_FILE_BYTES) return fail(413, "FILE_TOO_LARGE", "The PDF is over 20 MB.");
      if (!Buffer.from(bytes.subarray(0, 1024)).includes("%PDF-")) {
        return fail(400, "INVALID_PDF", "The body is not a PDF.");
      }
      fileId = newFileId(caller.id);
      await saveFile(fileId, bytes);
    } else if (type === "application/json") {
      const body = (await request.json().catch(() => null)) as { fileId?: unknown } | null;
      if (typeof body?.fileId !== "string" || !ownsFile(caller.id, body.fileId)) {
        return fail(400, "INVALID_FILE_ID", "Use the fileId returned by /api/v1/uploads.");
      }
      fileId = body.fileId;
    } else {
      return fail(415, "UNSUPPORTED_TYPE", "Send application/pdf, or application/json with a fileId.");
    }

    const run = await start(parseStatement, [fileId, sealKeys(caller.keys, fileId)]);
    return json({ jobId: toJobId(caller, run.runId), status: "processing" }, 202);
  });
}
