import { beforeAll, describe, expect, it, vi } from "vitest";
import { fromJobId, openKeys, readCaller, sealKeys, toJobId } from "@/lib/auth";
import { withBalances } from "@/lib/balances";
import { toCsv } from "@/lib/csv";
import { runLadder, type AttemptOutcome } from "@/lib/ladder";
import { parseReply, UnusableReplyError } from "@/lib/model";
import { modelsFor } from "@/lib/models";
import { toCents } from "@/lib/money";
import { type ProgressEvent, rowReader, summarize } from "@/lib/progress";
import { reconcile } from "@/lib/reconcile";
import { buildResult } from "@/lib/result";
import { ownsFile, newFileId } from "@/lib/storage";
import { REPLY } from "./fixtures";

const reply = (change: (r: typeof REPLY) => void = () => {}) => {
  const copy = structuredClone(REPLY);
  change(copy);
  return parseReply(JSON.stringify(copy));
};
const check = (s: ReturnType<typeof reply>) => reconcile(s.accounts[0], s.periodStart, s.periodEnd);
const usage = { model: "m", modality: "TEXT" as const, inputTokens: 1, outputTokens: 1, seconds: 1 };

describe("money", () => {
  it("is exact and reads printed amounts", () => {
    expect([0.1, 0.2].map(toCents)).toEqual([10, 20]);
    expect(toCents(1.005)).toBe(101);
    expect(toCents("-1,234.56")).toBe(-123456);
    for (const bad of ["abc", "", null, NaN, "1.2.3"]) expect(toCents(bad)).toBeNull();
  });
});

describe("reconcile", () => {
  it("passes when the balances add up", () => expect(check(reply()).passed).toBe(true));
  it("allows one cent and no more", () => {
    expect(check(reply((r) => (r.accounts[0].ending_balance = 1249.76))).passed).toBe(true);
    expect(check(reply((r) => (r.accounts[0].ending_balance = 1249.77))).reason).toBe("off by -0.02");
  });
  it("catches a flipped sign, a missing row and a missing balance", () => {
    expect(check(reply((r) => (r.accounts[0].transactions[1].amount = 200.5))).passed).toBe(false);
    expect(check(reply((r) => r.accounts[0].transactions.pop())).passed).toBe(false);
    expect(check(reply((r) => (r.accounts[0].starting_balance = null as never))).passed).toBe(false);
  });
  it("rejects dates outside the period even when the sum works", () => {
    expect(check(reply((r) => (r.accounts[0].transactions[0].date = "2024-06-05"))).reason).toMatch(/1 of 3/);
    expect(check(reply((r) => (r.accounts[0].transactions[2].date = "2026-02-03"))).passed).toBe(true);
  });
});

describe("balances", () => {
  const rows = [
    { date: null, description: "undated", amount: 1 },
    { date: "2026-01-02", description: "out", amount: -500 },
    { date: "2026-01-02", description: "in", amount: 300 },
  ];
  it("puts money in first and undated rows last", () => {
    const out = withBalances(rows, 100);
    expect(out.map((t) => [t.description, t.balanceAfter])).toEqual([["in", 400], ["out", -100], ["undated", -99]]);
  });
  it("never invents balances", () =>
    expect(withBalances(rows, null).every((t) => t.balanceAfter === null)).toBe(true));
});

describe("model replies", () => {
  it("accepts fenced JSON and the flat single-account shape", () => {
    const { accounts, ...head } = REPLY;
    const fenced = "```json\n" + JSON.stringify({ ...head, ...accounts[0] }) + "\n```";
    expect(parseReply(fenced)).toEqual(reply());
  });
  it("rejects anything else", () => {
    for (const bad of ["sorry", '{"accounts": [', '{"accounts":[{"transactions":"none"}]}']) {
      expect(() => parseReply(bad)).toThrow(UnusableReplyError);
    }
  });
});

describe("ladder", () => {
  const good: AttemptOutcome = { ok: true, statement: reply(), usage };
  const wrong: AttemptOutcome = { ok: true, statement: reply((r) => (r.accounts[0].ending_balance = 9)), usage };
  const run = async (modality: "TEXT" | "IMAGES", ...outcomes: AttemptOutcome[]) => {
    const calls: string[] = [];
    const out = await runLadder(modality, ["cheap", "strong"], async (model, mode) => {
      calls.push(`${model}:${mode}`);
      return outcomes[calls.length - 1];
    });
    return { calls, ...out };
  };
  it("stops at the first reconciled attempt", async () =>
    expect((await run("TEXT", good)).calls).toEqual(["cheap:TEXT"]));
  it("climbs through failures to page images", async () =>
    expect((await run("TEXT", { ok: false }, wrong, good)).calls).toEqual(["cheap:TEXT", "strong:TEXT", "strong:IMAGES"]));
  it("reads scans with the strong model only", async () =>
    expect((await run("IMAGES", good)).calls).toEqual(["strong:IMAGES"]));
  it("keeps an unreconciled result, flagged", async () => {
    const { best, usage: used } = await run("TEXT", wrong, wrong, { ok: false });
    const result = buildResult(best!, used, [], 1);
    expect(result.status).toBe("NEEDS_REVIEW");
    expect(result.warnings[0]).toMatch(/off by/);
  });
  it("reports total failure with the reason", async () =>
    expect(await run("IMAGES", { ok: false, error: "AI_NO_CREDIT" })).toMatchObject({ best: null, error: "AI_NO_CREDIT" }));
});

