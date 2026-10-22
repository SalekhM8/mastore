import { isExportFile } from "@/domain/account";
import { appError, appPreflight, appRoute } from "@/lib/app-api/context";
import { exportCsv } from "@/lib/operations/account";

/** The owner's data as CSV (?file=products|listings|sales), for the share sheet. No buyer details. */
export const GET = appRoute(
  async (req, ctx) => {
    const file = new URL(req.url).searchParams.get("file");
    if (!isExportFile(file)) return appError("invalid");
    const day = new Date().toISOString().slice(0, 10);
    return new Response(await exportCsv(ctx.workspace.id, file), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="mastore-${file}-${day}.csv"`,
        "Cache-Control": "private, no-store",
      },
    });
  },
  { owner: true },
);

export const OPTIONS = appPreflight;
