# TrustVault

Confidential document-sharing vault built with **React + TypeScript + Vite**, **Express**, **Drizzle ORM + PostgreSQL (Render)**, and **Firebase Authentication** + bcrypt credentials.

## Key Security Properties

- **Server-side authentication & RBAC**: Every protected `/api/*` endpoint enforces `requireAuth` (`src/middleware/auth.ts`), verifying either a Firebase RS256 ID token via Firebase Admin `verifyIdToken(token, true)` or a TrustVault `HttpOnly` / Bearer HS256 session token, and hydrating live user identity & role from PostgreSQL.
- **Authorization independent of authentication**: Central `getDocumentAccess()` and `requireOwnerOrAdmin()` (`lib/authz.ts`) verify ownership, admin role, soft-delete state (`deletedAt IS NULL`), and active shares (`revokedAt IS NULL`) on every request.
- **Anti-enumeration & least privilege**: Unauthorized metadata/content reads return `404`; `VIEW`-only recipients receive `403` on `?download=1`; non-owners receive `403` on share/revoke/delete routes; share revocation takes effect immediately in SQL.
- **Hardened byte streaming & View-only server previews**: Document bytes are stored in PostgreSQL `bytea` (`documents.file_bytes`), served with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'; sandbox`. Owners and `DOWNLOAD` recipients receive the unchanged original file on download (and safe inline rendering with script-capable MIME types downgraded to `text/plain; charset=utf-8`). `VIEW`-only recipients never receive the original `file_bytes` or a route to it:
  - **Supported `VIEW`-only server previews**: UTF-8 text-based formats (`text/*` such as `.txt`, `.csv`, `.md`, `.html`, plus `application/json`, `application/xml`, `image/svg+xml`, and JS MIME types) are returned as a normalized, BOM-stripped, 32 KB-capped `text/plain; charset=utf-8` preview (`X-TrustVault-Preview: server-generated`).
  - **Unsupported `VIEW`-only formats**: Binary formats (`application/pdf`, raster images such as `image/png` / `image/jpeg`, archives, executables, or files containing NUL bytes) return HTTP `415` with an explanatory message and never fall back to sending the original bytes.
  - **Capture limitation**: Any user who can see an authorized preview on screen can still take a screenshot, photograph the screen, or copy visible preview text; server-side `VIEW` enforcement prevents delivering the original file bytes or format, not analog capture of displayed text.
- **Append-only tamper-evident audit trail**: Every upload, share, revoke, delete, view, download, login, and registration writes an atomic SHA-256 hash-chained row to `audit_logs`, protected by HTTP `405` guards and a PostgreSQL `BEFORE UPDATE OR DELETE` trigger (`src/db/sql/lock_audit_log_permissions.sql`).

---

## Firebase Configuration

