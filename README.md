# FlatBuddy

FlatBuddy is a full-stack **TypeScript** rental discovery and flatmate matching marketplace combining city discovery, **constraint-first roommate matching**, landlord listing lifecycle management, real-time chat, group planning, visit scheduling, moderation, and Stripe subscriptions.

> **Live Demo Note:** If hosted on Render's free tier, the API may take ~30–50 seconds to wake up on the first request after inactivity.

## Architecture Overview

Full diagrams and deep-dives live in [HLD_ARCHITECTURE.md](./HLD_ARCHITECTURE.md) and [architecture.md](./architecture.md).

```mermaid
flowchart LR
  C["React 19 + Vite + TypeScript (Vercel / Nginx)"] -->|REST + Cookies| API["Express 5 + TypeScript API (72 endpoints)"]
  C <-->|Socket.IO JWT Auth| API
  API --> PG["PostgreSQL + Prisma 6 (25 models)"]
  API --> RD["Redis (Cache + Atomic Lua Rate Limiter)"]
  API --> ST["Stripe Billing + Signed Webhooks"]
  API --> CL["Cloudinary Image Uploads"]
  API --> OA["Google OAuth 2.0 + Brevo/SMTP"]
```

## Key Engineering Highlights

### 1. Constraint-First Tiered Matching (No Arbitrary `%` Point Scores)
Instead of weighted point sums where shared hobbies can mask real dealbreakers (like smoking or non-overlapping budgets), FlatBuddy runs a deterministic **3-stage matching pipeline** ([compatibility.ts](./server/src/utils/compatibility.ts)):
1. **Mutual hard eligibility gates:** Bidirectional `genderPreference` and user-configured `MatchDealbreaker[]` (`BUDGET_OVERLAP`, `NO_SMOKING`, `NO_DRINKING`, `SAME_FOOD`, `PETS_REQUIRED`, `SAME_GENDER`).
2. **Nuanced continuous & categorical signals:** Budget overlap via **IoU ratio** (no ₹1 cliff), lifestyle compatibility matrices (properly handling `FLEXIBLE` and `EGGETARIAN`), cleanliness distance, sleep-schedule buckets, move-in date gaps, case-insensitive interests & languages, and **property-anchored matching** (shared `ACTIVE` saved listings).
3. **Categorical Fit Tiers + transparent tie-breakers:** Buckets candidates into `EXACT_FIT`, `GOOD_FIT`, or `HAS_TRADEOFFS` with explicit aligned and trade-off chips (hobbies never cancel a major conflict), evaluating up to 500 eligible city candidates *before* filtering, sorting, and paginating.

### 2. Concurrency, Security & Reliability
- **Atomic token & quota flows:** Conditional `updateMany` and `SELECT ... FOR UPDATE` row locks prevent race conditions on email verification, free-tier quotas (3 pending tenant requests / 2 live landlord listings), connection/visit/group-invite transitions, and duplicate 1:1 chat creation.
- **Refresh-token reuse detection:** Rotating a previously revoked refresh token immediately revokes all active sessions for that user.
- **Symmetric connection uniqueness:** Canonical `pairKey` enforces uniqueness for `(A, B)` and `(B, A)` at the PostgreSQL level.
- **Hardened Stripe webhooks:** Raw-body signature verification, `StripeWebhookEvent` `event.id` deduplication, `lastStripeEventCreated` out-of-order guard, and `currentPeriodEnd` entitlement checks.
- **Role, verification & PII guards:** Blocks `ADMIN` self-downgrade, blocks role switches with active listings/groups/subscriptions, blocks resetting `APPROVED` landlord verification, exposes minimal `publicUserSummarySelect` on peer endpoints (no leaked email/phone), and enforces magic-byte upload validation (JPEG/PNG/WebP).
- **Redis caching & atomic Lua rate limiting:** `ioredis` powers `X-Cache: HIT|MISS` response caching on `GET /api/cities`, `GET /api/cities/:slug`, and `GET /api/properties` (with `SCAN`-based write invalidation) and an atomic Lua fixed-window rate limiter with standard `RateLimit-*` / `Retry-After` headers. Gracefully falls back when `REDIS_URL` is unset.
- **Query & schema optimization:** Eliminated N+1 queries in `listCities` (`profile.groupBy`) and `listChats` (single SQL `GROUP BY` unread count excluding `SYSTEM` messages), added 12 composite/lookup indexes in [schema.prisma](./server/prisma/schema.prisma), and fixed featured-listing sorting before `take: limit`.

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite 6, Tailwind CSS, React Router 7, Socket.IO Client
- **Backend:** Node.js, Express 5, TypeScript, Zod, Prisma 6, Passport (Google OAuth), Socket.IO, Stripe, Cloudinary, Nodemailer, `ioredis`
- **Database & Infra:** PostgreSQL 16, Redis 7, Docker & Docker Compose (multi-stage non-root builds + Nginx SPA), GitHub Actions CI
- **Testing & Benchmarking:** Vitest, Supertest, `autocannon`

## Repository Structure

