# RESERVE MCP v0.0.1 — private, read-only pilot

This is a separate, opt-in MCP server. It does not alter RESERVE Core, the ledger
schema, app version, existing browser authentication, notification service, or
deployment units. No network listener, write tool, bank credentials, raw ledger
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

The stdio process has no independent end-user identity or OAuth verifier.
Tunnel/workspace authorization is a transport and account-level trust boundary,
not a substitute for per-user authorization on a shared plugin. Do NOT enable
live mode until an operator has confirmed that only the intended authenticated
owner can discover/use the private tunnel and plugin (including negative access
tests), that no shared organization/workspace or public endpoint is associated,
and the risk of disclosing the selected ledger fields to ChatGPT is approved.
If this boundary cannot be established, design independent caller authentication
before live use; do not bypass the requirement.

Verify the actual installed host, ledger path, and maintenance marker, permissions,
systemd isolation and SQLite WAL read-only compatibility without changing Core's
permissions. Use least privilege and OS-level read-only filesystem access where
possible. The SQLite connection uses URI mode=ro and PRAGMA query_only. The
server will not create a database, migrate or write it. It checks the configured
maintenance marker before and after each read, and validates the ledger schema.

Only after the owner approves live access, configure the local runtime environment
RESERVE_MCP_ENABLE_LIVE=1 and the separate profile command with --live,
--database /verified/path/to/reserve.db and --maintenance-marker
/verified/path/to/maintenance. Live defaults to disabled; the argument paths must
be absolute. Do not use a shell environment variable visible to unauthorized
local processes or persist a key in the repository. Do not modify existing
RESERVE/Tailscale/Cloudflare authentication or main service.

Acceptance: compare responses to the live app for a date range, partial
payments, zero/unknown amounts and annual renewal; compare revision; verify
Ana's synced edit shows on the next tool call; verify no write tools or bank
balance claims; confirm rejected unauthorized access, handling during maintenance
and failure when the ledger cannot be read. Confirm all real-data returns are
intentionally authorized by the owner. Record results without exposing amounts.

Rollback: disable the private plugin, stop/revoke the separate tunnel/runtime key,
and remove its local profile/env. Do not modify the database, existing Core
service, Cloudflare or Tailscale. No schema rollback is necessary.
