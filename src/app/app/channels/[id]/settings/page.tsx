import { notFound } from "next/navigation";
import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { Button, ButtonLink, Card, inputClass, labelClass, Notice, PageHeader } from "@/components/ui";
import { getChannelAccount } from "@/db/channel-accounts";
import { CHANNEL_LABEL } from "@/jobs/connectors";
import { instantUpdatesText, shopSettingsForm } from "@/lib/shop-settings";
import { requireWorkspace } from "@/lib/workspace";
import { saveShopDefaults } from "./actions";

export default async function ShopSettingsPage(props: PageProps<"/app/channels/[id]/settings">) {
  const { workspace, role } = await requireWorkspace();
  const { id } = await props.params;
  const sp = await props.searchParams;
  const row = await getChannelAccount(id);
  if (!row || row.workspace_id !== workspace.id) notFound();
  const d = (row.account_settings.defaults ?? {}) as Record<string, string>;
  const error = typeof sp.error === "string" ? sp.error : null;
  const welcome = sp.welcome === "1";
  const next = typeof sp.next === "string" ? sp.next : "";
  const instant = instantUpdatesText(row.channel, row.account_settings);
  const instantOn = instant?.startsWith("On") ?? false;
  const label = CHANNEL_LABEL[row.channel];
  const field = (fid: string, text: string, control: React.ReactNode, hint?: string) => (
    <div className="flex flex-col gap-1">
      <label className={labelClass} htmlFor={fid}>
        {text}
      </label>
      {control}
      {hint ? <span className="t-small text-ink-2">{hint}</span> : null}
    </div>
  );
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        eyebrow={`${label} · ${row.display_name}`}
        title="Shop settings"
        description="Answered once for this shop. Every product you publish here uses them, so you never repeat them."
      />
      <ClearMessageParams />
      {welcome ? (
        <Notice>{`${label} is connected. Two minutes here and every product is ready to publish.`}</Notice>
      ) : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Card>
        <form action={saveShopDefaults} className="flex flex-col gap-5">
          <input type="hidden" name="accountId" value={row.id} />
          <input type="hidden" name="next" value={next} />
          {shopSettingsForm(row.channel, label, d).map((section, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the sections are fixed for a marketplace
            <div key={i} className={`flex flex-col gap-4 ${i > 0 ? "border-t border-line pt-5" : ""}`}>
              {section.intro ? <p className="t-small text-ink-2">{section.intro}</p> : null}
              {section.fields.map((f) =>
                field(
                  f.name,
                  f.label,
                  f.kind === "select" ? (
                    <select
                      id={f.name}
                      name={f.name}
                      defaultValue={f.value}
                      required={f.required}
                      className={inputClass}
                    >
                      {(f.options ?? []).map(([v, t]) => (
                        <option key={v} value={v}>
                          {t}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id={f.name}
                      name={f.name}
                      defaultValue={f.value}
                      placeholder={f.placeholder}
                      required={f.required}
                      inputMode={f.kind === "decimal" ? "decimal" : f.kind === "number" ? "numeric" : undefined}
                      {...(f.kind === "number" ? { type: "number", min: 0, max: 50 } : {})}
                      className={inputClass}
                    />
                  ),
                  f.hint,
                ),
              )}
              {section.outro ? <p className="t-small text-ink-2">{section.outro}</p> : null}
            </div>
          ))}
          <div>
            <Button type="submit">Save</Button>
          </div>
        </form>
      </Card>
      {row.channel === "ebay" ? (
        <Card className="mt-6">
          <h2 className="text-[17px] font-semibold text-ink">Instant updates from eBay</h2>
          <p className="mt-1 text-ink-2">{instant}</p>
          {role === "owner" ? (
            <ButtonLink href={`/connect/instant?account=${row.id}`} tone="secondary" className="mt-4">
              {instantOn ? "Renew with eBay" : "Turn on with eBay"}
            </ButtonLink>
          ) : (
            <p className="mt-2 t-small text-ink-3">Only the workspace owner can turn this on.</p>
          )}
        </Card>
      ) : null}
      <p className="mt-6 t-small">
        <a href="/app/channels" className="font-semibold text-orange-600 underline-offset-4 hover:underline">
          Back to Marketplaces
        </a>
      </p>
    </div>
  );
}
