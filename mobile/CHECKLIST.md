# Phone app checklist

One line per stage, screen and journey in `docs/mobile-app.md`. A line is ticked only when its stage
gate passes: automated checks, the separate reviewer, and the founder on their own phone.

## Stage 0: foundations

- [x] Expo SDK 58 project in `mobile/`, own lockfile, outside the web build
- [x] Design tokens and primitives (Text, Button, Field, Card, Notice, Skeleton, tab bar, icons)
- [x] App API auth layer (`appRoute`) and `/api/app/v1/session`, tests: owner, member, other workspace, locked, no token
- [x] Signed-in shell, signed out, offline and problem states: browser preview at five phone sizes only
- [x] iPhone and Android bundles compile (`expo export`)
- [x] CI green on GitHub: typecheck and both bundles on every change
- [ ] Signed-in shell on a real iPhone and Android, including Keychain storage (needs EAS builds, so the founder's `EXPO_TOKEN`)

## Stage 1: sign in, tab shell, Home

- [ ] Sign in by email code and by password (built; code path verified against Supabase: 8-digit code works, reused code refused, unknown email creates nothing)
- [ ] Email link opens the app (universal links: needs the Apple Team ID and the first Android build's fingerprint)
- [ ] Lock with Face ID / Touch ID / fingerprint (built; needs a real phone to test)
- [ ] Home: stats, banners, activity, live updates, pull to refresh (built; endpoint tested; preview at five sizes)
- [ ] Activity lines open their product (built in stage 2; preview only)
- [ ] Journey 1, Journey 10
- [ ] Founder test

## Stage 2: Products

- [ ] Products list: search, stock and marketplace filters, loads as it scrolls, swipe for Set stock and End on, Removed with Restore (built; endpoints tested; preview at five sizes)
- [ ] Product: photos, figures, stock stepper, details, Listed on with hold-back and what each shows, the marketplace's problem or wait, Try again, Start syncing, own price or title, Use the product's, End on, Remove (built; endpoints tested; preview at five sizes)
- [ ] Swipe, sheets and the keyboard over sheets on a real iPhone and Android (needs EAS builds)
- [ ] Journeys 2, 4 (journey 2 starts from a sale notification, which is stage 7: until then, from Home's activity)

## Stage 3: Create, edit, publish

- [ ] New product one question per screen, Edit details with "Send these changes to" (built; endpoints tested; preview)
- [ ] Photos: camera, library, reorder, remove, uploaded with the seller's session (built; needs a real phone: camera and library are native)
- [ ] Scan: barcode, ISBN or SKU opens the product or starts a new one; ISBN title through a connected Amazon account (built; camera needs a real phone; ISBN lookup only where Amazon is connected, as the web)
- [ ] Sell on: category, questions, Save, publish once; Publish many (built; endpoints tested; preview against shops without live sign-in, so no real plan seen yet)
- [ ] Journey 3 on a real phone with a connected Amazon and eBay

## Stage 4: Orders, Updates, Returns

- [ ] Orders: cancel requests, the way into Updates and Returns, Sales figures where the workspace has them (nothing said where it doesn't) (built; endpoints tested; preview)
- [ ] Updates: problems in the web's words with Dismiss, stopped updates with Retry (as the seller, through retry_push_job), recent updates, all activity (built; endpoints tested; preview)
- [ ] Returns: Put back on sale through the ledger, Don't restock (built; endpoints tested; preview)
- [ ] Journeys 6, 7 (journey 6 starts from a notification, stage 7: until then, from Home's or Orders' banner)

## Stage 5: Marketplaces

- [ ] Marketplaces: health, readiness checklist, sync switch (owner), Check this shop now, import, disconnect (owner) (built; endpoints tested; preview)
- [ ] Connect and Reconnect from the app (owner): two-minute ticket, the marketplace's sign-in in the phone's secure browser, back to the app (built; round trip tested against a test marketplace; needs a real phone and a real marketplace)
- [ ] Wix, Shopify and WooCommerce in the app, where the web offers them (canConnect: founder and test workspaces for now): marks, connect and reconnect, Shopify and WooCommerce asking for the store's address first (checked by the server and bound into the ticket), no category in Sell on (built; endpoints tested; needs a real phone against a real store of each)
- [ ] Shop settings from the shared form (web renders the same form) and the import check (built; endpoints tested; preview)
- [ ] Not in the app: OnBuy (keys on its web page) and turning on eBay instant updates (done with eBay on mastorehq.com)
- [ ] Journeys 5, 8 on a real phone with a real marketplace

## Stage 6: Team, Account, Help, member and locked

- [ ] Team: members, invite with seats as counts (no plan named), send again, cancel, remove (confirmed), rename (built; endpoints tested; preview)
- [ ] Account: password link, weekly email, data export through the share sheet, close or cancel closing (no subscription wording), leave (built; endpoints tested; preview; the share sheet needs a real phone)
- [ ] Help: how-tos true of the app as built, contact email, privacy policy (built)
- [ ] Switching workspace and signing out live on More (not repeated on Team and Account)
- [ ] Journeys 9, 10 on a real phone

## Stage 7: Push, Face ID, offline

- [ ] Device tokens migration: written, applied to the local database only; production waits for the founder's review
- [ ] Seven notifications sent from the jobs that detect them (sale, sold twice, buyer cancel, disconnected, update stopped, return, listing live), once each, never holding up the job (built; sender and settings tested with a faked push service)
- [ ] Notifications offer on Home, More › Notifications with each kind and quiet hours (built; preview)
- [ ] Taps open the right screen, including a tap that launched the app (built; needs a real phone)
- [ ] Push tokens need the Expo project id (`eas init` with the founder's Expo account); until then the app says the phone can't get notifications
- [ ] Offline: each screen shows the last data it saw, read-only, with "You're offline. This is how things looked at …"; changes refused with a reason; offline launch opens on the saved data; all of it wiped at sign-out (built; needs a real phone)
- [ ] Journeys 2, 5, 6, 11 with notifications on a real phone

## Stage 8: Polish

- [ ] Copy pass: no em dashes, exclamation marks or US spellings in the app's or the app API's words (done 22 Oct)
- [ ] Accessibility audit in code: every tappable thing has a role and a label, images labelled or hidden, 44-point targets (done 22 Oct); VoiceOver, TalkBack and the largest text sizes on a real phone (not done)
- [ ] Budgets: live endpoints from the UK, empty test workspace, p50 83 to 159 ms, p95 108 to 488 ms round trip (Orders' p95 over 400); cold start, 60 fps lists and real-data timings need a real phone and a real workspace

## Stage 9: Stores

- [ ] Listing text, keywords, privacy labels, Play data safety, review notes: docs/mobile-store-listing.md (drafted 22 Oct)
- [ ] Icons and splash (done in stage 0); store screenshots from the simulator once builds exist
- [ ] Demo login, store records, Team ID, upload keys, submit, approved (founder)
- [ ] No "later test build" or placeholder wording left anywhere in a store build
