import { cookies } from "next/headers";
import Link from "next/link";
import { AuthSent, AuthShell, authLabel, authLink, authNote } from "@/components/auth/AuthShell";
import { GoogleButton } from "@/components/auth/GoogleButton";
import { SrcCarrier } from "@/components/tracking/SrcCarrier";
import { Button, inputClass } from "@/components/ui";
import { cleanSource } from "@/domain/attribution";
import { PASSWORD_MIN } from "@/lib/auth-forms";
import { googleSignInEnabled } from "@/lib/google-sign-in";
import { PENDING_CONNECT_COOKIE } from "@/lib/pending-connect";
import { signUp } from "./actions";

export default async function SignUpPage(props: PageProps<"/signup">) {
  const sp = await props.searchParams;
  const sent = sp.sent === "1" ? ((await cookies()).get("mastore_sent_to")?.value ?? "your email address") : null;
  // A shop install from a marketplace's app store waits in a cookie in this browser.
  const waitingShop = Boolean((await cookies()).get(PENDING_CONNECT_COOKIE)?.value);
  const error = typeof sp.error === "string" ? sp.error : null;
  const src = cleanSource(sp.src);
  // Only a team invite link may follow sign-up; everyone else names their workspace next.
  const next = typeof sp.next === "string" && /^\/invite\/[A-Za-z0-9_-]{20,}$/.test(sp.next) ? sp.next : null;
  const google = !sent && (await googleSignInEnabled());
  return (
    <AuthShell title="Create your account" error={error}>
      <SrcCarrier />
      {sp.connect === "tiktok" && !sent ? (
        <p className="mt-4 rounded-[var(--radius-field)] bg-orange-100 px-4 py-3 text-[15px] text-ink">
          Your TikTok Shop is ready to connect. Create your Mastore account to finish, it takes a minute. Keep this
          browser open until you have clicked the link in our email. Already have one?{" "}
          <Link href="/login" className={authLink}>
            Sign in
          </Link>
          .
        </p>
      ) : null}
      {sent ? (
        <AuthSent>
          We sent a confirmation link to {sent}. Click it to finish. It is valid for one hour.
          {waitingShop
            ? " Open it on this device and in this browser: that is where your TikTok Shop is waiting to connect."
            : ""}
        </AuthSent>
      ) : (
        <>
          {google ? (
            <>
              <GoogleButton next={next ?? "/app/onboarding"} from="signup" src={src} />
              <div className="my-8 flex items-center gap-3 t-small text-ink-3">
                <span className="h-px flex-1 bg-line" />
                or use your email
                <span className="h-px flex-1 bg-line" />
              </div>
            </>
          ) : null}
          <form action={signUp} className={`${google ? "" : "mt-8 "}flex flex-col gap-2`}>
            {src ? <input type="hidden" name="src" value={src} /> : null}
            {next ? <input type="hidden" name="next" value={next} /> : null}
            <label className={`${authLabel} mt-2 first-of-type:mt-0`} htmlFor="email">
              Email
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
            <label className={`${authLabel} mt-2 first-of-type:mt-0`} htmlFor="password">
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
            <span className="t-small text-ink-3">At least {PASSWORD_MIN} characters. A sentence works well.</span>
            <Button type="submit" className="mt-3 w-full">
              Create account
            </Button>
            <p className="mt-2 t-small text-ink-3">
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
        </>
      )}
      <p className={authNote}>
        Already have an account?{" "}
        <Link href={next ? `/login?next=${encodeURIComponent(next)}` : "/login"} className={authLink}>
          Sign in
        </Link>
      </p>
    </AuthShell>
  );
}
