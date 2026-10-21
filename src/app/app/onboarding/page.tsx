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
        title="Name your workspace"
        description="You're not in any workspace yet. Name one to start your own, or open the invite link from your email to join someone else's."
      />
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Card>
        <form action={createWorkspace} className="flex flex-col gap-3">
          <label className={labelClass} htmlFor="name">
            Workspace name
          </label>
          <input
            id="name"
            name="name"
            required
            minLength={2}
            maxLength={60}
            placeholder="Northside Vintage"
            className={inputClass}
            aria-describedby="name-hint"
          />
          <p id="name-hint" className="t-small text-ink-2">
            Usually your shop name. You can change it later on the Team page.
          </p>
          <Button type="submit" className="mt-2 self-start">
            Create workspace
          </Button>
        </form>
      </Card>
    </div>
  );
}
