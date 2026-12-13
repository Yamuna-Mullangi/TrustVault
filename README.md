# TrustVault

Confidential document-sharing vault built with **React + TypeScript + Vite**, **Express**, **Drizzle ORM + PostgreSQL (Render)**, and **Firebase Authentication** + bcrypt credentials.

## Routes & Workspace Modules

### Application Routes
- `/` — **Public Homepage** (`LandingPage`): accessible without signing in, featuring the deep pine (`#142A21`), warm ivory (`#F8F6ED`), forest green (`#275847`), muted sage (`#ADC590`), copper (`#A05428`), and brushed brass (`#EBD1A1`) TrustVault identity (`Instrument Serif` + `Plus Jakarta Sans`), animated & cursor-responsive bronze vault hero (bounded parallax ≤10 px, soft bronze spotlight behind copy), continuous ambient circuit traces and sage/brass lighting flowing across feature cards (`GlassFeatureCard`), workflow demo, and footer (`Pause` control stops both hero and continuous/pointer motion; `prefers-reduced-motion` and touch layouts keep backgrounds stable), interactive frosted glass cards linking to the synthetic `Grant access` → `Review permissions` → `Revoke access` example (`Supplier handover.txt`), animated corner CTAs (`CornerButton`), and navigation to `/register`, `/login`, or `/workspace` (`Open workspace` when signed in). Never fetches private documents on `/`.
- `/login` & `/register` — **Authentication** (`AuthScreen`): distinct destinations styled with the scoped pine glitch credential card (`GlitchAuthForm.css`) featuring floating labels (`Full name`, `Email address`, `Password`), validation alerts, submit animations, and a separate Google sign-in action (`/signin` and `/signup` redirect cleanly to `/login` and `/register`). Signed-in visitors are redirected to `/workspace`.
- `/workspace` — **Overview** (`WorkspaceOverview`, first page after sign-in): owned document count, shared-with-you count, storage used, recent files, incoming permission breakdown, `CornerButton` primary actions (`Upload document`, `Review access`), and `CircuitLoader` loading states (with unique per-instance SVG gradient IDs via `useId()`).
- `/workspace/documents` & `/workspace/documents/:id` — **Documents & Details** (`DashboardView`, `DocumentDetailView`): collection tabs (`All documents`, `My documents`, `Shared with me`), filename/owner search, sorting, `Ctrl+K` / `Cmd+K` quick search, inline `VIEW`-only preview (`415` on unsupported formats), download, share management, and **Audit history** link.
- `/workspace/access` — **Access Review** (`AccessReview`): lists outgoing grants for documents owned by the signed-in user (`GET /api/access/review`), filterable by download capability and grants unchanged for 30+ days (without implying expiry), with confirmed revocation (`DELETE /api/documents/:id/shares/:userId`), incoming **Shared with you** list, and **History** links into Document Evidence.
- `/workspace/audit` & `/workspace/audit/:documentId` — **Audit Trail & Document Evidence** (`AuditTrailView`): role-scoped vault activity or single-document evidence (`GET /api/audit?documentId=...`), interactive 7-day UTC activity chart, action and text filters, SHA-256 chain verification, event inspector modal, and formula-neutralized CSV export (`src/lib/csv.ts`).

*(Vercel rewrites all non-`/api/*` routes to `/index.html` via [`vercel.json`](vercel.json), and [`server.ts`](server.ts) falls back to `dist/index.html`, so direct links and browser refreshes work across every route.)*

## Key Security Properties

