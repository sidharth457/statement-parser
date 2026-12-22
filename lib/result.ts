import { withBalances } from "./balances";
import { allReconciled, type Attempt } from "./ladder";
import { fromCents } from "./money";
import type { AuthenticitySignal, ErrorCode, ExtractedAccount, Usage } from "./types";

// Word boundary matters: a plain "nsf" search also matches "transfer".
const NSF = /\bnsf\b|insufficient funds/i;
const CHECK_NUMBER = /^check\s*#?\s*(\d+)\b/i;

export type ParseResult = ReturnType<typeof buildResult>;
export type ParseOutcome = { ok: true; result: ParseResult } | { ok: false; error: ErrorCode };

export function buildResult(
  attempt: Attempt,
  usage: Usage[],
  authenticity: AuthenticitySignal[],
  pages: number,
) {
  const { statement, recons } = attempt;
  const warnings: string[] = [];
  let id = 0;

  const accounts = statement.accounts.map((account, i) => {
    const recon = recons[i];
    const label = accountLabel(account, i);
    if (!recon.passed) warnings.push(`NEEDS_REVIEW: ${label}: ${recon.reason}`);

    const rows = account.transactions.filter((t) => t.amount !== null);
    const skipped = account.transactions.length - rows.length;
    if (skipped > 0) warnings.push(`${label}: ${skipped} transaction(s) skipped, missing amount`);

    const balanced = withBalances(rows, account.startingBalance);
    const sum = (keep: (n: number) => boolean) =>
      balanced.reduce((total, t) => (keep(t.amount!) ? total + t.amount! : total), 0);

    return {
      name: account.name,
      number: account.number,
      startingBalance: fromCents(account.startingBalance),
      endingBalance: fromCents(account.endingBalance),
      reconciliation: {
        passed: recon.passed,
        reason: recon.reason,
        computedEnding: fromCents(recon.computedEnding),
        difference: fromCents(recon.difference),
      },
      summary: {
        totalDeposits: fromCents(sum((n) => n > 0)),
        totalWithdrawals: fromCents(Math.abs(sum((n) => n < 0))),
        nsfCount: balanced.filter((t) => NSF.test(t.description)).length,
        overdraftCount: balanced.filter((t) => /overdraft/i.test(t.description)).length,
        // null means unknown, which is different from zero.
        negativeDays:
          account.startingBalance === null
            ? null
            : new Set(balanced.filter((t) => t.date && t.balanceAfter! < 0).map((t) => t.date)).size,
      },
      transactions: balanced.map((t) => ({
        id: ++id,
        date: t.date,
        description: t.description,
        amount: fromCents(t.amount),
        balanceAfter: fromCents(t.balanceAfter),
        checkNumber: CHECK_NUMBER.exec(t.description.trim())?.[1] ?? null,
      })),
    };
  });

  const reconciled = allReconciled(attempt);
  return {
    status: id === 0 ? "NO_TRANSACTIONS" : reconciled ? "RECONCILED" : "NEEDS_REVIEW",
    bankName: statement.bankName,
    accountHolderName: statement.accountHolderName,
    currency: statement.currency,
    period: { start: statement.periodStart, end: statement.periodEnd },
    accounts,
    warnings,
    authenticity,
    meta: { pages, model: attempt.model, modality: attempt.modality, usage },
  };
}

function accountLabel(account: ExtractedAccount, index: number): string {
  return [account.name, account.number].filter(Boolean).join(" ") || `account ${index + 1}`;
}
