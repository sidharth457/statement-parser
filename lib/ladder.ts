import { reconcile } from "./reconcile";
import type { ErrorCode, ExtractedStatement, Modality, ReconResult, Usage } from "./types";

export interface Attempt {
  statement: ExtractedStatement;
  recons: ReconResult[];
  model: string;
  modality: Modality;
}

export type AttemptOutcome =
  | { ok: true; statement: ExtractedStatement; usage: Usage }
  | { ok: false; usage?: Usage; error?: ErrorCode };

/**
 * Cheap model on the text layer, then the strong model on it, then the strong
 * model on page images. Stops at the first attempt where every account
 * reconciles. The cheap model never reads images: weak vision reads can invent
 * a statement that adds up.
 */
export async function runLadder(
  modality: Modality,
  models: string[],
  attempt: (model: string, modality: Modality) => Promise<AttemptOutcome>,
): Promise<{ best: Attempt | null; usage: Usage[]; error?: ErrorCode }> {
  const tiers = [...new Set(models)];
  const strongest = tiers[tiers.length - 1];
  const plan: [string, Modality][] = [
    ...(modality === "TEXT" ? tiers.map((m): [string, Modality] => [m, "TEXT"]) : []),
    [strongest, "IMAGES"],
  ];

  let best: Attempt | null = null;
  let error: ErrorCode | undefined;
  const usage: Usage[] = [];
  for (const [model, mode] of plan) {
    const outcome = await attempt(model, mode);
    if (outcome.usage) usage.push(outcome.usage);
    if (!outcome.ok) {
      error = outcome.error ?? error;
      continue;
    }
    const { statement } = outcome;
    const recons = statement.accounts.map((a) =>
      reconcile(a, statement.periodStart, statement.periodEnd),
    );
    best = { statement, recons, model, modality: mode };
    if (allReconciled(best)) break;
  }
  return { best, usage, error };
}

export function allReconciled(attempt: Attempt): boolean {
  return attempt.recons.length > 0 && attempt.recons.every((r) => r.passed);
}