describe("result", () => {
  const build = (s: ReturnType<typeof reply>) =>
    buildResult({ statement: s, recons: [check(s)], model: "m", modality: "TEXT" }, [usage], [], 1);
  it("summarises the account", () => {
    const { status, accounts } = build(reply());
    expect(status).toBe("RECONCILED");
    expect(accounts[0].summary).toEqual({
      totalDeposits: 500.25, totalWithdrawals: 250.5, nsfCount: 0, overdraftCount: 0, negativeDays: 0,
    });
    expect(accounts[0].transactions[1].checkNumber).toBe("1234");
    expect(accounts[0].transactions.at(-1)!.balanceAfter).toBe(1249.75);
  });
  it("neutralises spreadsheet formulas in the CSV", () => {
    const csv = toCsv(build(reply((r) => (r.accounts[0].transactions[0].description = '=HYPERLINK("x")'))));
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain(",-200.5,");
  });
});

describe("access", () => {
  beforeAll(() => void vi.stubEnv("APP_SECRET", "test-secret-test-secret-test-secret"));
  const A = "fake-key-aaaaaaaaaaaaaaaa";
  const B = "fake-key-bbbbbbbbbbbbbbbb";
  const as = (anthropic?: string, openai?: string) =>
    readCaller(new Request("http://x", {
      headers: { ...(anthropic && { "x-anthropic-key": anthropic }), ...(openai && { "x-openai-key": openai }) },
    }));

  it("needs an Anthropic key and takes an optional OpenAI one", () => {
    for (const bad of [undefined, "short", `${A} x`]) expect(as(bad)).toBeNull();
    expect(as(undefined, "fake-key-oooooooooooooooo")).toBeNull();
    expect(as(A, "bad")).toBeNull();
    expect(modelsFor(as(A)!.keys)).toEqual(["claude-sonnet-5"]);
    expect(modelsFor(as(A, "fake-key-oooooooooooooooo")!.keys)).toEqual(["gpt-5.6-luna", "claude-sonnet-5"]);
  });
  it("seals keys to one file", () => {
    const sealed = sealKeys({ anthropic: A, openai: null }, "file-1");
    expect(Buffer.from(sealed, "base64url").toString("latin1")).not.toContain(A);
    expect(openKeys(sealed, "file-1")).toEqual({ anthropic: A, openai: null });
    expect(() => openKeys(sealed, "file-2")).toThrow();
  });
  it("keeps callers apart", () => {
    const [a, b] = [as(A)!, as(B)!];
    expect(a.id).not.toContain("aaaaaaaa");
    const job = toJobId(a, "wrun_123");
    expect(fromJobId(a, job)).toBe("wrun_123");
    expect(fromJobId(b, job)).toBeNull();
    expect(fromJobId(a, "wrun_123")).toBeNull();
    const file = newFileId(a.id);
    expect(ownsFile(a.id, file)).toBe(true);
    expect(ownsFile(b.id, file)).toBe(false);
    expect(ownsFile(a.id, `uploads/${a.id}/../../secret.pdf`)).toBe(false);
  });
});

describe("live progress", () => {
  it("reads each row once, only when it is complete", () => {
    const full = JSON.stringify(REPLY);
    const read = rowReader();
    const seen = [];
    for (let end = 0; end <= full.length; end += 7) seen.push(...read(full.slice(0, end)));
    seen.push(...read(full));
    expect(seen).toEqual(REPLY.accounts[0].transactions);
    expect(rowReader()('[{"date": null, "description": "a \\"b\\" }", "amount": -1.5}, {"date": "20')).toEqual([
      { date: null, description: 'a "b" }', amount: -1.5 },
    ]);
  });
  it("tells the story of a second read", () => {
    const row = { date: null, description: "x", amount: 1 };
    const events: ProgressEvent[] = [
      { type: "opened", pages: 2, modality: "TEXT" },
      { type: "reading", model: "gpt-5.6-luna", modality: "TEXT" },
      { type: "rows", rows: [row, row] },
      { type: "checked", transactions: 2, reconciled: false, reason: "off by 5.00" },
      { type: "reading", model: "claude-sonnet-5", modality: "TEXT" },
      { type: "rows", rows: [row] },
    ];
    const { steps, rows } = summarize(events, true);
    expect(steps.map((s) => [s.state, s.title])).toEqual([
      ["done", "Uploaded"], ["done", "Opened 2 pages"], ["retry", "Read 2 transactions"], ["active", "Reading the text again"],
    ]);
    expect(rows).toHaveLength(1);
  });
  it("restarts a read that was interrupted, and always shows something active", () => {
    const reading: ProgressEvent = { type: "reading", model: "claude-sonnet-5", modality: "IMAGES" };
    const opened: ProgressEvent = { type: "opened", pages: 1, modality: "IMAGES" };
    expect(summarize([opened, reading, reading], true).steps).toHaveLength(3);
    const checked: ProgressEvent = { type: "checked", transactions: 1, reconciled: true, reason: null };
    for (const events of [[], [opened], [opened, reading, checked], [opened, reading, { type: "unreadable" } as const]]) {
      expect(summarize(events, true).steps.at(-1)!.state).toBe("active");
    }
    expect(summarize([], false).steps.at(-1)!.state).toBe("active");
  });
});
