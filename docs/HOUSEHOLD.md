# RESERVE household access · proposed v0.0.41

**Owner approval required before merge, deployment, connector installation or public routing.** No CORE laptop dependency. No schema change, new ledger, calculation changes or repeated transaction work. The shared ledger gives each approved member full edit, import and export capabilities. Browser storage, app installation and push subscriptions are separate per origin. Do not share a browser profile between people.

## Security review

- Tailscale Serve stays on the original tailnet URL and loopback TCP 8775. Only the existing owner login header is accepted there. The old local health probe is version-only. This HTTP listener depends on OS isolation because a local process can manufacture proxy headers. Install and verify the narrow output filter below before activation. Root and the database owner remain trusted. Never target this port from a tunnel.
- CORE connects outbound. The separate Unix socket is available to the service owner and connector group only. The connector cannot read the database or environment files. The handler checks the exact host, origin on mutations and any supplied Origin, JSON and X-Reserve on POST. Cross-site navigation after sign-in may only enter the static shell. The socket requires a signed Access application token on every request, including assets, APIs and exports. A conflicting email header, duplicate assertion or mixed Tailscale authentication fails closed.
- The server uses [Cloudflare signing keys](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) from a fixed HTTPS issuer, PyJWT RS256, required issuer, application audience, timestamps, user subject and exact approved email. Five-minute key-set cache with lookup on rotation. Keep the Pi clock synchronized. No header-based fallback. The two listeners share a process, SQLite path, revision guards and scheduler. The new listener is disabled by default.
- All origin replies remain private, no-store. Only versioned public shell assets enter the service worker cache. Access termination lets Cloudflare process financial traffic. Review that trust boundary before approval. Avoid body logging, analytics injection and third-party scripts. A session expiry blocks new requests but cannot retract data already visible on a device or an in-flight notification.
- Failed saves stay in memory with a warning. No automatic replay or redirect of a write. Keep the window open, preserve any open form, export the local JSON privately from Settings if necessary, authenticate separately and compare the latest server revision. Reapply deliberately. Mobile OS eviction can lose an in-memory draft. Never import an old export to resolve a conflict.

## Activation checklist, in order

1. Review the exact PR tip, latest main, open dependencies, recovery branches and deployment scripts. Obtain owner approval for the release, Pi administrator changes and live routing. Check the existing user service, UID 1000, root tailscaled, schema 1, working Serve URL, USB and free resources. Stop on drift. Use a separate trusted admin session. Do not paste secrets into commands, logs or Git.
2. Verify the all-path self-hosted app on reserve.bakerbuilt.dev. One Allow policy with only two exact email inclusions. No bypass, service auth, path exceptions, WARP, other providers or wildcard. Email PIN only, app-specific [independent MFA](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/independent-mfa/) using biometrics or authenticator app, 12 hours for app, policy and MFA. Confirm both users control their mailboxes and supervise first enrollment. Add a Cache Rule matching only `http.host eq "reserve.bakerbuilt.dev"` with cache eligibility Bypass. Check for conflicting Workers, overrides and overlapping apps. Verify edge TLS and HTTPS enforcement for this host.
3. Before merging, run `systemctl --user stop reserve-deploy.timer`, wait for reserve-deploy.service to finish, check no maintenance marker and no scheduled reboot. Pause edits. Record current symlink target and revision privately. Run `systemctl --user start reserve-backup.service`, verify a new verified timestamp and successfully restore the encrypted archive to isolated storage. Compare revision and integrity, then protect or securely dispose of the test copy. Do not proceed on any failure. The installed updater can copy previous.sqlite on failed startup. Avoid its switch path for this release.
4. Preserve original commits per AGENTS.md, use the approved PR merge, check the resulting main tree against the reviewed tree and VERSION. Pages publishes automatically. On the Pi, as the service owner, substitute the verified merge SHA below. Keep the same shell for rollback. No migration or data copy.

```sh
set -eu
umask 077
base="$HOME/.local/share/reserve"
cd "$base"
old=$(readlink -f current)
sha=REPLACE_WITH_VERIFIED_MAIN_SHA
git --git-dir=repository.git fetch origin refs/heads/main
test "$(git --git-dir=repository.git rev-parse FETCH_HEAD)" = "$sha"
git --git-dir=repository.git merge-base --is-ancestor "$(basename "$old")" "$sha"
candidate="$base/releases/$sha"
mkdir "$candidate"
git --git-dir=repository.git archive -o "$candidate/source.tar" "$sha"
tar xf "$candidate/source.tar" -C "$candidate"
rm "$candidate/source.tar"
test "$(cat "$candidate/VERSION")" = "0.0.41 1"
(
  cd "$candidate"
  export PYTHONPATH="$base/deps"
  python3 -B -m unittest
)
```

5. Verify PyJWT with cryptography, Python 3.13 and the existing app dependencies in the service runtime. Recheck distro security updates before installation. Use the official [cloudflared ARM build](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/) compatible with armhf, verify package provenance, executable location and token-file support. Do not select a package based on kernel architecture alone. Install without starting or registering a route. Create a dedicated locked system user and group reserve-tunnel with no home or login. Confirm no other members. As administrator install this line in /etc/tmpfiles.d/reserve-access.conf, substituting the existing service username for OWNER, then run `systemd-tmpfiles --create /etc/tmpfiles.d/reserve-access.conf`.

