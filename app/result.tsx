import { toCsv } from "@/lib/csv";
import type { ParseResult } from "@/lib/result";
import { count, duration, money } from "./format";

const HEADLINE: Record<string, string> = {
  RECONCILED: "It balances",
  NEEDS_REVIEW: "This needs a look",
  NO_TRANSACTIONS: "No transactions found",
};

export function Result({ result, seconds, onReset }: {
  result: ParseResult;
  seconds: number;
  onReset: () => void;
}) {
  function download() {
    const url = URL.createObjectURL(new Blob([toCsv(result)], { type: "text/csv" }));
    Object.assign(document.createElement("a"), { href: url, download: "transactions.csv" }).click();
    URL.revokeObjectURL(url);
  }
  const good = result.status === "RECONCILED";
  const total = result.accounts.reduce((n, a) => n + a.transactions.length, 0);
  const facts = [
    result.bankName,
    result.accountHolderName,
    result.period.start && result.period.end && `${result.period.start} to ${result.period.end}`,
  ].filter(Boolean);

  return (
    <div className="result">
      <div className={good ? "verdict" : "verdict warn"}>
        <svg viewBox="0 0 48 48" aria-hidden="true">
          <circle cx="24" cy="24" r="22" />
          <path className="draw" d={good ? "M14 25l7 7 13-15" : "M24 13v14M24 34v.2"} />
        </svg>
        <div>
          <h2 role="status">{HEADLINE[result.status]}</h2>
          <p>{count(total, "transaction")} from {count(result.meta.pages, "page")}, read by {result.meta.model} in {duration(seconds)}</p>
          {facts.length > 0 && <p className="muted">{facts.join(" / ")}</p>}
        </div>
        <div className="actions">
          <button className="quiet" type="button" onClick={onReset}>Parse another</button>
          {total > 0 && <button type="button" onClick={download}>Download CSV</button>}
        </div>
      </div>

      {result.authenticity.length > 0 && (
        <div className="notice">
          <strong>Check this file is genuine</strong>
          {result.authenticity.map((s) => <p key={s.type}>{s.detail}</p>)}
        </div>
      )}

      {result.accounts.map((account, i) => (
        <section className="account" key={i}>
          <h3>{[account.name, account.number].filter(Boolean).join(" ") || `Account ${i + 1}`}</h3>
          <Proof account={account} />
          {account.transactions.length > 0 && (
            <div className="scroll">
              <table>
                <thead>
                  <tr><th>Date</th><th>Description</th><th className="num">Amount</th><th className="num">Balance</th></tr>
                </thead>
                <tbody>
                  {account.transactions.map((t) => (
                    <tr key={t.id}>
                      <td className="date">{t.date ?? "No date"}</td>
                      <td>{t.description}</td>
                      <td className={t.amount! > 0 ? "num good" : "num"}>{money(t.amount)}</td>
                      <td className="num">{money(t.balanceAfter)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

/** The sum that proves the read: opening + in - out should land on closing. */
function Proof({ account }: { account: ParseResult["accounts"][number] }) {
  const { passed, difference, reason } = account.reconciliation;
  const terms: [string, string, string][] = [
    ["", "Opening", money(account.startingBalance)],
    ["+", "Money in", money(account.summary.totalDeposits)],
    ["\u2212", "Money out", money(account.summary.totalWithdrawals)],
    [passed ? "=" : "\u2260", "Closing", money(account.endingBalance)],
  ];
  // When the sum is right the problem lies elsewhere, such as dates.
  if (!passed && !difference) terms[3][0] = account.startingBalance === null || account.endingBalance === null ? "?" : "=";
  return (
    <>
      <dl className={passed ? "proof" : "proof warn"}>
        {terms.map(([sign, label, value]) => (
          <div key={label}>
            {sign && <i aria-hidden="true">{sign}</i>}
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {!passed && (
        <p className="bad">
          {difference
            ? `The sum is off by ${money(Math.abs(difference))}. A row may be missing or misread, so check it against the PDF.`
            : `Check this against the PDF: ${reason}.`}
        </p>
      )}
    </>
  );
}
