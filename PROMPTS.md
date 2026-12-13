# AI Prompts & Mistakes Log (`PROMPTS.md`)

I used AI coding tools as an assistant throughout building TrustVault, reviewing what it generated at each step and testing every assumption against real edge cases. Whenever the AI took a shortcut, left a security loophole, or missed something in testing, I caught it and fixed it properly. Here is the honest log of what went wrong and what I changed.

---

## 1. Admin Users Could Open Everyone's Shared-as-View Files
- **Where the AI was wrong**: Early versions of the permission checks had an admin shortcut that gave any `ADMIN` account full view and download access to every document in the database. When User A shared an image with an admin account as **View only**, the list showed "View only," but opening the details page unlocked **View & Download**.
- **What I did**: Removed the admin read/download bypass completely on both the backend and frontend. Now an admin—just like any other user—can only open documents they own or that were shared with them, and strictly at the granted permission level. I also blocked non-owner admins from granting themselves shares, and added tests to lock this down.

## 2. "View Only" Just Hid the PDF Toolbar Instead of Protecting the File on the Server
- **Where the AI was wrong**: When I first asked to stop View-only users from downloading shared PDFs and images, the AI simply hid the Download button and added `#toolbar=0` to the viewer URL—while the backend still sent the complete original file bytes over the network. When a later fix blocked PDFs altogether with `415`, shared PDFs became completely unviewable for legitimate View-only recipients.
- **What I did**: Replaced both extremes with real server-side preview generation. View-only requests never receive the original file: text formats return a safe 32 KB plain-text preview, valid PDFs (first 5 pages) and images are converted on the server into watermarked PNG preview images without exposing original PDF or camera bytes, and unsupported or corrupt binaries return `415`.

## 3. Keeping Tokens Out of Local Storage, Enforcing `revokedAt`, and Blocking Script Uploads
- **Where the AI was wrong**: Early AI suggestions followed common tutorial habits that weaken security—storing session tokens in browser storage (`localStorage`) or query strings, checking revocation lazily after loading rows in JavaScript, and serving uploaded HTML or SVG files inline where embedded scripts could execute.
- **What I did**:
  - Kept credential sessions in memory or secure `HttpOnly`, `SameSite` cookies with CSRF origin checks instead of `localStorage`.
  - Moved share revocation filtering straight into PostgreSQL (`revoked_at IS NULL`) backed by a unique partial index, and forced `Cache-Control: no-store` headers on file responses.
  - Added a 10 MB memory-buffered upload check (fixing mobile upload failures too) and forced script-capable file types to render harmlessly as sandboxed plain text.

## 4. Google Sign-In Audit Events Were Missing—Twice
- **Where the AI was wrong**:
  1. Email/password login wrote a login audit event, but Google Sign-In only logged new registrations—returning Google users had no login events at all. At the same time, opening a shared document's details page logged two "View" events (one for metadata and one for the preview).
  2. When fixing returning Google logins, the AI added a check assuming first-time Google signup didn't need a separate login event, leaving newly registered Google users without a login entry.
- **What I did**: Separated document metadata views from actual file previews so one preview writes one View event and denied requests write none. Fixed Google Sign-In to record both one registration event and one login event for new users, and one login event per real sign-in for returning users—using database locks and sign-in timestamps so page refreshes, token refreshes, and retries never create duplicates.

## 5. Database Audit Lock Missed `TRUNCATE` & Role Setup Was Undocumented
- **Where the AI was wrong**: The SQL script protecting the audit table used row-level `UPDATE` and `DELETE` triggers. In PostgreSQL, `TRUNCATE` is a table-level statement that bypasses row-level triggers and can wipe the entire audit log in one command. It also lacked clear permissions for a non-owner runtime database user, and the README never told anyone to run that SQL step after pushing the Drizzle schema.
- **What I did**: Added a dedicated `BEFORE TRUNCATE` statement trigger alongside the update/delete protections, split out least-privilege permissions for the runtime role (reading and appending audit logs only, never modifying or dropping), documented the exact setup step in the README, and tested it against a clean PostgreSQL database.

## 6. Broken Render TLS & Silent Firebase Fallback Risks
- **Where the AI was wrong**: The database config ignored custom ports and hardcoded TLS off, failing against Render's external PostgreSQL. The Firebase Admin setup ignored the service-account environment variable and loaded JSON files in a way that crashed Node's built-in test runner. Meanwhile, duplicate test blocks accidentally slipped in during edits.
- **What I did**: Fixed PostgreSQL TLS verification and port loading for Render, parsed `FIREBASE_SERVICE_ACCOUNT_JSON` safely (fixing escaped newlines in private keys and returning a clear `503` error if missing instead of bypassing auth), cleaned up duplicate test cases, and verified everything from scratch.

## 7. Preserving Security Fixes Through UI Upgrades & Catching Browser Bugs
- **Where the AI was wrong**: While upgrading the landing page and workspace UI with new layouts and animated Uiverse components, the AI introduced several subtle bugs:
  - Earlier ZIP snapshots did not include our latest Google login and route-protection fixes, and signed-in visits to `/` briefly triggered unnecessary background document requests.
  - Refreshing the browser on a document's audit evidence page forgot where the Back button should return.
  - Background animations broke cursor parallax transforms, legacy CSS rules overrode the dark sign-in form's active tab contrast, wide audit tables pushed mobile layouts out of alignment, and animated letter-by-letter buttons collapsed word spaces in rendered browser text (caught when our headless Chrome test failed to find `"Open workspace"`).
  - Test runs initially crashed when importing React components with `.css` stylesheets inside Node's test runner.
- **What I did**: Kept the security backend and route guards as the single source of truth, stored return routes safely in browser history state, stopped private API calls on `/`, composed parallax and CSS animations cleanly, scoped all Uiverse CSS classes and creator credits, fixed button word spacing and mobile grid tracks, added a clean CSS stub in `tests/uiverse.test.ts`, and verified all layouts and flows in headless Chrome at both desktop (`1440×900`) and mobile (`390×844`) sizes.

---

## Current Verification Snapshot
- **TypeScript & Production Build**: Passing with zero errors.
- **Automated Test Suite**: **55 / 55** tests passing across authentication, authorization, sharing, revocation, audit chain verification, CSV escaping, routing, and UI components.
- **End-to-End Browser & PostgreSQL Check**: Passed against a local TLS PostgreSQL 19 instance in headless Chrome across desktop and mobile viewports.
- **Deployment**: Pushed to GitHub (`main`), serving the frontend on Vercel and API + PostgreSQL backend on Render (`/api/health` returning healthy and connected).
