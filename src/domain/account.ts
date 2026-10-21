/**
 * Closing a workspace and exporting its data. Pure: no database, no Stripe.
 *
 * The owner asks to close; the request sits in workspaces.settings.closure_requested_at for
 * CLOSURE_DAYS, during which it can be cancelled. Then the closure pass disconnects every
 * marketplace and marks the workspace deleted. Removing the rows themselves is a separate,
 * human-reviewed step (docs/security-and-compliance.md).
 */

export const CLOSURE_DAYS = 30;

export function closureRequestedAt(settings: Record<string, unknown> | null | undefined): Date | null {
  const v = settings?.closure_requested_at;
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function closureDeletesAt(requestedAt: Date): Date {
  return new Date(requestedAt.getTime() + CLOSURE_DAYS * 86_400_000);
}

export function closureDue(requestedAt: Date | null, now: Date): boolean {
  return requestedAt !== null && closureDeletesAt(requestedAt).getTime() <= now.getTime();
}

export type ExportFile = "products" | "listings" | "sales";

export function isExportFile(v: unknown): v is ExportFile {
  return v === "products" || v === "listings" || v === "sales";
}

type Cell = string | number | null | undefined;

/**
 * RFC 4180 CSV. A cell that starts with = + - @ (or a tab or carriage return) is prefixed with a
 * quote mark so a spreadsheet never runs it as a formula.
 */
export function toCsv(header: readonly string[], rows: readonly (readonly Cell[])[]): string {
  const cell = (c: Cell): string => {
    if (c === null || c === undefined) return "";
    let s = String(c);
    if (typeof c === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `${[header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}

/** Pence to "12.50", for a CSV column headed in pounds. */
export function poundsCell(minor: number | string | null): string {
  if (minor === null) return "";
  const n = Number(minor);
  return Number.isFinite(n) ? (n / 100).toFixed(2) : "";
}
