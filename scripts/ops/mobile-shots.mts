/**
 * Screenshots of the phone app's browser preview (`pnpm --dir mobile web`) at real phone sizes, signed
 * out and signed in as the test seller (perf-test@mastorehq.com, never a real seller). Signs in with
 * an admin-issued one-time token, as tests/e2e/auth.setup.ts does. Development aid only: the store
 * builds are checked on simulators and phones.
 *
 *   node --env-file=.env.local --experimental-strip-types scripts/ops/mobile-shots.mts <out-dir> [path...]
 *
 * A path starting with "!" is loaded with mastorehq.com unreachable, to check the offline screens.
 * A path ending "#n" is also shot n more times, scrolled down most of a screen each time.
 */
import { mkdirSync } from "node:fs";
import { chromium } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

const SELLER = "perf-test@mastorehq.com";
const PREVIEW = "http://localhost:8081";
const PHONES = [
  { name: "iphone-se", width: 375, height: 667 },
  { name: "iphone-16", width: 393, height: 852 },
  { name: "iphone-16-pro-max", width: 440, height: 956 },
  { name: "android-mid", width: 412, height: 915 },
  { name: "android-small", width: 360, height: 740 },
];

const out = process.argv[2];
const paths = process.argv.slice(3);
if (!out) throw new Error("usage: mobile-shots.mts <out-dir> [path...]");
mkdirSync(out, { recursive: true });

const url = process.env.NEXT_PUBLIC_SUPABASE_URL as string;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY as string;

async function sellerSession(): Promise<unknown> {
  const res = await fetch(`${url}/auth/v1/admin/generate_link`, {
    method: "POST",
    headers: { apikey: service, authorization: `Bearer ${service}`, "content-type": "application/json" },
    body: JSON.stringify({ type: "magiclink", email: SELLER }),
  });
  const body = (await res.json()) as { hashed_token?: string; properties?: { hashed_token?: string } };
  const token_hash = body.hashed_token ?? body.properties?.hashed_token;
  if (!token_hash) throw new Error("no token");
  const anon = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string, {
    auth: { persistSession: false },
  });
  const { data, error } = await anon.auth.verifyOtp({ token_hash, type: "magiclink" });
  if (error || !data.session) throw new Error(`verify failed: ${error?.message}`);
  return data.session;
}

// The app's session key (mobile/src/lib/supabase.ts AUTH_KEY).
const storageKey = "mastore.auth";
const browser = await chromium.launch({ channel: "chrome" });
const session = paths.length ? await sellerSession() : null;

for (const phone of PHONES) {
  const ctx = await browser.newContext({
    viewport: { width: phone.width, height: phone.height },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  await page.goto(PREVIEW);
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: `${out}/${phone.name}-signed-out.png` });
  if (session) {
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [storageKey, JSON.stringify(session)]);
    for (const arg of paths) {
      const [raw, more] = arg.split("#");
      const offline = raw.startsWith("!");
      const p = offline ? raw.slice(1) : raw;
      if (offline) await page.route("https://mastorehq.com/**", (r) => r.abort("internetdisconnected"));
      await page.goto(`${PREVIEW}${p}`);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(600);
      const name = `${out}/${phone.name}${offline ? "-offline" : ""}${p === "/" ? "-home" : p.replaceAll("/", "-")}`;
      await page.screenshot({ path: `${name}.png` });
      for (let i = 1; i <= Number(more ?? 0); i++) {
        await page.mouse.move(phone.width / 2, phone.height / 2);
        await page.mouse.wheel(0, phone.height * 0.75);
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${name}-${i + 1}.png` });
      }
      if (offline) await page.unroute("https://mastorehq.com/**");
    }
  }
  await ctx.close();
}
await browser.close();
console.log("done", out);
