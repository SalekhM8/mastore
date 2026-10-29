import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { db } from "@/db/client";
import { env } from "@/lib/env";
import * as ops from "@/lib/operations/catalogue";
import { issuer } from "./metadata";
import { assistantsAllowed, isOwner, tokenGeneration } from "./session";
import { jti, nowS, readClaims, signClaims } from "./tokens";

/**
 * Photos a seller gives Claude or ChatGPT. Neither can hand Mastore a file the way a browser can, so
 * a photo arrives one of three ways, all ending here:
 * - ChatGPT passes a photo from the chat as a short-lived download link (its "file params");
 * - Claude shows Mastore's photo panel inside the chat, which uploads straight to Mastore;
 * - anywhere else, the seller gets an upload link for that one product, good for 30 minutes.
 * The panel and the link carry an upload token: signed like the connector's own tokens, for one
 * product, and refused once the workspace disconnects its assistants. Photos are made JPEG, at most
 * 2000px on the long side, as the app's own photo picker does, and added after the product's others.
 */

const BUCKET = "product-photos";
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_SIDE = 2000;
export const MAX_PHOTOS = 24;
export const UPLOAD_TTL_S = 30 * 60;

export function uploadToken(p: {
  userId: string;
  workspaceId: string;
  clientId: string;
  productId: string;
  generation: number;
}): string {
  return signClaims(env().OAUTH_STATE_SECRET, {
    k: "upload",
    cid: p.clientId,
    u: p.userId,
    w: p.workspaceId,
    g: p.generation,
    p: p.productId,
    exp: nowS() + UPLOAD_TTL_S,
    j: jti(),
  });
}

export function uploadUrls(token: string): { page: string; api: string } {
  return { page: `${issuer()}/add-photos/${token}`, api: `${issuer()}/api/mcp/photos/${token}` };
}

export interface UploadGrant {
  readonly actor: ops.Actor;
  readonly productId: string;
}

/** The token's product, if it is still good: signed, unexpired, not revoked, the owner still the owner. */
export async function grantFrom(token: string): Promise<UploadGrant | null> {
  const c = readClaims(env().OAUTH_STATE_SECRET, token, "upload");
  if (!c) return null;
  if ((await tokenGeneration(c.w)) !== c.g) return null;
  if (!(await isOwner(c.w, c.u))) return null;
  if (!(await assistantsAllowed(c.w))) return null;
  return { actor: { workspaceId: c.w, userId: c.u }, productId: c.p };
}

export async function productSummary(grant: UploadGrant): Promise<{ title: string; photos: string[] } | null> {
  const rows = await db()<{ title: string; photos: string[] }[]>`
    select p.title,
           coalesce((select array_agg(ph.storage_path order by ph.position) from public.product_photos ph where ph.product_id = p.id), '{}') as photos
    from public.products p
    where p.id = ${grant.productId} and p.workspace_id = ${grant.actor.workspaceId} and p.deleted_at is null`;
  return rows[0] ?? null;
}

/** JPEG, at most 2000px on the long side. Refuses anything that is not a picture. */
async function normalise(bytes: Uint8Array): Promise<Buffer> {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES)
    throw new ops.OperationError("Photos can be up to 15 MB.");
  try {
    return await sharp(bytes)
      .rotate()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 86 })
      .toBuffer();
  } catch {
    throw new ops.OperationError("That file isn't a photo Mastore can read. Try a JPEG or PNG.");
  }
}

async function store(workspaceId: string, productId: string, jpeg: Buffer): Promise<string> {
  const e = env();
  const path = `${workspaceId}/${productId}/${randomUUID()}.jpg`;
  // New-style secret keys go in `apikey`; as a Bearer token Storage rejects them ("Invalid Compact JWS").
  const up = await fetch(`${e.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST",
    headers: { apikey: e.SUPABASE_SERVICE_ROLE_KEY, "Content-Type": "image/jpeg", "Cache-Control": "31536000" },
    body: new Uint8Array(jpeg),
  });
  if (!up.ok) throw new Error(`photo upload ${up.status}`);
  return `${e.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${path}`;
}

/** Adds photos after the product's others; every live listing gets them as an ordinary edit. */
export async function addPhotos(
  grant: UploadGrant,
  files: readonly Uint8Array[],
): Promise<{ added: number; photos: string[]; title: string }> {
  const current = await productSummary(grant);
  if (!current) throw new ops.OperationError("That product was not found. It may have been removed.");
  const room = MAX_PHOTOS - current.photos.length;
  if (room <= 0) throw new ops.OperationError(`This product already has ${MAX_PHOTOS} photos, the most it can have.`);
  const urls: string[] = [];
  for (const f of files.slice(0, room)) {
    urls.push(await store(grant.actor.workspaceId, grant.productId, await normalise(f)));
  }
  // Read again just before saving, so a photo added from elsewhere meanwhile is kept.
  const latest = (await productSummary(grant))?.photos ?? current.photos;
  const photos = [...latest, ...urls].slice(0, MAX_PHOTOS);
  await ops.updateProduct(grant.actor, grant.productId, { photoUrls: photos });
  return { added: urls.length, photos, title: current.title };
}

/** A photo ChatGPT passes from the chat: fetched from its short-lived link, then added as any other. */
export async function fetchPhoto(url: string): Promise<Uint8Array> {
  if (!/^https:\/\//.test(url)) throw new ops.OperationError("The photo link must be https.");
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: "follow" });
  if (!res.ok) throw new ops.OperationError("Couldn't fetch that photo. Try sending it again.");
  const length = Number(res.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES) throw new ops.OperationError("Photos can be up to 15 MB.");
  return new Uint8Array(await res.arrayBuffer());
}
