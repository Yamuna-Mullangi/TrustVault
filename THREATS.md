# Threat Model (`THREATS.md`)

This document walks through the ways someone could try to break **TrustVault** — from guessing document IDs and replaying revoked links to tampering with audit rows or forging tokens — and shows the exact server code, database rules, and automated tests that block each one.

---

## 1. Accessing Someone Else's Private File (`G1`)

**How someone might try to get in**
- Sign in as User B, guess or copy a document UUID owned by User A, and request `GET /api/documents/<uuid>` or `GET /api/documents/<uuid>/content` directly in the browser, `curl`, or Postman.
- Open `/workspace` or `/workspace/audit/<uuid>` while logged out, or expect the public `/` landing page to leak private workspace state.
- Use an `ADMIN` account to read another user's private document without an explicit share.

**How TrustVault stops it**
- **Fail-closed authorization in [`lib/authz.ts`](lib/authz.ts)**: Every document read passes through `getDocumentAccess(userId, _isAdmin, docId)`. It rejects malformed UUIDs before touching PostgreSQL, verifies `deletedAt IS NULL`, grants access only if `doc.ownerId === userId` or there is an active share (`isNull(shares.revokedAt)`), and deliberately ignores `_isAdmin` for reading private files.
- **Anti-enumeration `404` responses in [`src/routes/documents.ts`](src/routes/documents.ts)**: Both `GET /api/documents/:id` and `GET /api/documents/:id/content` return **HTTP `404 Not Found`** whenever `ok: false`, so an attacker cannot tell whether a document ID doesn't exist or belongs to someone else.
- **Auth & route separation**: Every protected `/api/*` endpoint requires `requireAuth` (`401` if unauthenticated). On the frontend, [routes.ts](src/lib/routes.ts) and [App.tsx](src/App.tsx) keep `/` completely isolated from private `/api/documents` calls and redirect signed-out visitors away from `/workspace/*` to `/login`.
- **Non-guessable IDs**: Primary keys in [schema.ts](src/db/schema.ts) are random PostgreSQL UUIDs (`defaultRandom()`), not incrementing integers.

**Tests that prove it**
- [`tests/documents.integration.test.ts`](tests/documents.integration.test.ts): `G1: User B cannot fetch User A document metadata or content (expects 404, zero data leak)`
- [`lib/authz.test.ts`](lib/authz.test.ts): `getDocumentAccess` unit tests covering missing docs, soft-deleted docs, malformed UUIDs, and unshared `ADMIN` denial
- [`tests/auth.firebase.test.ts`](tests/auth.firebase.test.ts): `1 & 2: Unauthenticated requests and invalid/unconfigured Firebase tokens are rejected` and `3-7: Valid Firebase tokens enforce ownership, VIEW vs DOWNLOAD, immediate revocation, and share authorization`
- [`tests/security.e2e.test.ts`](tests/security.e2e.test.ts): `ATTACK 1` IDOR checks
- [`tests/routes.test.ts`](tests/routes.test.ts): unauthenticated `/workspace/*` redirect and public `/` separation

---

## 2. Reusing Access After It Was Revoked (`G2`)

**How someone might try to get in**
- Bookmark `GET /api/documents/<id>/content` while they have access, get revoked by the owner, and immediately replay that exact URL with their still-valid login session.
- Rely on a stale browser or CDN cache to re-open a previously loaded document preview or download.
- Exploit an old share row that wasn't cleanly cleaned up when re-sharing or revoking.

**How TrustVault stops it**
- **Live database check on every request**: `findActiveShare()` in [`lib/authz.ts`](lib/authz.ts) queries `WHERE document_id = $1 AND user_id = $2 AND revoked_at IS NULL LIMIT 1`, backed by the partial unique index `shares_active_doc_user_uidx` in [`src/db/schema.ts`](src/db/schema.ts). We do not rely on a separate long-lived share token that keeps working after revocation.
- **Atomic revoke + audit**: `revokeShareWithAudit()` in [`lib/documents.ts`](lib/documents.ts) sets `revokedAt = new Date()` and writes the `REVOKE` entry inside the same `db.transaction()`.
- **No-cache headers**: Content and scoped list responses set `Cache-Control: no-store` so browsers and proxies do not serve cached copies after a share is removed.

