# TrustVault Engineering & Prompting Log (`PROMPTS.md`)

This document records the phased security-first engineering workflow used to build **TrustVault**, including the security pitfalls encountered during design and how prompts and reviews corrected them to enforce strict server-side and database-level guarantees.

---

## Architecture Adaptation

TrustVault was constructed in five progressive security phases on **Cloud SQL for PostgreSQL** with **Drizzle ORM**, **Express + React (Vite)**, and dual **bcrypt Credentials + Firebase Auth** verification:

1. **Phase 0 — Foundation & Database**: Provisioned PostgreSQL, designed the normalized schema (`users`, `documents` with `bytea` storage, `shares` with `revoked_at`, and hash-chained `audit_logs`), and implemented the central authorization boundary (`getDocumentAccess` and `requireOwnerOrAdmin` in `lib/authz.ts`).
2. **Phase 1 — Auth & Tamper-Evident Audit Trail**: Added bcrypt credential hashing (`lib/auth.ts`), database-hydrated sessions with `user.id` and `user.role` (`src/middleware/auth.ts`), transactional SHA-256 hash chaining (`writeAuditLog` in `lib/audit.ts`), `GET /api/audit/verify`, and database DCL hardening SQL (`src/db/sql/lock_audit_log_permissions.sql`).
3. **Phase 2 — Documents & Hard Gate G1**: Built 10 MB `multipart/form-data` upload (`POST /api/documents`), document listing (`GET /api/documents`), metadata retrieval (`GET /api/documents/:id`), and hardened inline byte streaming (`GET /api/documents/:id/content`), verified with Supertest integration tests (`tests/documents.integration.test.ts`).
4. **Phase 3 — Sharing, Revocation & Hard Gates G2/G3/G4**: Implemented transactional share upsert/reactivation (`POST /api/documents/:id/shares`), immediate revocation (`DELETE /api/documents/:id/shares/:userId`), `?download=1` enforcement, and soft-deletion (`DELETE /api/documents/:id`), verified in `tests/sharing.integration.test.ts`.
5. **Phase 4 & 5 — Frontend, Adversarial Testing & Threat Documentation**: Built the Login/Signup, Dashboard (`My Documents` / `Shared with Me`), Document Detail (inline viewer + share manager), and Audit Trail (`Verify Chain`) interfaces (`src/components/*`), verified them in headless Chromium, added the adversarial security suite (`tests/security.e2e.test.ts`), and documented `THREATS.md`.

---

## Key Security Corrections Made Along the Way

### 1. Enforcing `revokedAt IS NULL` in SQL (Not Only in Application Code)
- **Initial Pitfall**: A naive share lookup queries `WHERE document_id = $1 AND user_id = $2` (or relies on a single non-partial unique constraint) and risks either returning a revoked row or filtering `revokedAt` lazily in JavaScript after fetching. Even worse, writing `revoked_at = NULL` in raw SQL always evaluates to `UNKNOWN` rather than true.
- **Correction**: Enforced `isNull(shares.revokedAt)` directly in the Drizzle `WHERE` clause inside `lib/authz.ts` (`drizzleAuthzRepository.findActiveShare`) and `lib/documents.ts` (`listAccessibleDocuments`), backed by a PostgreSQL partial unique index (`shares_active_doc_user_uidx` on `(document_id, user_id) WHERE revoked_at IS NULL`). Re-sharing explicitly clears `revokedAt = null` inside a transaction (`upsertShareWithAudit`), while revoking immediately causes `getDocumentAccess()` to return `ok: false` → HTTP `404`.

### 2. Moving Download & Share Restrictions from Client-Side Checks to Server-Side Gates
- **Initial Pitfall**: In frontend-first implementations, hiding the `Download` button for `VIEW`-only users or hiding the `Share`/`Revoke`/`Delete` controls for non-owners is often mistaken for access control. Any attacker can still replay `GET /api/documents/:id/content?download=1` or `POST /api/documents/:id/shares` directly via `curl` or DevTools.
- **Correction**: Treated UI visibility in `src/components/DocumentDetailView.tsx` explicitly as **UX-only** (annotated directly in code comments). Enforced the true security boundaries strictly on the server:
  - `GET /api/documents/:id/content?download=1` verifies `isOwner || isAdmin || access.permission === 'DOWNLOAD'` server-side and returns `403` to `VIEW`-only recipients (G3).
  - `POST /api/documents/:id/shares`, `DELETE /api/documents/:id/shares/:userId`, and `DELETE /api/documents/:id` all gate on `requireOwnerOrAdmin()`, rejecting even `DOWNLOAD`-permitted recipients with `403` (G4).
  - Unauthorized metadata/content reads return `404` instead of `403` to prevent document ID enumeration (G1).

