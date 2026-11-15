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
  return { actor: { workspaceId: c.w, userId: c.u, via: "assistant" as const }, productId: c.p };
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
    // A small file can claim a huge picture; 50 megapixels is far above any camera photo.
    return await sharp(bytes, { limitInputPixels: 50_000_000 })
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
  if (!files.length) return { added: 0, photos: current.photos, title: current.title };
  const room = MAX_PHOTOS - current.photos.length;
  if (room <= 0) throw new ops.OperationError(`This product already has ${MAX_PHOTOS} photos, the most it can have.`);
  const urls: string[] = [];
  for (const f of files.slice(0, room)) {
    urls.push(await store(grant.actor.workspaceId, grant.productId, await normalise(f)));
  }
  // One save at a time per product: the panel and the upload page can send at once, and each save
  // rewrites the product's photo list. The lock is held on one connection for the whole save.
  const conn = await db().reserve();
  try {
    await conn`select pg_advisory_lock(hashtext(${`photos:${grant.productId}`}))`;
    try {
      const latest = (await productSummary(grant))?.photos;
      if (!latest) throw new ops.OperationError("That product was not found. It may have been removed.");
      const photos = [...latest, ...urls].slice(0, MAX_PHOTOS);
      await ops.updateProduct(grant.actor, grant.productId, { photoUrls: photos });
      return { added: urls.length, photos, title: current.title };
    } finally {
      await conn`select pg_advisory_unlock(hashtext(${`photos:${grant.productId}`}))`;
    }
  } finally {
    conn.release();
  }
}

/** A photo ChatGPT passes from the chat: fetched from its short-lived link, then added as any other. */
export async function fetchPhoto(url: string): Promise<Uint8Array> {
  // The link comes from the assistant, so it is treated as untrusted: https only at every redirect,
  // never a private or local address, and the body read no further than 15 MB.
  let at = url;
  let res: Response | null = null;
  for (let hop = 0; hop < 4; hop++) {
    if (!publicHttps(at)) throw new ops.OperationError("The photo link must be a public https address.");
    res = await fetch(at, { signal: AbortSignal.timeout(20_000), redirect: "manual" });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!next) break;
    at = new URL(next, at).toString();
    res = null;
  }
  if (!res?.ok || !res.body) throw new ops.OperationError("Couldn't fetch that photo. Try sending it again.");
  if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES)
    throw new ops.OperationError("Photos can be up to 15 MB.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new ops.OperationError("Photos can be up to 15 MB.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out;
}

/** https, and a host name or address that is not local, private or link-local. */
function publicHttps(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const h = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".internal") || h.endsWith(".local")) return false;
  const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    )
      return false;
  }
  if (
    h.includes(":") &&
    (h === "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80") || h.startsWith("::ffff:"))
  )
    return false;
  return true;
}
