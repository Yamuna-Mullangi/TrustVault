# TrustVault Threat Model (`THREATS.md`)

TrustVault is designed around a simple goal: if someone shouldn't see a file, no URL change, hidden button, stale link, or direct API request should let them reach it. Below are the ways an attacker could try to break in, how TrustVault stops each one on the server and in the database, and the tests that prove it works.

---

## 1. Opening Someone Else's Private File (G1)

**How an attacker tries to get in**
- Sign in as User B, guess or copy a document ID belonging to User A, and request its details or file contents directly through the API.
- Open protected workspace pages directly in the browser while logged out, or visit the public landing page expecting private data to appear.
- Log in as an admin and try to open a user's private document without permission.

**How TrustVault stops it**
- Every document is private by default. Every request checks the signed-in user directly on the server against PostgreSQL: you can only open a file if you uploaded it or if the owner gave you an active share.
- Document IDs are random UUIDs, not sequential numbers you can guess (`1, 2, 3`).
- If you do not have access—even if you are an admin—the server refuses the request with a generic "Not found" response (`404`) instead of admitting the file exists.
- Unauthenticated requests to private APIs are rejected with `401`, and signed-out visitors opening workspace URLs are sent straight to the sign-in screen. The public homepage never loads any user documents.

**How it is tested**
- `tests/documents.integration.test.ts` and `tests/security.e2e.test.ts` sign in as another user and try to read someone else's private document metadata and file bytes, confirming `404` and zero leaked data.
- `lib/authz.test.ts` verifies that missing, deleted, malformed, and unshared admin requests are all denied.
- `tests/auth.firebase.test.ts` verifies that unauthenticated and invalid-token requests are rejected.
- `tests/routes.test.ts` verifies guest redirects away from workspace pages and zero private calls on the public homepage.

---

## 2. Reusing Access After It Was Revoked (G2)

**How an attacker tries to get in**
- Copy or bookmark a working document or download link before access is removed, then keep calling that exact same URL after the owner clicks Revoke.
- Rely on browser or proxy caching to view the file one more time after revocation.

**How TrustVault stops it**
- TrustVault does not use long-lived standalone share tokens that stay valid in the background. Every single file and metadata request queries PostgreSQL for an active, unrevoked share right at that moment.
- The moment an owner revokes access, the database marks that share revoked inside the same transaction that writes the audit log. Every follow-up request from that user immediately fails with `404`, and the file disappears from their "Shared with me" list.
- File responses send strict no-cache headers (`no-store`) so browsers do not keep copies around for offline replay.

**How it is tested**
- `tests/sharing.integration.test.ts` and `tests/auth.firebase.test.ts` grant a user access, verify it works, revoke it, and immediately replay the exact same URLs with the same user session to confirm immediate refusal (`404`).
- `lib/authz.test.ts` checks that revoked shares are denied and that re-sharing cleanly restores only the newly chosen permission.

---

## 3. Bypassing "View Only" to Download the Original File (G3)

**How an attacker tries to get in**
- Notice that the Download button is hidden in the interface, open browser developer tools, and manually call the download URL (`?download=1`) directly.
- Capture the original PDF, image, or source file straight from the inline preview response.

**How TrustVault stops it**
- Hiding the Download button is only a convenience for the user interface. On every file request, the server checks whether the user is the owner or holds a Download share. Any View-only user asking to download gets `403 Forbidden`.
- Even for inline viewing, View-only users are never sent the raw uploaded file bytes. Text formats return a clean 32 KB plain-text preview; valid PDFs and raster images are rendered server-side into watermarked PNG preview images (stripping original metadata and never sending raw PDF or original image files); and unsupported or corrupt binaries return `415 Unsupported Media Type` with zero fallback to the original file.

**How it is tested**
- `tests/sharing.integration.test.ts` and `tests/security.e2e.test.ts` confirm that View-only users (and admins with View-only access) are blocked (`403`) when attempting to download.
- `tests/auth.firebase.test.ts` confirms that View-only recipients receive only a server-generated text preview, a watermarked server-rendered PNG preview (distinct from the original file bytes), or a `415` refusal on corrupt/unsupported files, while owners and Download recipients get the exact unchanged original file.

---

## 4. Non-Owners Sharing, Revoking, or Deleting Files (G4)

**How an attacker tries to get in**
- Log in as a colleague who was given Download permission on a file, and try to share that file with someone else, revoke another colleague's access, list all recipients, or delete the file.
- Register a new account while trying to sneak `"role": "ADMIN"` into the signup request.

