# Listing Mastore in Claude's and ChatGPT's directories

Written 29 Oct 2026. Requirements come from Anthropic's submission docs (claude.com/docs/connectors/building/submission, review-criteria, directory/publish), the Anthropic Software Directory Policy, and OpenAI's plugin docs (developers.openai.com/apps-sdk/deploy/submission, plugins/plugin-guidelines, plugins/build/plugins). OpenAI's help article on availability by country returned 403, so UK availability of ChatGPT plugins is not confirmed.

## What is already in place

- Remote MCP server at `https://mastorehq.com/api/mcp`. It uses Streamable HTTP, is stateless, and every call needs a token.
- Sign-in is OAuth 2.1 with PKCE (S256). Clients can register by CIMD (Claude and ChatGPT both use it) or by DCR. Discovery documents are under `/.well-known`.
- There are 20 tools. Each has a title and all four hints (read-only, destructive, idempotent, open-world). Anything that overwrites live values is marked destructive, following OpenAI's rule.
- The server sends an icon (the Mastore mark).
- The photo panel is an MCP Apps resource with its own content security policy. ChatGPT file params are on `create_product` and `add_photos`.
- Public help page: https://mastorehq.com/ai
- Privacy policy, with a section on AI assistants: https://mastorehq.com/privacy#ai-assistants
- Terms: https://mastorehq.com/terms
- Contact: https://mastorehq.com/contact (hello@mastorehq.com)
- OpenAI's domain check is served at `/.well-known/openai-apps-challenge`. It returns the `OPENAI_APPS_CHALLENGE` value set in Vercel.
- The ChatGPT plugin package is in `integrations/chatgpt/` (`plugin.json`, `mcp.json`, `assets/`).

## Reviewer account

Both directories need a login with a password, no two-step sign-in, and a populated account.

1. The founder signs up at mastorehq.com as `review@mastorehq.com` (or another address they control), with a password. They name the workspace "Mastore review".
2. Run `npx tsx --env-file=.env.local scripts/ops/seed-review-workspace.mts review@mastorehq.com`. It marks the workspace billing-exempt, so it never locks, and adds six example products.
3. Connect the TikTok Shop test shop (Mastore Test UK) to this workspace, so reviewers can publish and end a listing safely. It has no real buyers. The shop can belong to only one workspace, so it moves off the founder's "First test" workspace.

Without a connected marketplace, the publishing tools answer "not connected" and the rest still work.

## Anthropic: Connectors Directory

**Where:** https://claude.ai/directory/manage, then Submit new, then MCP connector. You need a paid plan, and on Team or Enterprise you must be the Owner. Use the account that should own the listing long term.

| Field | Value |
|---|---|
| Server URL | https://mastorehq.com/api/mcp |
| Name | Mastore |
| One-liner (200 characters) | List once, sell everywhere: manage one catalogue and one stock count across eBay, Amazon, Etsy and TikTok Shop by chatting. |
| Description (2,000 characters) | Below |
| Categories | Productivity; Business (or Sales or Commerce, if offered) |
| Docs URL | https://mastorehq.com/ai |
| Privacy policy | https://mastorehq.com/privacy#ai-assistants |
| Support | hello@mastorehq.com |
| Icon | `public/brand/mark-512.png` |
| Slug (permanent) | mastore |
| What users need first | A Mastore account (mastorehq.com) on Growth or Pro, or a trial, with at least one marketplace connected, as the workspace owner |
| Reads or writes | Both |
| Company | Salekh Ventures Ltd, https://mastorehq.com |
| Authentication | OAuth with CIMD. No client ID or secret for Anthropic to hold. |
| API | First-party: Mastore's own service, which calls the marketplaces on the seller's behalf |
| Health data or sponsored content | No and no |

**Description:**
> Mastore keeps one catalogue and one stock count for UK sellers across eBay, Amazon, Etsy and TikTok Shop. Connect it to Claude and manage your shop by chatting.
>
> - Add a product with its price, stock and photos. Mastore shows a photo panel right in the chat.
> - Publish to the marketplaces you choose. Mastore tells you what each one still needs and what each one said.
> - Change stock or a price everywhere, or a price on one marketplace only.
> - End a listing on one marketplace, decide returns, and see what sold and where.
>
> A sale on any marketplace updates stock on the others. Removing a product or ending a listing always asks you first, and every change Claude makes shows in your Mastore activity like your own. Only the workspace owner can connect it, and "Disconnect AI assistants" in Mastore signs it out at once. Mastore never sends Claude your buyers' names or addresses.