### 3. Atomic Transactions & PostgreSQL `jsonb` Hash Determinism for Audit Logs
- **Initial Pitfall**: Writing the business record and audit entry in two separate queries allows partial failures (an action occurs without an audit log), concurrent inserts can read the same `prevHash` and fork the chain, and PostgreSQL `jsonb` reorders object keys on readback—breaking naive `JSON.stringify()` SHA-256 verification.
- **Correction**:
  - Typed `writeAuditLog(tx, ...)` to accept only an active Drizzle transaction handle (`AuditLogTransaction`), ensuring every write (`UPLOAD`, `SHARE`, `REVOKE`, `DELETE`, `VIEW`, `DOWNLOAD`, `USER_REGISTERED`, `USER_LOGIN`) commits atomically with its audit entry.
  - Added a monotonic `seq` column on `audit_logs` plus a transaction-scoped PostgreSQL advisory lock (`pg_advisory_xact_lock`) inside `writeAuditLog()` to serialize chain appends.
  - Implemented recursive key-sorting `canonicalizeJson()` in `lib/audit.ts` before SHA-256 hashing so `jsonb` round-trips verify deterministically.
  - Added explicit `405 Method Not Allowed` guards on all non-`GET` `/api/audit*` routes plus `REVOKE UPDATE, DELETE, TRUNCATE` SQL commands in `src/db/sql/lock_audit_log_permissions.sql`.

