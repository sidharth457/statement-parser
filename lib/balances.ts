import type { ExtractedTransaction } from "./types";

export type BalancedTransaction = ExtractedTransaction & { balanceAfter: number | null };

/**
 * Orders rows by date (undated last), money in before money out within a day,
 * and adds a running balance. Statements do not disclose same-day posting order,
 * so balances inside a day are approximate; the final one is exact. With no
 * opening balance, balances stay null rather than being counted up from zero.
 */
export function withBalances(
  transactions: ExtractedTransaction[],
  startingBalance: number | null,
): BalancedTransaction[] {
  const dateKey = (t: ExtractedTransaction) => t.date || "9999-99-99";
  const isOutflow = (t: ExtractedTransaction) => Number((t.amount ?? 0) < 0);
  const sorted = [...transactions].sort((a, b) => {
    const [x, y] = [dateKey(a), dateKey(b)];
    return x < y ? -1 : x > y ? 1 : isOutflow(a) - isOutflow(b);
  });

  let running = startingBalance;
  return sorted.map((t) => {
    if (running !== null) running += t.amount ?? 0;
    return { ...t, balanceAfter: running };
  });
}