**How TrustVault stops it**
- Sharing, listing recipients, revoking access, and deleting files check strict ownership (or documented admin moderation) independently on the server. Having a View or even Download share does not allow managing the document; those requests are refused with `403 Forbidden`.
- Admins cannot grant or upgrade shares to themselves on someone else's document, and public registration ignores any submitted role field and always creates standard user accounts.

**How it is tested**
- `tests/sharing.integration.test.ts` verifies that a user with an active Download share gets `403` when trying to share, revoke, list shares, or delete the owner's document.
- `tests/access-review.integration.test.ts` and `lib/authz.test.ts` confirm that Access Review lists only documents the signed-in caller owns.

---

## 5. Faking Logins, Stealing Sessions, Script Injection & CSV Attacks

**How an attacker tries to get in**
- Send a fake user ID or role from the browser, alter a session cookie, or send an expired Google/Firebase login token.
- Upload an HTML or SVG file containing hidden JavaScript hoping it executes when someone previews it in the browser, or upload a huge file to overwhelm the server.
- Put an Excel formula (like `=cmd|...`) into a filename or account name so an admin exporting the Audit Trail opens a dangerous spreadsheet.

**How TrustVault stops it**
- The server never trusts user IDs, emails, or roles sent by the frontend. Passwords are checked with bcrypt, Google logins are verified server-side with Firebase Admin, and live user roles are loaded fresh from PostgreSQL on every request.
- Session cookies use `HttpOnly` and `SameSite` flags (with `Secure` enabled in production) plus origin checks on state-changing requests.
- Uploads are capped at 10 MB in memory, unsafe filename characters are stripped, inline HTML/SVG previews are served strictly as plain text with strict sandboxing headers (`X-Content-Type-Options: nosniff` and a strict Content Security Policy), and exported CSV cells starting with spreadsheet formula symbols are automatically escaped.

**How it is tested**
- `lib/auth.test.ts` and `tests/security.e2e.test.ts` verify password hashing, expired/tampered JWT rejection, and protection against privilege escalation.
- `tests/documents.integration.test.ts` tests the 10 MB upload cap and verifies inline HTML XSS neutralization.
- `tests/csv.test.ts` verifies CSV formula escaping across leading symbols, spaces, and byte-order marks.

---

## 6. Editing, Deleting, or Hiding Audit Trail Events (G5)

**How an attacker tries to get in**
- Call `DELETE`, `PATCH`, or `POST` on the audit endpoints to erase or rewrite history.
- Alter a row directly in PostgreSQL, delete an older entry, or flood refreshes to hide real sign-in events.
- Try to read the audit history of another user's private document.

**How TrustVault stops it**
- Every upload, share, revocation, view, metadata lookup, download, deletion, registration, and login writes an entry inside the same database transaction as the action itself—so if an action fails, no fake success entry is left behind.
- Every audit entry is linked to the one before it using a SHA-256 cryptographic hash chain, serialized by database locks so simultaneous actions never fork the chain. Any change to an old record—or any deleted row—breaks verification immediately.
- All audit modification APIs return `405 Method Not Allowed`. At the database layer, triggers block `UPDATE`, `DELETE`, and `TRUNCATE` on the audit table, and the app database user is restricted to reading and inserting only.
- Google sign-ins record one login per real sign-in and ignore token refreshes or retries. Non-admins can only view audit history for their own files and account.

**How it is tested**
- `lib/audit.test.ts` verifies that altering an action, altering metadata, deleting a middle or first row, or recomputing a single hash is detected every time.
- `tests/auth.firebase.test.ts` verifies deduplicated login events and accurate one-event-per-action logging for previews and downloads.
- `tests/security.e2e.test.ts` and `tests/access-review.integration.test.ts` block audit API tampering and cross-user audit snooping.

---

## Known Limits & Verification Summary

All **55 automated tests** pass, alongside end-to-end tests in headless Chrome against a fresh TLS-enabled PostgreSQL database and live deployments on Vercel and Render. Two realistic operational limits remain:
1. **Concurrent requests already in progress**: Any new request arriving after revocation commits is immediately refused. If a file download had already passed permission checks and begun writing bytes right at the instant revocation committed, that single in-flight response finishes (and stays recorded in the audit log), while all future requests fail.
2. **Screen capture of allowed previews**: Server permissions prevent a View-only user from downloading the original file bytes, not from copying text or taking a photo of a preview they were legitimately allowed to see on screen.