### 4. Preventing Token Leakage & Inline Stored XSS
- **Initial Pitfall**: Storing Bearer JWTs in `localStorage` or appending auth tokens to `<iframe src="/api/documents/:id/content?token=...">` exposes credentials to XSS and server access logs, and serving uploaded `text/html` or `image/svg+xml` inline executes attacker scripts on the app origin.
- **Correction**: Kept credentials Bearer tokens strictly in React JS memory (`src/lib/api.ts`), fetched file bytes via authenticated `Authorization: Bearer` headers into ephemeral `Blob` URLs revoked on cleanup, downgraded script-capable MIME types to `text/plain; charset=utf-8`, and sent `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, and `Content-Security-Policy: default-src 'none'; sandbox` on every content response.

---

## Render PostgreSQL & Firebase Auth Integration Corrections

### 5. Render TLS Configuration & Missing `SQL_PORT` in Drizzle / Pool Config
- **Initial Pitfall**: `src/db/drizzle.config.ts` hardcoded `ssl: false` and omitted `SQL_PORT`, while `src/db/index.ts` hardcoded `port: 5432` instead of reading `SQL_PORT`. Render PostgreSQL external connections require TLS, and `.env` contained a UTF-8 BOM and lacked `AUTH_SESSION_SECRET` and `SQL_PORT`.
- **Correction**: Updated `src/db/index.ts` and `src/db/drizzle.config.ts` to read `SQL_PORT` and enforce strict certificate verification (`ssl: { rejectUnauthorized: true }`), configured `AUTH_SESSION_SECRET` and `SQL_PORT` cleanly in `.env`, pushed the schema to Render PostgreSQL, and applied the `trg_prevent_audit_log_mutation` append-only trigger on `public.audit_logs`.

### 6. Fail-Closed Firebase Admin Verification, ESM JSON Loading & Refresh Persistence
- **Initial Pitfall**:
  - `src/lib/firebase-admin.ts` initialized `firebase-admin/app` with only `projectId` (ignoring `FIREBASE_SERVICE_ACCOUNT_JSON`) and imported `firebase-applet-config.json` without an ESM import attribute, which threw `ERR_IMPORT_ATTRIBUTE_MISSING` under native `node --test`.
  - Email/password sessions existed only in JS memory (`memoryAuthToken`), causing page refreshes to lose login state, while `getOrCreateUser()` in `src/db/users.ts` only conflicted on `users.uid` and would throw an unhandled unique-email error if a password user later tried Google Sign-In.
- **Correction**:
  - Updated `src/lib/firebase-admin.ts` to parse `FIREBASE_SERVICE_ACCOUNT_JSON` (unescaping `\\n` in `private_key`), initialize Admin SDK once with `cert(...)`, verify tokens with `verifyIdToken(token, true)`, and fail closed with a clear `FirebaseAdminConfigError` (`503`) if credentials are missing rather than silently bypassing authentication.
  - Updated `src/db/users.ts` to detect email/provider conflicts cleanly (`EmailAccountConflictError` → `409`) without overwriting password accounts, and to log `USER_REGISTERED` transactionally for newly provisioned Firebase users.
  - Added `HttpOnly`, `SameSite=Lax`, `Secure`-in-production `tv_session` cookies on `/api/auth/register` and `/api/auth/login` plus `/api/auth/logout`, enforced CSRF validation (`X-TrustVault-Client: 1` + `Origin`/`Referer` host match) on cookie-authenticated mutations in `src/middleware/auth.ts`, and updated `src/lib/api.ts` + `src/App.tsx` so refreshing the page preserves authentication for both Firebase and credential users.

### 7. Removing Over-Broad Admin Read/Download Bypass (`VIEW`-Only Enforcement)
- **Initial Pitfall**: Earlier AI-generated code inside `lib/authz.ts` (`getDocumentAccess`), `src/routes/documents.ts` (`canDownload`), and `src/components/DocumentDetailView.tsx` (`showDownloadButton`) granted `ADMIN` users blanket `DOWNLOAD` access to every document in the database. When another user shared a document with an `ADMIN` account as **View only**, `Shared with Me` displayed `View only` while `Document Details` upgraded the user to `View & Download`—violating the private-by-default and least-privilege `VIEW`-only guarantees.
- **Correction**:
  - Removed the `isAdmin` bypass from `getDocumentAccess()` (`lib/authz.ts`), `canDownload` (`src/routes/documents.ts`), and `showDownloadButton` (`src/components/DocumentDetailView.tsx`) so documents are strictly reachable only by their owner or active share recipients at their exact granted permission (`VIEW` or `DOWNLOAD`), even when the recipient has role `ADMIN`.
  - Blocked non-owner Admins from self-granting or upgrading shares to themselves in `POST /api/documents/:id/shares` (`403`), while keeping `ADMIN` scoped to audit-trail visibility (`GET /api/audit`) and G4 moderation (`revoke` / `delete`).
  - Updated `lib/authz.test.ts`, `tests/sharing.integration.test.ts`, and `THREATS.md` to verify and document this boundary.

---

## Hiring-Challenge Review Branch Audit & Corrections (`review/audit-login-events`)

All items below were executed and observed on the isolated review branch `review/audit-login-events` (leaving `main` at `d36a538` and production data untouched).

### 8. Review Prompt 1 — Baseline Checkout, Secret History & Rotation Inventory
- **Prompt / Request**: Audit checkout vs GitHub `main` and deployed Vercel/Render builds, run `tsc --noEmit`, `vite build`, and `npm test`, verify no secrets are in Git history without printing secret values, prepare a credential-rotation checklist, clean submission inventory, and requirements status table.
- **Findings Observed**:
  - Local `main`, GitHub `origin/main`, and Render (`https://trustvault-nhxh.onrender.com`) all matched `d36a538` (`GET /api/health` returned `{"ok":true,"db":"connected"}` on Render; first Vercel `/api/health` probe timed out at `25s` during Render cold start).
  - `.env` was never committed across `e718e93..d36a538`, while `.aistudio/` screenshots were tracked in `e718e93` and an earlier populated `.env` + service-account key shared in ZIP/chat require user-executed rotation.

### 9. Review Prompt 2 — Deduplicated Google `USER_LOGIN` & Metadata vs File Audit Separation
- **Prompt / Request**: Confirm whether Google/Firebase sign-in missed `USER_LOGIN`, record exactly one `USER_LOGIN` per new Google sign-in without duplicating on token/page refreshes, retries, or normal API calls, separate metadata `VIEW` from file preview `VIEW`, and add targeted tests.
- **AI Pitfalls Found**:
  1. Password login (`POST /api/auth/login`) recorded `USER_LOGIN`, whereas Google/Firebase sign-in only recorded `USER_REGISTERED` on first account creation (`src/db/users.ts`) and logged nothing for returning logins.
  2. `GET /api/documents/:id` (metadata) and `GET /api/documents/:id/content` (file preview) both logged `VIEW`, producing two `VIEW` rows for a single shared-document preview.
