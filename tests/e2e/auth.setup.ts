import { readFileSync } from "node:fs";
import { expect, test as setup } from "@playwright/test";

/** The test seller. Never the founder's account. */
export const SELLER = "perf-test@mastorehq.com";

function env(name: string): string {
  const fromFile = readFileSync(".env.local", "utf8")
    .split("\n")
    .find((l) => l.startsWith(`${name}=`))
    ?.slice(name.length + 1)
    .replace(/^"|"$/g, "");
  const v = process.env[name] ?? fromFile;
  if (!v) throw new Error(`${name} missing`);
  return v;
}

/** Signs in the way a seller's magic link does, using an admin-issued one-time token. */
setup("sign in as the test seller", async ({ page, baseURL }) => {
  const res = await fetch(`${env("NEXT_PUBLIC_SUPABASE_URL")}/auth/v1/admin/generate_link`, {
    method: "POST",
    headers: {
      apikey: env("SUPABASE_SERVICE_ROLE_KEY"),
      authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ type: "magiclink", email: SELLER }),
  });
  expect(res.ok).toBe(true);
  const body = (await res.json()) as { hashed_token?: string; properties?: { hashed_token?: string } };
  const token = body.hashed_token ?? body.properties?.hashed_token;
  expect(token).toBeTruthy();
  await page.goto(`${baseURL}/auth/confirm?token_hash=${token}&type=magiclink&next=/app`);
  await expect(page).toHaveURL(/\/app(\/billing)?(\?|$)/);
  await page.context().storageState({ path: "tests/e2e/.auth/seller.json" });
});
