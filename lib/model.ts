import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { z } from "zod";
import { toCents } from "./money";
import { type AiKeys, STRONG_MODEL } from "./models";
import { EXTRACTION_PROMPT } from "./prompt";
import type { ErrorCode, ExtractedStatement } from "./types";

const MAX_OUTPUT_TOKENS = 64_000;
/** Leaves room to load the PDF inside a 300 second function. */
const TIMEOUT_MS = 270_000;

export type StatementContent = { text: string } | { images: string[] };

/** The model answered, but the answer is unusable. Asking again will not help. */
export class UnusableReplyError extends Error {}

export interface ModelReply {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

// Keys are always passed in. Without that, the SDKs would fall back to the
// server's own environment.
const claude = (apiKey: string) => new Anthropic({ apiKey, authToken: null, maxRetries: 0 });
const openAI = (apiKey: string) => new OpenAI({ apiKey, maxRetries: 0 });

/** Called with the whole reply so far, each time more of it arrives. */
type OnText = (replySoFar: string) => void;

export async function askModel(
  model: string,
  keys: AiKeys,
  content: StatementContent,
  onText: OnText = () => {},
): Promise<ModelReply> {
  if (!model.startsWith("gpt-")) return askClaude(model, keys.anthropic, content, onText);
  if (!keys.openai) throw new UnusableReplyError("no OpenAI key");
  return askOpenAI(model, keys.openai, content, onText);
}

/** Problems only the key's owner can fix. Retrying will not help. */
export function accountProblem(error: unknown): ErrorCode | null {
  if (!(error instanceof Anthropic.APIError || error instanceof OpenAI.APIError)) return null;
  if (error.status === 401 || error.status === 403) return "AI_KEY_REJECTED";
  return /credit balance|insufficient_quota|exceeded your current quota/i.test(error.message)
    ? "AI_NO_CREDIT"
    : null;
}

/** Free calls that prove each key works before any file is accepted. */
export async function checkKeys(keys: AiKeys): Promise<"anthropic" | "openai" | null> {
  const rejected = (call: Promise<unknown>) =>
    call.then(() => false, (error) => {
      if (accountProblem(error) === "AI_KEY_REJECTED") return true;
      throw error;
    });
  const options = { timeout: 10_000 };
  const [anthropic, openai] = await Promise.all([
    rejected(claude(keys.anthropic).models.list({ limit: 1 }, options)),
    keys.openai ? rejected(openAI(keys.openai).models.list(options)) : false,
  ]);
  return anthropic ? "anthropic" : openai ? "openai" : null;
}

function instruction(content: StatementContent): string {
  return "text" in content
    ? `Here is the full text of the statement pages, in order:\n\n<statement>\n${content.text}\n</statement>\n\nExtract per the system instructions. Return only the JSON object.`
    : "Here are the statement pages, in order. Extract per the system instructions. Return only the JSON object.";
}

async function askClaude(model: string, apiKey: string, content: StatementContent, onText: OnText): Promise<ModelReply> {
  const images = "images" in content ? content.images : [];
  // Thinking can use up the whole output budget on dense statements. Newer
  // models cannot turn it off, so they get low effort instead.
  const canDisableThinking = model === STRONG_MODEL;
  const message = await claude(apiKey).messages
    .stream(
      {
        model,
        max_tokens: MAX_OUTPUT_TOKENS,
        system: EXTRACTION_PROMPT,
        ...(canDisableThinking
          ? { thinking: { type: "disabled" as const } }
          : { output_config: { effort: "low" as const } }),
        messages: [
          {
            role: "user",
            content: [
              ...images.map((data) => ({
                type: "image" as const,
                source: { type: "base64" as const, media_type: "image/png" as const, data },
              })),
              { type: "text" as const, text: instruction(content) },
            ],
          },
        ],
      },
      { signal: AbortSignal.timeout(TIMEOUT_MS) },
    )
    .on("text", (_, replySoFar) => onText(replySoFar))
    .finalMessage();

  if (message.stop_reason !== "end_turn") {
    throw new UnusableReplyError(`stopped early: ${message.stop_reason}`);
  }
  return {
    text: message.content.map((block) => (block.type === "text" ? block.text : "")).join(""),
    inputTokens: message.usage.input_tokens,
    outputTokens: message.usage.output_tokens,
  };
}

async function askOpenAI(model: string, apiKey: string, content: StatementContent, onText: OnText): Promise<ModelReply> {
  const images = "images" in content ? content.images : [];
  const stream = await openAI(apiKey).chat.completions.create(
    {
      model,
      max_completion_tokens: MAX_OUTPUT_TOKENS,
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: "system", content: EXTRACTION_PROMPT },
        {
          role: "user",
          content: [
            ...images.map((data) => ({
              type: "image_url" as const,
              image_url: { url: `data:image/png;base64,${data}`, detail: "high" as const },
            })),
            { type: "text" as const, text: instruction(content) },
          ],
        },
      ],
    },
    { signal: AbortSignal.timeout(TIMEOUT_MS) },
  );

  let text = "";
  let finish: string | null = null;
  let usage: OpenAI.CompletionUsage | null | undefined;
  for await (const chunk of stream) {
    const choice = chunk.choices[0];
    if (choice?.delta.content) onText((text += choice.delta.content));
    finish = choice?.finish_reason ?? finish;
    usage = chunk.usage ?? usage;
  }
  if (finish !== "stop") throw new UnusableReplyError(`stopped early: ${finish}`);
  return {
    text,
    inputTokens: usage?.prompt_tokens ?? 0,
    outputTokens: usage?.completion_tokens ?? 0,
  };
}

const text = z.union([z.string(), z.number()]).nullish().transform((v) => {
  const s = v == null ? "" : String(v).trim();
  return s === "" ? null : s;
});
const money = z.unknown().transform(toCents);

const Account = z.object({
  account_name: text,
  account_number: text,
  starting_balance: money,
  ending_balance: money,
  transactions: z
    .array(z.object({ date: text, description: text, amount: money }))
    .nullish()
    .transform((rows) =>
      (rows ?? []).map((r) => ({ ...r, description: r.description ?? "" })),
    ),
});

const Statement = z.object({
  currency: text,
  bank_name: text,
  account_holder_name: text,
  period_start_date: text,
  period_end_date: text,
});

export function parseReply(reply: string): ExtractedStatement {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  let json: unknown;
  try {
    json = JSON.parse(reply.slice(start, end + 1));
  } catch {
    throw new UnusableReplyError("reply was not valid JSON");
  }

  const head = Statement.safeParse(json);
  const nested = (json as { accounts?: unknown }).accounts;
  // Single-account replies sometimes put the account fields at the top level.
  const accounts = z
    .array(Account)
    .safeParse(Array.isArray(nested) && nested.length > 0 ? nested : [json]);
  if (!head.success || !accounts.success) {
    throw new UnusableReplyError("reply did not match the expected shape");
  }
  return {
    currency: head.data.currency,
    bankName: head.data.bank_name,
    accountHolderName: head.data.account_holder_name,
    periodStart: head.data.period_start_date,
    periodEnd: head.data.period_end_date,
    accounts: accounts.data.map((a) => ({
      name: a.account_name,
      number: a.account_number,
      startingBalance: a.starting_balance,
      endingBalance: a.ending_balance,
      transactions: a.transactions,
    })),
  };
}
