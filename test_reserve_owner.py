"""No production paths, credentials, listeners or external OAuth provider."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

from reserve_mcp import Ledger, fictional_snapshot
from reserve_owner import Owner, guarded_reader, owner_app


class Access(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.owner = Owner("https://issuer.invalid/", "https://reserve.invalid/mcp",
                          "owner", "private-client", "local", cls.key.public_key())

    def token(self, *, key=None, typ="at+jwt", **fields):
        now = int(time.time())
        claims = dict(iss=self.owner.issuer, sub="owner", aud=self.owner.resource,
                      client_id="private-client", scope="reserve.read", jti="test",
                      iat=now, exp=now + 300)
        claims.update(fields)
        return jwt.encode(claims, key or self.key, algorithm="RS256",
                          headers={"kid": "local", "typ": typ})

    def test_http(self):
        import asyncio
        asyncio.run(self.http_checks())

    async def http_checks(self):
        reads = []

        def source():
            reads.append(True)
            rev, doc = fictional_snapshot()
            row = doc["years"]["2030"]["rows"][0]
            row["notes"] = row["months"][0]["note"] = "SENTINEL_PRIVATE"
            return rev, doc

        app = owner_app(self.owner, Ledger(source, "fictional"))
        headers = {"Accept": "application/json, text/event-stream"}
        async with app.router.lifespan_context(app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8000",
            headers=headers
        ) as client:
            async def call(token, tool="get_monthly_summary", **args):
                auth = {} if token is None else {"Authorization": "Bearer " + token}
                return await client.post("/mcp", headers=auth, json={
                    "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                    "params": {"name": tool, "arguments": args or {"year": 2030, "month": 1}}})

            metadata = await client.get("/.well-known/oauth-protected-resource/mcp")
            self.assertEqual(metadata.json()["resource"], self.owner.resource)
            other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
            for token in (None, "bad", self.token(sub="other"), self.token(iss="https://other.invalid/"),
                          self.token(aud="other"), self.token(client_id="other"),
                          self.token(scope="reserve.write"), self.token(exp=1),
                          self.token(typ="JWT"), self.token(key=other),
                          self.token(exp=int(time.time())+7200)):
                self.assertEqual((await call(token)).status_code, 401)
            self.assertEqual(reads, [])
            valid = self.token()
            period = {"start_date": "2030-01-01", "end_date": "2030-01-15"}
            for name, args in [
                ("get_bills_due", period), ("get_upcoming_income", period),
                ("get_monthly_summary", {"year": 2030, "month": 1}),
                ("get_annual_ledger", {"year": 2030}),
                ("get_bill_history", {"name": "DEMO Internet", "start_year": 2030, "end_year": 2030})
            ]:
                result = await call(valid, name, **args)
                self.assertEqual(result.status_code, 200)
                self.assertNotIn("SENTINEL_PRIVATE", result.text)
                data = result.json()["result"]["structuredContent"]
                self.assertEqual(data["revision"], 1)
                if name == "get_bills_due":
                    self.assertEqual(data["buckets"]["in_range"]["known_cents"], 16500)
            self.assertEqual((await call(None)).status_code, 401)
            self.assertEqual(len(reads), 5)

    def test_stdio_cannot_opt_into_live(self):
        p = subprocess.run([sys.executable, "-B", "reserve_mcp.py", "--live",
                            "--database", "/tmp/demo", "--maintenance-marker", "/tmp/gate"],
                           env=dict(os.environ, RESERVE_MCP_ENABLE_LIVE="1"),
                           capture_output=True, text=True, timeout=10)
        self.assertEqual(p.returncode, 2)
        self.assertIn("Live mode disabled", p.stderr)

    def test_writable_mount_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "demo"
            marker = Path(d) / "gate"
            path.touch()
            with patch.dict(os.environ, RESERVE_MCP_ENABLE_LIVE="1"):
                with self.assertRaises(ValueError):
                    guarded_reader(path, marker).snapshot()
