// Runs the built app for real, with local stand-ins for the model providers.
// Usage: npm run build && npm run test:e2e
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import type { ProgressEvent } from "@/lib/progress";
import { addScanPage, REPLY, textPdf } from "./fixtures";

const KEYS = { a: "test-anthropic-key-aaaaaaaa", b: "test-anthropic-key-bbbbbbbb", c: "test-anthropic-key-cccccccc", bad: "test-anthropic-key-rejected" };
const OPENAI = "test-openai-key-aaaaaaaaaaa";
const calls: { provider: string; body: string }[] = [];
let mode: "good" | "wrong-first" | "down" | "no-credit" = "good";
let slow = 0;
let app: ChildProcess;
let models: Server;
let base: string;
let log = "";

beforeAll(async () => {
  models = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const sent = String(req.headers.authorization).replace("Bearer ", "");
    if (sent.includes("rejected")) return void res.writeHead(401, { "content-type": "application/json" }).end("{}");
    if (req.url!.includes("/models")) return void res.writeHead(200, { "content-type": "application/json" }).end('{"data":[],"has_more":false}');
    const claude = req.url!.includes("/messages");
    if (!(claude ? [KEYS.a, KEYS.c] : [OPENAI]).includes(sent)) return void res.writeHead(400).end("wrong key");
    calls.push({ provider: claude ? "claude" : "openai", body });
    if (mode === "down") return void res.writeHead(500, { "content-type": "application/json" }).end("{}");
    if (mode === "no-credit") {
      const error = { type: "invalid_request_error", message: "Your credit balance is too low" };
      return void res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error }));
    }
    const reply = structuredClone(REPLY);
    if (mode === "wrong-first" && !claude) reply.accounts[0].transactions.pop();
    const text = JSON.stringify(reply);
    res.writeHead(200, { "content-type": "text/event-stream" });
    // Slow enough for the page to see rows arrive.
    const pieces = text.match(/[^]{1,60}/g)!;
    const pause = () => new Promise((r) => setTimeout(r, slow));
    if (!claude) {
      const send = (chunk: object) => res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      for (const content of pieces) {
        send({ choices: [{ index: 0, delta: { content }, finish_reason: null }] });
        await pause();
      }
      send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 20 } });
      return void res.end("data: [DONE]\n\n");
    }
    for (const event of [
      { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "x", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      ...pieces.map((text) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })),
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } },
      { type: "message_stop" },
    ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  }).listen(0, "127.0.0.1");
  await new Promise((r) => models.once("listening", r));
  const provider = `http://127.0.0.1:${(models.address() as AddressInfo).port}`;

  const port = 4300 + Math.floor(Math.random() * 500);
  base = `http://localhost:${port}`;
  app = spawn("node_modules/.bin/next", ["start", "-p", String(port)], {
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", PORT: String(port),
      WORKFLOW_TARGET_WORLD: "local", WORKFLOW_LOCAL_DATA_DIR: ".data/e2e-workflow",
      APP_SECRET: "test-secret-test-secret-test-secret", CRON_SECRET: "cron-test",
      OPENAI_BASE_URL: `${provider}/v1`, ANTHROPIC_BASE_URL: provider,
    },
  });
  for (const out of [app.stdout, app.stderr]) out!.on("data", (d) => (log += d));
  for (let i = 0; i < 100; i++) {
    if (await fetch(base).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`app did not start:\n${log}`);
}, 30_000);

afterAll(() => {
  app?.kill();
  models?.close();
  rmSync(".data/e2e-workflow", { recursive: true, force: true });
});

const api = (path: string, init: RequestInit & { key?: string; openai?: string } = {}) =>
  fetch(base + path, {
    ...init,
    headers: { ...init.headers, ...(init.key && { "x-anthropic-key": init.key }), ...(init.openai && { "x-openai-key": init.openai }) },
  });
const submit = (bytes: Uint8Array, key = KEYS.a, openai: string | undefined = OPENAI) =>
  api("/api/v1/parse", { method: "POST", key, openai, headers: { "content-type": "application/pdf" }, body: Buffer.from(bytes) });
async function finish(bytes: Uint8Array, submitted = submit(bytes), key = KEYS.a) {
  calls.length = 0;
  const response = await submitted;
  expect(response.status).toBe(202);
  const { jobId } = await response.json();
  for (let i = 0; i < 200; i++) {
    const job = await (await api(`/api/v1/jobs/${jobId}`, { key })).json();
    if (job.status !== "processing") return job;
    await new Promise((r) => setTimeout(r, 600));
  }
  throw new Error(`job did not finish:\n${log}`);
}
const storedFiles = () =>
  existsSync(".data/uploads") ? readdirSync(".data/uploads", { recursive: true }).filter((f) => String(f).endsWith(".pdf")) : [];