- **Changes Actually Made (`588ebf3`)**:
  - Updated `getOrCreateUser()` (`src/db/users.ts`) to serialize per-UID upserts with `pg_advisory_xact_lock`, return `{ user, isNewUser }`, and store `authTime` on `USER_REGISTERED`.
  - Added `recordFirebaseLoginIfNew()` (`src/db/users.ts`) using a per-user `pg_advisory_xact_lock` + `audit_logs` lookup on `(actorId, authProvider='firebase', authTime)` so concurrent/retried `GET /api/auth/session` calls record at most one `USER_LOGIN`.
  - Added `isFreshFirebaseSignIn()` (`src/middleware/auth.ts`) gating `recordFirebaseLogin()` strictly to `GET /api/auth/session` when `!isNewUser`, `auth_time` is within `300s`, and `iat - auth_time <= 300`.
  - Changed non-owner metadata auditing in `src/routes/documents.ts` (`GET /:id`) from `VIEW` to `VIEW_METADATA`, and added `credentialsAuthRepo` DI in `src/app.ts` for testing `POST /api/auth/login`.
  - Added targeted tests in `tests/auth.firebase.test.ts` and updated `tests/documents.integration.test.ts` and `tests/sharing.integration.test.ts`.
- **Verification Observed**: `npm.cmd run lint`, `npm.cmd run build`, and `npm.cmd test` (**40/40 passed**, using in-memory repositories and mocked verifiers).

### 10. Review Prompt 3 — Server-Generated `VIEW`-Only Previews (Withholding Original File Bytes)
- **Prompt / Request**: Confirm inline `VIEW` previously returned raw `doc.fileBytes`, replace it with a server-generated preview for `VIEW`-only recipients (with clear refusal on non-previewable files and no fallback to the original), preserve unchanged downloads for Owners/`DOWNLOAD` recipients, document preview formats and capture limits, and add fixture tests.
- **AI Pitfalls Found**:
  1. `GET /api/documents/:id/content` served unchanged `doc.fileBytes` to `VIEW`-only recipients on inline view.
  2. While appending the new test in `tests/auth.firebase.test.ts`, a non-unique edit target inserted 3 copies of the test; caught immediately from the edit count, spliced down to 1 copy, and later when a working-tree revert temporarily restored duplicates (test count jumped 41→44), restored cleanly via `git checkout -- tests/auth.firebase.test.ts`.
- **Changes Actually Made (`d2f1ee6`)**:
  - Added `generateViewOnlyPreview()` in `lib/documents.ts`: generates a BOM-stripped, newline-normalized, 32 KB-capped `text/plain; charset=utf-8` preview (`X-TrustVault-Preview: server-generated`) for UTF-8 text-based formats without NUL bytes, and refuses binary/PDF/image files (`supported: false`).
  - Updated `GET /api/documents/:id/content` (`src/routes/documents.ts`) to return `preview.previewBytes` for supported `VIEW`-only previews or HTTP `415` (`Cache-Control: no-store`, zero `VIEW` audit row) for unsupported formats, while `src/components/DocumentDetailView.tsx` displays the `415` message in the preview card.
  - Updated `README.md`, `THREATS.md`, `tests/documents.integration.test.ts`, and `tests/auth.firebase.test.ts`.
- **Verification Observed**: `npm.cmd run lint`, `npm.cmd run build`, and `npm.cmd test` (**41/41 passed**, in-memory repositories + synthetic fixtures).

### 11. Review Prompt 4 & 5 — Disposable PostgreSQL 19 Acceptance (1–8) & DB Immutability Audit
- **Prompt / Request**: Verify acceptance conditions 1–8 against a disposable PostgreSQL instance, analyze in-flight requests vs concurrent revocation, audit `lock_audit_log_permissions.sql` and clean DB setup, verify separate runtime role privileges, triggers, and failed-transaction rollbacks, and make setup explicit in `README.md`.
- **AI Pitfalls Found**:
  - `src/db/sql/lock_audit_log_permissions.sql` lacked a `BEFORE TRUNCATE` statement trigger (row-level `BEFORE UPDATE OR DELETE` does not fire on `TRUNCATE`) and lacked operational CRUD grants on `users`, `documents`, `shares` for a fresh non-owner `trustvault_app` role; `README.md` also omitted running that SQL file after `drizzle-kit push`.
- **Changes Actually Made (`6115e7a`)**:
  - Added `trg_prevent_audit_log_truncate` (`BEFORE TRUNCATE ... FOR EACH STATEMENT`) and `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.users, public.documents, public.shares TO trustvault_app` in `src/db/sql/lock_audit_log_permissions.sql`, and documented the separate SQL step in `README.md`.
