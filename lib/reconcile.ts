import { formatCents } from "./money";
import type { ExtractedAccount, ExtractedTransaction, ReconResult } from "./types";

const TOLERANCE_CENTS = 1;
/** Posting and effective dates can straddle a period boundary by a day or two. */
const PERIOD_GRACE_DAYS = 3;
const DAY_MS = 86_400_000;

/**
 * The correctness check: starting balance + every amount must land on the ending
 * balance. A missed row, wrong digit or flipped sign breaks the sum. Dates are
 * also checked against the statement period, because an invented statement can
 * be internally consistent and still pass the sum.
 */
export function reconcile(
  account: ExtractedAccount,
  periodStart: string | null,
  periodEnd: string | null,
): ReconResult {
  const fail = (
    reason: string,
    computedEnding: number | null = null,
    difference: number | null = null,
  ): ReconResult => ({ passed: false, reason, computedEnding, difference });

  let total = 0;
  for (const { amount } of account.transactions) {
    if (amount === null) return fail("missing amount in a transaction");
    total += amount;
  }
  if (account.startingBalance === null || account.endingBalance === null) {
    return fail("missing starting or ending balance");
  }

  const computed = account.startingBalance + total;
  const difference = computed - account.endingBalance;
  if (Math.abs(difference) > TOLERANCE_CENTS) {
    return fail(`off by ${formatCents(difference)}`, computed, difference);
  }

  const dates = datesOutsidePeriod(account.transactions, periodStart, periodEnd);
  if (dates) return fail(dates, computed, difference);
  return { passed: true, reason: "reconciled", computedEnding: computed, difference };
}

/** Skips the check when the period is missing or unreadable. */
function datesOutsidePeriod(
  transactions: ExtractedTransaction[],
  periodStart: string | null,
  periodEnd: string | null,
): string | null {
  const start = parseIsoDate(periodStart);
  const end = parseIsoDate(periodEnd);
  if (start === null || end === null || end < start) return null;

  const dates = transactions.map((t) => parseIsoDate(t.date)).filter((d) => d !== null);
  const outside = dates.filter(
    (d) => d < start - PERIOD_GRACE_DAYS * DAY_MS || d > end + PERIOD_GRACE_DAYS * DAY_MS,
  ).length;
  return outside === 0
    ? null
    : `${outside} of ${dates.length} transaction dates outside statement period ${periodStart}..${periodEnd}`;
}

export function parseIsoDate(value: string | null): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  // Date.parse rolls some impossible dates (Feb 30) forward; reject those.
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value ? null : ms;
}