```text
client/                  React + TypeScript SPA, Dockerfile, nginx.conf
server/
  prisma/                Schema (25 models), migrations, dynamic seeds
  scripts/               autocannon benchmark script
  src/
    __tests__/           Vitest unit & Supertest integration tests (30 tests)
    controllers/         Route handlers (72 REST endpoints)
    lib/                 Redis, Prisma, Stripe, Socket.IO, auth, subscriptions
    middleware/          Auth/RBAC, Redis/fallback rate limiter, error handler
    routes/              Express routers
    utils/               Constraint-first matching engine, pairKey
.github/workflows/       CI workflow (Postgres + Redis services, tests, build, Docker)
docker-compose.yml       Full local stack (postgres, redis, server, client)
```

## Quick Start

### Option 1: Docker Compose (Recommended)
```bash
docker compose up --build
```
- Frontend: `http://localhost:5173`
- Backend API: `http://localhost:4000`
- Health check: `http://localhost:4000/api/health` (reports database & Redis status)

*(Optional)* Seed sample cities, demo users, listings, and visits inside the running server container:
```bash
docker compose exec server env SEED_DEMO_DATA=true npm run prisma:seed --workspace server
```

### Option 2: Local Development
1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `server/.env.example` → `server/.env` and `client/.env.example` → `client/.env`, then set `DATABASE_URL`, `DIRECT_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` (and optional `REDIS_URL`).
3. Apply migrations and seed:
   ```bash
   npm run db:generate
   npm run prisma:migrate:deploy --workspace server
   SEED_DEMO_DATA=true npm run db:seed
   ```
4. Run API and frontend in separate terminals:
   ```bash
   npm run dev:server
   npm run dev:client
   ```

## Demo Accounts (Local / Seeded with `SEED_DEMO_DATA=true`)

| Role | Email | Password | Notes |
| :--- | :--- | :--- | :--- |
| Tenant (`TENANT_PRO`) | `tenant@flatbuddy.dev` | `FlatBuddy123!` | Active demo Pro subscription, city & preferences pre-filled |
| Landlord (`LANDLORD_PRO`) | `landlord@flatbuddy.dev` | `FlatBuddy123!` | Seeded listings, analytics & pending verification |
| Admin | `admin@flatbuddy.dev` | `FlatBuddy123!` | Moderation panel access |

## Testing & Verification

```bash
npm run lint     # TypeScript checks (client + server)
npm test         # Vitest unit + Supertest API integration tests (30 tests)
npm run build    # Production Vite build + server tsc compile
```

## Benchmarking

With the API running against PostgreSQL and Redis (e.g., via `docker compose up --build`), run:

```bash
npm run bench --workspace server
```

This runs `autocannon` against `/api/health`, `/api/cities`, and `/api/properties?limit=20` and prints a Markdown table showing `X-Cache (cold -> warm)`, Req/sec, p50, p97.5, p99 latencies, and error counts.

### Measured Before vs. After Redis Results

Measured on **Docker Compose** (`postgres:16-alpine`, `redis:7-alpine`, Node 22 Express API) in a **2-core GitHub Codespace**, seeded with `SEED_DEMO_DATA=true`, using `autocannon` (`20` concurrent connections, `8s` per endpoint). The **No Redis** run stopped only the `redis` container (`"redis":"disconnected"` verified via `/api/health`) to exercise the graceful fallback path with zero restarts and zero errors.

| Endpoint | Mode | `X-Cache` (cold → warm) | Req/sec | p50 (ms) | p97.5 (ms) | p99 (ms) | Errors (4xx) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `GET /api/health` | No Redis | N/A | 1417 | 11 | 29 | 36 | 0 (0) |
| `GET /api/health` | With Redis | N/A | 1212 | 13 | 39 | 63 | 0 (0) |
| `GET /api/cities` | No Redis | `MISS -> MISS` | 262 | 74 | 99 | 103 | 0 (0) |
| `GET /api/cities` | With Redis | `MISS -> HIT` | **1772** (**6.76×**) | **9** (**-87.8%**) | **23** (**-76.8%**) | **30** (**-70.9%**) | 0 (0) |
| `GET /api/properties?limit=20` | No Redis | `MISS -> MISS` | 187 | 102 | 140 | 149 | 0 (0) |
| `GET /api/properties?limit=20` | With Redis | `MISS -> HIT` | **1771** (**9.47×**) | **9** (**-91.2%**) | **21** (**-85.0%**) | **25** (**-83.2%**) | 0 (0) |

- **`GET /api/cities`:** Throughput jumped **+576.3%** (`262 → 1772 req/s`), p50 dropped **8.22×** (`74 → 9 ms`), p99 dropped **3.43×** (`103 → 30 ms`).
- **`GET /api/properties?limit=20`:** Throughput jumped **+847.1%** (`187 → 1771 req/s`), p50 dropped **11.33×** (`102 → 9 ms`), p99 dropped **5.96×** (`149 → 25 ms`).
- **`GET /api/health` (control):** Uncached liveness check is slightly slower with Redis connected (`1417 → 1212 req/s`, `-14.5%`) because it actively pings Redis on every request.
- **Note:** Because the dataset is the compact `SEED_DEMO_DATA=true` seed, these gains reflect eliminating PostgreSQL + Prisma round-trips on hot reads; absolute improvements scale further on larger production datasets and remote DB latency.

## Additional Documentation

- [HLD_ARCHITECTURE.md](./HLD_ARCHITECTURE.md)
- [architecture.md](./architecture.md)
- [api-spec.md](./api-spec.md)
- [database-schema.md](./database-schema.md)
- [deployment.md](./deployment.md)
- [operations.md](./operations.md)
- [sitemap.md](./sitemap.md)
