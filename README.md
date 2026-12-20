# TAVLO — Good Food. New Value.

TAVLO is a full-stack surplus food marketplace connecting verified local bakeries, restaurants, sweet shops, dairies, and grocers with nearby customers for scheduled counter pickup and **Pay at Pickup** fulfillment using single-use `TVL-XXXXXX` verification codes.

## Main Features

- **Public Marketplace Discovery**: Browse active surplus listings by city, neighborhood, radius, category, dietary labels, price/discount, and interactive store maps (`/explore`, `/nearby-stores`, `/stores/:id`, `/food/:id`).
- **Customer Workspace (`/customer/*`)**: Multi-business pickup cart and checkout, active order tracking with `TVL-XXXXXX` pickup codes, order cancellation with atomic stock restoration, saved items and favorite stores, TAVLO Points & referral rewards, notifications inbox with preferences, and support tickets.
- **Business Workspace (`/business/*`)**: Store onboarding and compliance document uploads (FSSAI, GSTIN, trade licenses), surplus listing creation with pack variants and bulk product catalogue import, live inventory management, counter pickup verification, analytics, notifications, and support.
- **Admin Workspace (`/admin/*`)**: City coverage and area hierarchy management, business verification and approval workflows, customer & listing moderation, order monitoring, TAVLO Points configuration, regional announcements, support ticket resolution, and audit logs.
- **Interactive Demo Mode**: Full-parity Customer, Business, and Admin sandbox simulation isolated at the database layer (`is_demo = TRUE`) with one-click reset and zero impact on production data.

## Tech Stack

- **Frontend**: HTML5, modular CSS (`src/styles/`), Vanilla JavaScript ES Modules, History API SPA router (`src/js/`), `@googlemaps/js-api-loader`
- **Backend**: Node.js 22+, Express.js, TypeScript (`server.ts`, `server/`)
- **Database**: PostgreSQL / Neon PostgreSQL (`pg` driver with transactional row locking and SQL migrations)

## Architecture Overview

- `server/app.ts` builds the shared Express API app (`/api/*`) with proxy trust, security headers, body parsing, and optional local `/uploads` static serving.
- `server.ts` is the local/long-running Node entry: it runs incremental SQL migrations (`002`–`008`), seeds launch reference data, mounts Vite middleware in dev (or serves `dist/` in prod), and binds to `PORT`.
- `server/vercelHandler.ts` (bundled into `api/index.js` by `npm run build:api`) is the stateless Vercel Serverless Function entry. It does **not** run migrations, seeding, Vite middleware, or `app.listen`.
- Authentication uses HTTP-only cookies and Bearer session tokens backed by PostgreSQL (`user_sessions`), role-based access middleware (`CUSTOMER`, `BUSINESS`, `ADMIN`), and origin/header CSRF checks on cookie mutations.
- Demo Mode issues signed HMAC demo session cookies/tokens routed through `/api/demo/proxy/*`, scoping queries strictly to `is_demo = TRUE` records and `demo_sandbox_state`.

## Project Folder Structure

```text
.
├── api/
│   └── index.js               # Built Vercel Serverless Function bundle (from server/vercelHandler.ts)
├── index.html                 # SPA entry HTML & stylesheet mounts
├── server.ts                  # Local/Node Express entry (dev Vite middleware + prod dist)
├── vercel.json                # Vercel build, function duration, security headers, and rewrites
├── vite.config.ts             # Vite build & src/assets copy hook
├── shared/constants.js        # Shared routes, roles, categories, support enums
├── public/assets/images/      # Responsive AVIF/WebP/JPG marketplace images
├── src/
│   ├── assets/images/         # Editorial landing images
│   ├── styles/                # Design tokens, base, layout, components, pages, motion
│   └── js/                    # Router, services, components, layouts, and role pages
└── server/
    ├── app.ts                 # Shared Express API app factory
    ├── vercelHandler.ts       # Vercel serverless wrapper (no migrations/seeding/listen)
    ├── config/                # Env parsing & serverless-tuned PostgreSQL pool
    ├── controllers/           # Auth, marketplace, workspace, notifications, demo parity
    ├── db/                    # CLI migrate/admin scripts & SQL migrations (001–008)
    ├── middleware/            # Auth, CSRF, rate limiting, error handling
    ├── routes/                # Express route registrations
    ├── services/              # Lifecycle expiry, notifications, points, geo, storage adapter
    └── utils/                 # Hashing, encryption, validation helpers
```

