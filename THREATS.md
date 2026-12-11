# TrustVault Threat Model (`THREATS.md`)

This document enumerates the primary OWASP Top 10 and vault-specific threats against TrustVault, maps each threat to the exact server-side code that mitigates it, and cites the automated test that verifies the defense.

---

## 1. Broken Object Level Authorization / IDOR (OWASP A01 — Gate G1)

- **Threat**: An authenticated attacker (`User B`) guesses or obtains the UUID of a private document owned by `User A` and calls `GET /api/documents/:id` or `GET /api/documents/:id/content` directly.
- **Mitigation**:
  - `lib/authz.ts` → `getDocumentAccess(userId, _isAdmin, docId)`: Central fail-closed server-side authorization function. Validates UUID format, verifies the document exists and is not soft-deleted (`deletedAt IS NULL`), checks ownership (`ownerId === userId`), and queries `shares` with `isNull(shares.revokedAt)`. Even `ADMIN` users cannot read unshared private documents.
  - `src/routes/documents.ts` → `GET /api/documents/:id` and `GET /api/documents/:id/content`: Both invoke `getDocumentAccess()` and return **HTTP `404 Not Found`** whenever `ok: false` so attackers cannot distinguish unauthorized document IDs from non-existent IDs (anti-enumeration).
  - `src/db/schema.ts` → UUID primary keys (`uuid('id').defaultRandom()`) eliminate sequential ID guessing.
- **Proof Tests**:
  - `tests/documents.integration.test.ts` → `G1: User B cannot fetch User A document metadata or content (expects 404, zero data leak)`
  - `tests/security.e2e.test.ts` → `ATTACK 1: IDOR`
  - `lib/authz.test.ts` → `getDocumentAccess` unit suite

---

## 2. Immediate Revocation Bypass (Gate G2)

- **Threat**: A recipient whose share was revoked attempts to reuse a bookmarked document URL, cached file response, or stale share record to read metadata or bytes after revocation.
- **Mitigation**:
  - `lib/authz.ts` → `drizzleAuthzRepository.findActiveShare()`: Enforces `isNull(shares.revokedAt)` directly in PostgreSQL (`WHERE document_id = $1 AND user_id = $2 AND revoked_at IS NULL LIMIT 1`), backed by the partial unique index `shares_active_doc_user_uidx` in `src/db/schema.ts`.
  - `lib/documents.ts` → `drizzleDocumentsRepository.revokeShareWithAudit()`: Sets `revokedAt = new Date()` and writes the `REVOKE` audit entry inside a single `db.transaction()`.
  - `src/routes/documents.ts` → `GET /api/documents/:id/content`: Sets `Cache-Control: no-store` so browsers and intermediate proxies never cache sensitive bytes after revocation.
- **Proof Tests**:
  - `tests/sharing.integration.test.ts` → `G2: User B gets 404 immediately after revoke, and re-sharing clears revokedAt and restores access`
  - `lib/authz.test.ts` → `getDocumentAccess: denies revoked shares (revokedAt IS NOT NULL)`

---

## 3. Privilege Escalation — Horizontal & Vertical (OWASP A01 — Gates G3 & G4)

- **Threat A (VIEW → DOWNLOAD Escalation, G3)**: A user with `VIEW`-only permission bypasses the hidden Download button in the UI and requests `GET /api/documents/:id/content?download=1` or `?mode=download`.
- **Threat B (Recipient Mutating Owner Document, G4)**: A shared recipient (even with `DOWNLOAD` permission) calls `POST /api/documents/:id/shares`, `DELETE /api/documents/:id/shares/:userId`, `GET /api/documents/:id/shares`, or `DELETE /api/documents/:id`.
- **Threat C (Self-Registration as Admin)**: An attacker passes `{ role: "ADMIN" }` during `POST /api/auth/register`.
- **Mitigation**:
  - `src/routes/documents.ts` → `GET /api/documents/:id/content`: Evaluates `canDownload = isOwner || access.permission === 'DOWNLOAD'` on the server and returns **HTTP `403 Forbidden`** when `?download=1` is requested by any `VIEW`-only recipient (including `ADMIN`). For inline `VIEW`-only requests (`!canDownload`), `lib/documents.ts` → `generateViewOnlyPreview()` generates a normalized, 32 KB-capped `text/plain` preview for text-based formats (`text/*`, `application/json`, `application/xml`, script types) and returns **HTTP `415`** for binary/PDF/image formats—never delivering the original `fileBytes` or a route to them. *(Note: users who can see a preview on screen can still copy visible text or capture a screenshot.)* (`src/components/DocumentDetailView.tsx` hides the Download button solely for UX.)
  - `lib/authz.ts` → `requireOwnerOrAdmin(userId, isAdmin, docId)`: Enforced on all mutation endpoints (`POST /:id/shares`, `DELETE /:id/shares/:userId`, `GET /:id/shares`, `DELETE /:id`); never queries `shares` and rejects any non-owner/non-admin with **HTTP `403 Forbidden`**. Additionally, `POST /:id/shares` blocks non-owner Admins from granting or upgrading shares to themselves (`403`).
  - `src/app.ts` → `POST /api/auth/register`: Hardcodes `role: 'USER'` and ignores any client-supplied `role` field.
