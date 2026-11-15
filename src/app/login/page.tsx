import Link from "next/link";
import { AuthSent, AuthShell, authLabel, authLink, authNote } from "@/components/auth/AuthShell";
import { GoogleButton } from "@/components/auth/GoogleButton";
import { SrcCarrier } from "@/components/tracking/SrcCarrier";
import { Button, inputClass } from "@/components/ui";
import { cleanSource } from "@/domain/attribution";
import { googleSignInEnabled } from "@/lib/google-sign-in";
import { sendMagicLink, signInWithPassword } from "./actions";

export default async function LoginPage(props: PageProps<"/login">) {
  const sp = await props.searchParams;
  const sent = sp.sent === "1";
  const error = typeof sp.error === "string" ? sp.error : null;
  const next = typeof sp.next === "string" ? sp.next : "/app";
  // A new seller may press Continue with Google here, not on sign-up: keep where they came from.
  const src = cleanSource(sp.src);
  const google = !sent && (await googleSignInEnabled());

  return (
    <AuthShell title="Sign in" error={error}>
      <SrcCarrier />
      {sent ? (
        <AuthSent>Check your inbox and click the link. It is valid for one hour.</AuthSent>
      ) : (
        <>
          {google ? (
            <>
              <GoogleButton next={next} from="login" src={src} />
              <Divider>or use your email</Divider>
            </>
          ) : null}
          <form action={sendMagicLink} className={`${google ? "" : "mt-8 "}flex flex-col gap-2`}>
            <input type="hidden" name="next" value={next} />
            <label className={authLabel} htmlFor="email">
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
            <Button type="submit" className="mt-3 w-full">
              Email me a sign-in link
            </Button>
          </form>
        </>
      )}

      <Divider>or use a password</Divider>

      <form action={signInWithPassword} className="flex flex-col gap-2">
        <input type="hidden" name="next" value={next} />
        <label className={authLabel} htmlFor="pw-email">
          Email
        </label>
        <input id="pw-email" name="email" type="email" required autoComplete="email" className={inputClass} />
        <div className="mt-2 flex items-center justify-between">
          <label className={authLabel} htmlFor="password">
            Password
          </label>
          <Link href="/forgot" className={`t-small ${authLink}`}>
            Forgot it?
          </Link>
        </div>
        <input
          id="password"
          name="password"
          type="password"
          required
          autoComplete="current-password"
          className={inputClass}
        />
        <Button type="submit" tone="tertiary" className="mt-3 w-full">
          Sign in with password
        </Button>
      </form>
      <p className={authNote}>
        New to Mastore?{" "}
        <Link
          href={next.startsWith("/invite/") ? `/signup?next=${encodeURIComponent(next)}` : "/signup"}
          className={authLink}
        >
          Create an account
        </Link>
      </p>
    </AuthShell>
  );
}

function Divider({ children }: { children: string }) {
  return (
    <div className="my-8 flex items-center gap-3 t-small text-ink-3">
      <span className="h-px flex-1 bg-line" />
      {children}
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}
