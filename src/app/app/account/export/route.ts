import { exportListings, exportProducts, exportSales } from "@/db/account";
import { isExportFile, poundsCell, toCsv } from "@/domain/account";
import { requireWorkspace } from "@/lib/workspace";

/**
 * The owner's data export as CSV: products (one row per SKU), listings per marketplace, and sale
 * lines from the last 12 months. Scoped to the caller's own workspace (requireWorkspace, which RLS
 * backs), owner only, and carries no buyer details. Works while the app is locked, so a seller who
 * is leaving can still take their data.
 */
export async function GET(request: Request): Promise<Response> {
  const { workspace, role } = await requireWorkspace({ gate: false });
  if (role !== "owner") return new Response("Only the workspace owner can download the data.", { status: 403 });
  const file = new URL(request.url).searchParams.get("file");
  if (!isExportFile(file)) return new Response("Unknown file.", { status: 400 });

  let csv: string;
  if (file === "products") {
    const rows = await exportProducts(workspace.id);
    csv = toCsv(
      ["product_id", "title", "status", "sku", "barcode", "price_gbp", "cost_gbp", "stock"],
      rows.map((r) => [
        r.product_id,
        r.title,
        r.status,
        r.sku,
        r.barcode,
        poundsCell(r.price_minor),
        poundsCell(r.cost_minor),
        r.on_hand,
      ]),
    );
  } else if (file === "listings") {
    const rows = await exportListings(workspace.id);
    csv = toCsv(
      ["marketplace", "account", "listing_id", "sku", "title", "status", "price_gbp", "quantity"],
      rows.map((r) => [
        r.channel,
        r.account,
        r.external_listing_id,
        r.sku,
        r.title,
        r.status,
        poundsCell(r.price_minor),
        r.quantity,
      ]),
    );
  } else {
    const since = new Date();
    since.setUTCFullYear(since.getUTCFullYear() - 1);
    const rows = await exportSales(workspace.id, since);
    csv = toCsv(
      ["sold_at", "marketplace", "order_id", "sku", "title", "quantity", "unit_price_gbp", "cancelled"],
      rows.map((r) => [
        new Date(r.occurred_at).toISOString(),
        r.channel,
        r.order_id,
        r.sku,
        r.title,
        r.quantity,
        poundsCell(r.unit_price_minor),
        r.cancelled ? "yes" : "no",
      ]),
    );
  }
  const day = new Date().toISOString().slice(0, 10);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="mastore-${file}-${day}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
