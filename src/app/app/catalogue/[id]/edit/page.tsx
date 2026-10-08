import Link from "next/link";
import type { ReactNode } from "react";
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
  const str = (v: unknown) => (typeof v === "string" ? v : "");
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
          <div className="sm:col-span-2">
            <Button type="submit">Save and update listings</Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