- **Proof Tests**:
  - `tests/sharing.integration.test.ts` → `G3: VIEW-only user and Admin cannot download unshared/VIEW docs, while Owner always bypasses`
  - `tests/sharing.integration.test.ts` → `G4: User B (even with active DOWNLOAD share) cannot share, revoke, list shares, or delete User A document (403)`
  - `tests/security.e2e.test.ts` → `ATTACK 2: Privilege Escalation`

---

## 4. Audit Log Tampering & Repudiation (OWASP A09)

- **Threat**: An attacker or rogue insider attempts to alter, delete, or inject fake entries into `audit_logs` via direct API calls or direct database edits, or causes race-condition forks in the hash chain.
- **Mitigation**:
  - `lib/audit.ts` → `writeAuditLog(tx, actorId, action, documentId, metadata)`: Strictly typed to require an active Drizzle `db.transaction` client (`tx`), acquires a PostgreSQL transaction-scoped advisory lock (`pg_advisory_xact_lock`) to serialize concurrent appends, canonicalizes JSON metadata (recursively sorting keys so PostgreSQL `jsonb` key reordering never causes false positives), and computes a SHA-256 hash linking `prevHash` to the current entry's fields.
  - `lib/audit.ts` → `verifyAuditChain()` & `src/app.ts` → `GET /api/audit/verify`: Walks all rows ordered by monotonic `seq ASC`, verifying genesis `prevHash === null`, each `prevHash === previous.hash`, and recomputed SHA-256 hashes, returning `{ valid: false, brokenAtIndex }` on any modification or deletion.
  - `src/app.ts` → `rejectAuditMutation`: Explicitly rejects `POST`, `PUT`, `PATCH`, and `DELETE` on `/api/audit` and `/api/audit/:id` with **HTTP `405 Method Not Allowed`**.
  - `src/db/sql/lock_audit_log_permissions.sql`: Database-level DCL commands revoking `UPDATE`, `DELETE`, and `TRUNCATE` on `public.audit_logs` from `PUBLIC` and the non-owner runtime role (`trustvault_app`), granting only `SELECT, INSERT` on `audit_logs` (and `USAGE, SELECT` on `audit_logs_seq_seq`), plus PostgreSQL triggers (`trg_prevent_audit_log_mutation` `BEFORE UPDATE OR DELETE` and `trg_prevent_audit_log_truncate` `BEFORE TRUNCATE`) that block mutations even for table-owner roles.
  - `lib/audit.ts` → `listAuditLogsFromDb(userId, isAdmin, limit, documentId)` & `src/app.ts` → `GET /api/audit`: Scopes queries so non-admin owners only see events for documents they own (even when filtering by `?documentId=<uuid>`), validates `documentId` via `isValidUuid()`, and sets `Cache-Control: private, no-store`.
  - `lib/access-review.ts` → `listOwnedGrants(ownerId)` & `src/app.ts` → `GET /api/access/review`: Returns only active grants (`revokedAt IS NULL`, `deletedAt IS NULL`) on documents owned by the signed-in caller with `Cache-Control: private, no-store`.
