# Mastore mobile app: spec

Status: **approved by the founder, 21 Oct 2026**, with the recommended answers in section 9. Anything not in this document is not built; new ideas go to "Later" at the end.

## 1. What it is

A native iPhone and Android app that does everything the web app does, designed for a phone, with one exception: **no money**. No plans, prices, trials, upgrade prompts, billing or anything that points to buying, in the app or in links out of it. Sellers sign up and pay on the web; the app is where they run their business day to day.

The bar is the founder's: immaculate. Describe once, sell everywhere, every requirement up front, no dead ends, plain British English, no slop (no hype, no em dashes, no exclamation marks), copy that matches behaviour exactly.

### Store rules this is built to

- **Apple 3.1.3(f), free companion to a paid web tool:** no purchasing in the app, and no calls to action to buy outside it. Reviewers sometimes read the example list (email, storage, hosting, calling) narrowly; the founder has shipped B2B subscription apps on this basis before. Review notes will explain that Mastore is a business tool sold on the web.
- **Apple 5.1.1(v), account deletion:** if an account can be used in the app, the app must let the user start deleting it. The Account screen's "Close this workspace" (30 days, cancellable) covers it, worded without subscription references.
- **Apple 4.2, minimum functionality:** native, not a website in a frame. Met by being native throughout, plus push, camera, scanning and Face ID.
- **Apple 4.8, sign in with Apple:** not required while Mastore offers only its own email sign-in (no Google or Facebook sign-in).
- **Google Play payments:** an app that only uses something bought elsewhere ("consumption only") is allowed and may not link to the purchase.
- **Review access:** a demo login (perf-test@mastorehq.com, a workspace with sample products on a founding plan so no billing state shows).

## 2. How it is built

### Stack

- **Expo (React Native), TypeScript, Expo Router.** Native UI and navigation, one codebase for iPhone and Android.
- **EAS Build and Submit in the cloud.** Nothing heavy on the founder's Mac (no Xcode; disk is tight). **EAS Update** ships JavaScript fixes without a store review, used for fixes only, never to add features a review did not see.
- Lives in this repo under `mobile/` as its own package with its own lockfile, outside the web app's install, so the web build and Vercel are unaffected. It imports the pure rules in `src/domain` (plans, hold-back, requirements, billing access, wording helpers) so the app and the web can never disagree on a rule.

### Data: one call per screen

The phone is often on mobile data, where every round trip costs. So the app does not query table by table:

- **Screen endpoints** under `/api/app/v1/` (Next route handlers on Vercel, London). One call returns everything a screen shows, built on the server with direct, parallel database queries (the fast path from the October performance pass).
- **Actions** go through the same `src/lib/operations` functions the web and Claude/ChatGPT already use (stock, publish, end listing, returns, the import check, and so on). Logic not yet shared (team, account, shop settings, sync switch, problems) is moved there first, so web, app and assistants share one implementation and one set of tests.
- **Auth:** Supabase session in the app (secure storage). Every endpoint verifies the bearer token (bundled public key, no download), resolves the user's workspace and role with the same rules as `requireWorkspace`/`requireOwner`, applies the billing lock (`accessFor`), and scopes every id to that workspace. Same owner-only list as the web.
- **Live updates:** Supabase Realtime, as the web's LiveRefresh: stock, listings, activity, returns. A change refreshes the screen showing it.
- **Offline:** the last data seen is cached on the device. Offline, screens show it read-only with a plain banner ("You're offline. This is how things looked at 14:05."); actions are disabled with a reason, never silently queued.

### Push notifications

Expo Notifications (APNs and FCM). A device-tokens table (new migration, RLS, human review) and a per-user preference for each kind. Sent from the jobs that already detect each event:

| Notification | When | Opens |
|---|---|---|
| Sale | Any marketplace sale ("eBay: 1 sold, Allah & Me. 14 left") | The product |
| Sold the same item twice | Oversell | The problem |
| Buyer asked to cancel | Amazon request | The order banner |
| Marketplace disconnected | Sign-in lost | Marketplaces (Reconnect) |
| Update stopped | An update a marketplace refused | Updates › Needs attention |
| Return to decide | New return | Returns |
| Listing live | Amazon/TikTok review finished | The product |

Quiet by default at night (22:00–07:00, adjustable), except "sold twice" and "disconnected".

## 3. Screens

Bottom tab bar (floating, the one place glass is used, per the design system): **Home, Products, Orders, Marketplaces, More.** Each maps to the web; the "Web" column is the page it must match feature for feature.