**Tests that prove it**
- [`tests/sharing.integration.test.ts`](tests/sharing.integration.test.ts): `G2: User B gets 404 immediately after revoke, and re-sharing clears revokedAt and restores access`
- [`lib/authz.test.ts`](lib/authz.test.ts): `getDocumentAccess: denies revoked shares (revokedAt IS NOT NULL)` and `getDocumentAccess: resolves active re-share when historical revoked shares exist`

---

## 3. Turning `VIEW`-Only Access Into a Download (`G3`)

**How someone might try to get in**
- Open DevTools, see that the UI hides the Download button for `VIEW`-only shares, and call `GET /api/documents/<id>/content?download=1` or `?mode=download` directly.
- Grab the inline preview payload from the network tab and save the original file (for example a PDF or original image).

**How TrustVault stops it**
- **Server-side `?download=1` gate**: In [`src/routes/documents.ts`](src/routes/documents.ts), `GET /api/documents/:id/content` checks `canDownload = isOwner || access.permission === 'DOWNLOAD'` on every request and returns **HTTP `403 Forbidden`** when a `VIEW`-only user (including an `ADMIN`) requests a download.
- **No original bytes sent on inline `VIEW`**: Even without `?download=1`, `generateViewOnlyPreview()` in [`lib/documents.ts`](lib/documents.ts) never sends the raw uploaded `fileBytes` to a `VIEW`-only recipient. UTF-8 text-based files are returned as a normalized, BOM-stripped, 32 KB-capped `text/plain; charset=utf-8` preview (`X-TrustVault-Preview: server-generated`), while binary files (`application/pdf`, images, executables, or NUL-byte content) return **HTTP `415 Unsupported Media Type`** with a clear message and zero fallback to the original bytes.

**Tests that prove it**
- [`tests/sharing.integration.test.ts`](tests/sharing.integration.test.ts): `G3: VIEW-only user and Admin cannot download unshared/VIEW docs, while Owner always bypasses`
- [`tests/auth.firebase.test.ts`](tests/auth.firebase.test.ts): `VIEW-only receives server-generated preview (no original), DOWNLOAD receives unchanged original, and unrelated/revoked/admin users are denied`
- [`tests/security.e2e.test.ts`](tests/security.e2e.test.ts): `ATTACK 2` (`VIEW` → `DOWNLOAD` bypass attempt)

---

## 4. Non-Owners Sharing, Revoking, Deleting, or Admin Self-Promotion (`G4`)

**How someone might try to get in**
- User B has an active `DOWNLOAD` share and calls `POST /api/documents/<id>/shares`, `DELETE /api/documents/<id>/shares/<userId>`, `GET /api/documents/<id>/shares`, or `DELETE /api/documents/<id>`.
- Someone signs up passing `{ "role": "ADMIN" }` in `POST /api/auth/register`.
- A non-owner `ADMIN` uses moderation rights to grant themselves `DOWNLOAD` access on a private file.

**How TrustVault stops it**
- **Owner/Admin mutation guard**: Every share, list-shares, revoke, and delete handler calls `requireOwnerOrAdmin(userId, isAdmin, docId)` in [`lib/authz.ts`](lib/authz.ts). Having a share (even `DOWNLOAD`) does **not** satisfy this check; recipients receive **HTTP `403 Forbidden`**.
- **Owner-scoped Access Review**: [`lib/access-review.ts`](lib/access-review.ts) (`listOwnedGrants(ownerId)`) filters exclusively on `documents.ownerId = ownerId`, `deletedAt IS NULL`, and `revokedAt IS NULL`, so recipients see zero outgoing grants.
- **No self-escalation**: `POST /api/auth/register` hardcodes `role: 'USER'` and ignores any submitted `role` field. In `POST /api/documents/:id/shares`, non-owner `ADMIN` users are explicitly blocked (`403`) from granting or upgrading a share to themselves.

**Tests that prove it**
- [`tests/sharing.integration.test.ts`](tests/sharing.integration.test.ts): `G4: User B (even with active DOWNLOAD share) cannot share, revoke, list shares, or delete User A document (403)`
- [`lib/authz.test.ts`](lib/authz.test.ts): `requireOwnerOrAdmin` tests
- [`tests/access-review.integration.test.ts`](tests/access-review.integration.test.ts): caller-scoped Access Review grants and audit filtering

---

## 5. Forging Identities, Stealing Tokens, XSS & Oversized Uploads

