import { getRun, type Run } from "workflow/api";
import { fromJobId } from "@/lib/auth";
import { fail, json, withKeys } from "@/lib/http";
import type { ProgressEvent } from "@/lib/progress";
import type { ParseOutcome } from "@/lib/result";

/** Progress events from position `after` on, without waiting for new ones. */
async function eventsAfter(run: Run<ParseOutcome>, after: number): Promise<ProgressEvent[]> {
  const stream = run.getReadable<ProgressEvent>({ startIndex: after });
  const last = await stream.getTailIndex();
  const reader = stream.getReader();
  const events: ProgressEvent[] = [];
  try {
    while (after + events.length <= last) {
      const { done, value } = await reader.read();
      if (done) break;
      events.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return events;
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withKeys(request, { name: "jobs", perMinute: 120, verify: false }, async (caller) => {
    const runId = fromJobId(caller, id);
    const run = runId ? getRun<ParseOutcome>(runId) : null;
    if (!run || !(await run.exists)) return fail(404, "JOB_NOT_FOUND", "No such job.");

    const status = await run.status;
    if (status === "pending" || status === "running") {
      const after = new URL(request.url).searchParams.get("after");
      const events =
        after && /^\d{1,6}$/.test(after) ? await eventsAfter(run, Number(after)).catch(() => []) : undefined;
      return json({ jobId: id, status: "processing", events });
    }
    if (status !== "completed") return json({ jobId: id, status: "failed", error: "EXTRACTION_FAILED" });

    const outcome = await run.returnValue.catch(() => null);
    if (!outcome) return fail(410, "RESULT_EXPIRED", "This result is no longer available.");
    return outcome.ok
      ? json({ jobId: id, status: "completed", result: outcome.result })
      : json({ jobId: id, status: "failed", error: outcome.error });
  });
}
