/**
 * Times shown to sellers: UK time, no seconds. The server runs in UTC, so every display goes through
 * here rather than a bare toLocaleString (which shows UTC and is an hour behind in summer).
 */

const LONDON = "Europe/London";

/** "12 Oct, 15:35": short enough to sit on one line in a table. */
export function ukDateTime(at: string | Date | null | undefined, fallback = "never"): string {
  if (!at) return fallback;
  return new Date(at).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: LONDON,
  });
}

/** "15:35", UK time. */
export function ukTime(at: string | Date): string {
  return new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: LONDON });
}

/** "12/10/2026", UK date. */
export function ukDate(at: string | Date): string {
  return new Date(at).toLocaleDateString("en-GB", { timeZone: LONDON });
}