- **Verification Observed**:
  - Disposable PostgreSQL 19.0 (`localhost:54339`, TLS): `acceptance.pg.test.ts` passed all 8 acceptance conditions over HTTP against real Drizzle/PostgreSQL (`19` audit entries, `verifyAuditChain` valid, `trg_prevent_audit_log_mutation` blocked `UPDATE`/`DELETE`; staging Admin token used mocked `verifyFirebaseToken`).
  - Disposable PostgreSQL 19.0 (`localhost:54340`, TLS) with separate non-owner `trustvault_app` vs owner `pgadmin`: verified `trustvault_app` holds only `SELECT, INSERT` on `audit_logs`, refused `UPDATE`/`DELETE`/`TRUNCATE`/`ALTER`, owner `pgadmin` refused `UPDATE`/`DELETE`/`TRUNCATE` by triggers, 2 failed transactions rolled back with 0 stray audit entries, and `verifyAuditLogFromDb()` returned `{ valid: true, totalEntries: 4 }`.
  - `npm.cmd run lint`, `npm.cmd run build`, and `npm.cmd test` (**41/41 passed**).

### 12. Items Pending User Confirmation / Execution (Prior Branch)
- *(Completed after `20893fe` merge)* `review/audit-login-events` was fast-forwarded onto `main` and deployed cleanly to Render and Vercel; user rotated cloud secrets separately.
- *(Still pending on production PostgreSQL)* Applying `trustvault_app` role separation + `trg_prevent_audit_log_truncate` on production SQL and verifying production DB catalog privileges.

---

## Advanced UI Integration & Final Security Verification (`review/advanced-ui`)

### 13. Comparing & Merging `TrustVault-Advanced.zip` + First-Time Google Login Fix
- **Prompt / Request**: Extract `TrustVault-Advanced.zip` beside `c:\trustvault` (`20893fe`), compare file-by-file, integrate the redesigned Auth screen, responsive workspace shell, Vault Overview, Document Library (`Ctrl+K` quick search), Access Center, and Audit Explorer (including CSV formula neutralization) on a separate review branch (`review/advanced-ui`), fix first-time Google sign-in to record both `USER_REGISTERED` and `USER_LOGIN`, verify `VIEW` vs `DOWNLOAD` and disposable PostgreSQL DB locks/E2E, run desktop/mobile browser checks, and update documentation.
- **Differences & Pitfalls Found**:
  1. Comparing `TrustVault-Advanced.zip` against `20893fe` confirmed all backend routes, authorization, DB schema/SQL, Firebase integration, and automated tests were identical, while the ZIP added `WorkspaceOverview.tsx`, `vaultArtwork.ts`, `public/images/vault-lock.webp`, redesigned `AuthScreen.tsx`, `App.tsx`, `DashboardView.tsx`, `AuditTrailView.tsx`, `DocumentDetailView.tsx` layout hooks, `src/index.css`, and README module docs.
  2. **First-time Google sign-in missing `USER_LOGIN`**: `src/middleware/auth.ts` gated `recordFirebaseLogin()` with `!isNewUser`, and `src/db/users.ts` (`recordFirebaseLoginIfNew`) treated an existing `USER_REGISTERED` row at the same `authTime` as already logged (`inArray(auditLogs.action, ['USER_LOGIN', 'USER_REGISTERED'])`), causing new Google users to get `USER_REGISTERED` without `USER_LOGIN`.
  3. **Focus reload & Audit CSV testability**: In `src/App.tsx`, `window` focus events triggered full `loading` spinner resets; in `src/components/AuditTrailView.tsx`, the CSV formula neutralizer lived inline inside the React component and text search excluded raw action enum names (`VIEW_METADATA`, `USER_LOGIN`, etc.).
- **Changes Made on `review/advanced-ui`**:
  - Added `public/images/vault-lock.webp`, `src/lib/vaultArtwork.ts`, `src/components/WorkspaceOverview.tsx`, `src/lib/csv.ts`, `tests/csv.test.ts`, and updated `src/index.css`, `src/App.tsx`, `src/components/AuthScreen.tsx`, `src/components/DashboardView.tsx`, `src/components/DocumentDetailView.tsx`, and `src/components/AuditTrailView.tsx`.
  - Switched `App.tsx` focus refreshes to `{ background: true }` and expanded `AuditTrailView.tsx` search across `entry.action`, `actorId`, `documentId`, and `prevHash`.
  - Removed `!isNewUser` in `src/middleware/auth.ts` and restricted `recordFirebaseLoginIfNew()` (`src/db/users.ts`) to check `eq(auditLogs.action, 'USER_LOGIN')`, so first-time Google sign-in emits one `USER_REGISTERED` and one `USER_LOGIN` without duplicating under concurrent calls, retries, refreshes, or token refreshes.
  - Updated `tests/auth.firebase.test.ts` with a concurrent async first-time Google sign-in regression test and added `tests/csv.test.ts`.
