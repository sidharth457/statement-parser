"use client";

import { useEffect, useRef, useState } from "react";
import type { AiKeys } from "@/lib/models";
import { type ProgressEvent, summarize } from "@/lib/progress";
import type { ParseResult } from "@/lib/result";
import { MAX_BYTES, parse } from "./client";
import { fileSize } from "./format";
import { KeysDialog } from "./keys";
import { Result } from "./result";
import { Running, runningTitle } from "./running";

const STORAGE_KEY = "ai-keys";
const TITLE = "Statement Parser";

type View =
  | { name: "ready" }
  | { name: "running"; file: File; startedAt: number; events: ProgressEvent[]; uploaded: boolean }
  | { name: "done"; result: ParseResult; seconds: number };

export default function Home() {
  const [keys, setKeys] = useState<AiKeys | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [view, setView] = useState<View>({ name: "ready" });
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const saved = sessionStorage.getItem(STORAGE_KEY);
    if (saved) setKeys(JSON.parse(saved));
  }, []);

  const progress = view.name === "running" ? summarize(view.events, view.uploaded) : null;
  const title = progress
    ? `${runningTitle(progress)} | ${TITLE}`
    : view.name === "done" ? `Done | ${TITLE}` : TITLE;
  useEffect(() => {
    document.title = title;
  }, [title]);

  const running = view.name === "running";
  useEffect(() => {
    if (!running) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  function saveKeys(next: AiKeys | null) {
    if (next) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    else sessionStorage.removeItem(STORAGE_KEY);
    setKeys(next);
    setError(null);
    dialog.current?.close();
  }

  function choose(next: File | undefined) {
    if (!next) return;
    const problem =
      next.type !== "application/pdf" && !/\.pdf$/i.test(next.name) ? "Choose a PDF file."
      : next.size > MAX_BYTES ? "This PDF is over 20 MB." : null;
    setError(problem);
    setFile(problem ? null : next);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!file) return;
    if (!keys) return dialog.current?.showModal();
    const startedAt = Date.now();
    setError(null);
    setView({ name: "running", file, startedAt, events: [], uploaded: false });
    try {
      const result = await parse(file, keys, (events, uploaded) =>
        setView({ name: "running", file, startedAt, events, uploaded }),
      );
      setView({ name: "done", result, seconds: Math.max(1, Math.round((Date.now() - startedAt) / 1000)) });
    } catch (e) {
      setError(e instanceof TypeError ? "The connection was lost. Try again." : (e as Error).message);
      setView({ name: "ready" });
    }
  }

  return (
    <main>
      <header>
        <h1>{TITLE}</h1>
        <button className="quiet" type="button" disabled={running} onClick={() => dialog.current?.showModal()}>
          {keys ? "API keys added" : "Add API keys"}
        </button>
      </header>

      {view.name === "ready" && (
        <form className="upload" onSubmit={submit}>
          <p className="muted intro">
            Every account is checked: opening balance plus transactions must equal the closing balance.
          </p>
          <label
            className={dragging ? "drop over" : "drop"}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); choose(e.dataTransfer.files[0]); }}
          >
            <input
              className="sr" type="file" accept="application/pdf"
              onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ""; }}
            />
            <svg viewBox="0 0 48 60" aria-hidden="true">
              <path d="M4 2h28l12 12v44H4z" /><path d="M32 2v12h12M12 26h24M12 34h24M12 42h14" />
            </svg>
            <strong>{file ? file.name : "Drop a bank statement here"}</strong>
            <span className="muted">
              {file ? `${fileSize(file.size)}. Click to choose another.` : "or click to choose a PDF, up to 20 MB and 60 pages"}
            </span>
          </label>
          {error && <p className="bad" role="alert">{error}</p>}
          <button disabled={!file}>Parse statement</button>
        </form>
      )}
      {view.name === "running" && (
        <Running fileName={view.file.name} startedAt={view.startedAt} progress={progress!} />
      )}
      {view.name === "done" && (
        <Result
          result={view.result} seconds={view.seconds}
          onReset={() => { setFile(null); setView({ name: "ready" }); }}
        />
      )}
      <KeysDialog ref={dialog} keys={keys} onSave={saveKeys} />
    </main>
  );
}