```
d /run/reserve-access 2710 OWNER reserve-tunnel -
```

6. Review ops/reserve-origin.nft with the host firewall. Validate with `nft -c -f ops/reserve-origin.nft` then load once with `nft -f ops/reserve-origin.nft` as administrator. Arrange additive boot persistence before service startup. Never flush the host ruleset. Verify unrelated users including reserve-tunnel cannot connect to 8775 and the health probe and Tailscale still work. Stop if isolation or persistence fails.
7. Create config/access.env under the private base, mode 0600. Set RESERVE_ACCESS_AUD to the app's 64-hex Application Audience tag and RESERVE_ACCESS_EMAILS to exactly the same two comma-separated emails. Keep the existing server.env unchanged. Install ops/reserve-access.conf as ~/.config/systemd/user/reserve.service.d/access.conf. Check for conflicting drop-ins first. As service owner run the following and verify the reported SHA, socket owner, group, permissions, current ledger revision and tailnet access before continuing.

```sh
systemctl --user daemon-reload
systemctl --user stop reserve.service
ln -s "$candidate" "$base/current.$sha"
mv -Tf "$base/current.$sha" "$base/current"
systemctl --user start reserve.service
curl --retry 5 --retry-connrefused -fsS http://127.0.0.1:8775/health
stat -c '%a %U %G' /run/reserve-access/reserve.sock
curl --unix-socket /run/reserve-access/reserve.sock -s -o /dev/null -w '%{http_code}' http://reserve.bakerbuilt.dev/api/state
```

8. Require 0660 and HTTP 403 without a token. Confirm another unprivileged user cannot open the socket. Privately provision the CORE token at /etc/cloudflared/core.token, root-only 0600 outside the app backup and Git. Review and install ops/reserve-cloudflared.service in /etc/systemd/system. Run `systemctl daemon-reload` and `systemctl enable --now reserve-cloudflared.service` as admin. Confirm healthy CORE with **no routes**. Check RAM, swap, CPU temperature, capping, existing services and backup timers under load. Stop on regression.
9. Only after the live-routing gate, publish exactly one [Unix socket route](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/protocols/) on CORE, hostname reserve.bakerbuilt.dev, no path restriction, service `unix:/run/reserve-access/reserve.sock`, original Host preserved, Access validation required for team bakerbuilt and this app AUD. Use the managed tunnel configuration API if necessary. Preserve any unrelated rules, end with http_status:404. Verify only a proxied CNAME to the CORE tunnel UUID under cfargotunnel.com, no direct IP record. If unsupported, stop. Never substitute the Serve listener, open inbound ports, enable Funnel or add a bypass. Each future app needs its own approval, Access app, audience and isolated origin. EXPO stays offline.
10. Complete the checks below. Recheck origin/main still equals the running SHA before restarting reserve-deploy.timer. Verify the next poll reports current. After approved release verification, create an annotated v0.0.41 tag at that exact main SHA, verify the remote peeled commit and publish the release with actual test evidence. Never move an existing tag.

## Acceptance and recovery

- Before real use, run an isolated synthetic rehearsal with the same controls. Use two separate profiles, one per member, and an unauthorized mailbox. Check PIN and independent MFA, rejection of the third identity, revocation and forced expiry. A fresh unauthenticated request must get a challenge or denial, never financial content. Verify all API paths, ledger and template CSV and calendar PDF, no cache hits, and no credentials in logs. Test two edits from one revision, expect one save and one visible conflict. Confirm history and totals, themes, import preview, JSON and PDF exports. No test writes to production.
- Repeat on iPhone Safari, newly installed Home Screen PWA and desktop. Test Wi-Fi, cellular with Tailscale off and NordVPN on separately. Check cold start, return from background, session expiry while editing and shell refresh. Enable generic push independently on both installations, send test notifications, close and tap through, disable one and verify the other still receives. Verify old Serve access and FORGE, Bambu monitoring, deployment and backup timers.
- For an incident disable the RESERVE route first, remove its proxied DNS record and verify no edge response delivers data. If needed stop reserve-cloudflared immediately while CORE is dedicated to RESERVE. Leave Access protection enabled. Revoke Access sessions, rotate a compromised token, and verify the tailnet URL, latest revision and backups. Do not touch other routes. For a lost device also disable its push registration. Access revocation alone cannot stop Web Push.
- For code failure keep the deploy timer paused. Verify old code compatibility and the latest revision, stop reserve.service, move only the access drop-in outside the unit directory, run `systemctl --user daemon-reload`, then `ln -s "$old" "$base/recovery-link" && mv -Tf "$base/recovery-link" "$base/current"` using the recorded old path. Start reserve.service and verify health, revision and Serve. Never restore previous.sqlite or overwrite new records. Resolve main with a separately approved forward fix before resuming polling.
