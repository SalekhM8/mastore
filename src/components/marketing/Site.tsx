import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "@/components/brand/Logo";
import { SrcCarrier } from "@/components/tracking/SrcCarrier";
import { ButtonLink } from "@/components/ui";

const NAV = [
  { href: "/pricing", label: "Pricing" },
  { href: "/contact", label: "Contact" },
] as const;

/** The board's top navigation bar, as floating glass: content scrolls underneath it. */
export function SiteHeader() {
  return (
    <header className="sticky top-3 z-30 px-3 sm:top-4 sm:px-6">
      <div className="glass mx-auto flex h-16 w-full max-w-6xl items-center justify-between rounded-[20px] pr-3 pl-5">
        <Link href="/" aria-label="Mastore home">
          <Logo size={24} />
        </Link>
        <nav className="flex items-center gap-2 sm:gap-6">
          {NAV.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              className="hidden text-[15px] font-medium text-ink transition-colors hover:text-orange-600 sm:block"
            >
              {n.label}
            </Link>
          ))}
          <ButtonLink href="/login" tone="tertiary" size="sm">
            Sign in
          </ButtonLink>
          <ButtonLink href="/signup" size="sm" className="hidden sm:inline-flex">
            Start free
          </ButtonLink>
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="mt-20 border-t border-line">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-start justify-between gap-6 px-6 py-10">
        <div className="max-w-md">
          <Logo size={22} />
        </div>
        <nav className="flex flex-wrap gap-6 t-small font-medium text-ink-2">
          {[
            ["/pricing", "Pricing"],
            ["/privacy", "Privacy"],
            ["/terms", "Terms"],
            ["/contact", "Contact"],
          ].map(([href, label]) => (
            <Link key={href} href={href} className="hover:text-orange-600">
              {label}
            </Link>
          ))}
        </nav>
      </div>
    </footer>
  );
}

export function SiteShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-page">
      <SrcCarrier />
      <SiteHeader />
      <div className="flex-1">{children}</div>
      <SiteFooter />
    </div>
  );
}

/** A long-form legal or informational page. */
export function Prose({
  eyebrow,
  title,
  updated,
  bare = false,
  children,
}: {
  eyebrow: string;
  title: string;
  updated?: string;
  /** Without the site's header and footer: the phone app opens legal pages like this (no links to pricing). */
  bare?: boolean;
  children: ReactNode;
}) {
  const Shell = bare ? BareShell : SiteShell;
  return (
    <Shell>
      <article className="mx-auto w-full max-w-3xl px-6 pt-16 pb-8">
        <div className="t-small font-medium text-orange-600">{eyebrow}</div>
        <h1 className="t-h2 mt-2 text-ink">{title}</h1>
        {updated ? <p className="mt-3 t-small text-ink-3">Last updated {updated}</p> : null}
        <div className="mt-10 space-y-4 text-[16px] leading-7 text-ink-2 [&_a]:font-medium [&_a]:text-orange-600 [&_a]:underline [&_a]:underline-offset-4 [&_h2]:t-h4 [&_h2]:mt-10 [&_h2]:text-ink [&_strong]:text-ink [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-6">
          {children}
        </div>
      </article>
    </Shell>
  );
}

function BareShell({ children }: { children: ReactNode }) {
  return <div className="min-h-screen bg-page">{children}</div>;
}
