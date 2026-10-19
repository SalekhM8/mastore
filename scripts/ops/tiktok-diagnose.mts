/**
 * Ops: repeat the read-only first steps of a TikTok publish for one account and print TikTok's raw
 * status, code and message (never tokens). Usage: tsx scripts/ops/tiktok-diagnose.mts <channelAccountId>
 */
import { call } from "@/connectors/tiktok/http";
import { loadFreshAccount } from "@/jobs/credentials";
import { env } from "@/lib/env";

const id = process.argv[2] as string;
const loaded = await loadFreshAccount("tiktok", id);
if (!loaded.ok) {
  console.log("load failed", loaded);
  process.exit(1);
}
const e = env();
const cfg = { appKey: e.TIKTOK_APP_KEY ?? "", appSecret: e.TIKTOK_APP_SECRET ?? "", serviceId: e.TIKTOK_SERVICE_ID ?? "", env: e.TIKTOK_ENV };
const c = loaded.context.credentials;
console.log("token expires", c.expiresAt, "has cipher", Boolean(c.extra?.shopCipher), "env", e.TIKTOK_ENV);
const since = Math.floor(Date.now() / 1000) - 86400;
for (const [method, path, json, query] of [
  ["GET", "/authorization/202309/shops", undefined, undefined],
  ["GET", "/logistics/202309/warehouses", undefined, undefined],
  ["GET", "/product/202309/categories", undefined, { category_version: "v1" }],
  ["POST", "/product/202309/products/search", {}, { page_size: "1" }],
  ["POST", "/order/202309/orders/search", { update_time_ge: since }, { page_size: "1" }],
  ["POST", "/return_refund/202309/returns/search", {}, { page_size: "1" }],
  ["GET", "/event/202309/webhooks", undefined, undefined],
] as const) {
  const r = await call(cfg as never, {
    method,
    path,
    token: c.accessToken,
    shopCipher: c.extra?.shopCipher as string,
    ...(json ? { json } : {}),
    ...(query ? { query } : {}),
  });
  if (r.kind !== "ok") console.log(path, r);
  else {
    const j = r.value.json as { code?: number; message?: string; data?: unknown } | undefined;
    console.log(path, "http", r.value.status, "code", j?.code, "message", j?.message, "data keys", j?.data ? Object.keys(j.data as object) : null);
  }
}
process.exit(0);
