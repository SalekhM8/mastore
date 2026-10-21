import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { CopyText } from "@/components/app/CopyText";
import { Button, ButtonLink, Card, Notice, PageHeader, SectionTitle } from "@/components/ui";
import { assistantEverConnected } from "@/db/account";
import { ownerEmail } from "@/db/team";
import { currentPlan } from "@/domain/billing";
import { hasFeature, PLANS, planFor } from "@/domain/plans";
import { env } from "@/lib/env";
import { requireWorkspace } from "@/lib/workspace";
import { disconnectAssistants } from "./actions";

const ASK = [
  "List the blue mug on eBay, Etsy and TikTok at £18, I have 6.",
  "What sold this week, and which marketplace made the most?",
  "I broke the last vase, set it to 0.",
  "Take 10% off anything that hasn't sold in 30 days, on Etsy only.",
  "Any returns waiting? Put the unopened ones back on sale.",
];

export default async function AssistantsPage(props: PageProps<"/app/assistants">) {
  const { workspace, billing, role } = await requireWorkspace();
  const plan = currentPlan(billing);
  const allowed = hasFeature(plan, "assistants");
  const owner = role === "owner";
  // Only an owner can connect an assistant; a member is told who to ask instead of shown the steps.
  const ask = owner ? null : ((await ownerEmail(workspace.id)) ?? "the workspace owner");
  const signedOut = !allowed && (await assistantEverConnected(workspace.id));
  const sp = await props.searchParams;
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const url = `${env().APP_URL.replace(/\/$/, "")}/api/mcp`;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow="Account"
        title="AI assistants"
        description="Run Mastore from Claude or ChatGPT: add and publish products, change stock and prices, check sales and returns, all from a chat."
      />
      <ClearMessageParams />
      {notice ? <Notice>{notice}</Notice> : null}
      {allowed ? null : (
        <Card className="mb-8">
          <h2 className="text-[17px] font-semibold text-ink">Included with {planFor("assistants").name} and Pro</h2>
          <p className="mt-1 text-ink-2">
            This workspace is on {PLANS[plan].name}. Move up to run Mastore from Claude or ChatGPT.
            {signedOut ? " Any assistant connected before has been signed out." : ""}
          </p>
          {owner ? (
            <ButtonLink href="/app/billing" className="mt-4">
              See plans
            </ButtonLink>
          ) : (
            <p className="mt-4 t-small text-ink-2">Ask {ask} to upgrade.</p>
          )}
        </Card>
      )}

      {owner ? (
        <>
          <Card>
            <h2 className="text-[17px] font-semibold text-ink">Your connector address</h2>
            <p className="mt-1 mb-3 text-ink-2">
              Paste this into Claude or ChatGPT when you add Mastore as a connector.
            </p>
            <CopyText value={url} />
          </Card>

          <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-2">
            <Card>
              <h2 className="text-[17px] font-semibold text-ink">Claude</h2>
              <ol className="mt-3 flex list-decimal flex-col gap-2 pl-5 text-[15px] text-ink-2">
                <li>In Claude, open Settings, then Connectors.</li>
                <li>Choose Add custom connector. Name it Mastore and paste the address above.</li>
                <li>Press Connect, sign in to Mastore if asked, then press Allow.</li>
                <li>In a chat, turn Mastore on from the tools menu and ask away.</li>
              </ol>
            </Card>
            <Card>
              <h2 className="text-[17px] font-semibold text-ink">ChatGPT</h2>
              <ol className="mt-3 flex list-decimal flex-col gap-2 pl-5 text-[15px] text-ink-2">
                <li>In ChatGPT, open Settings, then Apps and connectors.</li>
                <li>Under Advanced settings, turn on Developer mode if your plan needs it.</li>
                <li>Create a connector: name it Mastore, paste the address above, choose OAuth.</li>
                <li>Press Connect, sign in to Mastore if asked, then press Allow.</li>
              </ol>
            </Card>
          </div>
        </>
      ) : (
        <Card>
          <h2 className="text-[17px] font-semibold text-ink">Connecting is up to the owner</h2>
          <p className="mt-1 text-ink-2">
            Only the workspace owner can connect Claude or ChatGPT to Mastore. Ask {ask} if you would like it set up.
          </p>
        </Card>
      )}

      <div className="mt-10">
        <SectionTitle>Try asking</SectionTitle>
      </div>
      <Card>
        <ul className="flex flex-col gap-2 text-[15px] text-ink-2">
          {ASK.map((a) => (
            <li key={a}>“{a}”</li>
          ))}
        </ul>
        <p className="mt-4 t-small text-ink-2">
          The assistant asks you before it removes a product or ends listings. Photos need to be links, or add them on
          the product in Mastore.
        </p>
      </Card>

      <div className="mt-10">
        <SectionTitle>Disconnect</SectionTitle>
      </div>
      <Card>
        <p className="text-ink-2">
          Signs every connected assistant out of Mastore at once. Your products and marketplaces are not touched.
        </p>
        {role === "owner" ? (
          <form action={disconnectAssistants} className="mt-4">
            <Button type="submit" tone="danger" size="sm">
              Disconnect AI assistants
            </Button>
          </form>
        ) : (
          <p className="mt-4 t-small text-ink-2">Only the workspace owner can do this.</p>
        )}
      </Card>
    </div>
  );
}
