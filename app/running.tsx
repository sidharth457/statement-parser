import { useEffect, useState } from "react";
import type { Progress, Step } from "@/lib/progress";
import { count, duration, money } from "./format";

const VISIBLE_ROWS = 9;

export function Running({ fileName, startedAt, progress }: {
  fileName: string;
  startedAt: number;
  progress: Progress;
}) {
  const { steps, rows } = progress;
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const current = steps[steps.length - 1];
  // Newest first, so rows arrive at the top where the eye already is.
  const first = Math.max(0, rows.length - VISIBLE_ROWS);
  const visible = rows.slice(first).map((row, i) => ({ row, n: first + i + 1 })).reverse();

  return (
    <section className="running" aria-label="Progress">
      <div className="track">
        <div className="track-head">
          <h2 title={fileName}>{fileName}</h2>
          <time className="muted">{duration(Math.max(0, Math.round((now - startedAt) / 1000)))}</time>
        </div>
        <ol className="steps">
          {steps.map((step, i) => (
            <li key={i} className={step.state}>
              <Mark state={step.state} />
              <div>
                <strong>{step.title}</strong>
                {step.detail && <span className="muted">{step.detail}</span>}
              </div>
            </li>
          ))}
        </ol>
        <p className="sr" aria-live="polite">{current.title}. {current.detail}</p>
        <p className="muted small">Long or scanned statements can take several minutes. Keep this tab open.</p>
      </div>

      <div className="paper" aria-hidden="true">
        <div className="paper-head">
          <span>{rows.length > 0 ? "Transactions found so far" : "Waiting for the first transaction"}</span>
          <b key={rows.length}>{rows.length > 0 && rows.length.toLocaleString("en-US")}</b>
        </div>
        <div className="feed">
          {visible.map(({ row, n }) => (
            <div className="line" key={n}>
              <span>{row.date ?? "No date"}</span>
              <span className="what">{row.description}</span>
              <span className={(row.amount ?? 0) > 0 ? "num good" : "num"}>{money(row.amount)}</span>
            </div>
          ))}
          {Array.from({ length: VISIBLE_ROWS - visible.length }, (_, i) => (
            <div className="line blank" key={`blank-${i}`}><i /><i /><i /></div>
          ))}
          {current.state === "active" && <div className="scan" />}
        </div>
        <p className="muted small">{rows.length > 0 ? "A preview. Amounts are checked once the read finishes." : "\u00a0"}</p>
      </div>
    </section>
  );
}

function Mark({ state }: { state: Step["state"] }) {
  return (
    <svg className="mark" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      {state === "active" && <path className="spin" d="M12 2a10 10 0 0 1 10 10" />}
      {state === "done" && <path className="draw" d="M7.5 12.5l3 3 6-6.5" />}
      {state === "retry" && <path className="draw" d="M12 7v6M12 16.5v.1" />}
    </svg>
  );
}

export const runningTitle = ({ steps, rows }: Progress) =>
  rows.length > 0 ? `${count(rows.length, "row")} read` : steps[steps.length - 1].title;
