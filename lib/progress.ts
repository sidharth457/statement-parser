import { FAST_MODEL } from "./models";
import type { Modality } from "./types";

export interface LiveRow {
  date: string | null;
  description: string;
  amount: number | null;
}

/** What the background job reports while it runs, in order. */
export type ProgressEvent =
  | { type: "opened"; pages: number; modality: Modality }
  | { type: "reading"; model: string; modality: Modality }
  | { type: "rows"; rows: LiveRow[] }
  | { type: "checked"; transactions: number; reconciled: boolean; reason: string | null }
  | { type: "unreadable" };

const STRING = String.raw`"(?:[^"\\]|\\.)*"`;
const ROW = new RegExp(
  String.raw`\{\s*"date"\s*:\s*(?:${STRING}|null)\s*,\s*"description"\s*:\s*(?:${STRING}|null)\s*,\s*"amount"\s*:\s*(?:-?\d+(?:\.\d+)?|null)\s*\}`,
  "g",
);

/** Picks finished rows out of a JSON reply that is still being written. */
export function rowReader() {
  let from = 0;
  return (replySoFar: string): LiveRow[] => {
    const rows: LiveRow[] = [];
    ROW.lastIndex = from;
    for (let match = ROW.exec(replySoFar); match; match = ROW.exec(replySoFar)) {
      from = ROW.lastIndex;
      try {
        const row = JSON.parse(match[0]) as LiveRow;
        rows.push({ ...row, description: row.description ?? "" });
      } catch {
        // Live rows are only a preview; the full reply is parsed separately.
      }
    }
    return rows;
  };
}

export interface Step {
  state: "active" | "done" | "retry";
  title: string;
  detail?: string;
}

export interface Progress {
  steps: Step[];
  /** Rows from the current read only; a second read starts again. */
  rows: LiveRow[];
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function summarize(events: ProgressEvent[], uploaded: boolean): Progress {
  const steps: Step[] = [
    uploaded
      ? { state: "done", title: "Uploaded" }
      : { state: "active", title: "Checking your key and uploading" },
  ];
  if (!uploaded) return { steps, rows: [] };

  let rows: LiveRow[] = [];
  let reads = 0;
  const current = () => steps[steps.length - 1];

  if (events.length === 0) steps.push({ state: "active", title: "Opening the PDF" });
  for (const event of events) {
    switch (event.type) {
      case "opened":
        steps.push({
          state: "done",
          title: `Opened ${plural(event.pages, "page")}`,
          detail: event.modality === "TEXT" ? "Digital statement" : "Scan, reading it as images",
        });
        break;
      case "reading": {
        // The same read can start twice if the provider had a hiccup.
        if (current().state === "active") steps.pop();
        else reads++;
        rows = [];
        const what = event.modality === "TEXT" ? "Reading the text" : "Reading the page images";
        steps.push({
          state: "active",
          title: reads > 1 ? `${what} again` : what,
          detail: event.model === FAST_MODEL || reads === 1 ? event.model : `${event.model}, a closer look`,
        });
        break;
      }
      case "rows":
        rows = [...rows, ...event.rows];
        break;
      case "checked":
        steps[steps.length - 1] = event.reconciled
          ? { state: "done", title: `Read ${plural(event.transactions, "transaction")}`, detail: "Balances add up" }
          : { state: "retry", title: `Read ${plural(event.transactions, "transaction")}`, detail: `Did not balance: ${event.reason}` };
        break;
      case "unreadable":
        steps[steps.length - 1] = { state: "retry", title: "That read did not work", detail: current().detail };
        break;
    }
  }
  if (events.length > 0 && current().state !== "active") {
    steps.push({ state: "active", title: current().state === "retry" ? "Deciding what to try next" : events.length === 1 ? "Starting to read" : "Finishing up" });
  }
  return { steps, rows };
}
