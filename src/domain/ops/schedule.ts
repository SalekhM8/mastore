/**
 * When a scheduled job is due. Pure. The job runner (src/jobs/runner.ts) is woken once a minute by
 * Supabase pg_cron and asks, for every job, which run it last finished and which run is due now.
 * See docs/reliability-and-operations.md section 3.
 *
 * Expressions are standard five-field cron (minute hour day-of-month month day-of-week, UTC), with an
 * optional "TZ=Area/City " prefix to read the fields in that time zone. Fields take `*`, `n`, `a-b`,
 * `a,b`, and a `/step` on any of those.
 */

interface Field {
  readonly min: number;
  readonly max: number;
}
const FIELDS: readonly Field[] = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 6 },
];

export interface Cron {
  readonly timeZone: string | null;
  readonly sets: readonly ReadonlySet<number>[];
  /** Day-of-month and day-of-week both restricted: cron matches either (the classic OR rule). */
  readonly dayOr: boolean;
}

export function parseCron(expr: string): Cron {
  let rest = expr.trim();
  let timeZone: string | null = null;
  const tz = /^TZ=(\S+)\s+/.exec(rest);
  if (tz) {
    timeZone = tz[1] as string;
    rest = rest.slice(tz[0].length);
  }
  const parts = rest.split(/\s+/);
  if (parts.length !== 5) throw new Error(`cron needs five fields: "${expr}"`);
  const sets = parts.map((p, i) => parseField(p, FIELDS[i] as Field, expr));
  // Sunday may be written 7.
  const dow = sets[4] as Set<number>;
  if (dow.delete(7)) dow.add(0);
  return { timeZone, sets, dayOr: parts[2] !== "*" && parts[4] !== "*" };
}

function parseField(text: string, f: Field, expr: string): Set<number> {
  const out = new Set<number>();
  for (const item of text.split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(item);
    if (!m) throw new Error(`bad cron field "${item}" in "${expr}"`);
    const [, range, stepText] = m as unknown as [string, string, string | undefined];
    const step = stepText ? Number(stepText) : 1;
    let lo = f.min;
    let hi = f.max === 6 ? 7 : f.max;
    if (range !== "*") {
      const [a, b] = range.split("-").map(Number) as [number, number | undefined];
      lo = a;
      hi = b ?? (stepText ? hi : a);
    }
    if (step < 1 || lo < f.min || hi > (f.max === 6 ? 7 : f.max) || lo > hi) {
      throw new Error(`cron field "${item}" out of range in "${expr}"`);
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/** The minute fields of an instant, in UTC or the given zone. */
function fieldsAt(at: Date, timeZone: string | null): [number, number, number, number, number] {
  if (!timeZone) {
    return [at.getUTCMinutes(), at.getUTCHours(), at.getUTCDate(), at.getUTCMonth() + 1, at.getUTCDay()];
  }
  const parts = zoneFormatter(timeZone).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return [Number(get("minute")), Number(get("hour")) % 24, Number(get("day")), Number(get("month")), weekday];
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      weekday: "short",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

export function cronMatches(cron: Cron, at: Date): boolean {
  const [mi, h, dom, mo, dow] = fieldsAt(at, cron.timeZone);
  const [sMi, sH, sDom, sMo, sDow] = cron.sets as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
  if (!sMi.has(mi) || !sH.has(h) || !sMo.has(mo)) return false;
  return cron.dayOr ? sDom.has(dom) || sDow.has(dow) : sDom.has(dom) && sDow.has(dow);
}

const MINUTE = 60_000;
/** Far enough back for a weekly job, plus a day for clock changes. */
const LOOKBACK_MINUTES = 8 * 24 * 60;

/** The most recent minute at or before `now` the expression fires, or null if none in the last 8 days. */
export function lastFireAt(cron: Cron, now: Date): Date | null {
  let t = Math.floor(now.getTime() / MINUTE) * MINUTE;
  for (let i = 0; i <= LOOKBACK_MINUTES; i++, t -= MINUTE) {
    const at = new Date(t);
    if (cronMatches(cron, at)) return at;
  }
  return null;
}

export type ScheduleDecision =
  | { readonly run: true; readonly slot: Date }
  | { readonly run: false; readonly reason: "not_due" | "done" | "first_seen"; readonly slot: Date | null };

/** A brand-new job runs straight away only if its time is now; older times are noted, not run. */
const FIRST_RUN_GRACE_MS = 2 * MINUTE;

/**
 * Whether a job runs now. `lastSlot` is the run it last finished (or gave up on); a run missed while
 * the runner was away happens once when it is back, never once per missed minute. A job seen for the
 * first time records its latest time without running, unless that time is within the last two minutes,
 * so a deploy never sends Monday's email on a Wednesday.
 */
export function decideRun(cron: Cron, now: Date, lastSlot: Date | null): ScheduleDecision {
  const slot = lastFireAt(cron, now);
  if (!slot) return { run: false, reason: "not_due", slot: null };
  if (lastSlot && slot.getTime() <= lastSlot.getTime()) return { run: false, reason: "done", slot };
  if (!lastSlot && now.getTime() - slot.getTime() > FIRST_RUN_GRACE_MS) {
    return { run: false, reason: "first_seen", slot };
  }
  return { run: true, slot };
}
