import { getWritable } from "workflow";
import { runLadder, type AttemptOutcome } from "@/lib/ladder";
import type { LiveRow, ProgressEvent } from "@/lib/progress";
import { reconcile } from "@/lib/reconcile";
import { buildResult, type ParseOutcome } from "@/lib/result";
import type { ErrorCode, Modality } from "@/lib/types";

/**
 * Steps return only what the next one needs. The PDF is never stored in the run,
 * and the caller's AI keys are there only in encrypted form.
 */
export async function parseStatement(fileId: string, sealedKeys: string): Promise<ParseOutcome> {
  "use workflow";
  try {
    const inspected = await inspect(fileId, sealedKeys);
    if (!inspected.ok) return inspected;

    const { best, usage, error } = await runLadder(
      inspected.modality,
      inspected.models,
      async (model, modality): Promise<AttemptOutcome> => {
        try {
          return await extract(fileId, sealedKeys, model, modality);
        } catch {
          return { ok: false }; // retries are spent; move up the ladder
        }
      },
    );
    if (!best) return { ok: false, error: error ?? "EXTRACTION_FAILED" };
    return { ok: true, result: buildResult(best, usage, inspected.authenticity, inspected.pages) };
  } finally {
    // The daily sweep catches anything this misses; do not lose the result over it.
    await removeFile(fileId).catch(() => {});
  }
}

/** For the person watching. A failed update must never fail the parse. */
async function report(event: ProgressEvent) {
  try {
    const writer = getWritable<ProgressEvent>().getWriter();
    try {
      await writer.write(event);
    } finally {
      writer.releaseLock();
    }
  } catch {
    console.warn("progress update skipped");
  }
}

async function inspect(fileId: string, sealedKeys: string) {
  "use step";
  const { readStoredFile } = await import("@/lib/storage");
  const { inspectPdf, PdfError } = await import("@/lib/pdf");
  const { openKeys } = await import("@/lib/auth");
  const { modelsFor } = await import("@/lib/models");
  const failed = (error: ErrorCode) => ({ ok: false as const, error });

  const bytes = await readStoredFile(fileId);
  if (!bytes) return failed("FILE_NOT_FOUND");
  try {
    const models = modelsFor(openKeys(sealedKeys, fileId));
    const inspection = await inspectPdf(bytes);
    await report({ type: "opened", pages: inspection.pages, modality: inspection.modality });
    return { ok: true as const, models, ...inspection };
  } catch (error) {
    if (error instanceof PdfError) return failed(error.code);
    throw error;
  }
}

async function extract(
  fileId: string,
  sealedKeys: string,
  model: string,
  modality: Modality,
): Promise<AttemptOutcome> {
  "use step";
  const { readStoredFile } = await import("@/lib/storage");
  const { readText, renderPages } = await import("@/lib/pdf");
  const { accountProblem, askModel, parseReply, UnusableReplyError } = await import("@/lib/model");
  const { openKeys } = await import("@/lib/auth");
  const { rowReader } = await import("@/lib/progress");

  const bytes = await readStoredFile(fileId);
  if (!bytes) return { ok: false };
  await report({ type: "reading", model, modality });
  const content =
    modality === "TEXT" ? { text: await readText(bytes) } : { images: await renderPages(bytes) };

  // Rows are sent about once a second, however fast the model writes them.
  const newRows = rowReader();
  let waiting: LiveRow[] = [];
  let sending = Promise.resolve();
  const flush = () => {
    if (waiting.length === 0) return;
    const rows = waiting;
    waiting = [];
    sending = sending.then(() => report({ type: "rows", rows }));
  };
  const timer = setInterval(flush, 1000);

  const startedAt = Date.now();
  let usage;
  try {
    const { text, ...tokens } = await askModel(model, openKeys(sealedKeys, fileId), content, (reply) => {
      waiting.push(...newRows(reply));
    });
    usage = { model, modality, ...tokens, seconds: (Date.now() - startedAt) / 1000 };
    const statement = parseReply(text);
    flush();
    await sending;
    const failed = statement.accounts
      .map((a) => reconcile(a, statement.periodStart, statement.periodEnd))
      .find((r) => !r.passed);
    await report({
      type: "checked",
      transactions: statement.accounts.reduce((n, a) => n + a.transactions.length, 0),
      reconciled: !failed,
      reason: failed?.reason ?? null,
    });
    return { ok: true, statement, usage };
  } catch (error) {
    await sending;
    const problem = accountProblem(error);
    if (problem || error instanceof UnusableReplyError) await report({ type: "unreadable" });
    if (error instanceof UnusableReplyError) return { ok: false, usage };
    if (problem) return { ok: false, error: problem };
    // Provider errors can quote the request, so only the type is kept.
    throw new Error(`model call failed: ${error instanceof Error ? error.name : "unknown"}`);
  } finally {
    clearInterval(timer);
  }
}
extract.maxRetries = 2;

async function removeFile(fileId: string) {
  "use step";
  const { deleteFile } = await import("@/lib/storage");
  await deleteFile(fileId);
}
