import Link from "next/link";
import { AuthShell, authLabel, authLink } from "@/components/auth/AuthShell";
import { Button, inputClass } from "@/components/ui";
import { PASSWORD_MIN } from "@/lib/auth-forms";
import { signUp } from "./actions";

export default async function SignUpPage(props: PageProps<"/signup">) {
  const sp = await props.searchParams;
  const sent = typeof sp.sent === "string" ? sp.sent : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  return (
    <AuthShell title="Create your account" error={error}>
      {sent ? (
        <p className="mt-6 rounded-xl border border-structural/40 bg-structural/15 px-4 py-3 text-sm text-structural-200">
          We sent a confirmation link to {sent}. Click it to finish. It is valid for one hour.
        </p>
      ) : (
        <form action={signUp} className="mt-6 flex flex-col gap-3">
          <label className={authLabel} htmlFor="email">
            Work email
          </label>
          <input
            id="email"
            name="email"
            type="email"
            required
            autoComplete="email"
            className={inputClass}
            placeholder="you@shop.co.uk"
          />
          <label className={authLabel} htmlFor="password">
            Password
          </label>
          <input
            id="password"
            name="password"
            type="password"
            required
            minLength={PASSWORD_MIN}
            autoComplete="new-password"
            className={inputClass}
          />
          <span className="text-xs text-bone/60">At least {PASSWORD_MIN} characters. A sentence works well.</span>
          <Button type="submit" className="mt-1">
            Create account
          </Button>
          <p className="mt-2 text-xs text-bone/60">
            By continuing you agree to the{" "}
            <Link href="/terms" className={authLink}>
              terms
            </Link>{" "}
            and{" "}
            <Link href="/privacy" className={authLink}>
              privacy policy
            </Link>
            .
          </p>
        </form>
      )}
      <p className="mt-6 text-sm text-bone/70">
        Already have an account?{" "}
        <Link href="/login" className={authLink}>
          Sign in
        </Link>
      </p>
    </AuthShell>
  );
}