- **Verification Actually Observed (`review/advanced-ui`)**:
  - `npm.cmd run lint` (`tsc --noEmit`): passed (`0` errors).
  - `npm.cmd run build` (`vite build`): passed (`dist/assets/index-Do9gIUik.css`, `dist/assets/index-BKJDQNka.js`).
  - `npm.cmd test`: **44/44 passed** (in-memory repositories + mocked Firebase ID tokens + unit tests).
  - **Disposable PostgreSQL 19.0 E2E & DB Role Immutability**: Initialized ephemeral TLS-enabled PostgreSQL 19 cluster, pushed Drizzle schema as `pgadmin`, applied `src/db/sql/lock_audit_log_permissions.sql` for separate non-owner role `trustvault_app`, verified `SELECT`/`INSERT` work while `UPDATE`/`DELETE`/`TRUNCATE` raise PostgreSQL errors and rolled-back transactions leave `0` stray rows, and ran full private upload, `VIEW` preview (`200` text / `415` PDF), `DOWNLOAD` original bytes, immediate post-revocation `404` on exact previously working URLs, owner-only controls, admin audit scope (`ALL` without file read access), and `verifyAuditChain` (`15` entries, `valid: true`).
  - **Headless Chrome Desktop (`1440×900`) & Mobile (`390×844`) Checks**: Served real `dist/` + Express API backed by disposable PostgreSQL 19 (`http://127.0.0.1:3101`), tested `AuthScreen`, file upload, `Overview`, `Documents`, `Ctrl+K` quick search, `Access Center`, `DocumentDetailView` share & `VIEW`-only preview (`Download` hidden), `Audit Trail` action filter, CSV export, `Verify chain`, event detail modal, mobile navigation drawer, and zero horizontal overflow (`scrollWidth <= innerWidth`).
- **Outstanding / Requires User Approval**:
  - Live interactive Google Sign-In UI flow on `review/advanced-ui` was not exercised against Google OAuth popups (covered in backend integration tests with mocked decoded Firebase tokens).
  - Production database role separation (`trustvault_app` / `lock_audit_log_permissions.sql`) remains unverified on production SQL.
  - Merging `review/advanced-ui` into `main` (`b56c347`) and deploying to Render/Vercel completed separately; next work moved onto `review/governance-landing`.

---

## Governance UI, Access Review, Document Evidence & Public Homepage (`review/governance-landing`)

### 14. Public Homepage, SPA Routing, Access Review & Document Evidence Integration
- **Prompt / Request**: Compare `TrustVault-Governance.zip` against `main` (`b56c347`), preserve backend auth/DB/deployment and newer checkout fixes, build a distinct public homepage `/` (interactive synthetic Access Review & Evidence preview, "How it works", `Create account` / `Sign in` / `Open workspace`), integrate distinct `/signin`, `/signup`, and protected `/workspace/*` routes with Vercel refresh support, integrate `AccessReview` (`GET /api/access/review`, download/30-day filters, confirmed revoke) and `Document evidence` (`GET /api/audit?documentId=...`, 7-day UTC bar chart), verify desktop/mobile flows and permissions on disposable PostgreSQL, and update `README.md`.
- **Comparison & Reconciliation Found**:
  1. `TrustVault-Governance.zip` added `lib/access-review.ts`, `src/components/AccessReview.tsx`, `tests/access-review.integration.test.ts`, `GET /api/access/review`, `GET /api/audit?documentId=...`, 7-day UTC activity filtering in `AuditTrailView.tsx`, `Review access` shortcut on `WorkspaceOverview.tsx`, and `Audit history` in `DocumentDetailView.tsx`.
  2. The ZIP snapshot predated our checkout (`b56c347`) fixes for first-time Google `USER_LOGIN` (`src/db/users.ts`, `src/middleware/auth.ts`, `tests/auth.firebase.test.ts`), CSV formula testing (`src/lib/csv.ts`, `tests/csv.test.ts`), and silent focus refresh (`src/App.tsx`). Those checkout fixes were preserved while merging Governance features selectively.
  3. **Browser reload on Document Evidence `Back` target**: During the Chrome E2E run on disposable PostgreSQL, reloading `/workspace/audit/<docId>` cleared React in-memory state (`evidenceContext`), causing the **Back** button to fall back to `/workspace/audit` instead of returning to `/workspace/access`. Reconciled by persisting `{ fromPath }` in `window.history.state` (validated via `isWorkspacePathname`) in `src/App.tsx` so **Back** survives browser refreshes.
