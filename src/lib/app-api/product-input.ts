import { z } from "zod";
import { CONDITIONS } from "@/lib/operations/catalogue";

/**
 * The phone's product form, checked to the web form's limits (src/app/app/catalogue/actions.ts,
 * ProductForm and EditForm). Money arrives in pence.
 */
const photos = z
  .array(
    z
      .string()
      .url()
      .regex(/^https?:\/\//),
  )
  .max(24);

const fields = {
  title: z.string().trim().min(1).max(80),
  description: z.string().trim().max(20000),
  priceMinor: z.number().int().positive().max(100_000_000),
  condition: z.enum(CONDITIONS),
  brand: z.string().trim().max(65),
  colour: z.string().trim().max(40),
  size: z.string().trim().max(40),
  material: z.string().trim().max(60),
  costMinor: z.number().int().min(0).max(100_000_000).nullable(),
  barcode: z.string().trim().max(20),
  photos,
};

export const CreateInput = z.object({
  ...fields,
  description: fields.description.min(1),
  quantity: z.number().int().min(1).max(100000),
  sku: z.string().trim().max(80),
});

export const UpdateInput = z.object({
  fields: z.object(fields).partial(),
  itemType: z.enum(["unique", "stocked"]).optional(),
  sendTo: z.array(z.string().uuid()).max(100).nullable(),
});

/** The fields in the seller's words, for "Check: Title, Price." as the web says it. */
const LABEL: Record<string, string> = {
  title: "Title",
  description: "Description",
  priceMinor: "Price",
  quantity: "Stock",
  condition: "Condition",
  brand: "Brand",
  colour: "Colour",
  size: "Size",
  material: "Material",
  costMinor: "Cost price",
  sku: "SKU",
  barcode: "Barcode",
  photos: "Photos",
  itemType: "Type",
  sendTo: "Send these changes to",
};

export function checkFields(issues: readonly { path: readonly PropertyKey[] }[]): string {
  const names = [...new Set(issues.map((i) => String(i.path[0] === "fields" ? i.path[1] : (i.path[0] ?? ""))))].map(
    (k) => LABEL[k] ?? k,
  );
  return `Check: ${names.join(", ")}.`;
}
