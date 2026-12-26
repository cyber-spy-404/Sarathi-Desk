# SarathiDesk — PrimeAPI Service Portal

User & admin portal wrapping **PrimeAPI** (`21` main categories, `85` services — 83 PrimeAPI endpoints + 2 local 1-hour callback services for Insurance & PUC), built on Node.js 24 (`node:sqlite`, zero native builds), Express, Helmet CSP, and modular CSP-safe HTML/CSS/JS.

## Key Features

- **5 Hot Services on Homepage** (`LL Exam Pass`, `Voter Card Mobile Link`, `Vehicle RC PDF S1 (HD)`, `Driving Licence PDF S1`, `PUC Certificate (OTP Assisted)`), with live **Application Status** summary (`Pending`, `Processing`, `Approved`, `Rejected`) synced from the provider.
- **Full Navigation & Directory:**
  - Frosted-glass **slide-over sidebar drawer (`≡`)** across all pages showing all 21 main service categories with inline expandable sub-services, live search, account links, and theme toggle.
  - Centered desktop **`Services ▾` mega-menu** and instant homepage search dropdown.
  - Complete **`/services`** directory (search, type filter pills, category pills) and dedicated **`/services/:slug`** workspace for every single service with per-service status counts and activity audit (`GET /api/services/:slug/status`, `/audit`).
- **Wallet, Pricing & Payments (`PAYMENT_GATEWAY=builtin` default):**
  - Server-enforced **₹100** LL Exam Pass fee and **₹20** password reset fee (editable from `/admin`).
  - User wallet top-up via dynamic local UPI QR (`mdaswifrezasarkar@oksbi`, min **₹500**, max **₹1,00,000**), global UTR uniqueness across orders/resets/top-ups, atomic `BEGIN IMMEDIATE` balance ledger, and instant wallet checkout & refunds.
  - Optional hardened **PayFlow UPI Gateway** adapter (`PAYMENT_GATEWAY=payflow`) with fail-closed production config, same-origin URL & redirect blocking, IP-rate-limited HMAC-SHA256 webhooks, optional timestamp replay window, exact integer-paise checks, server-to-server truth pull (`PAYFLOW_VERIFY_ORDER_ON_WEBHOOK=1`), duplicate UTR hold, `webhook_events` deduplication, sandbox-event blocking in production, and authenticated `POST /api/wallet/topups/:id/recheck`.
- **Auth, Rotating QR Login & Forgot Password:**
  - `scrypt` password hashing, opaque `HttpOnly` cookie sessions (zero tokens in `localStorage`), CSRF tokens, rotating 60-second HMAC-signed QR login bound to the desktop poll cookie with 4-digit match code, and single-use 15-minute hashed **Forgot Password** reset links (admin-issued for user accounts only; blocked for admin accounts).
- **Strict Security Isolation & Rate Limiting:**
  - Admin templates/scripts live strictly inside `private_views/` (HTTP `403` for regular users on `/admin*`, `/js/admin*.js`, and all `/api/admin/*`).
  - Strict CSP (`script-src 'self'`), anti-tamper / proxy-smuggling header blocking, `TRACE` blocked, `AES-256-GCM` encryption for LL SMS passwords, magic-byte validation for uploads/PDFs, client DevTools deterrent enabled (`public/js/guard.js`), and tiered RFC `X-RateLimit-*` + `Retry-After` rate limiting across `/api` and `/api/webhooks/payflow`.
- **Admin Console (`/admin`):**
  - Live PrimeAPI balance & low-balance warning, **Daily Service Availability Sync** (`06:00 IST` + startup catch-up + manual **Sync Now**), payment approval queue, revenue/margin tracking, **Service Audit** tab, user management + `Reset Link`, pricing/UPI settings, and redacted security audit logs.

## Quick Start (Local)

```bash
npm install
npm start
```

- User Portal: `http://localhost:3000`
- All Services Directory: `http://localhost:3000/services`
- Admin Console: `http://localhost:3000/admin`

## Going Live

1. In `.env`, generate 3 random 32-byte hex keys (`APP_SECRET`, `QR_SIGNING_SECRET`, `DATA_ENCRYPTION_KEY`) and set:
   ```env
   NODE_ENV=production
   APP_BASE_URL=https://your-domain.com
   TRUST_PROXY=1
   PRIMEAPI_MODE=live
   PRIMEAPI_API_KEY=your_live_primeapi_key
   PAYMENT_GATEWAY=builtin
   ```
   *(Back up `DATA_ENCRYPTION_KEY` — losing it makes stored LL SMS passwords unreadable.)*
2. Start on a fresh empty `data/` folder (with a strong `ADMIN_PASSWORD`) as a **single process** via PM2 using [deploy/ecosystem.config.cjs](deploy/ecosystem.config.cjs).
3. Terminate HTTPS in front of `127.0.0.1:3000` using [deploy/Caddyfile](deploy/Caddyfile) or [deploy/nginx-sarathidesk.conf](deploy/nginx-sarathidesk.conf) (keep port `3000` closed publicly).
4. Schedule daily online-safe backups via [deploy/backup-sarathidesk.sh](deploy/backup-sarathidesk.sh) or [deploy/backup-sarathidesk.ps1](deploy/backup-sarathidesk.ps1).

## Testing

```bash
npm test       # 30 unit, integration, catalog, sync, password-reset, audit & security tests
npm run test:e2e  # 5 Playwright E2E OWASP security & responsive UI tests
```
