# Prompts & AI Mistakes Log (`PROMPTS.md`)

I used AI coding assistants heavily while building TrustVault, treating every generated snippet like untrusted code from a fast junior developer: inspect first, test against real failure cases, and fix anything that only looks secure on the surface. Below is the honest record of where AI suggestions got TrustVault wrong and how I caught and fixed each issue.

---

## 1. The `ADMIN` Role Secretly Bypassed `VIEW`-Only Sharing (`d36a538`)
- **What the AI generated**: Early versions of `getDocumentAccess()` in `lib/authz.ts`, `canDownload` in `src/routes/documents.ts`, and `showDownloadButton` in `src/components/DocumentDetailView.tsx` had an `if (isAdmin)` shortcut that automatically gave any `ADMIN` user full `DOWNLOAD` access to every document in the system.
- **How I caught it**: While testing two accounts manually on the deployed app, User A shared `1.jpg` with an `ADMIN` account as **View only**. The `Shared with Me` list showed **View only**, yet clicking **Details** gave **View & Download** and allowed downloading someone else's private file.
- **What I did**: Removed the `isAdmin` read/download bypass everywhere (`getDocumentAccess`, `canDownload`, and UI helpers). Now even an `ADMIN` can only open files they own or that were shared with them at that exact share permission, and cannot grant/upgrade shares to themselves (`403` in `POST /api/documents/:id/shares`). Added regression tests in `lib/authz.test.ts` and `tests/sharing.integration.test.ts`.

## 2. Hiding the PDF Toolbar Instead of Stopping `VIEW` File Delivery (`9fd4933` → `d2f1ee6`)
- **What the AI generated**: When asked to prevent `VIEW`-only recipients from saving shared PDFs/images, the first fix (`9fd4933`) just appended `#toolbar=0` in the frontend iframe viewer — while `GET /api/documents/:id/content` still sent the exact original `doc.fileBytes` to the browser!
- **Why that failed G3**: Anyone opening the Network tab or curling `/api/documents/:id/content` still got the complete original PDF or image. Hiding a browser toolbar is not server-side enforcement.
- **What I did**: Built `generateViewOnlyPreview()` in `lib/documents.ts` and wired it into `GET /api/documents/:id/content` (`d2f1ee6`). For text-based formats, `VIEW` users only receive a normalized, 32 KB-capped `text/plain` preview (`X-TrustVault-Preview: server-generated`). For PDFs, images, and binaries, the server returns HTTP `415` with a clear explanation and **never** falls back to sending `fileBytes`, while Owners and `DOWNLOAD` recipients get unchanged originals.

