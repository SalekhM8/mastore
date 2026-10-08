import { redirect } from "next/navigation";
import { AuthShell, authLabel } from "@/components/auth/AuthShell";
import { Button, inputClass } from "@/components/ui";
import { PASSWORD_MIN } from "@/lib/auth-forms";
import { currentUser } from "@/lib/supabase/server";
import { setPassword } from "./actions";

export default async function PasswordPage(props: PageProps<"/account/password">) {
  const user = await currentUser();
  if (!user) redirect("/login?next=%2Faccount%2Fpassword");
  const sp = await props.searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  return (
    <AuthShell title="Set a password" error={error}>
      <p className="mt-2 text-ink-2">For {user.email}. You can sign in with it from now on.</p>
      <form action={setPassword} className="mt-8 flex flex-col gap-2">
        <label className={`${authLabel} mt-2 first-of-type:mt-0`} htmlFor="password">
          New password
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
        <label className={`${authLabel} mt-2 first-of-type:mt-0`} htmlFor="confirm">
          Repeat it
        </label>
        <input
          id="confirm"
          name="confirm"
          type="password"
          required
          minLength={PASSWORD_MIN}
          autoComplete="new-password"
          className={inputClass}
        />
        <Button type="submit" className="mt-3 w-full">
          Save password
        </Button>
      </form>
    </AuthShell>
  );
}