1. **Web App config (`firebase-applet-config.json`)**:
   - Contains the public Firebase Web SDK configuration (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`) or optional `VITE_FIREBASE_*` overrides in `.env`.
   - Enable **Google** (and optionally **Email/Password**) under **Firebase Console → Authentication → Sign-in method**.
   - Ensure `localhost` (for local development) and your production domain (e.g. `*.onrender.com`) are listed under **Firebase Console → Authentication → Settings → Authorized domains**.
2. **Firebase Admin SDK (`FIREBASE_SERVICE_ACCOUNT_JSON`)**:
   - In **Firebase Console → Project settings → Service accounts**, generate a private key JSON file.
   - Store the single-line JSON string in `.env` (locally) and in your Render Environment Variables (production) as `FIREBASE_SERVICE_ACCOUNT_JSON`. Never commit `.env` or service-account JSON files to Git.

---

## Environment Variables

Copy [`.env.example`](.env.example) to `.env` and fill in your values:

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP server port (default `3000`) |
| `NODE_ENV` | `development` locally, `production` on Render |
| `AUTH_SESSION_SECRET` | Random >=32-char secret signing `tv_session` HS256 JWTs |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Single-line Firebase service-account JSON for `verifyIdToken()` |
| `SQL_HOST` | Render PostgreSQL hostname (no protocol/port/path) |
| `SQL_PORT` | PostgreSQL port (`5432`) |
| `SQL_USER` / `SQL_PASSWORD` | Render PostgreSQL runtime user and password |
| `SQL_DB_NAME` | Render PostgreSQL database name |
| `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` | Render PostgreSQL admin user/password for Drizzle migrations |

---

## Local Setup & Commands

1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Push schema to PostgreSQL (as `SQL_ADMIN_USER`)**:
   ```bash
   npx drizzle-kit push --config=src/db/drizzle.config.ts
   ```
3. **Apply append-only `audit_logs` privileges and triggers (required separate SQL step)**:
   Create a separate non-owner runtime role (`SQL_USER`, e.g. `trustvault_app`) distinct from `SQL_ADMIN_USER`, then run [`src/db/sql/lock_audit_log_permissions.sql`](src/db/sql/lock_audit_log_permissions.sql) as `SQL_ADMIN_USER`:
   ```bash
   psql "host=$SQL_HOST port=$SQL_PORT dbname=$SQL_DB_NAME user=$SQL_ADMIN_USER sslmode=require" \
     -f src/db/sql/lock_audit_log_permissions.sql
   ```
   *(If your `SQL_USER` is not named `trustvault_app`, replace `trustvault_app` in that SQL file before running. Note: managed databases where `SQL_USER` equals the table owner rely on the `trg_prevent_audit_log_mutation` / `trg_prevent_audit_log_truncate` triggers, whereas separating `SQL_USER` from `SQL_ADMIN_USER` additionally enforces PostgreSQL `REVOKE UPDATE, DELETE, TRUNCATE` privilege boundaries and prevents `ALTER TABLE` / `DROP TRIGGER` by the app role.)*
4. **Run TypeScript check, build, and automated tests**:
   ```bash
   npm run lint
   npm run build
   npm test
   ```
5. **Start local dev server** (open `http://localhost:3000` in your browser so `localhost` matches Firebase Authorized Domains):
   ```bash
   npm run dev
   ```
   *(On Windows PowerShell if `npm.ps1` is blocked by execution policy, use `npm.cmd run dev`.)*

---

## Render + Vercel + PostgreSQL Deployment

TrustVault runs as a full-stack service on **Render** (`https://trustvault-nhxh.onrender.com`) connected to **Render PostgreSQL**, with **Vercel** (`https://trustvault-azure.vercel.app`) serving the Vite frontend and proxying `/api/*` directly to Render via [`vercel.json`](vercel.json).

### 1. Render Web Service Settings (`trustvault-nhxh.onrender.com`)
- **Build Command**: `npm install --include=dev && npm run build`
- **Start Command**: `npm start`
- **Health Check Path**: `/api/health`
- **Environment Variables** (see [`render.yaml`](render.yaml)):
  - `NODE_ENV=production`
  - `ALLOWED_ORIGINS=https://trustvault-azure.vercel.app`
  - `AUTH_SESSION_SECRET` (random >= 32-char secret)
  - `FIREBASE_SERVICE_ACCOUNT_JSON` (single-line Firebase service-account JSON)
  - `SQL_HOST`, `SQL_PORT` (`5432`), `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`
- **TLS**: PostgreSQL connections enforce `ssl: { rejectUnauthorized: true }`, and session cookies set `HttpOnly`, `SameSite=Lax`, and `Secure` in production.

### 2. Vercel Frontend Proxy (`trustvault-azure.vercel.app`)
- [`vercel.json`](vercel.json) proxies `/api/:path*` to `https://trustvault-nhxh.onrender.com/api/:path*` so session cookies, CSRF validation, and 10 MB uploads go straight to Render without requiring database or Firebase Admin secrets on Vercel.

### 3. Firebase Authorized Domains
- Add both `trustvault-nhxh.onrender.com` and `trustvault-azure.vercel.app` (plus `localhost` for local dev) under **Firebase Console → Authentication → Settings → Authorized domains**.