**How someone might try to get in**
- Put `userId` or `role: "ADMIN"` into a request body, tamper with an HS256 JWT payload, or replay an expired/revoked Firebase token.
- Upload an `.html` or `.svg` file with `<script>` tags to run JavaScript on TrustVault's origin, inject CRLF/path-traversal characters into filenames, or upload a massive file to crash the server.
- Inject spreadsheet formulas (`=cmd|...`, `+`, `-`, `@`) into usernames/filenames so opening an exported Audit Trail CSV triggers Excel formulas.

**How TrustVault stops it**
- **Server-verified identity**: [`src/middleware/auth.ts`](src/middleware/auth.ts) verifies Firebase tokens using `verifyIdToken(token, true)` (checking revocation) and validates HS256 session cookies/tokens with `crypto.timingSafeEqual`, then reloads the user's live `id` and `role` from PostgreSQL on every request. Client-supplied roles or UIDs are ignored.
- **Memory-only tokens + CSRF checks**: Credentials tokens stay in memory or `HttpOnly`, `SameSite=Lax`, `Secure`-in-production cookies protected on mutations by `X-TrustVault-Client: 1` and strict `Origin`/`Referer` host checks ([`src/middleware/auth.ts`](src/middleware/auth.ts)). Passwords use bcrypt (`bcryptjs`, cost `12`) with dummy timing defense in [`lib/auth.ts`](lib/auth.ts).
- **Hardened uploads & streaming**: `uploadMiddleware` caps files at `10 MB` (`413` over limit). [`lib/documents.ts`](lib/documents.ts) strips unsafe filename characters, downgrades script-capable MIME types (`text/html`, `image/svg+xml`, JavaScript) to `text/plain; charset=utf-8` on inline reads, and serves content with `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, and `Content-Security-Policy: default-src 'none'; sandbox`.
- **CSV formula neutralization**: `csvCell()` and `buildAuditCsv()` in [`src/lib/csv.ts`](src/lib/csv.ts) prefix dangerous leading characters (even after leading whitespace/BOM) with `'`.

**Tests that prove it**
- [`lib/auth.test.ts`](lib/auth.test.ts): bcrypt password verification and tampered/expired JWT rejection
- [`tests/security.e2e.test.ts`](tests/security.e2e.test.ts): `ATTACK 5` JWT role-tampering check
- [`tests/documents.integration.test.ts`](tests/documents.integration.test.ts): `Upload enforces 10MB limit, rejects unauthenticated requests, and neutralizes inline HTML XSS`
- [`tests/csv.test.ts`](tests/csv.test.ts): CSV formula neutralization across whitespace/BOM prefixes

---

## 6. Editing, Deleting, or Hiding Entries in the Audit Log (`G5`)

**How someone might try to get in**
- Call `DELETE /api/audit/<id>`, `PATCH /api/audit/<id>`, or `POST /api/audit` to erase or forge history.
- Alter a row or column (`action`, `metadata`, timestamp) directly in PostgreSQL, delete a row in the middle or beginning, or recompute a row's hash without fixing downstream links.
- Trigger two requests at the same millisecond to fork the `prevHash` chain, or spam session refreshes to bury real login events.
- Read another user's audit events by passing `?documentId=<userA-doc>` to `GET /api/audit`.

**How TrustVault stops it**
- **HTTP `405` mutation block**: `rejectAuditMutation` in [`src/app.ts`](src/app.ts) refuses `POST`, `PUT`, `PATCH`, and `DELETE` on `/api/audit*` with `405 Method Not Allowed`.
- **Transactional advisory locks + SHA-256 chain**: `writeAuditLog(tx, ...)` in [`lib/audit.ts`](lib/audit.ts) requires an active database transaction (rolling back automatically if an action fails), serializes writes with `pg_advisory_xact_lock`, canonicalizes JSON keys (`canonicalizeJson()`) so PostgreSQL `jsonb` key reordering doesn't break hashes, and chains each entry by `seq ASC` via `prevHash`. `verifyAuditChain()` walks every entry and reports exact `brokenAtIndex` / reason on tampering.
- **Database triggers & least-privilege role**: [`src/db/sql/lock_audit_log_permissions.sql`](src/db/sql/lock_audit_log_permissions.sql) revokes `UPDATE`, `DELETE`, and `TRUNCATE` from `PUBLIC` and `trustvault_app`, grants only `SELECT, INSERT`, and installs `trg_prevent_audit_log_mutation` (`BEFORE UPDATE OR DELETE`) and `trg_prevent_audit_log_truncate` (`BEFORE TRUNCATE`) triggers.
- **Deduplicated login & clean read/view separation**: `recordFirebaseLoginIfNew()` ([`src/db/users.ts`](src/db/users.ts)) and `isFreshFirebaseSignIn()` ([`src/middleware/auth.ts`](src/middleware/auth.ts)) emit one `USER_REGISTERED` and one `USER_LOGIN` per sign-in (ignoring token/page refreshes and retries). Metadata calls log `VIEW_METADATA`, previews log one `VIEW`, downloads log `DOWNLOAD`, and denied requests never write successful access entries. `GET /api/audit` scopes non-admin callers to their own documents and own user activity.