- **Proof Tests**:
  - `lib/audit.test.ts` → 8 unit tests covering canonical `jsonb` hashing, tampered actions, tampered metadata, deleted middle/genesis entries, and forged hash recomputations
  - `tests/csv.test.ts` → validates spreadsheet formula neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`, `\n`, leading whitespace/BOM) in exported Audit Explorer CSV cells (`src/lib/csv.ts`)
  - `tests/access-review.integration.test.ts` → verifies caller-scoped `GET /api/access/review` grants, `GET /api/audit?documentId=` UUID validation & owner scoping, and `no-store` cache headers
  - `tests/routes.test.ts` → verifies unauthenticated `/workspace/*` route protection (`/signin` redirect) and distinct `/`, `/signin`, and `/signup` routing
  - `tests/security.e2e.test.ts` → `ATTACK 3: Direct Audit Log Tampering via API` and `ATTACK 4: Cross-user audit snooping`

---

## 5. Session Hijacking, Credential Stuffing & Token Forgery (OWASP A07)

- **Threat**: An attacker steals a token from browser storage (`localStorage`), forges a JWT with `role: "ADMIN"`, exploits timing differences to enumerate valid emails, or submits weak passwords.
- **Mitigation**:
  - `lib/auth.ts` → `hashPassword()` / `verifyPassword()` / `authenticateCredentials()`: Uses bcrypt (`bcryptjs`, cost factor 12) and performs a constant-work dummy bcrypt comparison when an account does not exist to prevent timing-based email enumeration.
  - `lib/auth.ts` → `signSessionToken()` / `verifySessionToken()`: Signs HS256 JWTs with a server-side secret (`process.env.AUTH_SESSION_SECRET` with a 256-bit `crypto.randomBytes(32)` in-memory fallback) and verifies signatures using `crypto.timingSafeEqual` plus strict expiration (`exp > now`) checks.
  - `src/middleware/auth.ts` → `createRequireAuth()`: Hydrates `req.session.user` (`id`, `role`) directly from PostgreSQL on every request (for both credentials JWTs and Firebase Admin `verifyIdToken()` tokens), ensuring revocations and role changes take effect immediately.
  - `src/lib/api.ts`: Keeps credentials Bearer tokens strictly in JS memory (`memoryAuthToken`) and fetches short-lived Firebase ID tokens on demand via `user.getIdToken()`, **never** storing tokens in `localStorage`, `sessionStorage`, or URL query parameters.
- **Proof Tests**:
  - `lib/auth.test.ts` → `verifySessionToken rejects tampered role payload and expired tokens`
  - `tests/security.e2e.test.ts` → `ATTACK 5: Session Hijacking / JWT Role Tampering`

---

## 6. Stored XSS, Path Traversal & Oversized File Uploads (OWASP A03 / A04)

- **Threat**: An attacker uploads a malicious HTML/SVG file to execute scripts when viewed inline, uploads a multi-gigabyte payload to exhaust server memory, or injects CRLF/path-traversal characters into the filename.
- **Mitigation**:
  - `src/routes/documents.ts` → `uploadMiddleware`: Uses `multer.memoryStorage()` with a hard `10 MB` cap (`MAX_DOCUMENT_BYTES`), returning `413 Payload Too Large` on oversized uploads without touching the filesystem.
  - `lib/documents.ts` → `sanitizeFilename()`, `resolveSafeInlineMimeType()`, `buildContentDisposition()`: Strips path separators and control/header characters from filenames, downgrades active script MIME types (`text/html`, `image/svg+xml`, `application/javascript`, etc.) to `text/plain; charset=utf-8`, and pairs every content response with `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, and `Content-Security-Policy: default-src 'none'; sandbox`.
- **Proof Tests**:
  - `tests/documents.integration.test.ts` → `Upload enforces 10MB limit, rejects unauthenticated requests, and neutralizes inline HTML XSS`

---

## 7. Hard-Gate Guarantee Matrix (G1–G5)

| Guarantee | Enforcing Code | Automated Test(s) | Expected Result | Where Verified |
| --- | --- | --- | --- | --- |
| **G1 — No unauthorized access** | `lib/authz.ts` (`getDocumentAccess`), `src/routes/documents.ts` (`GET /:id`, `GET /:id/content`), `src/middleware/auth.ts` (`requireAuth`), `src/lib/routes.ts` (`resolveAppRoute`) | `lib/authz.test.ts`; `tests/documents.integration.test.ts` (`G1`); `tests/auth.firebase.test.ts`; `tests/routes.test.ts`; `tests/security.e2e.test.ts` (`ATTACK 1`) | Unauthenticated requests return `401`; unrelated users and unshared `ADMIN` users receive `404` on metadata, preview, and download with zero leaked bytes or audit entries; public `/` never fetches private docs; guests on `/workspace/*` redirect to `/login` | In-memory suite (`50/50` passed); disposable PostgreSQL 19 E2E (`verify-motion-e2e.ts`, passed); local desktop/mobile Chrome E2E (passed) |
| **G2 — Immediate revocation** | `lib/authz.ts` (`findActiveShare` with `isNull(shares.revokedAt)`), `lib/documents.ts` (`revokeShareWithAudit`), `src/db/schema.ts` (`shares_active_doc_user_uidx`), `Cache-Control: no-store` | `lib/authz.test.ts` (`denies revoked shares`, `resolves active re-share`); `tests/sharing.integration.test.ts` (`G2`); `tests/auth.firebase.test.ts` | Immediately after `DELETE /shares/:userId`, reusing the recipient's session and exact metadata/preview/download URLs returns `404` and removes the item from `Shared with Me`; re-sharing restores only the new permission | In-memory suite (`50/50` passed); disposable PostgreSQL 19 E2E (passed) |
| **G3 — Permission levels (`VIEW` vs `DOWNLOAD`)** | `src/routes/documents.ts` (`GET /:id/content` `canDownload` gate), `lib/documents.ts` (`generateViewOnlyPreview`), `POST /:id/shares` self-upgrade guard (`403`) | `tests/sharing.integration.test.ts` (`G3`); `tests/auth.firebase.test.ts` (`VIEW-only receives server-generated preview...`); `tests/security.e2e.test.ts` (`ATTACK 2`) | `VIEW` recipients (including `ADMIN`) receive `403` on `?download=1`, receive a 32 KB `text/plain` server preview (`X-TrustVault-Preview: server-generated`) for text files or `415` for PDF/binary/images (never original `fileBytes`), while Owners and `DOWNLOAD` recipients receive the exact unchanged original | In-memory suite (`50/50` passed); local Chrome VIEW/DOWNLOAD E2E (passed) |
| **G4 — Owner-only / documented Admin moderation** | `lib/authz.ts` (`requireOwnerOrAdmin`), `lib/access-review.ts` (`listOwnedGrants`), `src/routes/documents.ts` (`GET/POST/DELETE /shares`, `DELETE /:id`) | `lib/authz.test.ts` (`requireOwnerOrAdmin`); `tests/access-review.integration.test.ts`; `tests/sharing.integration.test.ts` (`G4`); `tests/auth.firebase.test.ts` | `DOWNLOAD` recipients receive `403` on list-shares, share, revoke, and delete and `0` grants on `/api/access/review`; non-owner `ADMIN` cannot read unshared files (`404`) or self-grant `DOWNLOAD` (`403`), while retaining documented G4 moderation (`revoke` / `delete`) | In-memory suite (`50/50` passed); disposable PostgreSQL 19 E2E (`verify-motion-e2e.ts`, passed) |
| **G5 — Complete, tamper-evident, DB-enforced audit trail** | `lib/audit.ts` (`writeAuditLog(tx)`, `pg_advisory_xact_lock`, `canonicalizeJson`, `verifyAuditChain`, `listAuditLogsFromDb`), `src/middleware/auth.ts`, `src/db/users.ts` (`recordFirebaseLoginIfNew`), `src/app.ts` (`rejectAuditMutation` HTTP `405`), `src/db/sql/lock_audit_log_permissions.sql`, `src/lib/csv.ts` | `lib/audit.test.ts` (8 tests); `tests/access-review.integration.test.ts`; `tests/auth.firebase.test.ts` (Google first-time + returning `USER_LOGIN`, password login, 1-event-per-action); `tests/csv.test.ts`; `tests/security.e2e.test.ts` (`ATTACK 3`, `ATTACK 4`) | Every auth (`USER_REGISTERED`, `USER_LOGIN`, `USER_LOGIN_FAILED`) and document action (`UPLOAD`, `SHARE`, `VIEW_METADATA`, `VIEW`, `DOWNLOAD`, `REVOKE`, `DELETE`) logs transactionally; failed tx rolls back cleanly; HTTP `405` blocks API edits; PostgreSQL DCL + triggers block `UPDATE`, `DELETE`, `TRUNCATE`; CSV export neutralizes formulas | In-memory suite (`50/50` passed); disposable PostgreSQL 19 E2E + role/trigger/rollback verification (passed); local Chrome Document Evidence check (passed) |

---

## 8. Known Boundaries & Operational Limits

- **In-flight HTTP responses when revocation commits**: Every **new** request runs a fresh `getDocumentAccess()` query (`WHERE revoked_at IS NULL` under PostgreSQL `READ COMMITTED`), so all requests arriving after `DELETE /shares/:userId` commits are refused with `404`. If a file request had already passed `getDocumentAccess()` and started writing its buffered response (`res.send`) when a concurrent revocation committed, that single already-authorized HTTP response finishes transmitting (and its committed `VIEW`/`DOWNLOAD` audit entry records the disclosure), while every subsequent request fails with `404`.
- **Preview content capture & copying**: Any user authorized to view a `VIEW`-only text preview on screen can still copy visible text, take a screenshot, or photograph the display. Server-side `VIEW` enforcement prevents delivering the original `fileBytes` or downloadable source format (and withholds unsupported binary/PDF/image files with `415`), rather than preventing analog capture of displayed text.
- **Production verification boundary**: Automated unit/integration tests (`50/50`), disposable PostgreSQL 19 E2E acceptance + `trustvault_app` role/trigger/rollback checks, and desktop/mobile Chrome checks ran locally on `review/motion-design` using synthetic accounts and disposable data. Production PostgreSQL role separation (`trustvault_app` vs table owner), production `lock_audit_log_permissions.sql` trigger state, and live `review/motion-design` deployment on Render/Vercel remain unverified until approved and deployed.
