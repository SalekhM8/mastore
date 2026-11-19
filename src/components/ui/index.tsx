import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { CHANNEL_NAME, channelName } from "@/domain/channels/names";
import { IconArrowDown, IconArrowUp, IconBox } from "./icons";
import { SubmitButton } from "./SubmitButton";

/**
 * Shared primitives, one per component on the style guide. Keep them dumb: layout and tone only, no data.
 * Specs and sources: docs/design/mastore-design-system.md. The classes live in src/app/globals.css.
 */

type Tone = "primary" | "secondary" | "tertiary" | "danger" | "cream";

function buttonClass(tone: Tone, size: "sm" | "md", className: string) {
  return `btn btn-${tone} ${size === "sm" ? "btn-sm" : ""} ${className}`;
}

export function Button({
  tone = "primary",
  size = "md",
  className = "",
  pending,
  ...props
}: ComponentProps<"button"> & { tone?: Tone; size?: "sm" | "md"; pending?: ReactNode }) {
  // Every submit button shows when its form is working and cannot be pressed twice.
  if (props.type === "submit")
    return <SubmitButton {...props} pending={pending} className={buttonClass(tone, size, className)} />;
  return <button {...props} className={buttonClass(tone, size, className)} />;
}

export function ButtonLink({
  tone = "primary",
  size = "md",
  className = "",
  ...props
}: ComponentProps<typeof Link> & { tone?: Tone; size?: "sm" | "md" }) {
  return <Link {...props} className={buttonClass(tone, size, className)} />;
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string; strong?: boolean }) {
  return <div className={`card p-6 ${className}`}>{children}</div>;
}

export function PageHeader({
  title,
  eyebrow,
  actions,
  description,
}: {
  title: ReactNode;
  eyebrow?: string;
  actions?: ReactNode;
  description?: ReactNode;
}) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow ? <div className="t-small font-medium text-orange-600">{eyebrow}</div> : null}
        <h1 className="t-h3 mt-1 text-ink">{title}</h1>
        {description ? <p className="mt-2 max-w-2xl text-ink-2">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** Section heading inside a page (H4 on the board). */
export function SectionTitle({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 className="t-h4 text-ink">{children}</h2>
      {actions}
    </div>
  );
}

export function Stat({
  label,
  value,
  href,
  icon,
  change,
  tone = "default",
}: {
  label: string;
  value: string | number;
  href?: string;
  icon?: ReactNode;
  /** Percentage change, shown green up or red down as on the board. */
  change?: number;
  tone?: "default" | "warn" | "bad";
}) {
  const v = tone === "bad" ? "text-bad-ink" : tone === "warn" ? "text-warn-ink" : "text-ink";
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="t-small text-ink-2">{label}</div>
        {icon ? <span className="text-orange-600">{icon}</span> : null}
      </div>
      <div className={`tnum mt-1 text-[32px] leading-10 font-semibold tracking-[-0.02em] ${v}`}>{value}</div>
      {change !== undefined ? (
        <div
          className={`t-small mt-1 inline-flex items-center gap-1 font-medium ${change >= 0 ? "text-ok" : "text-bad-ink"}`}
        >
          {change >= 0 ? <IconArrowUp size={14} /> : <IconArrowDown size={14} />}
          {change >= 0 ? "+" : ""}
          {change}%
        </div>
      ) : null}
    </>
  );
  return href ? (
    <Link href={href} className="card lift block p-5">
      {body}
    </Link>
  ) : (
    <div className="card p-5">{body}</div>
  );
}

