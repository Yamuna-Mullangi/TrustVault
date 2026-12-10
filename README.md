# TrustVault

Confidential document-sharing vault built with **React + TypeScript + Vite**, **Express**, **Drizzle ORM + PostgreSQL (Render)**, and **Firebase Authentication** + bcrypt credentials.

## Key Security Properties

- **Server-side authentication & RBAC**: Every protected `/api/*` endpoint enforces `requireAuth` (`src/middleware/auth.ts`), verifying either a Firebase RS256 ID token via Firebase Admin `verifyIdToken(token, true)` or a TrustVault `HttpOnly` / Bearer HS256 session token, and hydrating live user identity & role from PostgreSQL.
- **Authorization independent of authentication**: Central `getDocumentAccess()` and `requireOwnerOrAdmin()` (`lib/authz.ts`) verify ownership, admin role, soft-delete state (`deletedAt IS NULL`), and active shares (`revokedAt IS NULL`) on every request.
- **Anti-enumeration & least privilege**: Unauthorized metadata/content reads return `404`; `VIEW`-only recipients receive `403` on `?download=1`; non-owners receive `403` on share/revoke/delete routes; share revocation takes effect immediately in SQL.
- **Hardened byte streaming**: Document bytes are stored in PostgreSQL `bytea` (`documents.file_bytes`), served with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and script-capable MIME types downgraded to `text/plain; charset=utf-8` inline.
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
2. **Push schema to PostgreSQL**:
   ```bash
   npx drizzle-kit push --config=src/db/drizzle.config.ts
   ```
3. **Run TypeScript check, build, and automated tests**:
   ```bash
   npm run lint
   npm run build
   npm test
   ```
4. **Start local dev server** (open `http://localhost:3000` in your browser so `localhost` matches Firebase Authorized Domains):
   ```bash
   npm run dev
   ```
   *(On Windows PowerShell if `npm.ps1` is blocked by execution policy, use `npm.cmd run dev`.)*

---

## Render Deployment

- **Build Command**: `npm install && npm run build`
- **Start Command**: `npm start`
- **Environment Variables**: Set `NODE_ENV=production`, `AUTH_SESSION_SECRET`, `FIREBASE_SERVICE_ACCOUNT_JSON`, `SQL_HOST`, `SQL_PORT`, `SQL_USER`, `SQL_PASSWORD`, and `SQL_DB_NAME` in the Render dashboard.
- **TLS**: PostgreSQL connections enforce `ssl: { rejectUnauthorized: true }`, and session cookies set `HttpOnly`, `SameSite=Lax`, and `Secure` in production.
