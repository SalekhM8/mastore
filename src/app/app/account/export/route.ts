import { isExportFile } from "@/domain/account";
import { exportCsv } from "@/lib/operations/account";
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

  const csv = await exportCsv(workspace.id, file);
  const day = new Date().toISOString().slice(0, 10);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="mastore-${file}-${day}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
