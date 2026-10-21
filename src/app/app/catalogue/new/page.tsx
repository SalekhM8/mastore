import { PhotoPicker } from "@/components/app/PhotoPicker";
import { Button, Card, inputClass, labelClass, Notice, PageHeader } from "@/components/ui";
import { requireWorkspace } from "@/lib/workspace";
import { createProduct } from "../actions";

export default async function NewProductPage(props: PageProps<"/app/catalogue/new">) {
  const { workspace } = await requireWorkspace();
  const draftFolder = `new-${crypto.randomUUID()}`;
  const sp = await props.searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  const field = (id: string, label: string, control: React.ReactNode, hint?: string, span = false) => (
    <div className={`flex flex-col gap-1 ${span ? "sm:col-span-2" : ""}`}>
      <label className={labelClass} htmlFor={id}>
        {label}
      </label>
      {control}
      {hint ? <span className="t-small text-ink-2">{hint}</span> : null}
    </div>
  );
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        eyebrow="Products"
        title="New product"
        description="Fill this in once. Publish it to any marketplace from the product page."
      />
      {error ? <Notice kind="error">{error}</Notice> : null}
      <p className="mb-4 t-small text-ink-2">Selling sizes or colours? Add each one as its own product for now.</p>
      <Card>
        <form action={createProduct} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {field(
            "title",
            "Title",
            <input
              id="title"
              name="title"
              required
              maxLength={80}
              className={inputClass}
              placeholder="Nike Air Max 90 UK 9 white"
            />,
            "Up to 80 characters, eBay's limit.",
            true,
          )}
          {field(
            "description",
            "Description",
            <textarea
              id="description"
              name="description"
              required
              rows={5}
              className={inputClass}
              placeholder="Condition, size, what is included."
            />,
            undefined,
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
              className={inputClass}
              placeholder="45.00"
            />,
          )}
          {field(
            "quantity",
            "Quantity in stock",
            <input
              id="quantity"
              name="quantity"
              type="number"
              min="1"
              step="1"
              defaultValue={1}
              required
              className={inputClass}
            />,
            "1 makes it a one-off item. More than 1 makes it a stocked item.",
          )}
          {field(
            "condition",
            "Condition",
            <select id="condition" name="condition" className={inputClass} defaultValue="used_very_good">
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
            <input id="brand" name="brand" maxLength={65} className={inputClass} placeholder="Nike" />,
          )}
          {field(
            "barcode",
            "Barcode (EAN, UPC or ISBN)",
            <input
              id="barcode"
              name="barcode"
              maxLength={20}
              inputMode="numeric"
              className={inputClass}
              placeholder="5012345678900"
            />,
            "Amazon matches its catalogue by barcode. Optional elsewhere.",
          )}
          {field(
            "colour",
            "Colour",
            <input id="colour" name="colour" maxLength={40} className={inputClass} placeholder="White" />,
          )}
          {field(
            "size",
            "Size",
            <input id="size" name="size" maxLength={40} className={inputClass} placeholder="M, UK 9, 30x40cm" />,
          )}
          {field(
            "material",
            "Material",
            <input id="material" name="material" maxLength={60} className={inputClass} placeholder="Bone china" />,
            "Colour, size and material fill every marketplace's details. Leave blank if they do not apply.",
          )}
          {field(
            "cost",
            "Cost price, £ (optional)",
            <input
              id="cost"
              name="cost"
              type="number"
              step="0.01"
              min="0"
              className={inputClass}
              placeholder="20.00"
            />,
          )}
          {field(
            "sku",
            "SKU, your stock code (optional)",
            <input
              id="sku"
              name="sku"
              maxLength={80}
              className={inputClass}
              placeholder="Left blank, one is generated"
            />,
          )}
          {field("photos", "Photos", <PhotoPicker workspaceId={workspace.id} folder={draftFolder} />, undefined, true)}
          <div className="sm:col-span-2">
            <Button type="submit" pending="Saving…">
              Save product
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
