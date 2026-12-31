"""Optional Cloudflare Access listener. Never share the Serve header trust path."""

import grp
import hashlib
import os
from pathlib import Path
import re
import stat
from socketserver import ThreadingUnixStreamServer
import threading

import jwt

HOST = "reserve.bakerbuilt.dev"
ISSUER = "https://bakerbuilt.cloudflareaccess.com"
ASSERTION = "Cf-Access-Jwt-Assertion"


class Access:
    def __init__(self, audience, addresses):
        self.members = {value.strip().lower() for value in addresses.split(",")}
        if (
            len(self.members) != 2
            or len(addresses.split(",")) != 2
            or not all(re.fullmatch(r"[^\s@*,]+@[^\s@*,]+", m) for m in self.members)
            or not re.fullmatch("[0-9a-f]{64}", audience)
        ):
            raise ValueError("Invalid Access configuration")
        self.audience = audience
        self.keys = jwt.PyJWKClient(
            ISSUER + "/cdn-cgi/access/certs", timeout=4, cache_keys=False, lifespan=300
        )
        self.lock = threading.Lock()

    def authenticate(self, headers):
        tokens = headers.get_all(ASSERTION, [])
        if (
            len(tokens) != 1
            or len(tokens[0]) > 16384
            or "Tailscale-User-Login" in headers
        ):
            return None
        token = tokens[0]
        try:
            header = jwt.get_unverified_header(token)
            if (
                header.get("alg") != "RS256"
                or not isinstance(header.get("kid"), str)
                or not header["kid"]
            ):
                return None
            with self.lock:
                key = self.keys.get_signing_key(header["kid"]).key
            claims = jwt.decode(
                token,
                key,
                algorithms=["RS256"],
                issuer=ISSUER,
                audience=self.audience,
                options={
                    "require": ["iss", "aud", "exp", "iat", "sub", "email", "type"]
                },
            )
            email = claims["email"].lower()
            forwarded = headers.get_all("Cf-Access-Authenticated-User-Email", [])
            if (
                claims["type"] != "app"
                or claims["iss"] != ISSUER
                or not isinstance(claims["sub"], str)
                or not claims["sub"]
                or email not in self.members
                or (forwarded and [v.lower() for v in forwarded] != [email])
            ):
                return None
            push_scope = hashlib.sha256(email.encode()).hexdigest() + ":"
            # Separate local preferences without sending a mailbox or push identifier.
            period_scope = hashlib.sha256(("period:" + claims["sub"]).encode()).hexdigest()[:32]
            return push_scope, period_scope
        except (
            jwt.PyJWTError,
            ValueError,
            TypeError,
            AttributeError,
            OverflowError,
            OSError,
        ):
            return None


class HouseholdServer(ThreadingUnixStreamServer):
    daemon_threads = True
    host = HOST

    def __init__(self, directory, handler, database, access):
        directory = Path(directory)
        info = directory.stat()
        # Production uses a setgid directory. Only the connector group may
        # traverse it. A private directory is also valid for local tests.
        mode = stat.S_IMODE(info.st_mode)
        if (
            info.st_uid != os.geteuid()
            or directory.is_symlink()
            or not stat.S_ISDIR(info.st_mode)
            or mode not in (0o700, 0o2710)
        ):
            raise PermissionError("Restricted runtime directory required")
        shared = mode == 0o2710
        if shared and info.st_gid != grp.getgrnam("reserve-tunnel").gr_gid:
            raise PermissionError("Unexpected connector group")
        self.database, self.access = database, access
        path = directory / "reserve.sock"
        if path.is_socket():
            path.unlink()
        super().__init__(str(path), handler)
        if shared and path.stat().st_gid != info.st_gid:
            self.server_close()
            raise PermissionError("Socket group inheritance failed")
        path.chmod(0o660 if shared else 0o600)
