/**
 * "Let's get you fully synced": the steps a new seller has left, worked out from what is really in
 * place (connected shops, imported listings waiting for the check, sync switches), never from clicks.
 * Pure: the Marketplaces page reads the data and passes it in.
 */

/** The sign-up "Where do you sell?" ids that are a marketplace Mastore connects, and which one. */
const SELLS_ON_CHANNEL: Readonly<Record<string, string>> = {
  ebay: "ebay",
  etsy: "etsy",
  amazon: "amazon",
  tiktok: "tiktok",
  depop: "depop",
  vinted: "vinted",
  website: "storefront",
};

/** A shop counts as connected once Mastore can talk to it. */
const CONNECTED = new Set(["healthy", "degraded"]);

export interface SetupAccount {
  readonly channel: string;
  readonly status: string;
  readonly syncEnabled: boolean;
  /** The account's import is queued or running. */
  readonly importing: boolean;
}

export interface SetupInput {
  /** What the seller ticked at sign-up, in the listed order. */
  readonly sellsOn: readonly string[];
  /** The marketplaces this workspace can connect today, with where connecting starts, in page order. */
  readonly connectable: readonly { readonly channel: string; readonly name: string; readonly href: string }[];
  readonly accounts: readonly SetupAccount[];
  /** Imported listings waiting for the quick check. */
  readonly waitingReview: number;
}

export type SetupStepKind = "connect" | "connect-any" | "review" | "sync";

export interface SetupStep {
  readonly key: string;
  readonly kind: SetupStepKind;
  /** The marketplace, for a connect step. */
  readonly channel: string | null;
  readonly title: string;
  readonly body: string;
  readonly minutes: number;
  readonly action: string;
  readonly href: string;
  readonly done: boolean;
}

/** Where the review and sync steps send the seller. */
export const REVIEW_HREF = "/app/catalogue/review";
export const SYNC_HREF = "#marketplace-list";
export const ADD_MARKETPLACE_HREF = "#add-marketplace";

function orList(words: readonly string[]): string {
  if (words.length < 2) return words.join("");
  return `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}

export function setupSteps(input: SetupInput): SetupStep[] {
  const connected = input.accounts.filter((a) => CONNECTED.has(a.status));
  const steps: SetupStep[] = [];
  const seen = new Set<string>();
  for (const id of input.sellsOn) {
    const channel = SELLS_ON_CHANNEL[id];
    const live = channel ? input.connectable.find((c) => c.channel === channel) : undefined;
    if (!live || seen.has(live.channel)) continue;
    seen.add(live.channel);
    steps.push({
      key: `connect-${live.channel}`,
      kind: "connect",
      channel: live.channel,
      title: `Connect ${live.name}`,
      body: "Sign in and press Allow. Your listings come in by themselves.",
      minutes: 2,
      action: "Connect",
      href: live.href,
      done: connected.some((a) => a.channel === live.channel),
    });
  }
  if (steps.length === 0)
    steps.push({
      key: "connect-any",
      kind: "connect-any",
      channel: null,
      title: "Connect your first marketplace",
      body: `${orList(input.connectable.map((c) => c.name))}.`,
      minutes: 2,
      action: "Connect",
      href: ADD_MARKETPLACE_HREF,
      done: connected.length > 0,
    });
  steps.push({
    key: "review",
    kind: "review",
    channel: null,
    title: "Check your imported listings",
    body: "We match the same item across your shops. Tick anything we weren't sure about.",
    minutes: 2,
    action: "Check",
    href: REVIEW_HREF,
    done: connected.length > 0 && input.waitingReview === 0 && !connected.some((a) => a.importing),
  });
  steps.push({
    key: "sync",
    kind: "sync",
    channel: null,
    title: "Turn on sync",
    body: "One switch. From then on, a sale anywhere updates everywhere.",
    minutes: 0.25,
    action: "Turn on",
    href: SYNC_HREF,
    done: connected.length > 0 && connected.every((a) => a.syncEnabled),
  });
  return steps;
}

/** Minutes for every step, rounded to the minute: the "about N minutes" on the welcome's last button. */
export function setupMinutes(steps: readonly Pick<SetupStep, "minutes">[]): number {
  return Math.round(steps.reduce((sum, s) => sum + s.minutes, 0));
}

/** Seconds the countdown starts from: every step's minutes added up. */
export function setupSeconds(steps: readonly Pick<SetupStep, "minutes">[]): number {
  return Math.round(steps.reduce((sum, s) => sum + s.minutes, 0) * 60);
}

/** Seconds left on the countdown, `elapsedMs` after setting up started. Never below zero. */
export function secondsLeft(totalSeconds: number, elapsedMs: number): number {
  return Math.max(0, totalSeconds - Math.max(0, Math.floor(elapsedMs / 1000)));
}

/**
 * The connect steps the welcome promises before any shop exists: one per live marketplace ticked, or
 * "connect your first", then the check and the switch. For the minutes on its last button.
 */
export function plannedSteps(sellsOn: readonly string[], connectable: SetupInput["connectable"]): SetupStep[] {
  return setupSteps({ sellsOn, connectable, accounts: [], waitingReview: 0 });
}
