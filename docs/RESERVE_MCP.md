# RESERVE v0.0.46 — private, read-only MCP pilot

This is a separate, opt-in MCP server. It does not alter RESERVE Core, the ledger
schema, existing browser authentication, notification service, or
existing deployment units. The application version and static shell advance to 0.0.46. The origin uses a private Unix socket. No TCP listener, write tool, bank credentials, raw ledger
export, notes, or production records are included. The five tools are read-only:

- get_bills_due: inclusive date range, with overdue entries from the first day
  of the start month separately reported; choose an earlier start to include
  earlier months. Undated and invalid-for-month due days are flagged separately.
- get_monthly_summary: Core summary totals, known still-due amount, missing
  amounts/partial payments and forecasts.
- get_upcoming_income: scheduled income, including cleared and forecast status;
  not verified bank deposits.
- get_annual_ledger: monthly summaries and paginated included line rollups.
- get_bill_history: exact included bill name and up to ten years of recorded
  monthly amounts. Duplicate exact-name entries aggregate.

All money is integer USD cents. Unknown amounts are null, numeric zero is real,
and totals explicitly count unknowns. Pending and moved count as outstanding;
partial uses max(0, scheduled minus recorded payment); a missing partial payment
amount is conservatively counted in full and flagged. Cleared is zero
outstanding. Forecasts are marked and excluded from recorded history. Missing
years, missing dates and incomplete historical coverage are not zeros.
After Bill Pay is not a verified bank balance. Each call reads a single current
ledger revision; multiple paginated calls can observe a newer revision. If that
happens, repeat from the first page rather than combine mismatched revisions.
Dates are explicit YYYY-MM-DD in the household's local calendar; no automatic
weekend/holiday adjustment or inference of missing dates.

## 1. Local fixture only

Use an isolated Python 3.12+ venv, not the existing Core Python or system packages.
Install the pinned MCP SDK from its official PyPI package only after dependency
and host review. The SDK version was exercised in development (Python 3.12).
Pi/Python 3.13 architecture and tunnel-client compatibility remain unverified.

```sh
python3 -m venv .venv-mcp
.venv-mcp/bin/python -m pip install -r requirements-mcp.txt
.venv-mcp/bin/python -B -m unittest -v test_reserve_mcp
```

The actual stdio MCP protocol tests initialize the server, discover all five
read-only tools, call each with fixture data, exercise a malformed request and
verify that live mode fails closed. The fixture is fictional January 2030.
For Jan 1–15 the expected known outstanding total is $165.00 (electricity
$125 pending + internet $40 remaining; water cleared). No real ledger needed.

## 2. Private tunnel acceptance (operator-guided, separate from merge)

Follow current official instructions:
https://developers.openai.com/api/docs/guides/secure-mcp-tunnels
and https://developers.openai.com/plugins/deploy/connect-chatgpt.

Use the personal Platform organization, a restricted runtime API key, and the
matching personal ChatGPT workspace only. Verify tunnel availability, permissions
and any charges/Platform billing before setup. No key belongs in Git, chat,
command arguments, terminal history, screenshots or logs. Use the vendor's
secure local credential injection/configuration. Do not open inbound ports,
enable Funnel, or add a public HTTP endpoint. This service intentionally speaks
stdio only.

The operator must verify current tunnel-client release, architecture and CLI help.
Use a dedicated personal tunnel and a stdio profile whose command uses absolute
paths to the isolated venv/interpreter and reviewed checkout, for example:

```sh
tunnel-client init --sample sample_mcp_stdio_local --profile reserve-fixture \
  --tunnel-id <OWNER_PRIVATE_TUNNEL_ID> \
  --mcp-command "/absolute/venv/bin/python -B /absolute/reviewed/checkout/reserve_mcp.py --fixture"
tunnel-client doctor --profile reserve-fixture --explain
tunnel-client run --profile reserve-fixture
```

