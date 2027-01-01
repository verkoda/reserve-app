"""Cloudflare Access managed OAuth origin. Only an inherited Unix socket."""
import asyncio
import hashlib
import os
import re
import socket
from pathlib import Path

import jwt
from mcp.server.transport_security import TransportSecuritySettings
from starlette.responses import Response

from reserve_mcp import Ledger, build_server, fictional_snapshot
from reserve_owner import guarded_reader

HOST = "reserve-mcp.bakerbuilt.dev"
ISSUER = "https://bakerbuilt.cloudflareaccess.com"
SOCKET = "/run/reserve-stray/mcp.sock"


class Edge:
    def __init__(self, audience, owner_hash, ledger):
        if not all(re.fullmatch("[0-9a-f]{64}", v) for v in (audience, owner_hash)):
            raise ValueError("Missing application or owner")
        self.audience, self.owner_hash = audience, owner_hash
        self.keys = jwt.PyJWKClient(ISSUER + "/cdn-cgi/access/certs", timeout=4,
                                   cache_keys=False, lifespan=300)
        self.lock = asyncio.Lock()
        self.app = build_server(
            ledger, stateless_http=True, json_response=True,
            transport_security=TransportSecuritySettings(
                enable_dns_rebinding_protection=True,
                allowed_hosts=[HOST], allowed_origins=["https://" + HOST, "https://chatgpt.com"])
        ).streamable_http_app()

    def verify(self, token):
        try:
            if not 1 <= len(token) <= 16384:
                return False
            header = jwt.get_unverified_header(token)
            kid = header.get("kid")
            if header.get("alg") != "RS256" or not isinstance(kid, str) or not kid:
                return False
            key = self.keys.get_signing_key(kid).key
            claims = jwt.decode(token, key, algorithms=["RS256"], issuer=ISSUER,
                                audience=self.audience, options={"require": [
                                    "iss", "aud", "sub", "email", "type", "iat", "exp"]})
            return (claims["type"] == "app" and claims["iss"] == ISSUER
                    and claims["aud"] in (self.audience, [self.audience])
                    and type(claims["iat"]) is int and type(claims["exp"]) is int
                    and 0 < claims["exp"] - claims["iat"] <= 43200
                    and isinstance(claims["sub"], str) and bool(claims["sub"].strip())
                    and isinstance(claims["email"], str)
                    and hashlib.sha256(claims["email"].lower().encode()).hexdigest()
                    == self.owner_hash)
        except (jwt.PyJWTError, TypeError, ValueError, OSError, OverflowError):
            return False

    async def __call__(self, scope, receive, send):
        if scope["type"] == "lifespan":
            return await self.app(scope, receive, send)
        if scope["type"] != "http":
            return await send({"type": "websocket.close", "code": 1008})
        headers = scope["headers"]
        tokens = [v for k, v in headers if k.lower() == b"cf-access-jwt-assertion"]
        hosts = [v for k, v in headers if k.lower() == b"host"]
        ok = False
        if (scope["path"] == "/mcp" and hosts == [HOST.encode()] and len(tokens) == 1
                and scope["method"] == "POST" and not scope.get("query_string")):
            async with self.lock:
                ok = await asyncio.to_thread(self.verify, tokens[0])
        if not ok:
            status = 405 if scope["method"] != "POST" else 403
            return await Response(status_code=status, headers={
                "cache-control": "no-store", "allow": "POST"})(scope, receive, send)

        async def private(message):
            if message["type"] == "http.response.start":
                message["headers"] = [(k, v) for k, v in message["headers"]
                                      if k.lower() != b"cache-control"] + [(b"cache-control", b"no-store")]
            await send(message)

        # No Access assertion, cookies, or client credentials enter tool context.
        safe = [(k, v) for k, v in headers if k.lower() in
                (b"accept", b"content-type", b"host", b"origin", b"mcp-protocol-version")]
        await self.app(dict(scope, headers=safe), receive, private)


def main():
    import uvicorn
    if os.environ.get("LISTEN_FDS") != "1":
        raise SystemExit("Expected one private socket")
    with socket.socket(fileno=os.dup(3)) as sock:
        if sock.family != socket.AF_UNIX or sock.getsockname() != SOCKET:
            raise SystemExit("Wrong listener")
    mode = os.environ["RESERVE_EDGE_MODE"]
    if mode == "fixture" and "RESERVE_MCP_ENABLE_LIVE" not in os.environ:
        ledger = Ledger(fictional_snapshot, "fictional")
    elif mode == "live":
        ledger = guarded_reader(Path("/state/data/reserve.db"), Path("/state/maintenance"))
    else:
        raise SystemExit("Mode disabled")
    app = Edge(os.environ["RESERVE_EDGE_AUD"], os.environ["RESERVE_EDGE_OWNER_HASH"], ledger)
    uvicorn.run(app, fd=3, proxy_headers=False, access_log=False, log_level="critical",
                ws="none", limit_concurrency=6, timeout_keep_alive=5)


if __name__ == "__main__":
    main()