- **Server-side authentication & RBAC**: Every protected `/api/*` endpoint enforces `requireAuth` (`src/middleware/auth.ts`), verifying either a Firebase RS256 ID token via Firebase Admin `verifyIdToken(token, true)` or a TrustVault `HttpOnly` / Bearer HS256 session token, and hydrating live user identity & role from PostgreSQL.
- **Authorization independent of authentication**: Central `getDocumentAccess()` and `requireOwnerOrAdmin()` (`lib/authz.ts`) verify ownership, admin role, soft-delete state (`deletedAt IS NULL`), and active shares (`revokedAt IS NULL`) on every request.
- **Anti-enumeration & least privilege**: Unauthorized metadata/content reads return `404`; `VIEW`-only recipients receive `403` on `?download=1`; non-owners receive `403` on share/revoke/delete routes; share revocation takes effect immediately in SQL.
- **Hardened byte streaming & View-only server previews**: Document bytes are stored in PostgreSQL `bytea` (`documents.file_bytes`), served with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'; sandbox`. Owners and `DOWNLOAD` recipients receive the unchanged original file on download (and safe inline rendering with script-capable MIME types downgraded to `text/plain; charset=utf-8`). `VIEW`-only recipients never receive the original `file_bytes` or a route to it:
  - **Supported `VIEW`-only server previews**:
    - UTF-8 text-based formats (`text/*` such as `.txt`, `.csv`, `.md`, `.html`, plus `application/json`, `application/xml`, `image/svg+xml`, and JS MIME types) are returned as a normalized, BOM-stripped, 32 KB-capped `text/plain; charset=utf-8` preview (`X-TrustVault-Preview: server-generated`).
    - Valid PDF files (`application/pdf`) are rendered server-side (up to pages 1–5) into a watermarked `image/png` preview (`X-TrustVault-Preview: server-generated`), never delivering the original `%PDF-` bytes.
    - Supported raster images (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/bmp`, `image/avif`) are decoded, downscaled (max `1200 px`), watermarked, and re-encoded to a clean `image/png` with metadata stripped.
  - **Unsupported `VIEW`-only formats**: Archives, executables, corrupt/unparseable PDFs or images, or text files containing NUL bytes return HTTP `415` with an explanatory message and never fall back to sending the original bytes.
  - **Capture limitation**: Any user who can see an authorized preview on screen can still take a screenshot, photograph the screen, or copy visible preview text; server-side `VIEW` enforcement prevents delivering the original file bytes or format, not analog capture of displayed text.
- **Append-only tamper-evident audit trail**: Every upload, share, revoke, delete, view, download, login, and registration writes an atomic SHA-256 hash-chained row to `audit_logs`, protected by HTTP `405` guards and PostgreSQL `BEFORE UPDATE OR DELETE` + `BEFORE TRUNCATE` triggers plus least-privilege `SELECT, INSERT` grants (`src/db/sql/lock_audit_log_permissions.sql`).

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
| `ALLOWED_ORIGINS` | Comma-separated frontend origins allowed for proxied cookie CSRF validation |
| `AUTH_SESSION_SECRET` | Random >=32-char secret signing `tv_session` HS256 JWTs |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Single-line Firebase service-account JSON for `verifyIdToken()` |
| `FIREBASE_PROJECT_ID` | *(Optional)* Overrides `projectId` from `firebase-applet-config.json` |
| `SQL_HOST` | PostgreSQL hostname (no protocol/port/path) |
| `SQL_PORT` | PostgreSQL port (`5432`) |
| `SQL_USER` / `SQL_PASSWORD` | PostgreSQL non-owner runtime user (`trustvault_app`) and password |
| `SQL_DB_NAME` | PostgreSQL database name |
| `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` | PostgreSQL table-owner/admin user and password for Drizzle schema push and `lock_audit_log_permissions.sql` |
| `VITE_FIREBASE_*` | *(Optional)* Client-side Vite overrides for `firebase-applet-config.json` |

---

## Clean Local Setup & Verification Commands

1. **Install dependencies from a clean checkout**:
   ```bash
   npm ci
   ```
   *(Or `npm install` if generating/updating `package-lock.json`.)*
2. **Create `.env` from `.env.example`** and populate all required secrets locally (never commit `.env`).
3. **Push Drizzle schema to PostgreSQL (as `SQL_ADMIN_USER`)**:
   ```bash
   npx drizzle-kit push --config=src/db/drizzle.config.ts
   ```
4. **Apply append-only `audit_logs` privileges and triggers (required separate SQL step)**:
   Create a separate non-owner runtime role (`SQL_USER`, e.g. `trustvault_app`) distinct from `SQL_ADMIN_USER`, then run [`src/db/sql/lock_audit_log_permissions.sql`](src/db/sql/lock_audit_log_permissions.sql) as `SQL_ADMIN_USER`:
   ```bash
   psql "host=$SQL_HOST port=$SQL_PORT dbname=$SQL_DB_NAME user=$SQL_ADMIN_USER sslmode=require" \
     -f src/db/sql/lock_audit_log_permissions.sql
   ```
   *(If your `SQL_USER` is not named `trustvault_app`, replace `trustvault_app` in that SQL file before running. Note: managed databases where `SQL_USER` equals the table owner rely on the `trg_prevent_audit_log_mutation` / `trg_prevent_audit_log_truncate` triggers, whereas separating `SQL_USER` from `SQL_ADMIN_USER` additionally enforces PostgreSQL `REVOKE UPDATE, DELETE, TRUNCATE` privilege boundaries and prevents `ALTER TABLE` / `DROP TRIGGER` by the app role.)*
5. **Verify DB immutability (read-only catalog check)**:
   ```sql
   SELECT tablename, tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'audit_logs';
   SELECT grantee, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = 'audit_logs';
   SELECT tgname, tgenabled FROM pg_trigger WHERE tgrelid = 'public.audit_logs'::regclass AND NOT tgisinternal;
   ```
6. **Run TypeScript check, build, and automated tests**:
   ```bash
   npm run lint
   npm run build
   npm test
   ```
   *(If `tsx` cannot open an IPC socket in your environment, run `node --import tsx --test lib/*.test.ts tests/*.test.ts` to execute all 55 automated unit, security, routing, CSV, and Uiverse component tests.)*
7. **Start local dev server** (open `http://localhost:3000` in your browser so `localhost` matches Firebase Authorized Domains):
   ```bash
   npm run dev
   ```
   *(On Windows PowerShell if `npm.ps1` is blocked by execution policy, use `npm.cmd run dev`.)*

---

## Short Demo Workflow (Public Homepage → Access Review → Evidence)

1. Create a harmless local test file:
   ```bash
   echo "TrustVault harmless demo line 1" > demo-note.txt
   ```
2. **Public Homepage (`/`)**: Open `/` signed out, step through the synthetic `Grant access` → `Review permissions` → `Revoke access` example (`Supplier handover.txt`), test the **Pause motion** button, then click **Create an account** (`/register`) or **Sign in** (`/login`) as **Owner (`Account A`)** to enter `/workspace` (**Overview**).
3. **Upload & Share**: Click **Upload** to store `demo-note.txt` privately (`404` to others). Open its details (`/workspace/documents/:id`), enter **Recipient (`Account B`)**'s email, select **View only**, and click **Share**.
4. **Recipient (`Account B`) Verification**:
   - In `/workspace` → **Documents** → **Shared with me**, confirm `View only`, open details, confirm **Download** is hidden, click **View** to see the `[TrustVault View-Only Preview — Original file withheld]` server preview, and verify `/api/documents/<id>/content?download=1` returns `403`.
   - Upgrade `Account B` to **Download** and download the unchanged `demo-note.txt`. Confirm `Account B` sees `No active grants` on `/workspace/access` and `0` events on Owner's `/workspace/audit/<id>`.
5. **Access Review & Immediate Revoke**: As **Owner**, open `/workspace/access` (**Access Review**), test the **Can download** / **Unchanged 30+ days** filters, click **History** to inspect `/workspace/audit/<id>` (**Document evidence**, 7-day UTC chart, and **Export CSV**), return **Back**, click **Revoke** → **Confirm revoke**, and verify `Account B`'s previously working URLs immediately return `404`.
6. **Cleanup**: Click **Verify chain** on `/workspace/audit`, soft-delete `demo-note.txt`, and delete the local file.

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
