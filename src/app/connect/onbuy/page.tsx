import { Button, Card, inputClass, labelClass, Notice, PageHeader } from "@/components/ui";
import { requireWorkspace } from "@/lib/workspace";
import { connectOnBuy } from "./actions";

/** OnBuy has no OAuth: the seller pastes the keys from Seller Control Panel → Settings → API. */
export default async function ConnectOnBuyPage(props: PageProps<"/connect/onbuy">) {
  await requireWorkspace();
  const sp = await props.searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  const field = (id: string, label: string, hint: string, type = "text") => (
    <div className="flex flex-col gap-1">
      <label className={labelClass} htmlFor={id}>
        {label}
      </label>
      <input id={id} name={id} type={type} required autoComplete="off" spellCheck={false} className={inputClass} />
      <span className="text-xs text-ink-muted">{hint}</span>
    </div>
  );
  return (
    <div className="mx-auto max-w-xl">
      <PageHeader
        eyebrow="Connections"
        title="Connect OnBuy"
        description="OnBuy gives each seller API keys instead of a sign-in. Find them in Seller Control Panel → Settings → API."
      />
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Card strong>
        <form action={connectOnBuy} className="flex flex-col gap-4">
          {field("sellerId", "Seller ID", "The number shown at the top of the API settings page.")}
          {field("consumerKey", "Consumer key", "Copied from the API settings page.")}
          {field("secretKey", "Secret key", "Stored encrypted. Mastore never shows it again.", "password")}
          <div className="flex items-center justify-between gap-3 pt-2">
            <a href="/app/channels" className="text-sm text-ink-muted hover:text-naval">
              Cancel
            </a>
            <Button type="submit">Connect OnBuy</Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
