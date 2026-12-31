# RESERVE v0.0.43 startup and ledger period

Baseline v0.0.42 at `ff042f3`. Database version stays at 1. This release requires no changes to Cloudflare, DNS, the tunnel, Tailscale, backups or ledger records.

## Why the splash could stall

The v0.0.42 worker could serve a cached shell at `/` or `/index.html` while the application session had expired. The ledger still needed a network request. Signed-out GET checks on the live hostname returned HTTP 302 with private, no-store headers for both `/api/state` and `/api/version`, as well as `/` and `/?fresh=1`. The redirect led to the RESERVE Access email-code form. No login was submitted.

With [manual fetch redirects](https://developer.mozilla.org/en-US/docs/Web/API/Response/type), the browser exposes an opaque redirect. The old client grouped this with denials and unexpected content, displayed a generic error and repeated the same API read. Only the manual reload performed the top-level navigation needed for [Cloudflare session renewal](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/). This explains the reported sequence. The original iPhone network trace and cookie state were unavailable.

The previously verified configuration was all-path protection, two allowed identities, email PIN only, 12-hour access and cache bypass on the RESERVE host. The live checks confirmed the redirect and login form. They did not independently re-audit the dashboard policy.

## Recovery boundaries

- A manual-fetch redirect or 401 on startup or a clean foreground resume can replace the document with the fixed same-origin `/?fresh=1` address. The worker leaves it and the API alone. Access decides whether to renew silently or request a PIN. The returned page runs normal state initialization and removes the query after successful loading.
- A fresh launch cannot redirect itself again. A two-minute tab marker also handles a stripped query and clears on success. With storage disabled the fresh URL remains the guard. The app never follows a response-supplied URL or handles a PIN.
- Network failures, a ten-second timeout and service errors allow one automatic startup retry on the next sync tick while online. A connectivity event can restart a disconnected launch. Denials, unexpected content and application failures show fallback controls. Retry, reload and cache repair remain available.
- Ordinary background polling and writes never initiate navigation. Resume rechecks busy, dirty, failed, dialog and gesture state after the read. A failed save retains local changes and requires reconciliation. No write is automatically resubmitted. Force-quitting with unsaved in-memory edits can still lose them.

## Local navigation

Previously the date came from the device clock on every launch, with the latest ledger year substituted if necessary. Selecting a period now stores one YYYY-MM value immediately in local storage. Each authenticated browser origin uses a separate key per identity. Access supplies an opaque digest of the verified subject, and the single-owner Tailscale origin uses its own key. The server never receives a selected period for persistence. No ledger rows or export formats change.

State refreshes preserve the current view. If the identity changes, the client reloads that identity's preference even at the same ledger revision. Invalid, missing or inaccessible storage defaults to the calendar month and year. If that year is absent, RESERVE shows the current month in the latest available year without creating one. Clearing site data can erase the preference.

## Evidence and remaining checks

- All nine Node suites passed, including bounded recovery, draft protection, unavailable storage, independent identities, sync, reconciliation, history, navigation and startup. Run each `test*.js` with Node.
- Python unittest discovery on macOS passed 27 tests. One setgid directory permission test skipped on the local filesystem. Tests used synthetic data and ephemeral keys.
- An isolated desktop Chrome run used a loopback fixture with the host check adapted for localhost, the real worker and simulated provider redirects. It passed a cached v0.0.42 upgrade, December to February navigation across a year boundary, reopening after silent renewal and simulated PIN completion, separate profiles and identities, offline startup then reconnection, and retention through a simulated subsequent version change.
- Physical iPhone testing remains open. Verify a valid session, renewable session and expired session on the installed Home Screen app. Confirm only Access asks for a PIN, the app returns automatically, and repeated failures stop. Test foreground resume with a draft, airplane mode and reconnection. With saved edits only, force-close in February of the next available year, reopen after sign-in and after an update, and confirm a second phone keeps its own January view. Use synthetic data to check editing, cross-device sync and conflict handling.
- Before promotion, run the skipped Linux check and verify both Pi services, the authenticated version on both entry points, the backup and ledger integrity. The Mac Tailscale client was stopped during review. No Pi deployment or production write was performed.

## Rollback

Keep the reviewed v0.0.42 code available. After owner approval, revert the release changes through a reviewed PR and verify both the Access origin and Tailscale service serve the intended commit. Reopen with `/?fresh=1` if a worker still serves a different version. The older client ignores the local period key. Keep the current database and its newer edits intact. No database restoration or Access change is required.
