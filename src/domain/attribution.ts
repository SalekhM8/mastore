/**
 * The ?src= tag on ad and bio links (e.g. tt-mastore, ig-salekh). Pure. A tag is short, lower case
 * letters, digits and dashes only, so nothing personal or injected can ride along.
 */
export function cleanSource(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(s) ? s : null;
}