**Tests that prove it**
- [`lib/audit.test.ts`](lib/audit.test.ts): 8 unit tests covering canonical `jsonb` hashing, tampered `action`, tampered `metadata`, deleted middle entry, deleted genesis entry, and forged hash recomputation
- [`tests/auth.firebase.test.ts`](tests/auth.firebase.test.ts): Google first-time & returning login deduplication, password login, and 1-event-per-action checks (`VIEW_METADATA` / `VIEW` / `DOWNLOAD` / zero on denial)
- [`tests/access-review.integration.test.ts`](tests/access-review.integration.test.ts) & [`tests/security.e2e.test.ts`](tests/security.e2e.test.ts): `ATTACK 3` (API tampering) & `ATTACK 4` (cross-user audit snooping)

---

## 7. Quick Guarantee Summary (G1–G5) & Honest Boundaries

| Guarantee | What stops attackers | Automated tests (`55/55` passing) | Local E2E & PostgreSQL checks |
| --- | --- | --- | --- |
| **G1 — Private by default** | `getDocumentAccess()`, `requireAuth`, `404` anti-enumeration, UUID IDs, `/workspace` redirect | `lib/authz.test.ts`, `tests/documents.integration.test.ts`, `tests/auth.firebase.test.ts`, `tests/routes.test.ts`, `tests/security.e2e.test.ts` | Chrome + disposable TLS PostgreSQL 19 E2E (`verify-motion-e2e.ts`) |
| **G2 — Instant revocation** | `WHERE revoked_at IS NULL`, `revokeShareWithAudit()`, `Cache-Control: no-store` | `lib/authz.test.ts`, `tests/sharing.integration.test.ts`, `tests/auth.firebase.test.ts` | Verified immediate refusal & re-share restore |
| **G3 — `VIEW` vs `DOWNLOAD`** | Server `canDownload` `403`, `generateViewOnlyPreview()` (text preview / `415` binary) | `tests/sharing.integration.test.ts`, `tests/auth.firebase.test.ts`, `tests/security.e2e.test.ts` | Verified preview withholding original bytes |
| **G4 — Owners only** | `requireOwnerOrAdmin()` `403`, owner-scoped Access Review, Admin self-share block | `lib/authz.test.ts`, `tests/sharing.integration.test.ts`, `tests/access-review.integration.test.ts` | Verified recipient cannot manage shares or delete |
| **G5 — Complete tamper-evident audit** | `405` guard, `writeAuditLog(tx)` + `pg_advisory_xact_lock`, SHA-256 chain, DB triggers & DCL | `lib/audit.test.ts`, `tests/auth.firebase.test.ts`, `tests/csv.test.ts`, `tests/security.e2e.test.ts` | Verified DB triggers + `trustvault_app` permissions + `Verify chain` |

**Honest operational limits we explicitly account for:**
1. **Already in-flight HTTP responses during revocation**: Every request that starts after `DELETE /shares/:userId` commits is immediately refused (`404`). If a file response had already passed `getDocumentAccess()` and started writing its body to the socket when revocation committed concurrently, that single in-progress response completes and its `VIEW`/`DOWNLOAD` audit entry remains logged, while every subsequent request is blocked.
2. **Analog capture of displayed previews**: Once a user is authorized to view a `VIEW`-only preview on screen, server permissions stop them from fetching the original file bytes or format, not from photographing the monitor or copying visible text.
3. **Production vs local DB privileges**: All `55` unit/integration tests, headless Chrome checks, and clean PostgreSQL `trustvault_app` vs table-owner trigger/role tests ran locally against disposable TLS PostgreSQL 19 and in-memory test doubles; production Render PostgreSQL triggers should also be checked in read-only SQL catalogs directly against your Render database role configuration.
