import Link from "next/link";
import { AuthShell, authLabel, authLink } from "@/components/auth/AuthShell";
import { Button, inputClass } from "@/components/ui";
import { requestPasswordReset } from "./actions";

export default async function ForgotPage(props: PageProps<"/forgot">) {
  const sp = await props.searchParams;
  const sent = sp.sent === "1";
  const error = typeof sp.error === "string" ? sp.error : null;
  return (
    <AuthShell title="Reset your password" error={error}>
      {sent ? (
        <p className="mt-6 rounded-xl border border-structural/40 bg-structural/15 px-4 py-3 text-sm text-structural-200">
          If that address has an account, a reset link is on its way. It is valid for one hour.
        </p>
      ) : (
        <form action={requestPasswordReset} className="mt-6 flex flex-col gap-3">
          <label className={authLabel} htmlFor="email">
            Email
          </label>
          <input id="email" name="email" type="email" required autoComplete="email" className={inputClass} />
          <Button type="submit" className="mt-1">
            Email me a reset link
          </Button>
        </form>
      )}
      <p className="mt-6 text-sm text-bone/70">
        <Link href="/login" className={authLink}>
          Back to sign in
        </Link>
      </p>
    </AuthShell>
  );
}
