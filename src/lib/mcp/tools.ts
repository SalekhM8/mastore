import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { db } from "@/db/client";
import { accessFor, type BillingColumns, billingState } from "@/domain/billing";
import { plainMarketplaceMessage } from "@/domain/channels/messages";
import { OWN_FIELDS } from "@/domain/listings/own-fields";
import { CHANNEL_LABEL } from "@/jobs/connectors";
import { planProduct, searchCategoriesFor } from "@/jobs/listing-plan";
import * as ops from "@/lib/operations/catalogue";
import { applyReview, loadReview } from "@/lib/operations/review";
import { billingConfigured } from "@/lib/stripe";
import { confirmationCode, confirmed } from "./confirm";
import { issuer } from "./metadata";
import { PANEL_MIME, PANEL_URI, panelHtml } from "./photo-panel";
import { addPhotos, fetchPhoto, grantFrom, productSummary, uploadToken, uploadUrls } from "./photos";
import type { McpPrincipal } from "./session";
import { tokenGeneration } from "./session";

/**
 * Everything a seller's Claude or ChatGPT can do in Mastore. Every tool acts as the signed-in seller,
 * inside their workspace only, through the same operations the app's own screens use.
 */

export const INSTRUCTIONS = `Mastore keeps one catalogue and one stock count for a UK seller's marketplaces (eBay, Amazon, Etsy, TikTok Shop). A sale on one marketplace lowers stock on the others within seconds.

How to work:
- Prices are in pounds (GBP). Stock is a whole number.
- To list something new: create_product, then get_product to see what each connected marketplace still needs, then publish_product with any answers (use search_categories when a category is missing). Marketplaces that are not ready are reported with what is missing; nothing is half-published.
- Marketplaces can be named by their name ("ebay", "amazon", "etsy", "tiktok") or by the marketplace_account_id from list_marketplaces.
- update_product sends only what changed. Pass only_marketplaces to change some marketplaces and leave the others as they are (those keep their own title, price or description until use_mastore_value).
- Photos: in ChatGPT, photos the seller attaches go straight into create_product or add_photos as photos; never ask for a link. Public https links go in photo_urls. Otherwise call add_photos after create_product: where it can, it takes the photo straight from the chat; otherwise it shows Mastore's photo panel in the chat, and its upload_page link works on any phone. Tell the seller to add the photos there, then carry on (get_product shows them).
- After a marketplace is connected, listings already on it wait for review_imported_listings and confirm_imported_listings before they sync.
- Removed products can be restored from Removed products in Mastore; ended listings can be published again.
- To take a product off one marketplace only, use end_listing; remove_product takes it off everywhere.
- After publish_product, tell the seller each marketplace's actual result. Never say a listing is live or in review unless the result says so.
- remove_product and end_listing answer first with a question for the seller and a confirmation code; ask it and wait for their reply before calling again with the code.
- Always confirm with the seller before turning sync off, and before changing prices on many products at once.
- Amazon titles come from Amazon's catalogue; Amazon matches products by barcode (EAN, UPC or ISBN).`;

const MARKETPLACE_NAMES: Record<string, string> = {
  ebay: "ebay",
  amazon: "amazon",
  etsy: "etsy",
  tiktok: "tiktok",
  "tiktok shop": "tiktok",
  tiktokshop: "tiktok",
  depop: "depop",
  onbuy: "onbuy",
};

type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function ok(data: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 1) }], structuredContent: data };
}