## 3. Broken `revokedAt` Checks, Token Storage, and Stored XSS Pitfalls
- **What the AI generated / missed**: Naive share queries often forget `WHERE revoked_at IS NULL` or check it lazily in JavaScript after fetching rows, put auth tokens in `localStorage` or `?token=` query strings, or serve uploaded `.html`/`.svg` inline where scripts execute on the app origin.
- **What I did**:
  - Enforced `isNull(shares.revokedAt)` directly in SQL queries (`lib/authz.ts`) backed by partial unique index `shares_active_doc_user_uidx` (`src/db/schema.ts`).
  - Kept credential Bearer tokens out of `localStorage`/`URL`s using in-memory tokens and `HttpOnly`, `SameSite=Lax`, `Secure`-in-production `tv_session` cookies with CSRF origin checks (`src/middleware/auth.ts`).
  - Buffered uploads in memory (10 MB cap) to support mobile uploads (`7e4bcf3`), downgraded script MIME types to `text/plain` on inline views, and added `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, and `Content-Security-Policy: default-src 'none'; sandbox`.

## 4. Google Sign-In Audit Logging Missed Twice (`588ebf3` & `b56c347`)
- **What the AI missed**:
  1. Email/password login (`POST /api/auth/login`) logged `USER_LOGIN`, while Firebase/Google Sign-In only logged `USER_REGISTERED` when creating a new account — returning Google users never got `USER_LOGIN` rows at all (`588ebf3`). Meanwhile, opening a shared document's details triggered **two** `VIEW` audit rows because both the metadata endpoint and content endpoint logged `VIEW`.
  2. When fixing returning logins with a `!isNewUser` guard, first-time Google Sign-In still wrote `USER_REGISTERED` **without** `USER_LOGIN`, because `recordFirebaseLoginIfNew()` also treated `USER_REGISTERED` at the same `authTime` as already logged (`b56c347`).
- **What I did**:
  - Changed metadata fetches (`GET /api/documents/:id`) to log `VIEW_METADATA`, keeping one `VIEW` per actual preview and `DOWNLOAD` per download, with zero entries on denied requests (`588ebf3`).
  - Removed the `!isNewUser` block, constrained `recordFirebaseLoginIfNew()` to look strictly for `USER_LOGIN`, serialized with `pg_advisory_xact_lock`, and gated logging on fresh `auth_time` (`<= 300s`) so first-time Google sign-in emits one `USER_REGISTERED` + one `USER_LOGIN` while token/page refreshes, retries, and concurrent calls never duplicate events. Added targeted tests in `tests/auth.firebase.test.ts`.

## 5. Audit Table Protection Had Missing `TRUNCATE` Trigger & Setup Gap (`6115e7a`)
- **What the AI generated**: `src/db/sql/lock_audit_log_permissions.sql` installed `BEFORE UPDATE OR DELETE` row triggers, but PostgreSQL statement-level `TRUNCATE audit_logs` bypasses `BEFORE UPDATE OR DELETE` row triggers completely! The SQL file also lacked table grants for a non-owner runtime role (`trustvault_app`), and `README.md` didn't mention running that SQL file after `drizzle-kit push`.
- **What I did**: Added `trg_prevent_audit_log_truncate` (`BEFORE TRUNCATE ... FOR EACH STATEMENT`), added least-privilege CRUD grants on `users`, `documents`, and `shares` for `trustvault_app` while keeping only `SELECT, INSERT` on `audit_logs`, documented the exact SQL step and read-only catalog checks in `README.md`, and verified triggers, role separation, and failed-transaction rollbacks on disposable PostgreSQL 19.

## 6. Firebase Admin Silent Fallback, Render TLS, and ESM JSON Loading (`8cb72e1`)
- **What the AI generated**:
  - `src/lib/firebase-admin.ts` initialized only with `projectId` (ignoring `FIREBASE_SERVICE_ACCOUNT_JSON`) and loaded `firebase-applet-config.json` without an ESM `with { type: 'json' }` attribute — crashing Node's native test runner with `ERR_IMPORT_ATTRIBUTE_MISSING`.
  - `src/db/drizzle.config.ts` hardcoded `ssl: false` and ignored `SQL_PORT`, breaking external Render PostgreSQL TLS connections.
  - Later, duplicate edits while appending tests briefly created duplicate test blocks in `tests/auth.firebase.test.ts`, which I spotted in the test count and cleaned up cleanly.
- **What I did**: Parsed `FIREBASE_SERVICE_ACCOUNT_JSON` safely (handling escaped `\n` in `private_key`) and failed closed with `FirebaseAdminConfigError` (`503`) instead of silently skipping verification; fixed Render `SQL_PORT` and strict `ssl: { rejectUnauthorized: true }` in Drizzle and `pg`.

## 7. Integrating Upgraded UI Branches Without Overwriting Security Fixes (`b56c347`, `02e253e`, `08dc6e3`, `7318197`, `03aa60f`)
- **What the AI missed across UI iterations**:
  - **Stale UI snapshots & privacy boundaries**: Newer frontend ZIP snapshots pre-dated the `USER_LOGIN` fix (`b56c347`) and `routes.ts` route-guard separation (`02e253e`). I kept our backend authorization, `src/lib/csv.ts` formula sanitizer, and Firebase fixes as the source of truth rather than overwriting them.
  - **Reload losing Back history (`02e253e`)**: Reloading `/workspace/audit/<docId>` wiped React's in-memory `evidenceContext`, breaking the **Back** link back to Access Review. Fixed by storing validated `fromPath` in `window.history.state`.
  - **Signed-in homepage fetching private docs (`08dc6e3`)**: Visiting `/` while signed in previously triggered background `/api/documents` calls; gated document fetches strictly behind `inWorkspace`.
  - **CSS animation & specificity bugs (`08dc6e3`, `7318197`, `03aa60f`)**: `@keyframes vault-pulse` overwrote cursor parallax transforms until composed via CSS variables (`calc(-50% + var(--hero-lx))`); `.vault-auth [role="tab"][aria-selected="true"]` overrode the dark pine glitch auth tabs until scoped; mobile table layouts stretched without `grid-template-columns: minmax(0, 1fr)`; and `CornerButton`'s flex letter spans collapsed spaces in `innerText` until replaced with `inline-block` + preserved spaces — caught directly by headless Chrome E2E failure on `'Open workspace'`.
  - **Node CSS import errors in tests (`tests/uiverse.test.ts`)**: Importing React TSX components that import `.css` files failed under `node --import tsx --test` with `ERR_UNKNOWN_FILE_EXTENSION: ".css"`; added a synchronous `node:module` `registerHooks` loader stub in the test file so component tests (`useId()` SVG ID uniqueness, creator MIT notices, accessibility labels) run deterministically.

---

## Verification Snapshot
- **`npm.cmd run lint`** (`tsc --noEmit`) and **`npm.cmd run build`** (`vite build`): passing with `0` errors.
- **`node --import tsx --test lib/*.test.ts tests/*.test.ts`**: **55 / 55** automated unit, security, routing, CSV, Firebase auth, and UI component tests passing.
- **Headless Chrome (`1440×900` & `390×844`) + Disposable TLS PostgreSQL 19 E2E**: Verified public homepage `/`, guest `/workspace` redirects, registration/login, private upload, `VIEW` preview vs `DOWNLOAD`, immediate revocation, `Access Review` 30+ day filtering, `Document evidence` + `Verify chain`, motion pause/reduced-motion controls, and zero horizontal overflow on mobile.
- **Live Deployment**: Pushed to `main` on GitHub (`Yamuna-Mullangi/TrustVault`), connected to Vercel (`https://trustvault-azure.vercel.app`) and Render (`https://trustvault-nhxh.onrender.com`, `/api/health` returning `{"ok":true,"db":"connected"}`). *(Live Google OAuth popups and production SQL role catalogs were not directly queried in automated local runs.)*
