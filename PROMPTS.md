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
