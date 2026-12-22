import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { z } from "zod";
import { toCents } from "./money";
import { EXTRACTION_PROMPT } from "./prompt";
import type { ExtractedStatement } from "./types";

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

export function configuredModels(): string[] {
  return [
    process.env.PRIMARY_MODEL || "gpt-5.6-luna",
    process.env.FALLBACK_MODEL || "claude-sonnet-5",
  ];
}

export function askModel(model: string, content: StatementContent): Promise<ModelReply> {
  return model.startsWith("gpt-") ? askOpenAI(model, content) : askClaude(model, content);
}

function instruction(content: StatementContent): string {
  return "text" in content
    ? `Here is the full text of the statement pages, in order:\n\n<statement>\n${content.text}\n</statement>\n\nExtract per the system instructions. Return only the JSON object.`
    : "Here are the statement pages, in order. Extract per the system instructions. Return only the JSON object.";
}

async function askClaude(model: string, content: StatementContent): Promise<ModelReply> {
  const images = "images" in content ? content.images : [];
  // Thinking can use up the whole output budget on dense statements. Newer
  // models cannot turn it off, so they get low effort instead.
  const canDisableThinking = model === "claude-sonnet-5";
  const message = await new Anthropic({ maxRetries: 0 }).messages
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

async function askOpenAI(model: string, content: StatementContent): Promise<ModelReply> {
  const images = "images" in content ? content.images : [];
  const completion = await new OpenAI({ maxRetries: 0 }).chat.completions.create(
    {
      model,
      max_completion_tokens: MAX_OUTPUT_TOKENS,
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

  const choice = completion.choices[0];
  if (choice?.finish_reason !== "stop") {
    throw new UnusableReplyError(`stopped early: ${choice?.finish_reason}`);
  }
  return {
    text: choice.message.content ?? "",
    inputTokens: completion.usage?.prompt_tokens ?? 0,
    outputTokens: completion.usage?.completion_tokens ?? 0,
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
