# Mastore phone app: store listings, privacy answers, review notes

Prepared 22 Oct 2026 for docs/mobile-app.md stage 9. Every privacy answer below is taken from what the
app's code does (mobile/src) and what the app API sends it (src/app/api/app/v1). Items marked
**Founder** need your accounts or a decision.

## Names and links

| | App Store | Google Play |
|---|---|---|
| Name | Mastore | Mastore |
| Subtitle / short description | Stock in sync on every marketplace | One stock count for eBay, Amazon, Etsy and TikTok Shop |
| Category | Business | Business |
| Bundle id / package | com.mastorehq.app | com.mastorehq.app |
| Support URL | https://mastorehq.com/contact | (contact email: hello@mastorehq.com) |
| Privacy policy | https://mastorehq.com/privacy | https://mastorehq.com/privacy |
| Age rating | 4+ (no objectionable content) | Everyone |
| Price | Free | Free |

**Founder:** check "Mastore" is free as an App Store name (names are unique across the store).

## Description (both stores)

Mastore keeps your stock in step across the marketplaces you sell on. Sell one on eBay and Mastore
updates Amazon, Etsy and TikTok Shop for you, so the same item doesn't sell twice.

With the app you can:
- See what sold, where, and what's running low
- Change stock once and every marketplace follows
- Add a product with photos from your camera, or scan its barcode
- Publish to every ready marketplace in one go, with each one's category and details filled in for you
- Get told the moment something sells, or needs you
- Handle returns, buyer cancellations and anything a marketplace refused
- Connect and check your marketplaces, and invite your team

Sign in with your Mastore login. New to Mastore? Start at mastorehq.com.

(No prices, plans or trials are named, in line with the app itself: App Store guideline 3.1.3(f),
Play's consumption-only rules. "Start at mastorehq.com" names the website only; if review objects,
remove that line.)

## Keywords (App Store, 100 characters)

inventory,stock sync,ebay,amazon seller,etsy,tiktok shop,multichannel,listings,reseller,orders

## Privacy: App Store "nutrition label"

Tracking: **No.** The app has no analytics, advertising or crash-reporting code, and shares nothing
with data brokers.

Data collected, all **linked to the user**, all used for **App Functionality** only:

| Apple category | What, exactly | Why |
|---|---|---|
| Contact Info › Email Address | The seller's sign-in email | Signing in; shown on Account and Team |
| User Content › Photos or Videos | Product photos the seller takes or chooses | Shown on their products and sent to their marketplaces |
| User Content › Other User Content | Products, stock, prices, listings, team names | The service itself |
| Identifiers › User ID | The seller's Mastore user id | Signing in |
| Other Data › Other Data Types | The phone's push notification token | Sending the notifications the seller turned on |

Not collected: location, contacts, browsing, search history, health, financial info, purchases made in
the app (there are none), diagnostics. Buyer names and addresses are never sent to the app.

## Privacy: Google Play "Data safety"

- Data collected: Personal info › Email address; Photos; App activity › Other user-generated content;
  App info and performance: none; Device or other IDs: the push token.
- Shared with third parties: no. (Photos and product details go to the marketplaces the seller
  connected, at the seller's instruction: Play counts that as not sharing.)
- Encrypted in transit: yes (HTTPS only).
- Users can ask for their data to be deleted: yes. More › Account › Close this workspace, or email
  hello@mastorehq.com.

## Account deletion

Apple requires in-app deletion only for apps that create accounts. This app signs in only (decision 1);
accounts are made on the website. In-app, an owner can close the workspace (More › Account), which
deletes it after 30 days, and a member can leave. If review asks, point to that and to
hello@mastorehq.com. **Founder:** decide whether to also offer "Delete my login" in-app before
submitting; it would need a server endpoint that does not exist yet.

## Review notes (paste into App Store Connect and Play Console)

Mastore is a stock and listing tool for UK online sellers. It signs in only: accounts are created on
mastorehq.com. There are no purchases in the app.

Demo login: **Founder** creates it (I can't create accounts or passwords).
- A workspace with sample products, stock, sales, a return and a problem, so every screen has content.
- Its marketplaces need not be real: connecting a marketplace opens the marketplace's own sign-in, which
  needs a real seller account. Note this for the reviewer.
- Give the reviewer an email and a password (password sign-in is on the first screen).

Permissions the app asks for, and only when used: camera (scan a barcode, take a product photo), photos
(add product photos), notifications (sales and problems, when the seller turns them on), Face ID (an
optional lock).

## Screenshots

Apple: 6.9" (1320 × 2868), required. Play: phone, at least 1080 × 1920.
Take them from the simulator or a phone once EAS builds exist, not the browser preview: the preview
draws some controls (switches, the glass tab bar) differently from the real app. Suggested set: Home,
Products, a product with Listed on, Sell on, Orders with sales, Marketplaces.

## What only the founder can do

1. `eas init` with the Mastore Expo account (gives the project id push needs), then
   `gh secret set EXPO_TOKEN` so CI builds.
2. Apple: the App Store Connect app record (bundle id com.mastorehq.app), Team ID (also for the email
   link opening the app), and `eas credentials`. Google: the Play app record and the upload key.
3. Review and apply the stage 7 migration (PR #6).
4. The demo login above, and one real email sign-in on mastorehq.com to confirm the new email link.
5. Test on your own phone (TestFlight and Play internal testing), then submit.
