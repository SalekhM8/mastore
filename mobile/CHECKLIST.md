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
- [ ] Not yet in the app, by stage: "Change hold-back" link (stage 5, shop settings)
- [ ] Swipe, sheets and the keyboard over sheets on a real iPhone and Android (needs EAS builds)
- [ ] Journeys 2, 4 (journey 2 starts from a sale notification, which is stage 7: until then, from Home's activity)

## Stage 3: Create, edit, publish

- [ ] New product one question per screen, Edit details with "Send these changes to" (built; endpoints tested; preview)
- [ ] Photos: camera, library, reorder, remove, uploaded with the seller's session (built; needs a real phone: camera and library are native)
- [ ] Scan: barcode, ISBN or SKU opens the product or starts a new one; ISBN title through a connected Amazon account (built; camera needs a real phone; ISBN lookup only where Amazon is connected, as the web)
- [ ] Sell on: category, questions, Save, publish once; Publish many (built; endpoints tested; preview against shops without live sign-in, so no real plan seen yet)
- [ ] Journey 3 on a real phone with a connected Amazon and eBay

## Stage 4: Orders, Updates, Returns

- [ ] Orders, buyer cancel requests, Updates, problems, Returns
- [ ] Journeys 6, 7

## Stage 5: Marketplaces

- [ ] Health, checklist, sync switch, check now, import, connect, reconnect, disconnect, shop settings, import check
- [ ] Journeys 5, 8

## Stage 6: Team, Account, Help, member and locked

- [ ] Team, Account (closure without subscription wording), Help
- [ ] Journeys 9, 10

## Stage 7: Push, Face ID, offline

- [ ] Device tokens migration (human review), notifications and preferences, quiet hours
- [ ] Offline read-only cache
- [ ] Journeys 2, 5, 6, 11 with notifications

## Stage 8: Polish

- [ ] Accessibility audit, budgets on real devices, copy pass

## Stage 9: Stores

- [ ] Icons, screenshots, listings, privacy labels, review notes, demo account, submitted, approved
