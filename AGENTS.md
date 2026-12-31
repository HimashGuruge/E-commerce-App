# AGENTS.md

## Layout
- Two independent npm packages, no workspace: `backend/` (Node ESM + Express + Socket.IO + MongoDB) and `frontend/` (React 19 + Vite 7 + Tailwind 4). Install and run them separately.
- Entrypoints: `backend/server.js`, `frontend/src/main.jsx`.
- Node 24 expected (frontend `.nvmrc`, backend `Dockerfile`); README says 20+.

## Running locally
- Backend: `cd backend && npm install && npm start` (nodemon, port 4000, auto-falls back to 4001). `npm run dev` = `node --watch`.
- Frontend: `cd frontend && npm install && npm run dev` (port 3001).
- Backend exits immediately if `MONGO_URI` or `JWT_SECRET` is missing from `backend/.env` (fail-fast check in `server.js`).
- First admin: `npm run setup` in `backend/` (interactive wizard, also seeds trending terms). Non-interactive runs need `ADMIN_PASSWORD` in `.env`. There is also a public `POST /api/setup/admin` endpoint that closes itself once any admin account exists.
- `server.js` runs a one-shot migration on boot (`migrateAddressFields`): legacy Address docs get `fullName`→`name`, `address`→`addressLine1`; `state`/`zip` are simply dropped. It is idempotent — don't "fix" it by removing.

## Environment
- `.env` files are git-ignored; copy from the `.env.example` in each folder.
- Frontend needs only `VITE_BACKEND_URL` (default `http://localhost:4000`); `src/utils/api.js` and `src/utils/socket.js` both read it.
- Rate limiting is skipped entirely unless `NODE_ENV=production` — dev/test traffic never hits limits.
- The Stripe webhook route (`POST /api/payment/webhook`) is registered with `express.raw` **before** `express.json()` in `server.js`; that order is load-bearing.
- Google OAuth redirect URI is derived from `BACKEND_URL` (`config/env.js` → `${BACKEND_URL}/api/users/google`) — changing `BACKEND_URL` requires updating the authorized redirect URIs in Google Cloud Console.

## Backend commands
- `npm test` = `node --experimental-vm-modules node_modules/jest/bin/jest.js --detectOpenHandles --forceExit`. Run it via the npm script — plain `npx jest` fails on ESM imports.
- Seed scripts, run with `node <script>` from `backend/`: `seed-demo-seller.js`, `seed-real-products.js`, `seed-daraz-products.js` (demo data). `seed.js` seeds trending terms and creates the admin user only if `ADMIN_PASSWORD` is set in `.env` (skips admin creation otherwise); it is git-ignored (local-only, not in the repo). `daraz-seller-products.js` also hits the HTTP API (reads `BACKEND_URL`). `_mk.js` is a throwaway dev script that creates one demo order — not a seed script, not part of tests.

## Backend tests
- Jest tests spawn their own disposable mongod (`tests/helpers/setup.js`) on a random port with a temp dbpath — never the dev database.
- Requires a local mongod binary at `C:\Program Files\MongoDB\Server\8.2\bin\mongod.exe`; override path with `TEST_MONGOD_EXE`.
- The helper auto-respawns wedged mongod instances and retries; timeout-style failures are retried automatically, so don't treat a "wedged mongod" log as an app bug.

## Frontend commands
- `npm test` = Vitest (jsdom). The only test file is `src/components/product/Card.test.jsx`.
- `npm run lint` = ESLint (flat config in `eslint.config.js`).
- Playwright is in devDependencies but there is no e2e suite or config — Vitest is the real test runner.
- Vite dev server proxies `/public/uploads` → backend (for legacy image URLs stored in MongoDB).

## Ops / deploy
- Frontend deploys to Vercel: `vercel.json` rewrites all routes to `index.html` (SPA) and runs `npm install --legacy-peer-deps --force`.
- Backend has a `Dockerfile` (node:24-alpine, port 4000): `ENV NODE_ENV=production`, installs via `npm ci --omit=dev`, and `.dockerignore` keeps `.env` and `node_modules` out of the image.
- In-process crons start with the backend (wired in `server.js`): a tracking cron every 6h (`services/trackingService.js`) checks Domex tracking for "shipped" orders and marks them delivered only when the external status is "delivered" — it never auto-delivers by age; a payout cron every 30min (`services/payoutService.js`) only moves due collections/payouts to `eligible_for_payout` — it NEVER marks anything paid (that's a separate admin action).
- `cron/keep-alive.mjs` is a standalone script (run manually: `node cron/keep-alive.mjs`) that pings Supabase (auth + storage buckets) every 12h so the project is not paused; it is not started by the server. `cron/cron.json` is a descriptive manifest of the in-process crons and standalone scripts (it matches the code).
- All uploads go to **Supabase Storage** — `uploadRouter.js` always calls `uploadToSupabase`; there is no local-disk branch. Requires `SUPABASE_URL` + `SUPABASE_SERVICE_KEY` (the `STORAGE` env var in `.env.example`/README is not read by the upload code and is a no-op).
