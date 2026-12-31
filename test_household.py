"""Ephemeral signing keys, local sockets and a synthetic ledger. No edge calls."""

import base64
import http.client
import json
import os
from pathlib import Path
import socket
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa, ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from core import migrate, connect, read, row
from household_access import Access, HouseholdServer, HOST, ISSUER, ASSERTION
from notifications import DEFAULTS
from ops import backup
from server import Handler, serve

AUD = "a" * 64
A, B = "a@example.invalid", "b@example.invalid"


class Household(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.other = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.db = self.base / "test.db"
        migrate(self.db)
        self.access = Access(AUD, A + "," + B)
        jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(self.key.public_key()))
        self.access.keys.fetch_data = lambda: {
            "keys": [dict(jwk, kid="fixture", alg="RS256")]
        }
        self.server = HouseholdServer(self.base, Handler, self.db, self.access)
        self.start(self.server)

    def start(self, server):
        threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

    def token(self, email=A, key=None, **override):
        now = int(time.time())
        claims = dict(
            iss=ISSUER,
            aud=[AUD],
            sub=email,
            type="app",
            email=email,
            iat=now,
            exp=now + 300,
        )
        return jwt.encode(
            {**claims, **override},
            key or self.key,
            algorithm="RS256",
            headers={"kid": "fixture"},
        )

    def request(
        self, path="/api/state", token=None, body=None, extra=(), legacy=None, host=HOST
    ):
        if legacy:
            c = http.client.HTTPConnection(*legacy.server_address, timeout=5)
        else:
            c = http.client.HTTPConnection(HOST)
            c.sock = socket.socket(socket.AF_UNIX)
            c.sock.settimeout(5)
            c.sock.connect(self.server.server_address)
        self.addCleanup(c.close)
        c.putrequest("GET" if body is None else "POST", path, skip_host=True)
        c.putheader("Host", legacy.host if legacy else host)
        if token:
            c.putheader(ASSERTION, token)
        if body is not None:
            body = json.dumps(body).encode()
            c.putheader("Content-Length", str(len(body)))
            c.putheader("X-Reserve", "1")
            c.putheader("Content-Type", "application/json")
            c.putheader("Origin", "https://" + HOST)
        for name, value in extra:
            c.putheader(name, value)
        try:
            c.endheaders(body)
        except BrokenPipeError:
            pass  # The server can reject headers before the body is sent.
        r = c.getresponse()
        self.assertEqual(r.getheader("Cache-Control"), "private, no-store")
        raw = r.read()
        return r.status, (
            json.loads(raw)
            if r.getheader("Content-Type") == "application/json"
            else raw
        )

    def test_gate(self):
        for route in [
            "/",
            "/?fresh=1",
            "/sw.js",
            "/app.js",
            "/manifest.webmanifest",
            "/ledger.csv",
            "/template.csv",
            "/calendar/2026/1.pdf",
            *("/annual/2026/" + kind + ".pdf" for kind in ("report","ledger","archive")),
            "/health",
            *("/api/" + p for p in ("notifications", "system", "version", "state")),
        ]:
            self.assertEqual(self.request(route)[0], 403, route)
        for route in ("save", "import", "preview", "plan", "notifications"):
            self.assertEqual(self.request("/api/" + route, body={})[0], 403)
        for bad in (
            "malformed",
            self.token("third@example.invalid"),
            self.token(exp=1),
            self.token(iss=ISSUER + ".invalid"),
            self.token(aud=["b" * 64]),
            self.token(key=self.other),
            self.token(type="org"),
            self.token(sub=""),
            self.token(nbf=int(time.time()) + 3600),
        ):
            self.assertEqual(self.request(token=bad)[0], 403)
        valid = self.token()
        self.assertEqual(self.request(token=valid, host="wrong.invalid")[0], 403)
        self.assertEqual(
            self.request(token=valid, host="127.0.0.1:8775", path="/health")[0], 403
        )
        self.assertEqual(
            self.request(
                token=valid, extra=[("Cf-Access-Authenticated-User-Email", A)]
            )[0],
            200,
        )
        with patch.object(self.access.keys, "get_signing_key", side_effect=OSError):
            self.assertEqual(self.request(token=valid)[0], 403)
        for header in [
            ("Host", HOST),
            ("Origin", "https://other.invalid"),
            (ASSERTION, valid),
            ("Tailscale-User-Login", "owner"),
            ("Cf-Access-Authenticated-User-Email", B),
        ]:
            self.assertEqual(self.request(token=valid, extra=[header])[0], 403)
        self.assertEqual(
            self.request(extra=[("Cf-Access-Authenticated-User-Email", A)])[0], 403
        )
        self.assertEqual(
            self.request("/api/save", valid, {}, [("Origin", "https://other.invalid")])[
                0
            ],
            403,
        )
        self.assertEqual(os.stat(self.server.server_address).st_mode & 0o777, 0o600)
        with self.assertRaises(ValueError):
            Access(AUD, A + "," + A)
        with self.assertRaises(PermissionError):
            HouseholdServer("/tmp", Handler, self.db, self.access)

    def test_restricted_connector_directory(self):
        from types import SimpleNamespace

        directory = self.base / "connector"
        directory.mkdir()
        directory.chmod(0o2710)
        if not directory.stat().st_mode & 0o2000:
            self.skipTest("requires setgid directory support on the target filesystem")
        gid = directory.stat().st_gid
        with patch(
            "household_access.grp.getgrnam",
            return_value=SimpleNamespace(gr_gid=gid + 1),
        ):
            with self.assertRaises(PermissionError):
                HouseholdServer(directory, Handler, self.db, self.access)
        with patch(
            "household_access.grp.getgrnam", return_value=SimpleNamespace(gr_gid=gid)
        ):
            with HouseholdServer(directory, Handler, self.db, self.access) as server:
                self.assertEqual(os.stat(server.server_address).st_mode & 0o777, 0o660)

    def test_local_preference_scope(self):
        def scope(email, route="/api/state"):
            status, result = self.request(route, self.token(email))
            self.assertEqual(status, 200)
            self.assertNotIn("preferenceScope", result.get("data", {}))
            return result["preferenceScope"]

        first = scope(A)
        self.assertRegex(first, r"^[a-f0-9]{32}$")
        self.assertEqual(first, scope(A, "/api/version"))
        self.assertNotEqual(first, scope(B))

    def test_concurrent_ledger_and_serve(self):
        tokens = [self.token(A), self.token(B)]
        barrier = threading.Barrier(2)

        def edit(index):
            status, state = self.request(token=tokens[index])
            self.assertEqual(status, 200)
            year = next(iter(state["data"]["years"].values()))
            year["rows"].append(row("Example " + str(index), "bill"))
            barrier.wait(5)
            return self.request("/api/save", tokens[index], state)

        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(edit, range(2)))
        self.assertEqual(sorted(status for status, _ in results), [200, 409])
        winner = next(value for status, value in results if status == 200)
        legacy = serve("test:8443", "owner", self.db, 0)
        self.start(legacy)
        h = [("Tailscale-User-Login", "owner")]
        self.assertEqual(
            self.request(legacy=legacy, extra=h)[1]["data"], winner["data"]
        )
        self.assertEqual(self.request(legacy=legacy, token=tokens[0], extra=h)[0], 403)
        for token in tokens:
            self.assertEqual(self.request(token=token)[1]["data"], winner["data"])
            self.assertEqual(self.request("/ledger.csv", token)[0], 200)
            year = next(iter(winner["data"]["years"]))
            self.assertEqual(self.request(f"/calendar/{year}/1.pdf", token)[0], 200)
            for kind in ("report", "ledger", "archive"):
                self.assertEqual(self.request(f"/annual/{year}/{kind}.pdf", token)[0], 200)

    @patch("notifications.transport_config", return_value={"public": "fixture"})
    def test_independent_devices(self, _):
        public = (
            ec.generate_private_key(ec.SECP256R1())
            .public_key()
            .public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
        )

        def enc(raw):
            return base64.urlsafe_b64encode(raw).decode().rstrip("=")

        route = "/api/notifications"
        for member in (A, B):
            sub = dict(
                endpoint="https://web.push.apple.com/" + member[0],
                keys=dict(p256dh=enc(public), auth=enc(os.urandom(16))),
            )
            status, value = self.request(
                route,
                self.token(member),
                dict(action="enable", id="a" * 36, subscription=sub, prefs=DEFAULTS),
            )
            self.assertEqual(status, 200)
            self.assertEqual(len(value["devices"]), 1)
        self.assertFalse(
            self.request(route, self.token(A), dict(action="disable", id="a" * 36))[1][
                "devices"
            ]
        )
        self.assertEqual(len(self.request(route, self.token(B))[1]["devices"]), 1)

    def test_archive(self):
        config = self.base / "config"
        config.mkdir()
        key = os.urandom(32)
        (config / "backup.key").write_bytes(key)
        (self.base / "ops").mkdir()
        (self.base / "ops/RECOVERY.md").write_text("fixture")
        with patch.multiple(
            backup,
            CONFIG=config,
            STATE=self.base,
            MOUNT=self.base,
            USER_MODE=True,
            DB={"reserve": self.db},
        ), patch.object(backup, "mounted", return_value=True), patch.object(
            backup, "ensure_mount"
        ), patch.object(
            os, "sync", create=True
        ):
            from contextlib import chdir, closing

            with chdir(self.base):
                result = backup.backup("reserve", "test")
            out = self.base / "recovery"
            backup.restore(self.base / "reserve" / result["file"], "reserve", key, out)
            with closing(connect(out / "restored.sqlite")) as copy, closing(
                connect(self.db)
            ) as source:
                self.assertEqual(read(copy), read(source))