- **Verification Observed on `review/governance-landing`**:
  - `npm.cmd run lint` (`tsc --noEmit`), `npm.cmd run build` (`vite build`), and `npm.cmd test`: **50/50 passed** (including `tests/access-review.integration.test.ts`, `tests/routes.test.ts`, `tests/csv.test.ts`, `tests/auth.firebase.test.ts`).
  - **Headless Chrome Desktop (`1440×900`) & Mobile (`390×844`) + Disposable PostgreSQL 19.0 (`http://127.0.0.1:3102`)**: Verified `/` public homepage loads with zero `/api/documents` or `/api/access/review` requests, synthetic Access Review preview (inspect / revoke / evidence toggle / reset), unauthenticated `/workspace/access` redirect to `/signin`, `/signup` → `/workspace` Vault Overview, `/workspace/access` refresh persistence + `Unchanged 30+ days` (backdated SQL share) + `Can download` + confirmed revoke, `/workspace/audit/<docId>` Document Evidence refresh + 7-day UTC chart + Back navigation + CSV export, and verified Recipient sees `No active grants` and `0` events for Owner's document.
- **Items Leaving Production Untouched / Pending User Approval**:
  - Live Google OAuth popup sign-in UI was not run in the sandboxed headless browser check; production DB privileges remain untouched/unverified, and GitHub visibility/form submission wait on explicit approval.

---

## Pine & Bronze Design, Typography & Cursor-Responsive Motion (`review/motion-design`)

### 15. Integrating `TrustVault-Motion.zip` & Adding Accessible Cursor-Responsive Motion
- **Prompt / Request**: Compare `TrustVault-Motion.zip` against `main` (`02e253e`), preserve checkout auth/backend/DB/lockfile/deploy configuration and newer fixes (`USER_LOGIN` on first-time Google sign-in, CSV formula testing, route unit tests), adopt the deep pine, warm ivory, brushed bronze, and `Instrument Serif` aesthetic across `/`, `/login`, `/register`, and `/workspace`, add cursor-responsive hero parallax (`<= 10–12 px`), faster light-halo depth + pointer-controlled bronze spotlight (never intercepting clicks or hurting contrast), interactive feature card corner glow, `Pause` control stopping both autoplay and pointer tracking, and `prefers-reduced-motion` / fine-pointer gating using `requestAnimationFrame` + CSS variables without React re-renders.
- **Comparison & Engineering Fixes Found**:
  1. Comparing `TrustVault-Motion.zip` against `02e253e` showed backend routes/DB/Firebase/deploy files matched (modulo whitespace in `lib/audit.ts`), while our checkout (`02e253e`) already contained the newer first-time Google `USER_LOGIN` fix (`src/db/users.ts`, `src/middleware/auth.ts`), `src/lib/csv.ts`, and `src/lib/routes.ts` (reconciled to canonical `/login`, `/register`, and `/workspace` plus `/signin` & `/signup` redirects).
  2. **CSS `@keyframes` vs Parallax Transform Conflict**: `.motion-halo` originally animated `transform: translate(-50%, -50%) scale(...)` in `@keyframes vault-pulse`, which would override CSS-variable parallax offsets (`--hero-lx`, `--hero-ly`). Composed `calc(-50% + var(--hero-lx, 0px))` directly inside `@keyframes vault-pulse` so ambient pulsing and cursor parallax compose cleanly.
  3. **Synchronous `matchMedia` Initialization**: `LandingPage.tsx` initially defaulted `fineHover` and `reducedMotion` to `false` until `useEffect` ran; initialized both synchronously via `readMedia(...)` alongside `matchMedia` change subscriptions so Frame 1 reflects true device motion capabilities.
  4. **Signed-In Homepage Privacy Guard**: Gated `loadDocuments()`, focus refresh, and `Ctrl+K` listeners in `src/App.tsx` with `inWorkspace`, ensuring signed-in visitors landing on `/` still see the **Open workspace** CTA without triggering any `/api/documents` request.
- **Verification Actually Observed on `review/motion-design`**:
  - `npm.cmd run lint` (`tsc --noEmit`), `npm.cmd run build` (`vite build`), and `npm.cmd test`: **50/50 passed** (in-memory repositories + mocked Firebase ID tokens).
  - **Headless Chrome Desktop (`1440×900`) & Mobile (`390×844`) + Disposable PostgreSQL 19.0 (`verify-motion-e2e.ts`)**: Verified `/` loads with zero private API calls even when signed in, verified bounding-box stability of `#landing-heading` during hero pointer movement, bounded hero parallax (`0 < px <= 10px`), faster light layer (`|lx| > |px|`), soft bronze spotlight (`opacity > 0`), easing back to `0` on `pointerleave`, feature card corner glow (`--card-glow = 1`), `Pause motion` button stopping both autoplay and pointer tracking, `prefers-reduced-motion: reduce` disabling interactive motion, `/workspace` guest redirect → `/login`, `/register` → `/workspace`, Access Review refresh + `Unchanged 30+ days` + confirmed revoke, Document Evidence + Back, and mobile `390×844` zero horizontal overflow.