This is a runbook example, not an installed unit. Verify CLI arguments with the
installed release. Confirm active polling and fixture-only tool discovery.
Create a private custom plugin using Connection: Tunnel. Do not share/publish
the plugin or associate it with a shared workspace. The fixture can use no
additional MCP authentication because it contains no private information.
Ask ChatGPT to retrieve fictional Jan 1–15, 2030 due bills and verify $165.00,
all tool annotations, exact revision, unknown/forecast handling, and refusal
to perform writes. Ensure the tool call is actually reported, not guessed.
Keep the earlier public-docs connectivity test until the new plugin is proven.

## 3. Live data: STOP for separate owner/security approval

Stdio is permanently fictional. The protected deployment uses a separate
Cloudflare Access application with Managed OAuth, a private ChatGPT plugin,
and independent signature and owner checks at the origin. An authenticated
household web session alone cannot authorize the MCP application. Keep the
plugin private. Never publish a listener outside the authenticated route.

Verify the actual installed host, ledger path, and maintenance marker, permissions,
systemd isolation and SQLite WAL read-only compatibility without changing Core's
permissions. Use least privilege and OS-level read-only filesystem access where
possible. The SQLite connection uses URI mode=ro and PRAGMA query_only. The
server will not create a database, migrate or write it. It checks the configured
maintenance marker before and after each read, and validates the ledger schema.

### Protected integration

Use only fictional data while configuring the connection. The optional
runtime uses the MCP SDK, PyJWT, cryptography and Uvicorn. To test on an
isolated Pi checkout with the optional runtime:

```sh
python -B -m unittest test_reserve_edge test_reserve_owner test_reserve_mcp test_mcp_supervise
python3 -B ops/check_owner_wal.py
```

1. Give the separate hostname one exact owner email policy, email PIN,
   a 12-hour session, managed OAuth with S256 and only the redirect URI
   displayed by the private ChatGPT client. Disable local redirects, device
   grants and cache. Require the dedicated audience in the tunnel. Keep
   the household app and its route separate. Pin the owner email hash and
   audience outside Git in a root-only environment file. The hash is for
   identity matching, never a substitute for signature verification.
2. Use the static reserve-stray socket and service for supervised fictional
   testing only. Stop the socket with the service to prevent reactivation.
   The tunnel account alone can connect to the socket. The ASGI origin
   validates the Cloudflare application assertion against the fixed tenant's
   HTTPS keys and checks the signed owner email, time, audience and issuer
   before tool dispatch. The alternative direct bearer verifier in
   reserve_owner.py is not used by this route. Test unauthorized requests,
   owner login, plugin discovery and the fictional January 2030 bill query.
   Keep access logs, token logging and request/response capture disabled.
3. For a bounded trial, ops/reserve_wal.py holds a separate read-only
   connection as the database owner. SQLite may create normal WAL and SHM
   sidecars in that directory. The helper holds no open read transaction.
   Bind only the required directories read-only into the reader sandbox,
   hiding unrelated files and secrets. Verify that marker creation is
   visible. Bind a directory rather than an individual database file.
   Use guarded_reader with absolute verified paths and explicit live opt-in
   only after authorization. Stop the entire group when the helper exits,
   deployment starts or the supervisor disconnects. No unattended service
   without enforceable memory limits. No unit or profile is installed here.
4. Limit output to names, dates, amounts, status, forecasts, totals, history
   and revision metadata. Exclude notes, exports and write operations.
   Roll back by stopping the separate processes and revoking the integration.
   Never restore an older ledger for a code rollback.

Acceptance: compare responses to the live app for a date range, partial
payments, zero/unknown amounts and annual renewal; compare revision; verify
Ana's synced edit shows on the next tool call; verify no write tools or bank
balance claims; confirm rejected unauthorized access, handling during maintenance
and failure when the ledger cannot be read. Confirm all real-data returns are
intentionally authorized by the owner. Record results without exposing amounts.

Rollback: disable the private plugin, stop/revoke the separate tunnel/runtime key,
and remove its local profile/env. Do not modify the database, existing Core
service, Cloudflare or Tailscale. No schema rollback is necessary.


