import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "@/components/brand/Logo";
import { labelClass, Notice } from "@/components/ui";
import { IconCheck } from "@/components/ui/icons";

/**
 * Every sign-in, sign-up and password page. On wide screens the board's orange banner sits beside the
 * form; on phones only the form shows.
 */
export function AuthShell({ title, error, children }: { title: string; error?: string | null; children: ReactNode }) {
  return (
    <main className="flex min-h-screen bg-page">
      <section className="hidden flex-1 p-4 lg:flex">
        <div className="cta-banner cta-curve flex w-full flex-col justify-between p-12">
          <Link href="/" className="relative z-10 w-fit rounded-[14px] bg-cream px-4 py-2.5">
            <Logo size={22} />
          </Link>
          <div className="relative z-10 max-w-lg">
            <h2 className="t-h1">
              List once.
              <br />
              Sell <span className="font-bold italic">everywhere.</span>
            </h2>
            <ul className="mt-8 space-y-3 text-[17px] text-cream">
              {[
                "One product form for eBay, Amazon, TikTok Shop, Etsy and Depop",
                "A sale anywhere updates stock everywhere in seconds",
                "Prices, photos, returns and removals from one place",
              ].map((t) => (
                <li key={t} className="flex gap-3">
                  <IconCheck size={22} className="mt-0.5 flex-none text-white" />
                  {t}
                </li>
              ))}
            </ul>
          </div>
          <p className="relative z-10 t-small text-cream">Made in Birmingham for UK sellers.</p>
        </div>
      </section>

      <section className="flex w-full items-center justify-center px-4 py-12 lg:w-[560px] lg:flex-none">
        <div className="w-full max-w-[400px]">
          <Link href="/" className="mb-10 inline-block lg:hidden">
            <Logo size={26} />
          </Link>
          <h1 className="t-h3 text-ink">{title}</h1>
          {error ? (
            <div className="mt-5">
              <Notice kind="error">{error}</Notice>
            </div>
          ) : null}
          {children}
        </div>
      </section>
    </main>
  );
}

export const authLabel = labelClass;
export const authLink = "font-semibold text-orange-600 underline-offset-4 hover:underline";
export const authNote = "mt-6 t-small text-ink-2";

/** "Check your inbox" message. */
export function AuthSent({ children }: { children: ReactNode }) {
  return <div className="mt-6">{<Notice kind="info">{children}</Notice>}</div>;
}