it("does nothing without a working AI key", async () => {
  const pdf = await (await textPdf()).save();
  const noKey = await fetch(`${base}/api/v1/parse`, { method: "POST", body: Buffer.from(pdf) });
  expect(noKey.status).toBe(401);
  expect((await submit(pdf, KEYS.bad)).status).toBe(401);
  expect((await submit(pdf, KEYS.a, "test-openai-key-rejected")).status).toBe(401);
  expect(storedFiles()).toEqual([]);
  expect((await api("/api/v1/uploads", { method: "POST" })).status).toBe(401);
  expect((await api("/api/v1/jobs/anything")).status).toBe(401);
  expect((await api("/api/cron/cleanup")).status).toBe(401);
  expect((await api("/api/cron/cleanup", { headers: { authorization: "Bearer cron-test" } })).status).toBe(200);
  expect(calls).toHaveLength(0);
});

it("rejects bad input", async () => {
  expect((await submit(Buffer.from("hello"))).status).toBe(400);
  const other = await api("/api/v1/parse", {
    method: "POST", key: KEYS.a, headers: { "content-type": "application/json" },
    body: JSON.stringify({ fileId: "uploads/someone-else/x.pdf" }),
  });
  expect(other.status).toBe(400);
});

it("parses a statement, hides it from other keys, and deletes the file", async () => {
  mode = "good";
  const job = await finish(await (await textPdf()).save());
  expect(job).toMatchObject({ status: "completed", result: { status: "RECONCILED", meta: { modality: "TEXT" } } });
  expect(job.result.accounts[0].transactions).toHaveLength(3);
  expect(calls.map((c) => c.provider)).toEqual(["openai"]);
  expect((await api(`/api/v1/jobs/${job.jobId}`, { key: KEYS.b })).status).toBe(404);
  expect(storedFiles()).toEqual([]);
});

it("reports live progress, including rows as they are read", async () => {
  mode = "good";
  slow = 500;
  const { jobId } = await (await submit(await (await textPdf()).save())).json();
  const events: ProgressEvent[] = [];
  for (let i = 0; i < 60; i++) {
    const job = await (await api(`/api/v1/jobs/${jobId}?after=${events.length}`, { key: KEYS.a })).json();
    if (job.status !== "processing") break;
    events.push(...job.events);
    await new Promise((r) => setTimeout(r, 300));
  }
  slow = 0;
  expect(events.slice(0, 2).map((e) => e.type)).toEqual(["opened", "reading"]);
  expect(events.flatMap((e) => (e.type === "rows" ? e.rows : []))[0]).toEqual(REPLY.accounts[0].transactions[0]);
  const plain = await (await api(`/api/v1/jobs/${jobId}`, { key: KEYS.a })).json();
  expect(plain).toMatchObject({ status: "completed", result: { status: "RECONCILED" } });
});

it("moves to the stronger model when balances do not add up", async () => {
  mode = "wrong-first";
  const job = await finish(await (await textPdf()).save());
  expect(job.result).toMatchObject({ status: "RECONCILED", meta: { model: "claude-sonnet-5" } });
  expect(calls.map((c) => c.provider)).toEqual(["openai", "claude"]);
});

it("runs on an Anthropic key alone", async () => {
  mode = "good";
  const pdf = await (await textPdf()).save();
  const job = await finish(pdf, api("/api/v1/parse", {
    method: "POST", key: KEYS.a, headers: { "content-type": "application/pdf" }, body: Buffer.from(pdf),
  }));
  expect(job.result.status).toBe("RECONCILED");
  expect(calls.map((c) => c.provider)).toEqual(["claude"]);
});

it("tells the user when their AI account is out of credit", async () => {
  mode = "no-credit";
  expect(await finish(await (await textPdf()).save())).toMatchObject({ status: "failed", error: "AI_NO_CREDIT" });
});

it("sends scans as page images", async () => {
  mode = "good";
  const job = await finish(await (await addScanPage(await PDFDocument.create())).save());
  expect(job.result.meta.modality).toBe("IMAGES");
  expect(calls.map((c) => c.provider)).toEqual(["claude"]);
  expect(JSON.parse(calls[0].body).messages[0].content[0].type).toBe("image");
});

it("reports a broken PDF without calling a model", async () => {
  const job = await finish(Buffer.from("%PDF-1.7 broken"));
  expect(job).toMatchObject({ status: "failed", error: "INVALID_PDF" });
  expect(calls).toHaveLength(0);
});

it("fails cleanly and still deletes the file when providers are down", async () => {
  mode = "down";
  const pdf = await (await textPdf()).save();
  const job = await finish(pdf, submit(pdf, KEYS.c), KEYS.c); // KEYS.a is near its rate limit
  expect(job).toMatchObject({ status: "failed", error: "EXTRACTION_FAILED" });
  expect(storedFiles()).toEqual([]);
  expect(log).not.toContain("Sample Bakery");
});

it("never stores or logs a readable AI key", () => {
  const files = readdirSync(".data/e2e-workflow", { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const content = readFileSync(`${file.parentPath}/${file.name}`, "latin1");
    for (const key of [KEYS.a, KEYS.c, OPENAI]) expect(content.includes(key)).toBe(false);
  }
  for (const key of [KEYS.a, KEYS.bad, OPENAI]) expect(log).not.toContain(key);
});