## 4. Raspberry Pi bridge while CORE is being prepared

The Pi 3B preflight reported a 64-bit kernel with ARMHF Python 3.13.5.
Official ARM64 tunnel-client v0.0.23 and its companion executed. The verified
combined candidate passed 9 MCP, 25 Core, 6 household and 10 JS suites.
This is evidence of functional compatibility, not a deployed tunnel.

The operator's isolated ARMHF installation used SDK 1.29.0 and PyPI wheels,
with verified distro copies of cryptography 43.0.0 and cffi backend 1.17.1.
The official PyPI-only CFFI wheel install failed. Do not assume those copies
or an arbitrary pip resolver result are a supported production lock.

Before creating the dedicated fixture environment, reproduce that isolated
build on the host with system site packages disabled. Record the complete
resolved package versions, exact ARMHF wheel filenames and SHA-256 digests,
distribution package versions (including revision and architecture), package
provenance and exact installed-file manifest for distribution-provided Python
modules. Verify the actual sources and extension ABI, run pip check and all
nine MCP tests. Retain a private build manifest with the runtime files.
Use official package sources only, prefer binary wheels; no native compilation
or changes to Core's Python. Rebuild from verified updated distro packages
and rerun tests after relevant security updates; do not leave stale copied
extensions indefinitely. If the environment cannot be recreated, stop.

The optional static unit ops/reserve-fixture-trial.service is a supervised,
30-minute, fictional-data-only template. It is not installed by ops/deploy.py.
Use a dedicated non-login account and root-owned code, venv, binary and profile
under the distinct fixture paths specified in the unit. Validate every path and
permission on the host. Fix the profile's stdio command to the isolated Python
and reserve_mcp.py --fixture only. Validate the installed tunnel CLI's profile
option and credential file-reference support first; the profile must reference
the systemd credential file, never contain a secret. No production data paths,
network listener, public ingress or live-enable environment variable.

The watchdog samples service-cgroup aggregate RSS and host MemAvailable once
per second. It ends the service on >=192 MiB aggregate RSS, <150 MiB available
host RAM, or monitoring failure. RSS may double-count shared pages; the guard
is conservative but cannot enforce instantaneous memory limits. The static
service uses no restart policy and expires after 30 minutes. A human must
actively supervise memory, service health, and real fixture connectivity,
and stop the trial immediately on any degradation. Confirm systemd kills the
entire cgroup on exit, including the companion process. Keep it disabled
between trials. Record peak RSS, minimum host available memory and service
health before/during/after; do not record credentials or actual financial data.

Persistent operation is prohibited until a hard memory controller is verified
on the host, resource limits have been measured under load, and the owner
approves the deployment. The current Pi did not expose an enforceable memory
controller. The watchdog supports --require-hard-limit for a future
persistent configuration; merely specifying MemoryMax in a unit is not proof
that it is enforced. Do not change kernel boot flags or reboot the shared Pi
without a separately reviewed plan and owner approval. If that gate cannot
be met, use the forthcoming Intel CORE for unattended operation.

The static fixture trial does not authorize live mode. The owner-only
authorization, restricted credentials, billing verification, negative access
tests and separate live-data approval in section 3 still apply. A supervised
trial is not a way to bypass the security boundary. Stop the separate unit
and revoke its dedicated runtime key for rollback; do not touch RESERVE Core.


## Moving to Intel CORE

Build a clean, architecture-specific environment from official dependencies.
Never copy ARM binaries. Confirm memory accounting and enforce the aggregate
limit, then repeat the fictional OAuth, authentication denial, WAL, backup and
watchdog checks. Stage the new origin without routing traffic. During an
approved maintenance window quiesce writes, verify a fresh encrypted backup
and restore to the new host, compare schema, revision and integrity privately,
and enable exactly one authoritative writer. Switch the protected route after
private health checks. Retain the Pi offline for rollback. If the new writer
accepted edits, reconcile a verified current snapshot before any cutback.
Recheck the owner identity, tools, household access and backups for 24 hours.