| App screen | Web | Notes for the phone |
|---|---|---|
| Sign in | /login | Email or password, as on the web. The sign-in email carries a code as well as the link (hosted template changed 21 Oct 2026), so the app signs in with the code wherever the email was read; the link will open the app directly once universal links are set up (needs the Apple Team ID and the Android signing fingerprint). The app never creates an account (`shouldCreateUser: false`), and an unknown email gets the same answer as a known one. No sign-up in the app (decision 1). Optional lock with Face ID, Touch ID or fingerprint: offered once on Home, switch in More, asks at launch and after 5 minutes away. |
| Home | /app | Stats as tappable cards (returns to decide is a card, as on the web), banners (import check, buyer cancel requests), activity list with product links, "See all". |
| Products | /app/catalogue | Search, stock filter, marketplace filter, infinite scroll. Swipe a row: set stock, end on a marketplace. Scan button in the header. |
| Removed | /app/catalogue?removed | Restore. |
| Product | /app/catalogue/[id] | Photos carousel, stock stepper, per-marketplace "Listed on" with shown quantity and hold-back explained, own price/title and "Use the product's", Try again, End on X, Start syncing, Remove (confirmed in a sheet, restorable from Removed). "Sell on" streams in. |
| New / edit product | /app/catalogue/new, /edit | One question per screen on the phone (title, photos, price, stock, condition, details, description), the same fields as the web form. Barcode/ISBN scan fills what it finds. |
| Sell on / Publish | product page section | Full-screen sheet: each marketplace ticked when ready, category, questions with "where this came from", publish once. |
| Publish many | /app/catalogue/publish | Multi-select from Products, then the same sheet. |
| Import check | /app/catalogue/review | Group by group, stock box validated, "Different items". |
| Orders | /app/sales | Sales figures (only on plans that include the Sales page; on other plans the tab shows the order list only, with no mention of plans), buyer cancel requests. |
| Updates | /app/sync | Needs attention (Retry), waiting, recent, problems (Dismiss), all activity. |
| Returns | /app/returns | Decide: put back on sale or not. |
| Marketplaces | /app/channels | Health, readiness checklist, sync switch (owner), Check this shop now, Import listings, Reconnect (owner). Connect a marketplace (owner): opens the marketplace's sign-in in a secure in-app browser and returns to the app. Shopify and WooCommerce ask for the store's address first, in a sheet, in the web's words. Wix, Shopify and WooCommerce are offered exactly where the web offers them (canConnect). |
| Shop settings | /app/channels/[id]/settings | Postage, returns, dispatch, Etsy answers, hold-back, price rule, eBay instant updates. |
| Disconnect | /app/channels/[id]/disconnect | Owner, confirmation. |
| More › Team | /app/team | Members, invite, remove, rename workspace, switch workspace. Seat limits are shown as plain counts ("4 of 5 logins used") with no plan names. |
| More › Account | /app/account | Weekly email, export (shares the CSV through the share sheet), close workspace (no subscription wording), leave workspace, sign out. |
| More › Notifications | new | Per-kind switches, quiet hours. |
| More › Help | new | Plain how-tos, contact email. No pricing. |
| Locked account | billing lock | Neutral: "This workspace can't be used in the app right now." Sign out, switch workspace. No reason that implies payment, no link. |

**Not in the app, by store rule:** Billing, plan change, pricing, trial banners, upgrade cards, the plan prompt, the Stripe portal. A feature the workspace's plan lacks is simply not shown (no "upgrade" anywhere). **AI assistants** connection stays on the web, because its setup page talks about plans; the app shows nothing about it.

## 4. Journeys that must work end to end

Each is walked on a real phone before its stage is called done.

1. Sign in from the email link on the phone; sign in with password; Face ID next time.
2. Open a sale notification → product → see stock went down everywhere, Amazon one fewer and why.
3. Scan a book's ISBN → found? open it. Not found? new product with title, author and language filled → photos from the camera → Sell on → publish to every ready marketplace.
4. Change stock with the stepper → every marketplace updates; live screen shows it.
5. A marketplace disconnects → notification → Reconnect (owner) or "ask the owner" (member) → stopped updates resend.
6. Buyer asks to cancel → notification → banner with the Seller Central steps → cancellation lands → stock back.
7. Return → decide → stock back or not.
8. Import check after connecting a marketplace from the phone.
9. Member: every owner-only control explains itself, nothing fails silently.
10. Locked workspace: neutral screen, nothing about money.
11. Offline and back online.

