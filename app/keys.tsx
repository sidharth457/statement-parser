import { type AiKeys, FAST_MODEL, STRONG_MODEL } from "@/lib/models";

export function KeysDialog({ ref, keys, onSave }: {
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
