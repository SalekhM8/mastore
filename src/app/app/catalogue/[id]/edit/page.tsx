import Link from "next/link";
import type { ReactNode } from "react";
import { PhotoPicker } from "@/components/app/PhotoPicker";
import { Button, Card, ChannelChip, inputClass, labelClass, Notice, PageHeader } from "@/components/ui";
import { ITEM_TYPE_HELP } from "@/domain/catalogue/item-type";
import { supabaseServer } from "@/lib/supabase/server";
import { requireWorkspace } from "@/lib/workspace";
import { updateProduct } from "../../actions";

export default async function EditProductPage(props: PageProps<"/app/catalogue/[id]/edit">) {
  const { id } = await props.params;
  const sp = await props.searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  const { workspace } = await requireWorkspace();
  const supabase = await supabaseServer();
  const { data: product } = await supabase
    .from("products")
    .select(
      "id, title, description, brand, condition, item_type, base_price_minor, cost_minor, attributes, product_photos(storage_path, position), skus(barcode, deleted_at, channel_listings(id, status, managed, own_fields, channel_accounts(channel, display_name, deleted_at)))",
    )
    .eq("workspace_id", workspace.id)
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (!product) {
    return (
      <p className="text-sm text-ink-2">
        Product not found.{" "}
        <Link href="/app/catalogue" className="underline">
          Back to products
        </Link>
      </p>
    );
  }
  const attrs = (product.attributes ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const barcode =
    ((product.skus ?? []) as Array<{ barcode: string | null; deleted_at: string | null }>).find((s) => !s.deleted_at)
      ?.barcode ?? "";
  const book =
    attrs.book && typeof attrs.book === "object" ? (attrs.book as { title?: string; author?: string }) : null;
  const live = (
    (product.skus ?? []) as Array<{
      deleted_at: string | null;
      channel_listings: Array<{
        id: string;
        status: string;
        managed: boolean;
        own_fields: string[] | null;
        channel_accounts: { channel: string; display_name: string; deleted_at: string | null } | null;
      }> | null;
    }>
  )
    .filter((s) => !s.deleted_at)
    .flatMap((s) => s.channel_listings ?? [])
    .filter(
      (l) => l.managed && ["active", "pending", "error"].includes(l.status) && l.channel_accounts?.deleted_at === null,
    );
  const photos = ((product.product_photos ?? []) as Array<{ storage_path: string; position: number }>)
    .sort((a, b) => a.position - b.position)
    .map((p) => p.storage_path);
  const field = (fid: string, label: string, control: ReactNode, hint?: string, span = false) => (
    <div className={`flex flex-col gap-1 ${span ? "sm:col-span-2" : ""}`}>
      <label className={labelClass} htmlFor={fid}>
        {label}
      </label>
      {control}
      {hint ? <span className="t-small text-ink-2">{hint}</span> : null}
    </div>
  );
  return (
    <div className="mx-auto max-w-2xl">
      <Link href={`/app/catalogue/${product.id}`} className="text-sm text-ink-2 hover:underline">
        ← Back to product
      </Link>
      <div className="mt-2">
        <PageHeader
          eyebrow="Products"
          title="Edit product"
          description="Saving sends what you changed to the marketplaces you tick below."
        />
      </div>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Card>
        <form action={updateProduct} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <input type="hidden" name="productId" value={product.id} />
          {field(
            "title",
            "Title",
            <input
              id="title"
              name="title"
              required
              maxLength={80}
              defaultValue={product.title}
              className={inputClass}
            />,
            "Up to 80 characters.",
            true,
          )}
          {field(
            "description",
            "Description",
            <textarea
              id="description"
              name="description"
              rows={5}
              defaultValue={product.description}
              className={inputClass}
            />,
            "Only fields you change are sent. Leave it empty to leave every marketplace's description as it is; your saved description is kept for new listings.",
            true,
          )}
          {field(
            "price",
            "Price, £",
            <input
              id="price"
              name="price"
              type="number"
              step="0.01"
              min="0.01"
              required
              defaultValue={(Number(product.base_price_minor) / 100).toFixed(2)}
              className={inputClass}
            />,
          )}
          {field(
            "condition",
            "Condition",
            <select
              id="condition"
              name="condition"
              className={inputClass}
              defaultValue={product.condition ?? "used_very_good"}
            >
              <option value="new">New</option>
              <option value="new_other">New, other</option>
              <option value="refurbished">Refurbished</option>
              <option value="used_like_new">Used, like new</option>
              <option value="used_very_good">Used, very good</option>
              <option value="used_good">Used, good</option>
              <option value="used_acceptable">Used, acceptable</option>
              <option value="for_parts">For parts</option>
            </select>,
          )}
          {field(
            "brand",
            "Brand",
            <input id="brand" name="brand" maxLength={65} defaultValue={product.brand ?? ""} className={inputClass} />,
          )}
          {field(
            "barcode",
            "Barcode (EAN, UPC or ISBN)",
            <input
              id="barcode"
              name="barcode"
              maxLength={20}
              inputMode="numeric"
              defaultValue={barcode}
              className={inputClass}
            />,
            book?.title
              ? `Found: ${book.title}${book.author ? ` by ${book.author}` : ""}. Amazon matches its catalogue by barcode.`
              : "Amazon matches its catalogue by barcode.",
          )}
          {field(
            "item_type",
            "Type",
            <select
              id="item_type"
              name="item_type"
              className={inputClass}
              defaultValue={product.item_type === "unique" ? "unique" : "stocked"}
            >
              <option value="unique">One-off item</option>
              <option value="stocked">Stocked item</option>
            </select>,
            `One-off: ${ITEM_TYPE_HELP.unique} Stocked: ${ITEM_TYPE_HELP.stocked}`,
            true,
          )}
          {field(
            "colour",
            "Colour",
            <input
              id="colour"
              name="colour"
              maxLength={40}
              defaultValue={str(attrs.colour)}
              className={inputClass}
              placeholder="White"
            />,
          )}
          {field(
            "size",
            "Size",
            <input
              id="size"
              name="size"
              maxLength={40}
              defaultValue={str(attrs.size)}
              className={inputClass}
              placeholder="M, UK 9, 30x40cm"
            />,
          )}
          {field(
            "material",
            "Material",
            <input
              id="material"
              name="material"
              maxLength={60}
              defaultValue={str(attrs.material)}
              className={inputClass}
              placeholder="Bone china"
            />,
            "Colour, size and material fill every marketplace's details. Leave blank if they do not apply.",
          )}
          {field(
            "cost",
            "Cost price, £",
            <input
              id="cost"
              name="cost"
              type="number"
              step="0.01"
              min="0"
              defaultValue={product.cost_minor === null ? "" : (Number(product.cost_minor) / 100).toFixed(2)}
              className={inputClass}
            />,
          )}
          {field(
            "photos",
            "Photos",
            <PhotoPicker workspaceId={workspace.id} folder={product.id} initial={photos} />,
            undefined,
            true,
          )}
          {live.length > 0 ? (
            <fieldset className="flex flex-col gap-2 border-t border-line pt-4 sm:col-span-2">
              <legend className={labelClass}>Send these changes to</legend>
              <input type="hidden" name="send_to_shown" value="1" />
              {live.map((l) => {
                const own = (l.own_fields ?? []).filter((f) => ["title", "price", "description"].includes(f));
                return (
                  <label key={l.id} className="flex flex-wrap items-center gap-3 text-[15px]">
                    <input type="checkbox" name="send_to" value={l.id} defaultChecked />
                    {l.channel_accounts ? <ChannelChip channel={l.channel_accounts.channel} label /> : null}
                    <span className="text-ink-2">{l.channel_accounts?.display_name}</span>
                    {own.length > 0 ? (
                      <span className="t-small text-ink-2">keeps its own {own.join(" and ")}</span>
                    ) : null}
                  </label>
                );
              })}
              <span className="t-small text-ink-2">
                Untick a marketplace to leave it as it is. It then keeps its own title, price or description until you
                choose "Use the product's" on the product page. Stock is always shared.
              </span>
            </fieldset>
          ) : null}
          <div className="sm:col-span-2">
            <Button type="submit">Save and update listings</Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
