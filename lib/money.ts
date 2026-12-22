/** Money is held as integer cents so sums are exact. */
export function toCents(value: unknown): number | null {
  if (typeof value === "string") {
    const cleaned = value.replace(/[$,\s]/g, "");
    if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
    value = Number(cleaned);
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const cents = Math.sign(value) * Math.round(Math.abs(value) * 100 + 1e-6);
  if (!Number.isSafeInteger(cents)) return null;
  return cents === 0 ? 0 : cents;
}

export function fromCents(cents: number | null): number | null {
  return cents === null ? null : cents / 100;
}

export function formatCents(cents: number): string {
  return (cents / 100).toFixed(2);
}
