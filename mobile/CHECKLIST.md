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

- [ ] Sign in by email link (universal link opens the app) and by password
- [ ] Face ID / fingerprint on return
- [ ] Home: stats, banners, activity
- [ ] Journey 1, Journey 10
- [ ] Founder test

## Stage 2: Products

- [ ] Products list, search, filters, Removed
- [ ] Product: photos, stock stepper, Listed on, hold-back, Try again, End on, Start syncing
- [ ] Journeys 2, 4

## Stage 3: Create, edit, publish

- [ ] New and edit product, photos, barcode and ISBN scan
- [ ] Sell on and publish, Publish many
- [ ] Journey 3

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
