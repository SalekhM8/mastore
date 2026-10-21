import Link from "next/link";
import { AuthShell } from "@/components/auth/AuthShell";
import { Button } from "@/components/ui";
import { env } from "@/lib/env";
import { ANSWERS, readFeedback } from "@/lib/feedback-token";
import { AutoSubmit } from "./AutoSubmit";
import { saveAnswer } from "./actions";

export const metadata = { title: "Thanks" };

const LABEL: Record<string, string> = {
  very: "Very disappointed",
  somewhat: "Somewhat disappointed",
  not: "Not disappointed",
  price: "The price",
  missing: "Something I need is missing",
  bug: "Something didn't work",
  not_needed: "I didn't really need it",
};

export default async function FeedbackPage(props: PageProps<"/feedback">) {
  const sp = await props.searchParams;
  const token = typeof sp.t === "string" ? sp.t : "";
  const answer = typeof sp.a === "string" ? sp.a : "";
  const saved = sp.saved === "1";
  if (sp.invalid === "1") {
    return (
      <AuthShell title="Your answer wasn't saved">
        <p className="mt-4 text-ink-2">
          The link in the email has expired or was changed. If you'd like to tell us anything, just reply to the email.
        </p>
      </AuthShell>
    );
  }
  const claims = readFeedback(env().OAUTH_STATE_SECRET, token);
  if (!claims || !ANSWERS[claims.q].includes(answer)) {
    return (
      <AuthShell title="That link has expired">
        <p className="mt-4 text-ink-2">
          Thanks for trying. If you'd like to tell us anything, just reply to the email.
        </p>
      </AuthShell>
    );
  }
  const question =
    claims.q === "disappointment"
      ? "How would you feel if you could no longer use Mastore?"
      : "What was the main reason you didn't continue?";
  return (
    <AuthShell title={saved ? "Thank you" : "Saving your answer…"}>
      <p className="mt-4 text-ink-2">{question}</p>
      <form action={saveAnswer} className="mt-5 flex flex-col gap-2">
        <input type="hidden" name="t" value={token} />
        {saved ? null : (
          <>
            <input type="hidden" name="a" value={answer} />
            <AutoSubmit />
          </>
        )}
        {ANSWERS[claims.q].map((a) => (
          <Button
            key={a}
            type="submit"
            name="a"
            value={a}
            tone={a === answer ? "primary" : "secondary"}
            className="w-full justify-start"
          >
            {LABEL[a]}
          </Button>
        ))}
      </form>
      <p className="mt-6 t-small text-ink-2">
        {saved ? "Saved. Tap another answer to change it. " : ""}
        Anything else? Reply to the email; Salekh reads every one.{" "}
        <Link href="/" className="font-semibold text-orange-600">
          mastorehq.com
        </Link>
      </p>
    </AuthShell>
  );
}