## Local Setup

1. **Install dependencies** (requires Node.js 22+):
   ```bash
   npm install
   ```
2. **Configure environment variables**:
   ```bash
   cp .env.example .env
   ```
   Populate `DATABASE_URL` and server security keys inside `.env` (never commit `.env`).
3. **Initialize the database and Admin account** (first-time setup on an empty PostgreSQL database):
   ```bash
   npm run db:migrate
   npm run admin:create
   ```
4. **Start development server** (http://localhost:3000):
   ```bash
   npm run dev
   ```

## Environment Variables

| Variable | Scope | Required | Description |
| :--- | :--- | :--- | :--- |
| `PORT` | Server-only | Optional | Local HTTP server port (defaults to `3000`; unused on Vercel). |
| `NODE_ENV` | Server-only | Optional | `development` or `production`. |
| `APP_URL` | Server-only | Recommended | Public base URL where the app is hosted. |
| `DATABASE_URL` | Server-only | Required | Neon / PostgreSQL connection string (`postgresql://...`). |
| `PICKUP_CODE_SECRET` | Server-only | Required on Vercel | Secret key for HMAC/AES real pickup code verification and encryption. |
| `DEMO_SESSION_SECRET` | Server-only | Required on Vercel | Persistent HMAC secret for demo session cookies across serverless instances. |
| `ADMIN_BOOTSTRAP_KEY` | Server-only | Optional | Guard key for `npm run admin:create` CLI provisioning. |
| `MIGRATION_RUNNER_KEY` | Server-only | Optional | Key for `POST /api/_internal/migrate` one-time remote bootstrap. |
| `STORAGE_PROVIDER` | Server-only | Optional | Force `blob` or `local` (auto-selects local disk outside Vercel). |
| `PUBLIC_BLOB_READ_WRITE_TOKEN` | Server-only | For image uploads on Vercel | Public Vercel Blob store token for food listing images (falls back to `BLOB_READ_WRITE_TOKEN`). |
| `PRIVATE_BLOB_READ_WRITE_TOKEN` | Server-only | For doc/attachment uploads on Vercel | **Private** Vercel Blob store token (`*.private.blob.vercel-storage.com`) for verification docs & support attachments. Never falls back to a public store token. |
| `BLOB_READ_WRITE_TOKEN` | Server-only | Optional | Legacy fallback for **public** food listing images only. |
| `GOOGLE_MAPS_API_KEY` | Server-only | Optional | Server-side Google Geocoding API key. |
| `VITE_GOOGLE_MAPS_API_KEY` | Frontend-public | Optional | Browser Maps JS & Places Autocomplete key (restrict by HTTP referrer in Google Cloud Console). |

## Scripts & Commands

| Command | Purpose |
| :--- | :--- |
| `npm run dev` | Start Express + Vite development server on port 3000. |
| `npm run lint` | Run TypeScript typechecking (`tsc --noEmit`). |
| `npm run build` | Build frontend assets into `dist/` and bundle `api/index.js` for Vercel. |
| `npm run build:api` | Bundle `server/vercelHandler.ts` into `api/index.js` via `esbuild`. |
| `npm start` | Start local/Node production server (`node server.ts`) serving `dist/`. |
| `npm run db:migrate` | Run initial `001` schema migration + incremental migrations (`002`–`008`). Run manually, never per serverless request. |
| `npm run admin:create` | Create an Admin user via interactive/env-driven CLI (`server/db/createAdmin.ts`). |

## Demo Mode Access

1. Visit `/get-started` and choose any role card under **Preview the platform without registering** (**Customer Demo**, **Business Demo**, or **Admin Demo**).
2. Demo sessions run exclusively over isolated `is_demo = TRUE` database rows and sandbox state.
3. Use **Reset Demo Data** inside any demo workspace to restore the clean Rajahmundry starting state, or **Exit Demo** to clear the demo session.

## Vercel Deployment Instructions

1. **Package Manager**: This repository uses `bun.lock` (do not commit a second lockfile). On Vercel, keep the detected install command (`bun install`) or configure your preferred single manager consistently.
2. **Build Settings** (also declared in `vercel.json`):
   - **Build Command**: `npm run build` (runs `vite build && npm run build:api`)
   - **Output Directory**: `dist`
   - **Serverless Function**: `api/index.js` (`maxDuration: 30`)
3. **Database Migrations**: Run `npm run db:migrate` manually from your local machine or CI against `DATABASE_URL` before first launch. Vercel serverless invocations never auto-run schema migrations.
4. **Environment Variables**: Configure `DATABASE_URL`, `PICKUP_CODE_SECRET`, `DEMO_SESSION_SECRET`, `APP_URL`, optional `BLOB_READ_WRITE_TOKEN`, and optional Google Maps keys in Vercel Project Settings (**Production** / **Preview**). Never expose server secrets with the `VITE_` prefix.
5. **Verify Live Deployment**:
   - `GET /api/health` — confirms API responsiveness, DB connectivity, `storage.mode`, and `notifications.mode` (`polling` on Vercel).
   - `GET /api/health/db` — confirms PostgreSQL connection and table count (`38`).
   - Open nested routes directly (e.g., `/explore`, `/get-started`, `/signin`, `/customer/orders`, `/business/dashboard`, `/admin/businesses`) and refresh to verify SPA rewrites.

## Known Limitations

- **Commit `api/index.js` for Vercel Discovery**: Vercel scans `api/` before running `buildCommand`. Keep the generated `api/index.js` tracked in Git (not gitignored); `npm run build` rebuilds it from `server/vercelHandler.ts` on every deploy without duplicating API handlers.
- **File Uploads on Vercel (Public vs. Private Separation)**:
  - Public food listing images require `PUBLIC_BLOB_READ_WRITE_TOKEN` (or `BLOB_READ_WRITE_TOKEN`); missing returns `503 STORAGE_NOT_CONFIGURED`.
  - Sensitive verification docs and support attachments strictly require `PRIVATE_BLOB_READ_WRITE_TOKEN` pointing to a Vercel Blob **private** store (`*.private.blob.vercel-storage.com`); missing returns `503 PRIVATE_STORAGE_NOT_CONFIGURED`. Private URLs are never sent to the frontend and are proxied through authenticated endpoints with `Cache-Control: private, no-store`.
  - *SDK caveat*: The zero-dependency adapter calls the Vercel Blob HTTP API directly (`x-vercel-blob-access: private`, `x-api-version: 7`). Because Vercel treats `x-api-version` as an internal SDK protocol detail that may change, install the official `@vercel/blob` SDK before relying on live production private Blob storage if Vercel rejects the pinned header version.
- **Notifications Transport on Vercel**: Persistent SSE (`GET /api/notifications/stream`) is disabled on Vercel serverless runtimes. The endpoint reports `{ streamingSupported: false, mode: "polling" }` and the client automatically switches to visibility-aware polling (30s for live accounts, 25s for demo) with immediate refresh on tab focus.
- **Per-Instance In-Memory State**: API rate limiters (`server/middleware/rateLimiter.ts`) and demo revocation lists (`revokedDemoTokens`) live in warm function memory and are not shared across concurrent serverless instances or cold starts.
- **Request Body Size Limit**: Vercel Serverless Functions enforce a 4.5 MB request body limit; base64-encoded uploads above ~3.3 MB raw file size can exceed Vercel's payload cap before reaching Express even though the app allows up to 5 MB on self-hosted Node.
- **Google Maps Quota Fallback**: When `VITE_GOOGLE_MAPS_API_KEY` / `GOOGLE_MAPS_API_KEY` is absent or quota-limited, interactive maps and Places autocomplete gracefully degrade to manual city/neighborhood selection and coordinate entry.