## 5. Design

- The web's design system, ported as tokens (`docs/design/mastore-design-system.md`): only its colours, Plus Jakarta Sans, its radii and type scale. Glass only on the floating tab bar and sheets' handles, never on content.
- Phone rules: 44 pt minimum touch targets; one primary action per screen, in thumb reach; sheets instead of pop-ups; native back swipe; pull to refresh; skeletons, never spinners; haptics on confirmations; respects Dynamic Type, Reduce Motion, VoiceOver/TalkBack labels; safe areas on every device.
- Brand orange #FF5B32 fails contrast for small white text (3.1:1). The app uses it only for large text, icons and fills behind ink text, unless the founder adds a darker orange (decision 4).
- Light mode only for v1, matching the web (decision 5).

## 6. Performance budgets

| Measure | Budget |
|---|---|
| Cold start to Home with data, mid-range Android on 4G | 2.0 s |
| Warm start | 0.5 s |
| Screen data, p50 / p95 server time | 150 ms / 400 ms |
| Tap to something on screen | 100 ms (skeleton) |
| Lists | 60 fps, 1,000 products (FlashList) |
| Images | Cached, sized for the screen (expo-image) |

## 7. Quality process

So a long build keeps its eye for detail and never drifts:

1. **This spec is the scope.** Anything not in it is not built; ideas go to Later.
2. **Stages with a hard gate each** (section 8). The next stage does not start until the gate passes.
3. **Every stage is checked twice:**
   - **Automatically:** typecheck, lint, unit tests for shared rules, database tests for every new endpoint (including cross-workspace and member/owner cases), Maestro end-to-end flows on iPhone and Android simulators in EAS, and a screenshot set at iPhone SE, iPhone 16, iPhone 16 Pro Max, a mid Android and a small Android.
   - **By a separate reviewer** who did not build the stage: audits the screenshots and code against this spec, the design system and the copy rules, and hunts for dead ends.
4. **The founder tests on their own phone at every gate** (TestFlight and Play internal testing). Not done until they have used it.
5. **A checklist in the repo** (`mobile/CHECKLIST.md`), one line per screen and journey, ticked only when its gate passes.
6. **Screenshots become tests:** a later change that breaks a screen fails before it ships.

## 8. Stages

| # | Stage | Gate |
|---|---|---|
| 0 | Foundations: workspace package, Expo project, design tokens and primitives, auth endpoint layer, first screen endpoint, CI with EAS builds | Signed-in empty shell on both platforms; endpoint auth tests (owner, member, other workspace, locked) pass |
| 1 | Sign in, universal links, tab shell, Home | Journeys 1, 10; founder test |
| 2 | Products: list, search, filters, product, stock, Listed on, Removed | Journeys 2, 4 |
| 3 | Create and edit, photos (camera, library, reorder), barcode/ISBN, Sell on and publish, Publish many | Journey 3 |
| 4 | Orders, Updates, problems, returns, buyer cancel | Journeys 6, 7 |
| 5 | Marketplaces, shop settings, connect, reconnect, disconnect, import check | Journeys 5, 8 |
| 6 | Team, Account, Help, member and locked behaviour | Journeys 9, 10 |
| 7 | Push notifications, preferences, quiet hours, Face ID, offline | Journeys 2, 5, 6, 11 with notifications |
| 8 | Polish: accessibility audit, performance budgets on real devices, copy pass | All budgets met; reviewer finds nothing above low |
| 9 | Store: icons, screenshots, listings, privacy labels, review notes, demo account; submit | Approved in both stores |

## 9. Decisions (approved 21 Oct 2026)

1. **Sign-in only.** A first-time user sees "Sign in with the email you use for Mastore", nothing about signing up or the website.
2. **"Mastore"** on both stores; bundle id and package `com.mastorehq.app`.
3. **Expo account:** the founder creates one for the company and provides an EAS access token as a secret (never in chat). Needed from stage 0's CI gate onwards; until then builds are checked locally (typecheck, bundle export, web preview screenshots).
4. **Orange stays large-text only** (icons, fills behind ink text, large headings). No new colour.
5. **Light mode only in v1.** Dark mode goes to Later.
6. **Both stores at once.**

## Later (not in v1)

Variants (sizes, colours) in both web and app; dark mode; tablet layouts; widgets (today's sales); home-screen quick actions (Scan, New product); Apple Watch sale notifications; the in-house AI assistant with voice.