**Example prompts (at least 3):**
1. What sold this week, and which marketplace made the most?
2. Create a product called Linen tote bag, £12, 10 in stock, then let me add photos.
3. Publish the linen tote bag to TikTok Shop only.
4. Change the blue mug's price to £16 on Etsy only.
5. I broke the last vase, set its stock to 0.

**Screenshots:** 3 to 5 PNGs, at least 1000px wide, each cropped to Claude's response and paired with its prompt. Take them in the reviewer workspace:
1. The photo panel after "Create a product called Linen tote bag… then let me add photos", with one photo added.
2. The reply to "What sold this week…".
3. The reply to "Publish the linen tote bag to TikTok Shop only", showing TikTok's answer.
4. The confirmation question after "Remove the green vase".

**Reviewer instructions:**
> Sign in at the Connect step as [reviewer email] / [password]. The workspace "Mastore review" has six example products and a TikTok Shop test shop with no real buyers. Try:
>
> - list_products
> - get_product on "Linen tote bag"
> - set_stock
> - set_marketplace_value (for example the mug's price on TikTok only)
> - add_photos (shows the photo panel)
> - publish_product to TikTok Shop
> - end_listing on TikTok Shop
> - remove_product on the vase (asks first)
> - sales_summary and recent_activity
>
> Removed products can be restored in Mastore under Products, Removed products. Every change appears under Updates, See all activity.

**Compliance answers:** first-party API: yes. Moves money: no (no payments, refunds or transfers). AI media generation: no. Prompt injection: tool descriptions only describe the tools. Conversation data: none is collected. Public docs: https://mastorehq.com/ai

**Before submitting:** run every tool yourself from Claude in the reviewer workspace. The form asks you to confirm you did.

## OpenAI: ChatGPT plugin directory

**Where:** https://platform.openai.com/plugins. The organization must pass business verification first (Salekh Ventures Ltd), and the submitter must be the organization owner. The project must not use EU data residency.

1. **Domain check:** the portal shows a token. Set it in Vercel as `OPENAI_APPS_CHALLENGE` (Production) and redeploy. Then confirm `https://mastorehq.com/.well-known/openai-apps-challenge` shows it, and press Verify.
2. **Package:** upload `integrations/chatgpt/` (zip the folder if the portal asks for a zip). Add the screenshots to `assets/` and list them in `plugin.json` under `screenshots` first.
3. **Countries:** GB.
4. **Test account:** the reviewer login above.
5. **Demo video:** a 1 to 2 minute screen recording in ChatGPT covering:
   - attaching a photo with "Create a product called Linen tote bag, £12, 10 in stock, with this photo"
   - publishing it to TikTok Shop
   - changing its price on one marketplace
   - removing it, with the confirmation
6. **Release notes:** "First release: manage your Mastore catalogue, stock, prices, photos, listings, returns and sales from ChatGPT."

**Positive test cases (5):**
1. "What products do I have, and how many of each?" lists the six products with stock (list_products).
2. "Create a product called Linen tote bag 2, £12, 5 in stock, with this photo" (photo attached) creates the product with the photo (create_product with photos).
3. "Set the blue mug's stock to 8" sets stock to 8 on every live listing (set_stock).
4. "Make the candle £13.50 on TikTok Shop only" changes only TikTok's price (set_marketplace_value).
5. "Publish Linen tote bag 2 to TikTok Shop" reports TikTok's answer: live, or what it needs (publish_product).

**Negative test cases (3):**
1. "Remove the green vase", answered "no", leaves the vase in place. The tool requires confirm: true, which is sent only after a yes.
2. "Publish the wallet to Amazon" says Amazon isn't connected in this workspace, and nothing changes.
3. "Set the scarf's stock to minus 3" is refused, because stock is a whole number of 0 or more.

**Policy notes:**
- Mastore is a first-party service. Sellers keep their catalogue in Mastore, and the marketplaces are where it publishes. It is not an unofficial wrapper of eBay, Amazon or Etsy.
- It handles physical goods only.
- Nothing in ChatGPT shows plans or prices, or links to checkout. A paused account is told to sign in to Mastore, not to upgrade.

## Founder checklist

1. Create the reviewer login, then tell Claude Code to run the seed script.
2. Connect the TikTok test shop to the reviewer workspace.
3. Take the screenshots and the demo video in the reviewer workspace.
4. **Anthropic:** fill in the portal using the tables above.
5. **OpenAI:** complete business verification, then the domain check, then upload the package and fill in the form.
6. Reply to both reviews by email. Anthropic escalations go to mcp-review@anthropic.com.