function problem(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

const pounds = (minor: number | string | null | undefined) =>
  minor === null || minor === undefined ? null : Math.round(Number(minor)) / 100;
const pence = (gbp: number) => Math.round(gbp * 100);

interface AccountRow {
  id: string;
  channel: string;
  display_name: string;
  status: string;
  sync_enabled: boolean;
}

async function accounts(workspaceId: string): Promise<AccountRow[]> {
  return db()<AccountRow[]>`
    select id, channel, display_name, status, sync_enabled from public.channel_accounts
    where workspace_id = ${workspaceId} and deleted_at is null order by created_at`;
}

/** "ebay", "TikTok Shop" or an account id, to account ids. Unknown names are reported back. */
async function resolveMarketplaces(
  workspaceId: string,
  names: readonly string[],
): Promise<{ ids: string[]; unknown: string[] }> {
  const all = await accounts(workspaceId);
  const ids: string[] = [];
  const unknown: string[] = [];
  for (const raw of names) {
    const n = raw.trim().toLowerCase();
    const byId = all.find((a) => a.id === raw.trim());
    if (byId) {
      ids.push(byId.id);
      continue;
    }
    const channel = MARKETPLACE_NAMES[n];
    const matches = channel ? all.filter((a) => a.channel === channel) : [];
    if (matches.length) ids.push(...matches.map((a) => a.id));
    else unknown.push(raw);
  }
  return { ids: [...new Set(ids)], unknown };
}

/** A locked workspace (trial over, payment failed) can read but not change anything. */
async function writeBlocked(workspaceId: string): Promise<string | null> {
  if (!billingConfigured()) return null;
  const rows = await db()<(BillingColumns & { settings: Record<string, unknown> | null })[]>`
    select billing_status, stripe_subscription_id, trial_ends_at, feature_flags, plan, billing_interval, settings
    from public.workspaces where id = ${workspaceId}`;
  const w = rows[0];
  if (!w) return "Workspace not found.";
  const a = accessFor(billingState(w), new Date(), w.settings);
  return a.kind === "locked"
    ? `This Mastore account is paused, so nothing was changed. The seller can see why by signing in to Mastore at ${issuer()}.`
    : null;
}

async function guarded(
  p: McpPrincipal,
  write: boolean,
  run: (actor: ops.Actor) => Promise<ToolResult>,
): Promise<ToolResult> {
  try {
    if (write) {
      const blocked = await writeBlocked(p.workspaceId);
      if (blocked) return problem(blocked);
    }
    return await run({ workspaceId: p.workspaceId, userId: p.userId });
  } catch (e) {
    if (e instanceof ops.OperationError) return problem(e.message);
    throw e;
  }
}

/**
 * After publishing: wait up to 25 seconds for each marketplace's answer (live, or refused and why).
 * A marketplace that has not answered by then is reported as still sending.
 */
async function publishOutcome(
  workspaceId: string,
  productId: string,
  accountIds: readonly string[],
): Promise<{ marketplace: string; result: "live" | "refused" | "still sending"; reason?: string }[]> {
  const read = () =>
    db()<{ channel: string; status: string; external_listing_id: string; last_error: { message?: string } | null }[]>`
      select a.channel, l.status, l.external_listing_id, l.last_error
      from public.channel_listings l
      join public.skus s on s.id = l.sku_id
      join public.channel_accounts a on a.id = l.channel_account_id
      where s.product_id = ${productId} and l.workspace_id = ${workspaceId} and l.channel_account_id = any(${accountIds as string[]})`;
  const deadline = Date.now() + 25_000;
  let rows = await read();
  while (
    Date.now() < deadline &&
    rows.some((r) => r.status !== "error" && r.external_listing_id.startsWith("pending:"))
  ) {
    await new Promise((r) => setTimeout(r, 2000));
    rows = await read();
  }
  return rows.map((r) => {
    const marketplace = CHANNEL_LABEL[r.channel as keyof typeof CHANNEL_LABEL] ?? r.channel;
    if (r.status === "error")
      return {
        marketplace,
        result: "refused" as const,
        reason: plainMarketplaceMessage(r.last_error?.message ?? "refused"),
      };
    if (r.external_listing_id.startsWith("pending:")) return { marketplace, result: "still sending" as const };
    return { marketplace, result: "live" as const };
  });
}

/** A file from the chat as ChatGPT passes it (its "file params"): every field declared, these two required. */
const chatFile = z.object({
  download_url: z.string().url(),
  file_id: z.string(),
  mime_type: z.string().optional(),
  file_name: z.string().optional(),
});

const productId = z.string().uuid().describe("The product's id, from list_products or create_product.");
const marketplaceList = z
  .array(z.string().min(1))
  .min(1)
  .describe('Marketplace names ("ebay", "amazon", "etsy", "tiktok") or marketplace_account_ids.');

export function registerTools(server: McpServer, principal: () => McpPrincipal): void {
  server.registerTool(
    "list_marketplaces",
    {
      title: "List connected marketplaces",
      annotations: {
        title: "List connected marketplaces",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description: "The seller's connected marketplace accounts, whether each is healthy, and whether sync is on.",
      inputSchema: z.object({}),
    },
    async () =>
      guarded(principal(), false, async ({ workspaceId }) => {
        const rows = await db()<(AccountRow & { live: string })[]>`
          select a.id, a.channel, a.display_name, a.status, a.sync_enabled,
                 (select count(*) from public.channel_listings l where l.channel_account_id = a.id and l.status = 'active')::text as live
          from public.channel_accounts a where a.workspace_id = ${workspaceId} and a.deleted_at is null order by a.created_at`;
        return ok({
          marketplaces: rows.map((a) => ({
            marketplace_account_id: a.id,
            marketplace: CHANNEL_LABEL[a.channel as keyof typeof CHANNEL_LABEL] ?? a.channel,
            shop: a.display_name,
            connected: a.status === "healthy" || a.status === "degraded",
            status: a.status,
            sync_on: a.sync_enabled,
            live_listings: Number(a.live),
          })),
          connect_more_at: `${issuer()}/app/channels`,
        });
      }),
  );

  server.registerTool(
    "list_products",
    {
      title: "List products",
      annotations: {
        title: "List products",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Products in the catalogue with stock, price and where each is live. Search matches title, SKU or barcode.",
      inputSchema: z.object({
        search: z.string().max(100).optional(),
        limit: z.number().int().min(1).max(100).default(25),
        only_out_of_stock: z.boolean().default(false),
      }),
    },
    async ({ search, limit, only_out_of_stock }) =>
      guarded(principal(), false, async ({ workspaceId }) => {
        const q = search?.trim() ? `%${search.trim().replace(/[%_]/g, "")}%` : null;
        const rows = await db()<
          {
            id: string;
            title: string;
            sku: string;
            barcode: string | null;
            on_hand: number;
            base_price_minor: string;
            live_on: string[] | null;
            failed_on: string[] | null;
          }[]
        >`
          select p.id, p.title, s.sku, s.barcode, coalesce(st.on_hand, 0) as on_hand, p.base_price_minor,
            (select array_agg(distinct a.channel) from public.channel_listings l join public.channel_accounts a on a.id = l.channel_account_id
               where l.sku_id = s.id and l.status = 'active' and a.deleted_at is null) as live_on,
            (select array_agg(distinct a.channel) from public.channel_listings l join public.channel_accounts a on a.id = l.channel_account_id
               where l.sku_id = s.id and l.status = 'error' and a.deleted_at is null) as failed_on
          from public.products p
          join public.skus s on s.product_id = p.id and s.deleted_at is null
          left join public.sku_stock st on st.sku_id = s.id
          where p.workspace_id = ${workspaceId} and p.deleted_at is null
            ${q ? db()`and (p.title ilike ${q} or s.sku ilike ${q} or s.barcode ilike ${q})` : db()``}
            ${only_out_of_stock ? db()`and coalesce(st.on_hand, 0) <= 0` : db()``}
          order by p.updated_at desc
          limit ${limit}`;
        const label = (c: string) => CHANNEL_LABEL[c as keyof typeof CHANNEL_LABEL] ?? c;
        return ok({
          products: rows.map((r) => ({
            product_id: r.id,
            title: r.title,
            sku: r.sku,
            barcode: r.barcode,
            stock: r.on_hand,
            price_gbp: pounds(r.base_price_minor),
            live_on: (r.live_on ?? []).map(label),
            failed_on: (r.failed_on ?? []).map(label),
          })),
        });
      }),
  );

  server.registerTool(
    "get_product",
    {
      title: "Get a product",
      annotations: {
        title: "Get a product",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "One product in full: details, photos, each marketplace listing (status, price, anything it keeps as its own, last error) and, for marketplaces it is not on yet, whether it is ready to publish and exactly what is missing.",
      inputSchema: z.object({ product_id: productId }),
    },
    async ({ product_id }) =>
      guarded(principal(), false, async ({ workspaceId }) => {
        const planned = await planProduct(workspaceId, product_id);
        if (!planned) return problem("That product was not found.");
        const { product, plans } = planned;
        const listings = await db()<
          {
            id: string;
            channel_account_id: string;
            channel: string;
            status: string;
            price_minor: string | null;
            title_snapshot: string | null;
            own_fields: string[];
            last_error: { message?: string } | null;
          }[]
        >`
          select l.id, l.channel_account_id, a.channel, l.status, l.price_minor, l.title_snapshot, l.own_fields, l.last_error
          from public.channel_listings l join public.channel_accounts a on a.id = l.channel_account_id
          where l.sku_id = ${product.sku_id} and a.deleted_at is null and l.managed`;
        return ok({
          product_id: product.id,
          title: product.title,
          description: product.description,
          sku: product.sku,
          barcode: product.barcode,
          condition: product.condition,
          brand: product.brand,
          price_gbp: pounds(product.base_price_minor),
          stock: product.on_hand,
          photos: product.photo_urls,
          product_page: `${issuer()}/app/catalogue/${product.id}`,
          listings: listings.map((l) => ({
            marketplace_account_id: l.channel_account_id,
            marketplace: CHANNEL_LABEL[l.channel as keyof typeof CHANNEL_LABEL] ?? l.channel,
            status: l.status,
            price_gbp: pounds(l.price_minor),
            title_on_marketplace: l.title_snapshot,
            keeps_its_own: l.own_fields,
            error: l.status === "error" ? plainMarketplaceMessage(l.last_error?.message ?? "failed") : undefined,
          })),
          publishing: plans.map((p) => ({
            marketplace_account_id: p.accountId,
            marketplace: p.label,
            shop: p.accountName,
            already_listed: p.listing ? p.listing.status : null,
            ready: p.ready,
            price_there_gbp: pounds(p.priceMinor),
            price_rule: p.priceRule,
            category: p.category ? { id: p.category.id, name: p.category.name } : null,
            suggested_categories: p.suggestions.slice(0, 5),
            problems: p.problems,
            unavailable: p.unavailable,
            missing: p.missing.map((m) => ({
              field: m.name,
              label: m.label ?? m.name,
              ...(m.values?.length
                ? {
                    allowed: m.values
                      .slice(0, 40)
                      .map((v, i) => (m.valueLabels?.[i] ? `${v} (${m.valueLabels[i]})` : v)),
                    only_these: Boolean(m.selectionOnly),
                  }
                : {}),
            })),
          })),
        });
      }),
  );

  server.registerTool(
    "search_categories",
    {
      title: "Search a marketplace's categories",
      annotations: {
        title: "Search a marketplace's categories",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      description:
        "Find a category (or, for Amazon, a catalogue product by keywords, barcode or ASIN) on one connected marketplace. Use the id in publish_product's answers.",
      inputSchema: z.object({
        marketplace: z
          .string()
          .min(1)
          .describe('A marketplace name ("ebay", "etsy", "tiktok", "amazon") or account id.'),
        query: z.string().min(2).max(120),
      }),
    },
    async ({ marketplace, query }) =>
      guarded(principal(), false, async ({ workspaceId }) => {
        const { ids } = await resolveMarketplaces(workspaceId, [marketplace]);
        const accountId = ids[0];
        if (!accountId) return problem(`No connected marketplace called "${marketplace}".`);
        const found = await searchCategoriesFor(workspaceId, accountId, query);
        return ok({ marketplace_account_id: accountId, results: found.slice(0, 15) });
      }),
  );

  server.registerTool(
    "create_product",
    {
      title: "Create a product",
      annotations: {
        title: "Create a product",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Add a product to the catalogue with its stock. Does not publish it; call publish_product next. Photos the seller attached in the chat go in `photos` (ChatGPT passes them); public https image links go in photo_urls. With no photos, call add_photos afterwards so the seller can add them.",
      inputSchema: z.object({
        title: z.string().min(1).max(80).describe("Up to 80 characters (eBay's limit)."),
        description: z.string().min(1).max(20000),
        price_gbp: z.number().positive(),
        quantity: z.number().int().min(1).max(100000),
        condition: z.enum(ops.CONDITIONS).default("new"),
        brand: z.string().max(65).optional(),
        colour: z.string().max(40).optional(),
        size: z.string().max(40).optional(),
        material: z.string().max(60).optional(),
        barcode: z.string().max(20).optional().describe("EAN, UPC or ISBN. Amazon needs one."),
        sku: z.string().max(80).optional().describe("Left out, Mastore makes one."),
        cost_gbp: z.number().min(0).optional().describe("What the seller paid, for margin."),
        photo_urls: z.array(z.string().url()).max(12).optional(),
        photos: z
          .array(chatFile)
          .max(12)
          .optional()
          .describe("Photos the seller attached in the chat (ChatGPT passes these)."),
      }),
      _meta: { "openai/fileParams": ["photos"] },
    },
    async (a) =>
      guarded(principal(), true, async (actor) => {
        const photos = (a.photo_urls ?? []).filter((u) => /^https:\/\//.test(u));
        const r = await ops.createProduct(actor, {
          title: a.title,
          description: a.description,
          priceMinor: pence(a.price_gbp),
          quantity: a.quantity,
          condition: a.condition,
          ...(a.brand ? { brand: a.brand } : {}),
          ...(a.colour ? { colour: a.colour } : {}),
          ...(a.size ? { size: a.size } : {}),
          ...(a.material ? { material: a.material } : {}),
          ...(a.barcode ? { barcode: a.barcode } : {}),
          ...(a.sku ? { sku: a.sku } : {}),
          costMinor: a.cost_gbp === undefined ? null : pence(a.cost_gbp),
          photoUrls: photos,
        });
        let attached = 0;
        if (a.photos?.length) {
          const p = principal();
          const grant = await grantFrom(
            uploadToken({
              userId: actor.userId,
              workspaceId: actor.workspaceId,
              clientId: p.clientId,
              productId: r.productId,
              generation: await tokenGeneration(actor.workspaceId),
            }),
          );
          if (grant) {
            const files: Uint8Array[] = [];
            for (const f of a.photos) files.push(await fetchPhoto(f.download_url));
            attached = (await addPhotos(grant, files)).added;
          }
        }
        return ok({
          product_id: r.productId,
          sku: r.sku,
          photos_added: photos.length + attached,
          next: "If the seller has photos to add, call add_photos. Then call get_product to see what each marketplace needs, and publish_product.",
        });
      }),
  );

  server.registerTool(
    "update_product",
    {
      title: "Edit a product",
      annotations: {
        title: "Edit a product",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      description:
        "Change a product's details for every marketplace. Only what changes is sent. To give one marketplace a different price or title while the product stays the same, use set_marketplace_value instead. Stock is changed with set_stock.",
      inputSchema: z.object({
        product_id: productId,
        title: z.string().min(1).max(80).optional(),
        description: z.string().max(20000).optional(),
        price_gbp: z.number().positive().optional(),
        condition: z.enum(ops.CONDITIONS).optional(),
        brand: z.string().max(65).optional(),
        colour: z.string().max(40).optional(),
        size: z.string().max(40).optional(),
        material: z.string().max(60).optional(),
        barcode: z.string().max(20).optional(),
        cost_gbp: z.number().min(0).optional(),
        photo_urls: z.array(z.string().url()).max(12).optional().describe("Replaces all photos."),
        only_marketplaces: marketplaceList.optional(),
      }),
    },
    async (a) =>
      guarded(principal(), true, async (actor) => {
        let sendTo: Set<string> | null = null;
        if (a.only_marketplaces) {
          const { ids, unknown } = await resolveMarketplaces(actor.workspaceId, a.only_marketplaces);
          if (unknown.length) return problem(`Not connected: ${unknown.join(", ")}.`);
          const live = await db()<{ id: string; channel_account_id: string }[]>`
            select l.id, l.channel_account_id from public.channel_listings l
            join public.skus s on s.id = l.sku_id where s.product_id = ${a.product_id} and l.workspace_id = ${actor.workspaceId}`;
          sendTo = new Set(live.filter((l) => ids.includes(l.channel_account_id)).map((l) => l.id));
        }
        const r = await ops.updateProduct(
          actor,
          a.product_id,
          {
            ...(a.title !== undefined ? { title: a.title } : {}),
            ...(a.description !== undefined ? { description: a.description } : {}),
            ...(a.price_gbp !== undefined ? { priceMinor: pence(a.price_gbp) } : {}),
            ...(a.condition !== undefined ? { condition: a.condition } : {}),
            ...(a.brand !== undefined ? { brand: a.brand } : {}),
            ...(a.colour !== undefined ? { colour: a.colour } : {}),
            ...(a.size !== undefined ? { size: a.size } : {}),
            ...(a.material !== undefined ? { material: a.material } : {}),
            ...(a.barcode !== undefined ? { barcode: a.barcode } : {}),
            ...(a.cost_gbp !== undefined ? { costMinor: pence(a.cost_gbp) } : {}),
            ...(a.photo_urls !== undefined ? { photoUrls: a.photo_urls.filter((u) => /^https:\/\//.test(u)) } : {}),
          },
          sendTo,
        );
        return ok({
          title: r.title,
          changed: r.changed,
          listings_updated: r.updated,
          listings_left_as_they_are: r.kept,
        });
      }),
  );

  server.registerTool(
    "add_photos",
    {
      title: "Add photos",
      annotations: {
        title: "Add photos",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      description:
        "Add photos to a product, after its others; every live listing gets them. In ChatGPT, pass the photos from the chat as `photos`. With public https links, pass photo_urls. With neither, call it anyway: it shows Mastore's photo panel in the chat where the seller picks photos from their device, and returns upload_page, a link that works on any phone for 30 minutes.",
      inputSchema: z.object({
        product_id: productId,
        photos: z
          .array(chatFile)
          .max(12)
          .optional()
          .describe("Photos the seller attached in the chat (ChatGPT passes these)."),
        photo_urls: z.array(z.string().url()).max(12).optional().describe("Public https image links."),
      }),
      _meta: {
        ui: { resourceUri: PANEL_URI },
        "openai/outputTemplate": PANEL_URI,
        "openai/fileParams": ["photos"],
        "openai/toolInvocation/invoking": "Opening Mastore's photo panel",
        "openai/toolInvocation/invoked": "Photo panel ready",
      },
    },
    async (a) =>
      guarded(principal(), true, async (actor) => {
        const p = principal();
        const token = uploadToken({
          userId: actor.userId,
          workspaceId: actor.workspaceId,
          clientId: p.clientId,
          productId: a.product_id,
          generation: await tokenGeneration(actor.workspaceId),
        });
        const grant = await grantFrom(token);
        if (!grant) return problem("Adding photos isn't available for this workspace right now.");
        const links = (a.photo_urls ?? []).filter((u) => /^https:\/\//.test(u));
        if (!(await productSummary(grant))) return problem("That product was not found.");
        // One at a time: each photo can be up to 15 MB.
        const files: Uint8Array[] = [];
        for (const u of [...(a.photos ?? []).map((f) => f.download_url), ...links]) files.push(await fetchPhoto(u));
        let r: { added: number; photos: string[]; title: string };
        if (files.length) r = await addPhotos(grant, files);
        else {
          const current = await productSummary(grant);
          if (!current) return problem("That product was not found.");
          r = { added: 0, photos: current.photos, title: current.title };
        }
        const urls = uploadUrls(token);
        return ok({
          product_id: a.product_id,
          title: r.title,
          photos_added: r.added,
          photos: r.photos,
          upload_api: urls.api,
          upload_page: urls.page,
          upload_link_expires_in_minutes: 30,
          note: r.added
            ? `Added ${r.added} photo(s).`
            : "Mastore's photo panel is shown in the chat: tell the seller to add photos there. Do not paste upload_page unless the seller says the panel isn't showing; it is a private link for this product.",
        });
      }),
  );

  server.registerResource(
    "photo-panel",
    PANEL_URI,
    { title: "Add photos", description: "Mastore's photo panel", mimeType: PANEL_MIME },
    async (uri) => {
      const storage = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL as string).origin;
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: PANEL_MIME,
            text: panelHtml(),
            _meta: {
              ui: { csp: { connectDomains: [issuer()], resourceDomains: [storage] }, prefersBorder: false },
              "openai/widgetCSP": {
                connect_domains: [issuer()],
                resource_domains: [storage],
                redirect_domains: [issuer()],
              },
              "openai/widgetDescription": "Mastore's photo panel: the seller adds photos to the product here.",
            },
          },
        ],
      };
    },
  );

  server.registerTool(
    "set_stock",
    {
      title: "Set stock",
      annotations: {
        title: "Set stock",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      description: "Set a product's stock to an exact number. Every live listing on every marketplace follows.",
      inputSchema: z.object({ product_id: productId, quantity: z.number().int().min(0).max(100000) }),
    },
    async ({ product_id, quantity }) =>
      guarded(principal(), true, async (actor) => {
        const r = await ops.setStock(actor, product_id, quantity);
        return ok({ title: r.title, stock: r.onHand, marketplaces_updated: r.updates, unchanged: r.unchanged });
      }),
  );

  server.registerTool(
    "publish_product",
    {
      title: "Publish to marketplaces",
      annotations: {
        title: "Publish to marketplaces",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      description:
        "List a product on one or more connected marketplaces. answers fills what get_product reported missing (a category id and field values). Marketplaces that are still not ready are reported with what is missing.",
      inputSchema: z.object({
        product_id: productId,
        marketplaces: marketplaceList,
        answers: z
          .array(
            z.object({
              marketplace: z.string().min(1),
              category_id: z.string().optional(),
              category_name: z.string().optional(),
              values: z
                .record(z.string(), z.string())
                .optional()
                .describe("Field name to value, as get_product names them."),
            }),
          )
          .optional(),
      }),
    },
    async (a) =>
      guarded(principal(), true, async (actor) => {
        const { ids, unknown } = await resolveMarketplaces(actor.workspaceId, a.marketplaces);
        if (unknown.length) return problem(`Not connected: ${unknown.join(", ")}.`);
        const answers = new Map<string, ops.ChannelAnswers>();
        for (const ans of a.answers ?? []) {
          const r = await resolveMarketplaces(actor.workspaceId, [ans.marketplace]);
          for (const id of r.ids) {
            answers.set(id, {
              ...(ans.category_id
                ? { category: { id: ans.category_id, name: ans.category_name ?? ans.category_id } }
                : {}),
              values: ans.values ?? {},
            });
          }
        }
        const r = await ops.publish(actor, a.product_id, new Set(ids), answers);
        // Wait for what each marketplace said, so the seller hears it now rather than a guess.
        const results = r.sent.length ? await publishOutcome(actor.workspaceId, a.product_id, ids) : [];
        const waiting = results.filter((x) => x.result === "still sending");
        return ok({
          results,
          already_listed: r.alreadyLive,
          not_ready: r.blocked,
          note: results.some((x) => x.result === "refused")
            ? "Tell the seller what the marketplace refused, in its words, and what to change. Fix it with update_product or publish_product answers, then publish again."
            : waiting.length
              ? "Some marketplaces have not answered yet. Check again with get_product in a minute before telling the seller it is live."
              : "Live. TikTok Shop may still review a new product before buyers see it; Amazon can take up to 15 minutes to show it.",
        });
      }),
  );

  server.registerTool(
    "set_marketplace_value",
    {
      title: "Set one marketplace's own price or title",
      annotations: {
        title: "Set one marketplace's own price or title",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      description:
        "Gives a product a different price and/or title on one marketplace only, for example £45 on TikTok Shop while eBay and Etsy stay at £52. The product and other marketplaces do not change. use_mastore_value undoes it.",
      inputSchema: z.object({
        product_id: productId,
        marketplace: z.string().min(1).describe("e.g. TikTok Shop, eBay, Etsy, Amazon, or the shop's name"),
        price_gbp: z.number().positive().optional(),
        title: z.string().min(1).max(80).optional(),
      }),
    },
    async ({ product_id, marketplace, price_gbp, title }) =>
      guarded(principal(), true, async (actor) => {
        if (price_gbp === undefined && title === undefined) return problem("Give a price_gbp, a title, or both.");
        const { ids } = await resolveMarketplaces(actor.workspaceId, [marketplace]);
        const rows = await db()<{ id: string }[]>`
          select l.id from public.channel_listings l join public.skus s on s.id = l.sku_id
          where s.product_id = ${product_id} and l.workspace_id = ${actor.workspaceId}
            and l.channel_account_id = any(${ids}::uuid[]) and l.managed and l.status = 'active'`;
        if (!rows.length) return problem(`This product is not live on ${marketplace}.`);
        const done: string[] = [];
        for (const row of rows) {
          const r = await ops.setListingOwn(actor, product_id, row.id, {
            ...(price_gbp !== undefined ? { priceMinor: pence(price_gbp) } : {}),
            ...(title !== undefined ? { title } : {}),
          });
          done.push(r.label);
        }
        return ok({ updated: done, other_marketplaces: "unchanged" });
      }),
  );

  server.registerTool(
    "use_mastore_value",
    {
      title: "Make a marketplace follow Mastore again",
      annotations: {
        title: "Make a marketplace follow Mastore again",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      description:
        "A listing that keeps its own title, price or description (set on the marketplace, or left out of an edit) goes back to the product's value now and follows future edits.",
      inputSchema: z.object({
        product_id: productId,
        marketplace: z.string().min(1),
        field: z.enum(OWN_FIELDS),
      }),
    },
    async ({ product_id, marketplace, field }) =>
      guarded(principal(), true, async (actor) => {
        const { ids } = await resolveMarketplaces(actor.workspaceId, [marketplace]);
        const rows = await db()<{ id: string }[]>`
          select l.id from public.channel_listings l join public.skus s on s.id = l.sku_id
          where s.product_id = ${product_id} and l.workspace_id = ${actor.workspaceId}
            and l.channel_account_id = any(${ids}::uuid[]) and l.managed`;
        if (!rows.length) return problem(`This product is not listed on ${marketplace}.`);
        const done: string[] = [];
        for (const row of rows) done.push((await ops.followMastore(actor, product_id, row.id, field)).label);
        return ok({ now_following_mastore: done, field });
      }),
  );

  server.registerTool(
    "remove_product",
    {
      title: "Remove a product and end its listings",
      annotations: {
        title: "Remove a product and end its listings",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      description:
        "Ends the product on every marketplace it is live on and moves it to Removed products, where the seller can restore it in Mastore (listings that ended stay ended until published again). Call it once without confirmation: nothing changes, and you get back what would happen and a code. Ask the seller (unless they already answered yes to a question naming this product), and only after their yes call it again with that code. The request to remove or end is not itself the yes.",
      inputSchema: z.object({
        product_id: productId,
        confirmation: z
          .string()
          .optional()
          .describe(
            "Leave out the first time. Pass the code from that first answer only after the seller has said yes in a new message.",
          ),
      }),
    },
    async ({ product_id, confirmation }) =>
      guarded(principal(), true, async (actor) => {
        if (!confirmed("remove_product", actor.workspaceId, product_id, confirmation)) {
          const [p] = await db()<{ title: string; live: string[] | null }[]>`
            select p.title, array_agg(distinct a.channel) filter (where l.status = 'active' and l.managed) as live
            from public.products p
            left join public.skus s on s.product_id = p.id
            left join public.channel_listings l on l.sku_id = s.id
            left join public.channel_accounts a on a.id = l.channel_account_id and a.deleted_at is null
            where p.id = ${product_id} and p.workspace_id = ${actor.workspaceId} and p.deleted_at is null
            group by p.title`;
          if (!p) return problem("That product was not found.");
          const live = (p.live ?? []).map((c) => CHANNEL_LABEL[c as keyof typeof CHANNEL_LABEL] ?? c);
          return ok({
            not_done_yet: true,
            would_remove: p.title,
            would_end_on: live,
            confirmation: confirmationCode("remove_product", actor.workspaceId, product_id),
            ask_the_seller: `Remove ${p.title}${live.length ? ` and end it on ${live.join(", ")}` : ""}? It can be restored later from Removed products.`,
            note: "Nothing has changed. If the seller has already answered yes to a question naming this product and what happens to it, call remove_product again now with this confirmation. Otherwise ask them this question and stop; their request on its own is not the yes.",
          });
        }
        const r = await ops.removeProduct(actor, product_id);
        return ok({ removed: r.title, listings_being_ended: r.ending });
      }),
  );

  server.registerTool(
    "end_listing",
    {
      title: "End a listing on one marketplace",
      annotations: {
        title: "End a listing on one marketplace",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      description:
        "Ends a product's listing on one marketplace only. The product, its stock and its other marketplaces stay as they are, and it can be published there again later. To take a product off everywhere and out of the catalogue, use remove_product. Call it once without confirmation: nothing changes, and you get back what would happen and a code. Ask the seller (unless they already answered yes to a question naming this product), and only after their yes call it again with that code. The request to remove or end is not itself the yes.",
      inputSchema: z.object({
        product_id: productId,
        marketplace: z.string().min(1).describe('"ebay", "amazon", "etsy", "tiktok" or a marketplace_account_id.'),
        confirmation: z
          .string()
          .optional()
          .describe(
            "Leave out the first time. Pass the code from that first answer only after the seller has said yes in a new message.",
          ),
      }),
    },
    async (a) =>
      guarded(principal(), true, async (actor) => {
        const { ids, unknown } = await resolveMarketplaces(actor.workspaceId, [a.marketplace]);
        if (unknown.length || !ids.length) return problem(`No connected marketplace called "${a.marketplace}".`);
        const listings = await db()<{ id: string }[]>`
          select l.id from public.channel_listings l join public.skus s on s.id = l.sku_id
          where s.product_id = ${a.product_id} and l.workspace_id = ${actor.workspaceId}
            and l.channel_account_id = any(${ids}) and l.status in ('active', 'error')`;
        if (!listings.length)
          return problem(`This product isn't listed on ${a.marketplace}, so there is nothing to end.`);
        const target = `${a.product_id}:${[...ids].sort().join(",")}`;
        if (!confirmed("end_listing", actor.workspaceId, target, a.confirmation)) {
          const [p] = await db()<{ title: string }[]>`
            select title from public.products where id = ${a.product_id} and workspace_id = ${actor.workspaceId}`;
          return ok({
            not_done_yet: true,
            would_end: p?.title ?? "this product",
            on: a.marketplace,
            confirmation: confirmationCode("end_listing", actor.workspaceId, target),
            ask_the_seller: `End ${p?.title ?? "this product"} on ${a.marketplace}? It stays in Mastore and on your other marketplaces.`,
            note: "Nothing has changed. If the seller has already answered yes to a question naming this product and what happens to it, call end_listing again now with this confirmation. Otherwise ask them this question and stop; their request on its own is not the yes.",
          });
        }
        const ended: string[] = [];
        for (const l of listings) ended.push((await ops.endListing(actor, a.product_id, l.id)).label);
        return ok({
          ending_on: ended,
          note: "Ending usually takes under a minute. The product and its other listings are unchanged.",
        });
      }),
  );

  server.registerTool(
    "review_imported_listings",
    {
      title: "Check imported listings",
      annotations: {
        title: "Check imported listings",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Listings that were already on a marketplace wait for one check before Mastore syncs them. Shows the ones that look like the same item on more than one marketplace (with why: same SKU, same barcode or similar titles) and a safe stock number for each. Go through them with the seller, then call confirm_imported_listings.",
      inputSchema: z.object({}),
    },
    async () =>
      guarded(principal(), false, async ({ workspaceId }) => {
        const r = await loadReview(workspaceId);
        return ok({
          waiting: r.waiting,
          from: r.marketplaces,
          groups: r.groups.map((g, i) => ({
            group: i,
            why: g.reason === "sku" ? "same SKU" : g.reason === "barcode" ? "same barcode" : "similar titles",
            likely_same_item: g.strong,
            suggested_stock: g.suggestedStock,
            products: g.products.map((p) => ({
              product_id: p.productId,
              title: p.title,
              photo: p.photo,
              listings: p.listings.map((l) => ({
                marketplace: l.marketplace,
                price_gbp: pounds(l.priceMinor),
                stock_there: l.quantity,
              })),
            })),
          })),
          review_page: `${issuer()}/app/catalogue/review`,
        });
      }),
  );

  server.registerTool(
    "confirm_imported_listings",
    {
      title: "Confirm imported listings and start syncing",
      annotations: {
        title: "Confirm imported listings and start syncing",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      description:
        "Apply the seller's answers from review_imported_listings: for each group, whether it is the same item (merge into one product with one stock count) and the stock. Groups left out are kept as separate items. Then every waiting listing starts syncing. Ask the seller before calling.",
      inputSchema: z.object({
        decisions: z
          .array(
            z.object({
              product_ids: z.array(z.string().uuid()).min(1),
              same_item: z.boolean(),
              stock: z.number().int().min(0).max(100000),
            }),
          )
          .describe("One per group the seller answered. Same SKU groups always have same_item: true."),
      }),
    },
    async ({ decisions }) =>
      guarded(principal(), true, async (actor) => {
        const r = await applyReview(
          actor,
          decisions.map((d) => ({ productIds: d.product_ids, merge: d.same_item, stock: d.stock })),
        );
        return ok({ merged: r.merged, kept_apart: r.keptApart, now_syncing: r.syncing });
      }),
  );

  server.registerTool(
    "list_returns",
    {
      title: "List returns",
      annotations: {
        title: "List returns",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description: "Buyer returns waiting for the seller's decision (or all recent ones).",
      inputSchema: z.object({ only_waiting: z.boolean().default(true) }),
    },
    async ({ only_waiting }) =>
      guarded(principal(), false, async ({ workspaceId }) => {
        const rows = await db()<
          {
            id: string;
            channel: string;
            external_order_id: string;
            quantity: number;
            reason: string | null;
            status: string;
            occurred_at: string;
            title: string | null;
          }[]
        >`
          select r.id, a.channel, r.external_order_id, r.quantity, r.reason, r.status, r.occurred_at, p.title
          from public.return_requests r
          join public.channel_accounts a on a.id = r.channel_account_id
          left join public.skus s on s.id = r.sku_id left join public.products p on p.id = s.product_id
          where r.workspace_id = ${workspaceId} ${only_waiting ? db()`and r.status = 'pending'` : db()``}
          order by r.created_at desc limit 50`;
        return ok({
          returns: rows.map((r) => ({
            return_id: r.id,
            marketplace: CHANNEL_LABEL[r.channel as keyof typeof CHANNEL_LABEL] ?? r.channel,
            order: r.external_order_id,
            product: r.title,
            quantity: r.quantity,
            reason: r.reason,
            status: r.status,
            opened: r.occurred_at,
          })),
        });
      }),
  );

  server.registerTool(
    "decide_return",
    {
      title: "Restock or keep off sale",
      annotations: {
        title: "Restock or keep off sale",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      description:
        "Decide a buyer return: restock puts the item back on sale on every marketplace; otherwise it stays off sale. Ask the seller whether the item is fit to resell.",
      inputSchema: z.object({ return_id: z.string().uuid(), restock: z.boolean() }),
    },
    async ({ return_id, restock }) =>
      guarded(principal(), true, async (actor) => {
        const r = await ops.decideReturn(actor, return_id, restock);
        return ok({ order: r.orderId, restocked: r.restocked, already_decided: r.alreadyDecided });
      }),
  );

  server.registerTool(
    "sales_summary",
    {
      title: "Sales summary",
      annotations: {
        title: "Sales summary",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Sales over the last N days: units and revenue per marketplace, best sellers, and each sale with its marketplace and price.",
      inputSchema: z.object({ days: z.number().int().min(1).max(90).default(7) }),
    },
    async ({ days }) =>
      guarded(principal(), false, async ({ workspaceId }) => {
        const since = new Date(Date.now() - days * 86400_000).toISOString();
        const rows = await db()<
          {
            occurred_at: string;
            channel: string | null;
            title: string | null;
            units: number;
            unit_price_minor: string | null;
          }[]
        >`
          select e.occurred_at, a.channel, p.title, -e.quantity_delta as units, e.metadata->>'unit_price_minor' as unit_price_minor
          from public.ledger_events e
          left join public.channel_accounts a on a.id = e.source_channel_account_id
          left join public.skus s on s.id = e.sku_id left join public.products p on p.id = s.product_id
          where e.workspace_id = ${workspaceId} and e.kind = 'sale' and e.occurred_at >= ${since}
          order by e.occurred_at desc limit 500`;
        const by = new Map<string, { units: number; revenue_minor: number }>();
        const top = new Map<string, number>();
        for (const r of rows) {
          const m = CHANNEL_LABEL[(r.channel ?? "") as keyof typeof CHANNEL_LABEL] ?? r.channel ?? "unknown";
          const cur = by.get(m) ?? { units: 0, revenue_minor: 0 };
          cur.units += r.units;
          cur.revenue_minor += r.units * Number(r.unit_price_minor ?? 0);
          by.set(m, cur);
          const t = r.title ?? "unknown product";
          top.set(t, (top.get(t) ?? 0) + r.units);
        }
        return ok({
          days,
          total_units: rows.reduce((n, r) => n + r.units, 0),
          by_marketplace: [...by].map(([marketplace, v]) => ({
            marketplace,
            units: v.units,
            revenue_gbp: pounds(v.revenue_minor),
          })),
          best_sellers: [...top]
            .sort((x, y) => y[1] - x[1])
            .slice(0, 10)
            .map(([title, units]) => ({ title, units })),
          sales: rows.slice(0, 50).map((r) => ({
            when: r.occurred_at,
            marketplace: CHANNEL_LABEL[(r.channel ?? "") as keyof typeof CHANNEL_LABEL] ?? r.channel,
            product: r.title,
            units: r.units,
            price_gbp: pounds(r.unit_price_minor),
          })),
          note: "Revenue is the item price before marketplace fees and postage.",
        });
      }),
  );

  server.registerTool(
    "recent_activity",
    {
      title: "Recent activity",
      annotations: {
        title: "Recent activity",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description: "What Mastore has done lately, in plain words: sales, stock updates, publishes, errors.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(100).default(30) }),
    },
    async ({ limit }) =>
      guarded(principal(), false, async ({ workspaceId }) => {
        const rows = await db()<{ created_at: string; level: string; message: string }[]>`
          select created_at, level, message from public.activity_log
          where workspace_id = ${workspaceId} order by created_at desc limit ${limit}`;
        return ok({ activity: rows.map((r) => ({ when: r.created_at, level: r.level, what: r.message })) });
      }),
  );

  server.registerTool(
    "set_sync",
    {
      title: "Turn sync on or off for a marketplace",
      annotations: {
        title: "Turn sync on or off for a marketplace",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      description:
        "Pause (off) or resume (on) Mastore's updates to one marketplace. Confirm with the seller before pausing.",
      inputSchema: z.object({ marketplace: z.string().min(1), on: z.boolean() }),
    },
    async ({ marketplace, on }) =>
      guarded(principal(), true, async ({ workspaceId }) => {
        const { ids } = await resolveMarketplaces(workspaceId, [marketplace]);
        if (!ids.length) return problem(`No connected marketplace called "${marketplace}".`);
        await db()`update public.channel_accounts set sync_enabled = ${on} where id = any(${ids}::uuid[]) and workspace_id = ${workspaceId}`;
        return ok({ marketplace, sync_on: on });
      }),
  );
}
