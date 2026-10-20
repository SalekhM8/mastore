import { randomUUID } from "node:crypto";
import { db } from "@/db/client";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";
import { inngest } from "./client";

/**
 * Photos that came in from a marketplace (an import, a product made on TikTok) are links to that
 * marketplace's servers, and those links can expire. Every 10 minutes each such photo is copied into
 * Mastore's own storage and the product points at the copy. A photo that cannot be fetched is left as
 * it is and tried again next time.
 */

const BUCKET = "product-photos";
const PER_RUN = 100;
const MAX_BYTES = 15 * 1024 * 1024;

function ours(): string {
  return `${env().NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/${BUCKET}/`;
}

export async function copyOutsidePhotos(limit = PER_RUN): Promise<{ copied: number; failed: number }> {
  const e = env();
  const prefix = ours();
  const rows = await db()<{ id: string; workspace_id: string; product_id: string; storage_path: string }[]>`
    select id, workspace_id, product_id, storage_path from public.product_photos
    where storage_path like 'https://%' and storage_path not like ${`${prefix}%`}
    order by created_at limit ${limit}`;
  let copied = 0;
  let failed = 0;
  // Server-side only: the secret key never reaches a browser.
  for (const r of rows) {
    try {
      const res = await fetch(r.storage_path, { signal: AbortSignal.timeout(20_000) });
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok || !type.startsWith("image/")) throw new Error(`fetch ${res.status} ${type}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) throw new Error(`size ${bytes.byteLength}`);
      const ext = type.includes("png") ? "png" : type.includes("webp") ? "webp" : "jpg";
      const path = `${r.workspace_id}/${r.product_id}/imported-${randomUUID()}.${ext}`;
      // New-style secret keys go in `apikey`; as a Bearer token Storage rejects them ("Invalid Compact JWS").
      const up = await fetch(`${e.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
        method: "POST",
        headers: { apikey: e.SUPABASE_SERVICE_ROLE_KEY, "Content-Type": type, "Cache-Control": "31536000" },
        body: bytes,
      });
      if (!up.ok) throw new Error(`upload ${up.status} ${(await up.text()).slice(0, 120)}`);
      await db()`update public.product_photos set storage_path = ${`${prefix}${path}`} where id = ${r.id}`;
      copied++;
    } catch (err) {
      failed++;
      withContext({ workspaceId: r.workspace_id }).warn(
        { photoId: r.id, reason: err instanceof Error ? err.message : "unknown" },
        "outside photo not copied",
      );
    }
  }
  return { copied, failed };
}

export const outsidePhotoCopy = inngest.createFunction(
  { id: "copy-outside-photos", triggers: [{ cron: "*/10 * * * *" }], retries: 0, concurrency: { limit: 1 } },
  async ({ step }) => step.run("copy", () => copyOutsidePhotos()),
);
