import { getRun } from "workflow/api";
import { fromJobId } from "@/lib/auth";
import { fail, json, withKeys } from "@/lib/http";
import type { ParseOutcome } from "@/lib/result";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withKeys(request, { name: "jobs", perMinute: 120, verify: false }, async (caller) => {
    const runId = fromJobId(caller, id);
    const run = runId ? getRun<ParseOutcome>(runId) : null;
    if (!run || !(await run.exists)) return fail(404, "JOB_NOT_FOUND", "No such job.");

    const status = await run.status;
    if (status === "pending" || status === "running") return json({ jobId: id, status: "processing" });
    if (status !== "completed") return json({ jobId: id, status: "failed", error: "EXTRACTION_FAILED" });

    const outcome = await run.returnValue.catch(() => null);
    if (!outcome) return fail(410, "RESULT_EXPIRED", "This result is no longer available.");
    return outcome.ok
      ? json({ jobId: id, status: "completed", result: outcome.result })
      : json({ jobId: id, status: "failed", error: outcome.error });
  });
}
