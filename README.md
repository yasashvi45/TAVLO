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

- `server.ts` boots the Express API (`/api/*`), applies incremental SQL migrations (`002`–`008`) if base tables exist, seeds launch reference data, mounts Vite middleware in development, and serves the built `dist/` bundle with SPA fallback in production.
- Authentication uses HTTP-only cookies and Bearer session tokens backed by PostgreSQL (`user_sessions`), role-based access middleware (`CUSTOMER`, `BUSINESS`, `ADMIN`), and origin/header CSRF checks on cookie mutations.
- Demo Mode issues signed HMAC demo session cookies/tokens routed through `/api/demo/proxy/*`, scoping queries strictly to `is_demo = TRUE` records and `demo_sandbox_state`.

## Project Folder Structure

```text
.
├── index.html                 # SPA entry HTML & stylesheet mounts
├── server.ts                  # Express server entry (dev Vite middleware + prod dist)
├── vite.config.ts             # Vite build & src/assets copy hook
├── shared/constants.js        # Shared routes, roles, categories, support enums
├── public/assets/images/      # Responsive AVIF/WebP/JPG marketplace images
├── src/
│   ├── assets/images/         # Editorial landing images
│   ├── styles/                # Design tokens, base, layout, components, pages, motion
│   └── js/                    # Router, services, components, layouts, and role pages
└── server/
    ├── config/                # Env parsing & PostgreSQL pool/inspection
    ├── controllers/           # Auth, marketplace, workspace, notifications, demo parity
    ├── db/                    # CLI migrate/admin scripts & SQL migrations (001–008)
    ├── middleware/            # Auth, CSRF, rate limiting, error handling
    ├── routes/                # Express route registrations
    ├── services/              # Lifecycle expiry, notifications, points, geo, storage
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

| Variable | Required | Description |
| :--- | :--- | :--- |
| `PORT` | Optional | HTTP server port (defaults to `3000`). |
| `NODE_ENV` | Optional | `development` or `production`. |
| `APP_URL` | Recommended | Public base URL where the app is hosted. |
| `DATABASE_URL` | Required | PostgreSQL / Neon connection string (`postgresql://...`). |
| `PICKUP_CODE_SECRET` | Recommended | Secret key for HMAC/AES pickup code verification and encryption. |
| `ADMIN_BOOTSTRAP_KEY` | Optional | Guard key for `npm run admin:create` CLI provisioning. |
| `MIGRATION_RUNNER_KEY` | Optional | Key for `POST /api/_internal/migrate` one-time remote bootstrap. |
| `DEMO_SESSION_SECRET` | Optional | HMAC secret for demo session tokens (falls back to `PICKUP_CODE_SECRET` or ephemeral key). |
| `GOOGLE_MAPS_API_KEY` | Optional | Server-side Google Geocoding API key. |
| `VITE_GOOGLE_MAPS_API_KEY` | Optional | Client-side Google Maps JS & Places Autocomplete API key. |

## Scripts & Commands

| Command | Purpose |
| :--- | :--- |
| `npm run dev` | Start Express + Vite development server on port 3000. |
| `npm run lint` | Run TypeScript typechecking (`tsc --noEmit`). |
| `npm run build` | Build production frontend assets into `dist/`. |
| `npm start` | Start production server (`node server.ts`) serving `dist/`. |
| `npm run db:migrate` | Run initial `001` schema migration + incremental migrations (`002`–`008`). |
| `npm run admin:create` | Create an Admin user via interactive/env-driven CLI (`server/db/createAdmin.ts`). |

## Demo Mode Access

1. Visit `/get-started` or `/signin` and choose **View Demo** (or click any role card: **Customer Demo**, **Business Demo**, or **Admin Demo**).
2. Demo sessions run exclusively over isolated `is_demo = TRUE` database rows and sandbox state.
3. Use **Reset Demo Data** inside any demo workspace to restore the clean Rajahmundry starting state, or **Exit Demo** to clear the demo session.

## Deployment Instructions

1. Provision a PostgreSQL database (such as Neon) and configure `DATABASE_URL`, `NODE_ENV=production`, `PICKUP_CODE_SECRET`, `DEMO_SESSION_SECRET`, and optional Google Maps keys in your hosting environment.
2. Run `npm ci` (or `npm install`), `npm run db:migrate` (for fresh databases), and `npm run build`.
3. Start the application with `npm start` (`node server.ts` on Node 22+, bound to `0.0.0.0:$PORT`).
4. Verify readiness via `GET /api/health` and live database status via `GET /api/health/db`.

## Known Limitations

- **File Uploads Storage**: Listing images (`uploads/`) and business verification/support attachments (`private_uploads/`) are stored on local disk. Multi-instance or ephemeral container deployments should mount persistent storage or add object-storage backing.
- **Single-Instance In-Memory State**: API rate limiters (`server/middleware/rateLimiter.ts`), demo session revocation lists, and SSE client streams are stored in process memory and do not share state across multiple Node replicas.
- **Google Maps Quota Fallback**: When `VITE_GOOGLE_MAPS_API_KEY` / `GOOGLE_MAPS_API_KEY` is absent or quota-limited, interactive maps and Places autocomplete gracefully degrade to manual city/neighborhood selection and coordinate entry.
