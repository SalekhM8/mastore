import Link from "next/link";
import type { ReactNode } from "react";
import { EtsyFields } from "@/components/app/EtsyFields";
import { PhotoPicker } from "@/components/app/PhotoPicker";
import { Button, Card, inputClass, labelClass, Notice, PageHeader } from "@/components/ui";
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
      "id, title, description, brand, condition, base_price_minor, cost_minor, attributes, product_photos(storage_path, position), skus(barcode, deleted_at)",
    )
    .eq("workspace_id", workspace.id)
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (!product) {
    return (
      <p className="text-sm text-ink-muted">
        Product not found.{" "}
        <Link href="/app/catalogue" className="underline">
          Back to catalogue
        </Link>
      </p>
    );
  }
  const attrs = (product.attributes ?? {}) as Record<string, unknown>;
  const asin = typeof attrs.asin === "string" ? attrs.asin : "";
  const etsyTaxonomy = typeof attrs.etsy_taxonomy_id === "string" ? attrs.etsy_taxonomy_id : "";
  const tiktokCategory = typeof attrs.tiktok_category_id === "string" ? attrs.tiktok_category_id : "";
  const depopDepartment = typeof attrs.depop_department === "string" ? attrs.depop_department : "";
  const depopProductType = typeof attrs.depop_product_type === "string" ? attrs.depop_product_type : "";
  const barcode =
    ((product.skus ?? []) as Array<{ barcode: string | null; deleted_at: string | null }>).find((s) => !s.deleted_at)
      ?.barcode ?? "";
  const photos = ((product.product_photos ?? []) as Array<{ storage_path: string; position: number }>)
    .sort((a, b) => a.position - b.position)
    .map((p) => p.storage_path);
  const field = (fid: string, label: string, control: ReactNode, hint?: string, span = false) => (
    <div className={`flex flex-col gap-1 ${span ? "sm:col-span-2" : ""}`}>
      <label className={labelClass} htmlFor={fid}>
        {label}
      </label>
      {control}
      {hint ? <span className="text-xs text-ink-muted">{hint}</span> : null}
    </div>
  );
  return (
    <div className="mx-auto max-w-2xl">
      <Link href={`/app/catalogue/${product.id}`} className="text-sm text-ink-muted hover:underline">
        ← Back to product
      </Link>
      <div className="mt-2">
        <PageHeader
          eyebrow="Catalogue"
          title="Edit product"
          description="Saving sends the changed details to every live listing."
        />
      </div>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Card strong>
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
            "Leave empty to keep each marketplace's own description. Only fields you change are sent.",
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
            "Amazon matches its catalogue by barcode.",
          )}
          {field(
            "asin",
            "Amazon ASIN",
            <input id="asin" name="asin" maxLength={10} defaultValue={asin} className={inputClass} />,
            "Only needed for Amazon when there is no barcode.",
          )}
          <div className="sm:col-span-2">
            <EtsyFields
              initial={{
                taxonomyId: etsyTaxonomy,
                whoMade: typeof attrs.etsy_who_made === "string" ? attrs.etsy_who_made : "",
                isSupply: typeof attrs.etsy_is_supply === "string" ? attrs.etsy_is_supply : "",
                whenMade: typeof attrs.etsy_when_made === "string" ? attrs.etsy_when_made : "",
              }}
            />
          </div>
          {field(
            "tiktok_category_id",
            "TikTok Shop category id",
            <input
              id="tiktok_category_id"
              name="tiktok_category_id"
              inputMode="numeric"
              defaultValue={tiktokCategory}
              className={inputClass}
            />,
            "TikTok Shop needs a leaf category to list.",
          )}
          {field(
            "depop_department",
            "Depop department",
            <select id="depop_department" name="depop_department" className={inputClass} defaultValue={depopDepartment}>
              <option value="">Not set</option>
              <option value="menswear">Menswear</option>
              <option value="womenswear">Womenswear</option>
              <option value="kidswear">Kidswear</option>
              <option value="everything-else">Everything else</option>
            </select>,
          )}
          {field(
            "depop_product_type",
            "Depop product type",
            <input
              id="depop_product_type"
              name="depop_product_type"
              defaultValue={depopProductType}
              className={inputClass}
            />,
            "Depop's product type id, such as tshirts, jeans or trainers.",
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
          <div className="sm:col-span-2">
            <Button type="submit">Save and update listings</Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
