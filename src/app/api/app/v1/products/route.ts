import { body } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { CreateInput, checkFields } from "@/lib/app-api/product-input";
import { productsFor, productsQuery } from "@/lib/app-api/products";
import { createProduct } from "@/lib/operations/catalogue";

/** Products: search, stock and marketplace filters, a batch at a time. */
export const GET = appRoute(async (req, ctx) =>
  appJson(await productsFor(ctx.workspace.id, productsQuery(new URL(req.url)))),
);

/** New product, as the web's form: details, opening stock and photos. Publishing is a separate step. */
export const POST = appRoute(async (req, ctx) => {
  const parsed = CreateInput.safeParse(await body(req));
  if (!parsed.success) return appError("invalid", checkFields(parsed.error.issues));
  const f = parsed.data;
  const r = await createProduct(
    { workspaceId: ctx.workspace.id, userId: ctx.userId, via: "app" },
    {
      title: f.title,
      description: f.description,
      priceMinor: f.priceMinor,
      quantity: f.quantity,
      condition: f.condition,
      ...(f.brand ? { brand: f.brand } : {}),
      ...(f.colour ? { colour: f.colour } : {}),
      ...(f.size ? { size: f.size } : {}),
      ...(f.material ? { material: f.material } : {}),
      costMinor: f.costMinor,
      ...(f.sku ? { sku: f.sku } : {}),
      ...(f.barcode ? { barcode: f.barcode } : {}),
      photoUrls: f.photos,
    },
  );
  return appJson({ productId: r.productId });
});

export const OPTIONS = appPreflight;
