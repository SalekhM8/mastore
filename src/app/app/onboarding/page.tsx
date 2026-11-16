import { redirect } from "next/navigation";
import { Button, Card, inputClass, labelClass, Notice, PageHeader } from "@/components/ui";
import { firstWorkspace } from "@/lib/workspace";
import { createWorkspace } from "./actions";

export default async function OnboardingPage(props: PageProps<"/app/onboarding">) {
  // A seller who already has a workspace never names another one here.
  if (await firstWorkspace()) redirect("/app");
  const sp = await props.searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  return (
    <div className="mx-auto max-w-md">
      <PageHeader
        eyebrow="Welcome"
        title="Set up your shop"
        description="Two details and you're in. Joining someone else's shop instead? Open the invite link from your email."
      />
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Card>
        <form action={createWorkspace} className="flex flex-col gap-3">
          <label className={labelClass} htmlFor="name">
            Shop name
          </label>
          <input
            id="name"
            name="name"
            required
            minLength={2}
            maxLength={60}
            autoComplete="organization"
            placeholder="Northside Vintage"
            className={inputClass}
            aria-describedby="name-hint"
          />
          <p id="name-hint" className="t-small text-ink-2">
            The name you sell under. You can change it later.
          </p>
          <label className={`${labelClass} mt-2`} htmlFor="phone">
            Mobile number
          </label>
          <input
            id="phone"
            name="phone"
            type="tel"
            inputMode="tel"
            required
            maxLength={24}
            autoComplete="tel"
            placeholder="07700 900123"
            className={inputClass}
            aria-describedby="phone-hint"
          />
          <p id="phone-hint" className="t-small text-ink-2">
            So we can call or WhatsApp you to help get your shops connected, and reach you fast if a marketplace
            connection needs attention. Never shared and never used for adverts.
          </p>
          <Button type="submit" className="mt-2 self-start">
            Continue
          </Button>
        </form>
      </Card>
    </div>
  );
}
