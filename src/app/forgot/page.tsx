import Link from "next/link";
import { AuthSent, AuthShell, authLabel, authLink, authNote } from "@/components/auth/AuthShell";
import { Button, inputClass } from "@/components/ui";
import { requestPasswordReset } from "./actions";

export default async function ForgotPage(props: PageProps<"/forgot">) {
  const sp = await props.searchParams;
  const sent = sp.sent === "1";
  const error = typeof sp.error === "string" ? sp.error : null;
  return (
    <AuthShell title="Reset your password" error={error}>
      {sent ? (
        <AuthSent>If that address has an account, a reset link is on its way. It is valid for one hour.</AuthSent>
      ) : (
        <form action={requestPasswordReset} className="mt-8 flex flex-col gap-2">
          <label className={`${authLabel} mt-2 first-of-type:mt-0`} htmlFor="email">
            Email
          </label>
          <input id="email" name="email" type="email" required autoComplete="email" className={inputClass} />
          <Button type="submit" className="mt-3 w-full">
            Email me a reset link
          </Button>
        </form>
      )}
      <p className={authNote}>
        <Link href="/login" className={authLink}>
          Back to sign in
        </Link>
      </p>
    </AuthShell>
  );
}