- **Items Leaving Production Untouched / Pending Review**:
  - `main` (`02e253e`), Vercel, Render, production database, `.env` credentials, GitHub repo visibility, and the challenge form remain untouched until explicitly approved. Live interactive Google OAuth popups were not driven against Google in headless sandbox checks.

---

## Continuous Landing Animation & Uiverse UI Components (`review/uiverse-motion`)

### 16. Integrating Four Scoped Uiverse Components & Extending Landing Ambient Motion
- **Prompt / Request**: Integrate four adapted Uiverse components (`CornerButton` from `dexter-st`, `CircuitLoader` from `Vosoone`, `GlassFeatureCard` from `SteveBloX`, and Glitch Auth Form from `pharmacist-sabot`) into TrustVault on an isolated review branch using one consistent palette (`#142A21`, `#F8F6ED`, `#275847`, `#ADC590`, `#A05428`, `#EBD1A1`), scoped `.tv-*` CSS classes and `@keyframes`, preserved creator credits and MIT notices in each component and companion stylesheet, unique `useId()` SVG IDs across multiple loaders, accessible single button/card labels, extended subtle circuit traces + sage/brass lighting flowing continuously below the hero through feature cards, workflow demo, and footer (stopped by **Pause motion**, reduced motion, and touch layouts), full desktop/mobile verification, and subsequent user confirmation to push and deploy.
- **Implementation Issues Caught & Corrected**:
  1. **Node ESM CSS Import in Tests**: Running `node --import tsx --test` directly against React TSX components that import companion `.css` files raised `ERR_UNKNOWN_FILE_EXTENSION: ".css"`. Added a synchronous `registerHooks` CSS loader stub in `tests/uiverse.test.ts` so component markup, unique `useId()` SVG gradient IDs, `aria-hidden` staggered letters, and creator credits run deterministically in the test suite without weakening Vite bundling.
  2. **Tab Selector Specificity Conflict**: Legacy `.vault-auth [role="tab"][aria-selected="true"]` rules in `src/index.css` matched the dark pine Glitch Auth Card tabs with light ivory background (`#fffdf6`). Added higher-specificity `.tv-glitch-wrapper .tv-glitch-tabs .tv-glitch-tab[aria-selected="true"]` styling in `src/components/uiverse/GlitchAuthForm.css`.
  3. **Mobile Workspace Stack Grid Width**: Without explicit `width: 100%; min-width: 0;` on `.vault-content` and `grid-template-columns: minmax(0, 1fr);` on `.vault-section-stack` in `src/index.css`, wide tables inside `AuditTrailView` could widen mobile layout containers. Fixed grid track constraints and waited for floating label CSS transitions before E2E auth screenshot capture.
- **Verification Actually Observed (`review/uiverse-motion`)**:
  - `npm.cmd run lint` (`tsc --noEmit`) and `npm.cmd run build` (`vite build`): passed (`0` errors; `dist/assets/index-CQ5bTmPF.css`, `dist/assets/index-ByKkrnvF.js`).
  - `node --import tsx --test lib/*.test.ts tests/*.test.ts`: **55/55 passed** (in-memory repositories, mocked Firebase ID tokens, routing/CSV/auth/authz/audit suites, and 5 new Uiverse tests in `tests/uiverse.test.ts`).
  - **Headless Chrome Desktop (`1440×900`) & Mobile (`390×844`) + Disposable PostgreSQL 19.0 (`verify-motion-e2e.ts`)**: Verified Hero pointer parallax + bronze spotlight + continuous below-hero circuit traces and footer sheen, **Pause motion** setting `animationPlayState: 'paused'` on `.motion-ambient-pulse` and `.motion-footer-trace` while zeroing pointer variables, `prefers-reduced-motion` hiding pulses, `GlassFeatureCard` hover glow and step click jumping directly to `'Know who still has access'`, `CornerButton` single `aria-label` + 4 corner SVGs without clipping on `390×844` mobile, `GlitchAuthForm` validation `.tv-glitch-error` + Google button outside `<form>` + registration flow, live `CircuitLoader` unique SVG DOM IDs + simulated `503` error recovery via `Fetch.enable` interception, Access Review filters/revoke, Audit Trail `Verify chain`, and zero horizontal overflow (`scrollWidth <= innerWidth`).
