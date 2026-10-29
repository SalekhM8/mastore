/**
 * Ops: fill the directory reviewers' workspace with example products, so Anthropic's and OpenAI's
 * reviewers can try every tool without touching a real seller. Usage:
 *   npx tsx --env-file=.env.local scripts/ops/seed-review-workspace.mts <owner email>
 * The owner signs up at mastorehq.com themselves (with a password, no 2-step sign-in) and names the
 * workspace first. The script marks the workspace billing-exempt, so it never locks for the reviewers,
 * and adds the products below. Running it again adds nothing twice (matched by SKU).
 */
import { db } from "@/db/client";
import * as ops from "@/lib/operations/catalogue";

const PRODUCTS: (ops.NewProduct & { sku: string })[] = [
  { sku: "REVIEW-TOTE", title: "Linen tote bag, natural", description: "Washed linen tote with an inside pocket. 38 x 42 cm.", priceMinor: 1200, quantity: 10, condition: "new", material: "Linen", colour: "Natural" },
  { sku: "REVIEW-MUG", title: "Blue speckled ceramic mug, 350 ml", description: "Handmade stoneware mug, dishwasher safe.", priceMinor: 1800, quantity: 6, condition: "new", material: "Stoneware", colour: "Blue" },
  { sku: "REVIEW-CANDLE", title: "Soy candle, fig and cedar, 200 g", description: "Hand-poured soy wax candle, about 40 hours burn time.", priceMinor: 1450, quantity: 14, condition: "new" },
  { sku: "REVIEW-WALLET", title: "Brown leather card wallet", description: "Vegetable-tanned leather, holds six cards.", priceMinor: 2500, quantity: 4, condition: "new", material: "Leather", colour: "Brown" },
  { sku: "REVIEW-SCARF", title: "Grey merino wool scarf", description: "Fine merino scarf, 180 x 30 cm.", priceMinor: 3200, quantity: 3, condition: "new", material: "Wool", colour: "Grey" },
  { sku: "REVIEW-VASE", title: "Vintage green glass vase", description: "1970s pressed glass vase, 22 cm tall. One only.", priceMinor: 2800, quantity: 1, condition: "used_very_good", colour: "Green" },
];

const email = process.argv[2]?.trim().toLowerCase();
if (!email) {
  console.error("Usage: seed-review-workspace.mts <owner email>");
  process.exit(1);
}
const sql = db();
const [owner] = await sql<{ user_id: string; workspace_id: string; name: string }[]>`
  select m.user_id, m.workspace_id, w.name from public.workspace_members m
  join auth.users u on u.id = m.user_id join public.workspaces w on w.id = m.workspace_id
  where lower(u.email) = ${email} and m.role = 'owner' and w.deleted_at is null`;
if (!owner) {
  console.error(`No workspace owned by ${email}. Sign up and name the workspace first.`);
  process.exit(1);
}
await sql`
  update public.workspaces set feature_flags = coalesce(feature_flags, '{}'::jsonb) || '{"billing_exempt": true}'::jsonb
  where id = ${owner.workspace_id}`;
const actor = { workspaceId: owner.workspace_id, userId: owner.user_id };
let added = 0;
for (const p of PRODUCTS) {
  const [exists] = await sql`select 1 from public.skus where workspace_id = ${actor.workspaceId} and sku = ${p.sku} and deleted_at is null`;
  if (exists) continue;
  await ops.createProduct(actor, p);
  added++;
}
console.log(`${owner.name}: billing-exempt, ${added} product(s) added, ${PRODUCTS.length - added} already there.`);
process.exit(0);
