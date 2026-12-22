import type { ParseResult } from "./result";

/** Leading =, +, - or @ in text can run as a formula when opened in a spreadsheet. */
function cell(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function toCsv(result: ParseResult): string {
  const rows = result.accounts.flatMap((a) =>
    a.transactions.map((t) => [a.number ?? a.name, t.date, t.description, t.amount, t.balanceAfter, t.checkNumber]),
  );
  return [["account", "date", "description", "amount", "balance_after", "check_number"], ...rows]
    .map((row) => row.map(cell).join(","))
    .join("\r\n");
}
