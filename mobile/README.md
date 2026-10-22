# Mastore phone app

The native iPhone and Android app. The scope is `docs/mobile-app.md`; nothing outside it is built.
Progress is `CHECKLIST.md`.

## Layout

- `src/app/` screens (Expo Router). `src/ui/` primitives. `src/theme/tokens.ts` the design system.
- `src/lib/` session, API client, Supabase client. The app talks to Mastore only through
  `/api/app/v1/*` (server: `src/lib/app-api/` in the web app) and to Supabase only to sign in.
- It bundles two folders from the web app and nothing else: `src/domain` (pure rules) and
  `src/contract` (API types). See `metro.config.js` and `tsconfig.json`.
- Its own package and lockfile. The web app's install, typecheck and Vercel deploy ignore it.

## Run it

Node 22 (`.nvmrc`). `mobile/.env.local` holds the public settings:

```
EXPO_PUBLIC_SUPABASE_URL=...
EXPO_PUBLIC_SUPABASE_ANON_KEY=...
EXPO_PUBLIC_API_URL=https://mastorehq.com
```

```
pnpm install
pnpm web          # browser preview at localhost:8081, for layout checks only
pnpm typecheck
pnpm export       # bundles for iPhone and Android, proves it compiles
```

Screenshots at five phone sizes, signed in as the test seller:
`node --env-file=.env.local --experimental-strip-types scripts/ops/mobile-shots.mts <out-dir> / /more`
(from the repo root, with the preview running). Metro's preview does not pick up file changes on
this Mac: restart it (`pnpm web`) before trusting a screenshot. A path ending `#3` is also shot three
more times, scrolled down.

To screenshot endpoints that are not deployed yet, run the web app locally against the local test
database (`DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm dev`) and set
`EXPO_PUBLIC_API_URL=http://localhost:3000` in `mobile/.env.local` (Expo's preview reads that file
over the shell). Seed test data there, never in production. Set it back afterwards.

Real devices: EAS builds (`eas.json`), started by `.github/workflows/mobile.yml` once the `EXPO_TOKEN`
secret is set. Icons: `node scripts/gen-icons.mjs` regenerates `src/ui/icons.tsx` from the web set.
