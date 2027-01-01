"""Synthetic Cloudflare assertion and transport policy tests."""
import hashlib
import time
import unittest
from types import SimpleNamespace
from unittest.mock import Mock

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

from reserve_edge import Edge, HOST, ISSUER
from reserve_mcp import Ledger, fictional_snapshot


class EdgeChecks(unittest.IsolatedAsyncioTestCase):
    async def test_owner_only(self):
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        now = int(time.time())
        owner = "owner@example.invalid"
        aud = "a" * 64
        source = Mock(side_effect=fictional_snapshot)
        edge = Edge(aud, hashlib.sha256(owner.encode()).hexdigest(), Ledger(source, "fictional"))
        edge.keys = Mock()
        edge.keys.get_signing_key.return_value = SimpleNamespace(key=key.public_key())

        def sign(**changes):
            payload = dict(iss=ISSUER, sub="owner", aud=[aud], type="app",
                           email=owner, iat=now, exp=now + 900)
            payload.update(changes)
            return jwt.encode(payload, key, algorithm="RS256", headers={"kid": "test"})

        header = "Cf-Access-Jwt-Assertion"
        request = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                   "params": {"name": "get_bills_due", "arguments": {
                       "start_date": "2030-01-01", "end_date": "2030-01-15"}}}
        async with edge.app.router.lifespan_context(edge.app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=edge), base_url="https://" + HOST,
            headers={"Accept": "application/json, text/event-stream"}
        ) as client:
            good = sign()
            for bad in [None, "invalid", sign(email="other@example.invalid"), sign(exp=now-1),
                        sign(iss="https://wrong.invalid"), sign(aud=["b"*64]),
                        sign(type="service"), sign(sub=""), sign(iat=now+120)]:
                h = {header: bad} if bad else {"Cf-Access-Authenticated-User-Email": owner}
                self.assertEqual((await client.post("/mcp", headers=h, json=request)).status_code, 403)
            for h in [[(header, good), (header, good)], [(header, good), ("Host", "other.invalid")]]:
                self.assertEqual((await client.post("/mcp", headers=h, json=request)).status_code, 403)
            source.assert_not_called()
            result = await client.post("/mcp", headers={header: good}, json=request)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.headers["cache-control"], "no-store")
            data = result.json()["result"]["structuredContent"]
            self.assertEqual(data["buckets"]["in_range"]["known_cents"], 16500)
            self.assertEqual((await client.post("/mcp", json=request)).status_code, 403)
            source.assert_called_once()
