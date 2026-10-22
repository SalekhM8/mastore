/** "£12.50", as the web shows money. Money is integer pence everywhere. */
export function pounds(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return "unknown";
  return `£${(minor / 100).toFixed(2)}`;
}

/** "45", "44.99" or "£45" typed by the seller, in pence; null when it isn't a price above £0. */
export function parsePounds(text: string): number | null {
  const n = Number(text.replace(/[£,\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
}
