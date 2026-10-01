import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "@/components/brand/Logo";
import { labelClass, Notice } from "@/components/ui";

/** The dark card every sign-in, sign-up and password page sits in. */
export function AuthShell({ title, error, children }: { title: string; error?: string | null; children: ReactNode }) {
  return (
    <main className="naval-scene flex min-h-screen items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-6 flex justify-center">
          <Link href="/">
            <Logo size={26} tone="optical" />
          </Link>
        </div>
        <div className="glass-dark p-7 text-bone">
          <div className="eyebrow text-structural">The commerce headquarters</div>
          <h1 className="font-display mt-2 text-4xl text-optical">{title}</h1>
          {error ? (
            <div className="mt-4">
              <Notice kind="error">{error}</Notice>
            </div>
          ) : null}
          {children}
        </div>
        <p className="mt-6 text-center text-xs text-bone/50">
          <span className={labelClass} style={{ color: "inherit" }}>
            See the whole market. Move first.
          </span>
        </p>
      </div>
    </main>
  );
}

export const authLabel = "text-sm font-medium text-bone";
export const authLink = "text-sm text-structural-200 underline-offset-4 hover:underline";
