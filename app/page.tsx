"use client";

import { useEffect, useRef, useState } from "react";
import { toCsv } from "@/lib/csv";
import { type AiKeys, FAST_MODEL, STRONG_MODEL } from "@/lib/models";
import type { ParseResult } from "@/lib/result";

/** Vercel functions accept bodies up to 4.5 MB; bigger files go straight to storage. */
const DIRECT_LIMIT = 4 * 1024 * 1024;
const MAX_BYTES = 20 * 1024 * 1024;
const POLL_MS = 2500;
const STORAGE_KEY = "ai-keys";

const ERRORS: Record<string, string> = {
  INVALID_PDF: "This file could not be read as a PDF.",
  PASSWORD_PROTECTED: "This PDF is password protected. Remove the password and try again.",
  TOO_MANY_PAGES: "This PDF has more than 60 pages. Split it and try again.",
  FILE_NOT_FOUND: "The upload did not finish. Try again.",
  AI_KEY_REJECTED: "Your AI provider rejected the API key. Check it under API keys.",
  AI_NO_CREDIT: "Your AI provider account is out of credit. Add credit there and try again.",
  EXTRACTION_FAILED: "The statement could not be read. Try again, or use a clearer copy.",
};

async function call(url: string, keys: AiKeys, init: RequestInit = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...init.headers,
      "X-Anthropic-Key": keys.anthropic,
      ...(keys.openai ? { "X-OpenAI-Key": keys.openai } : {}),
    },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.message ?? "The request failed. Try again.");
  return body;
}

async function parse(file: File, keys: AiKeys): Promise<ParseResult> {
  let init: RequestInit = { method: "POST", headers: { "Content-Type": "application/pdf" }, body: file };
  if (file.size > DIRECT_LIMIT) {
    const upload = await call("/api/v1/uploads", keys, { method: "POST" });
    const sent = await fetch(upload.uploadUrl, { method: "PUT", headers: upload.headers, body: file });
    if (!sent.ok) throw new Error("The upload failed. Try again.");
    init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileId: upload.fileId }),
    };
  }
  let job = await call("/api/v1/parse", keys, init);
  while (job.status === "processing") {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    job = await call(`/api/v1/jobs/${job.jobId}`, keys);
  }
  if (job.status === "failed") throw new Error(ERRORS[job.error] ?? ERRORS.EXTRACTION_FAILED);
  return job.result;
}

export default function Home() {
  const [keys, setKeys] = useState<AiKeys | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ParseResult | null>(null);

  useEffect(() => {
    const saved = sessionStorage.getItem(STORAGE_KEY);
    if (saved) setKeys(JSON.parse(saved));
  }, []);

  function saveKeys(next: AiKeys | null) {
    if (next) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    else sessionStorage.removeItem(STORAGE_KEY);
    setKeys(next);
    setError(null);
    dialog.current?.close();
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!file) return;
    if (!keys) return dialog.current?.showModal();
    setError(null);
    setResult(null);
    if (file.size > MAX_BYTES) return setError("The PDF is over 20 MB.");
    setBusy(true);
    try {
      setResult(await parse(file, keys));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The request failed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <header>
        <h1>Statement Parser</h1>
        <button className="quiet" type="button" onClick={() => dialog.current?.showModal()}>
          {keys ? "API keys added" : "Add API keys"}
        </button>
      </header>
      <p className="muted">
        Upload a bank statement PDF. Every account is checked: opening balance plus transactions must
        equal the closing balance.
      </p>
      <form onSubmit={submit}>
        <label>
          Statement (PDF, up to 20 MB)
          <input type="file" accept="application/pdf" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <button disabled={busy}>{busy ? "Parsing" : "Parse statement"}</button>
      </form>
      <div aria-live="polite">
        {busy && <p className="muted">Reading the statement. Long or scanned files can take several minutes.</p>}
        {error && <p className="bad">{error}</p>}
      </div>
      {result && <Result result={result} />}
      <KeysDialog ref={dialog} keys={keys} onSave={saveKeys} />
    </main>
  );
}

