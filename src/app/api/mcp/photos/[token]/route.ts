import { json, preflight } from "@/lib/mcp/metadata";
import { addPhotos, grantFrom, MAX_PHOTOS, productSummary } from "@/lib/mcp/photos";
import { OperationError } from "@/lib/operations/catalogue";

/**
 * Photo uploads from Mastore's panel inside Claude and from the add-photos page. The token in the
 * path is the whole authority (one product, 30 minutes, see src/lib/mcp/photos.ts), so no cookie is
 * read and any origin may call it: the panel runs on the assistant's own domain. One photo a request,
 * already made JPEG by the browser, which keeps each request under the hosting's 4.5 MB body limit.
 */

export const maxDuration = 60;

type Ctx = { params: Promise<{ token: string }> };

export async function GET(_req: Request, { params }: Ctx): Promise<Response> {
  const grant = await grantFrom((await params).token);
  if (!grant) return json({ error: "expired" }, 401);
  const p = await productSummary(grant);
  if (!p) return json({ error: "not_found" }, 404);
  return json({ title: p.title, photos: p.photos, max: MAX_PHOTOS });
}

export async function POST(req: Request, { params }: Ctx): Promise<Response> {
  const grant = await grantFrom((await params).token);
  if (!grant)
    return json({ error: "expired", message: "This upload link has expired. Ask the assistant for a new one." }, 401);
  let file: File | null = null;
  try {
    const form = await req.formData();
    const f = form.get("photo");
    file = f instanceof File ? f : null;
  } catch {
    file = null;
  }
  if (!file) return json({ error: "invalid", message: "No photo was sent." }, 400);
  try {
    const r = await addPhotos(grant, [new Uint8Array(await file.arrayBuffer())]);
    return json({ added: r.added, photos: r.photos, title: r.title });
  } catch (e) {
    if (e instanceof OperationError) return json({ error: "invalid", message: e.message }, 400);
    throw e;
  }
}

export function OPTIONS(): Response {
  return preflight();
}