export function Notice({ kind = "ok", children }: { kind?: "ok" | "error" | "info"; children: ReactNode }) {
  const tone =
    kind === "error"
      ? "bg-bad-tint text-bad-ink"
      : kind === "info"
        ? "bg-orange-100 text-ink"
        : "bg-ok-tint text-ok-ink";
  const dot = kind === "error" ? "bg-bad" : kind === "info" ? "bg-orange-600" : "bg-ok";
  return (
    <p
      role={kind === "error" ? "alert" : "status"}
      className={`mb-4 flex items-start gap-3 rounded-[var(--radius-field)] px-4 py-3 text-[15px] ${tone}`}
    >
      <span className={`mt-2 h-2 w-2 flex-none rounded-full ${dot}`} aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

export type BadgeTone = "neutral" | "ok" | "warn" | "bad" | "orange" | "muted" | "yellow";

/** The board's status pills: tinted fill, coloured dot, matching text. */
export function Badge({
  children,
  tone = "neutral",
  dot = true,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  dot?: boolean;
}) {
  const t = {
    neutral: ["bg-sunk text-ink-2", "bg-muted-dot"],
    muted: ["bg-sunk text-ink-3", "bg-ink-4"],
    ok: ["bg-ok-tint text-ok-ink", "bg-ok"],
    warn: ["bg-warn-tint text-warn-ink", "bg-warn"],
    bad: ["bg-bad-tint text-bad-ink", "bg-bad"],
    orange: ["bg-orange-100 text-orange-600", "bg-orange-600"],
    yellow: ["bg-orange-100 text-orange-600", "bg-orange-600"],
  }[tone];
  return (
    <span className={`tag ${t[0]}`}>
      {dot ? <span className={`tag-dot ${t[1]}`} aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

const CHANNEL_GLYPH: Record<string, ReactNode> = {
  ebay: (
    <span className="font-bold tracking-[-0.06em]">
      <span className="text-[#E53238]">e</span>
      <span className="text-[#0064D2]">b</span>
      <span className="text-[#F5AF02]">a</span>
      <span className="text-[#86B817]">y</span>
    </span>
  ),
  amazon: <span className="font-bold text-ink">a</span>,
  tiktok: <span className="font-bold text-ink">♪</span>,
  etsy: <span className="font-serif font-bold text-[#F1641E]">E</span>,
  depop: <span className="font-bold text-[#FF2300]">d</span>,
  onbuy: <span className="font-bold text-ink">O</span>,
  storefront: <span className="font-bold tracking-[-0.04em] text-ink">W</span>,
  shopify: <span className="font-bold text-ink">S</span>,
  woocommerce: <span className="font-bold tracking-[-0.06em] text-ink">WC</span>,
};

/** A marketplace chip: the icon-only square from the product table, or the labelled chip from Tags. */
export function ChannelChip({ channel, label = false }: { channel: string; label?: boolean }) {
  const glyph = CHANNEL_GLYPH[channel] ?? (
    <span className="font-bold text-ink">{channel.slice(0, 1).toUpperCase()}</span>
  );
  const name = CHANNEL_NAME[channel] ?? channel;
  return label ? (
    <span className="tag border border-line bg-surface text-ink">
      <span aria-hidden="true">{glyph}</span>
      {name}
    </span>
  ) : (
    <span
      title={name}
      className="inline-flex h-8 w-8 items-center justify-center rounded-[9px] border border-line bg-sunk text-[13px]"
    >
      <span aria-hidden="true">{glyph}</span>
      <span className="sr-only">{name}</span>
    </span>
  );
}

export { channelName };

export const inputClass = "field";

export const labelClass = "t-small font-medium text-ink";

/** Field wrapper: label above, hint or error below, as on the board. */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className={`${labelClass} ${error ? "text-bad-ink" : ""} block`}>
        {label}
      </label>
      {children}
      {error ? (
        <p className="t-small text-bad-ink">{error}</p>
      ) : hint ? (
        <p className="t-small text-ink-3">{hint}</p>
      ) : null}
    </div>
  );
}

export function Table({ children }: { children: ReactNode }) {
  return (
    <div className="frame overflow-x-auto">
      <table className="w-full text-[15px]">{children}</table>
    </div>
  );
}

export function Th({ children, className = "" }: { children?: ReactNode; className?: string }) {
  return (
    <th
      className={`border-b border-line bg-sunk px-4 py-3 text-left text-[14px] font-medium whitespace-nowrap text-ink ${className}`}
    >
      {children}
    </th>
  );
}

export function Td({ children, className = "" }: { children?: ReactNode; className?: string }) {
  return <td className={`border-b border-line/70 px-4 py-3.5 align-middle ${className}`}>{children}</td>;
}

/** Empty state: line icon, title, one line of help, one action. */
export function Empty({
  children,
  title,
  action,
  icon,
}: {
  children?: ReactNode;
  title?: string;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="card flex flex-col items-center px-6 py-12 text-center">
      <span className="text-ink-3">{icon ?? <IconBox size={40} />}</span>
      {title ? <div className="mt-4 text-[17px] font-semibold text-ink">{title}</div> : null}
      {children ? <div className="mt-2 max-w-md text-[15px] text-ink-3">{children}</div> : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

/** The orange "List once. Sell everywhere." banner. */
export function CtaBanner({
  eyebrow,
  title,
  body,
  action,
}: {
  eyebrow?: string;
  title: ReactNode;
  body?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="cta-banner cta-curve px-8 py-10 sm:px-12 sm:py-12">
      <div className="relative z-10 max-w-2xl">
        {eyebrow ? <div className="t-small font-medium text-cream">{eyebrow}</div> : null}
        <h2 className="t-h2 mt-2 [&_.em]:text-white">{title}</h2>
        {body ? <p className="mt-3 text-[17px] text-cream">{body}</p> : null}
        {action ? <div className="mt-7">{action}</div> : null}
      </div>
    </section>
  );
}