function KeysDialog({ ref, keys, onSave }: {
  ref: React.RefObject<HTMLDialogElement | null>;
  keys: AiKeys | null;
  onSave: (keys: AiKeys | null) => void;
}) {
  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const read = (name: string) => String(data.get(name) ?? "").trim();
    onSave({ anthropic: read("anthropic"), openai: read("openai") || null });
  }
  return (
    <dialog ref={ref} aria-labelledby="keys-title">
      <form key={JSON.stringify(keys)} onSubmit={save}>
        <h2 id="keys-title">Your API keys</h2>
        <p className="muted">
          Parsing runs on your own AI accounts, and they bill you directly. Keys stay in this browser
          tab until you close it. They are sent only to run your statement and are never saved in
          readable form.
        </p>
        <label>
          Anthropic key (required)
          <input name="anthropic" type="password" autoComplete="off" required defaultValue={keys?.anthropic} placeholder="sk-ant-..." />
          <span className="muted">Model: <code>{STRONG_MODEL}</code>. Reads scans and rechecks statements that do not balance.</span>
        </label>
        <label>
          OpenAI key (optional)
          <input name="openai" type="password" autoComplete="off" defaultValue={keys?.openai ?? ""} placeholder="sk-..." />
          <span className="muted">Model: <code>{FAST_MODEL}</code>. Does a first read of text PDFs. Without it, {STRONG_MODEL} does everything.</span>
        </label>
        <div className="actions">
          {keys && <button className="quiet" type="button" onClick={() => onSave(null)}>Remove keys</button>}
          <button className="quiet" type="button" onClick={(e) => e.currentTarget.closest("dialog")?.close()}>Cancel</button>
          <button>Save keys</button>
        </div>
      </form>
    </dialog>
  );
}

const STATUS: Record<string, string> = {
  RECONCILED: "Reconciled",
  NEEDS_REVIEW: "Needs review",
  NO_TRANSACTIONS: "No transactions found",
};

function money(value: number | null) {
  return value === null ? "Unknown" : value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function Result({ result }: { result: ParseResult }) {
  function download() {
    const url = URL.createObjectURL(new Blob([toCsv(result)], { type: "text/csv" }));
    Object.assign(document.createElement("a"), { href: url, download: "transactions.csv" }).click();
    URL.revokeObjectURL(url);
  }
  const notes = [...result.warnings, ...result.authenticity.map((s) => s.detail)];

  return (
    <>
      <div className="head">
        <div>
          <h2>{result.bankName ?? "Unknown bank"}</h2>
          <p className="muted">
            {[result.accountHolderName, result.period.start && `${result.period.start} to ${result.period.end}`]
              .filter(Boolean)
              .join(", ")}
          </p>
        </div>
        <button className="quiet" type="button" onClick={download}>Download CSV</button>
      </div>
      <p className={result.status === "RECONCILED" ? "good" : "bad"}>{STATUS[result.status]}</p>
      {notes.length > 0 && <ul>{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
      {result.accounts.map((account, i) => (
        <section className="account" key={i}>
          <h2>{[account.name, account.number].filter(Boolean).join(" ") || `Account ${i + 1}`}</h2>
          <dl>
            <div><dt>Opening</dt><dd>{money(account.startingBalance)}</dd></div>
            <div><dt>Money in</dt><dd>{money(account.summary.totalDeposits)}</dd></div>
            <div><dt>Money out</dt><dd>{money(account.summary.totalWithdrawals)}</dd></div>
            <div><dt>Closing</dt><dd>{money(account.endingBalance)}</dd></div>
            <div><dt>Transactions</dt><dd>{account.transactions.length}</dd></div>
          </dl>
          <div className="scroll">
            <table>
              <thead>
                <tr><th>Date</th><th>Description</th><th className="num">Amount</th><th className="num">Balance</th></tr>
              </thead>
              <tbody>
                {account.transactions.map((t) => (
                  <tr key={t.id}>
                    <td className="date">{t.date}</td>
                    <td>{t.description}</td>
                    <td className="num">{money(t.amount)}</td>
                    <td className="num">{money(t.balanceAfter)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </>
  );
}
