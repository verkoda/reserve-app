"""Owner-only MCP resource application. No listener or database opened on import."""
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit
import os

import jwt
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicKey
from mcp.server.auth.provider import AccessToken
from mcp.server.auth.settings import AuthSettings

from reserve_mcp import Ledger, build_server, snapshot_from_db

SCOPE = "reserve.read"


@dataclass(frozen=True)
class Owner:
    issuer: str
    resource: str
    subject: str
    client: str
    key_id: str
    public_key: RSAPublicKey

    def __post_init__(self):
        for value in (self.issuer, self.resource):
            u = urlsplit(value)
            if (u.scheme != "https" or not u.hostname or u.username is not None
                    or u.query or u.fragment):
                raise ValueError("Expected canonical HTTPS identifiers")
        if not all(v.strip() for v in (self.subject, self.client, self.key_id)):
            raise ValueError("Owner policy incomplete")
        if not isinstance(self.public_key, RSAPublicKey) or self.public_key.key_size < 2048:
            raise ValueError("Expected pinned RSA public key")

    async def verify_token(self, token: str):
        # RFC 9068 access tokens only. Never fetch keys from caller input.
        try:
            if len(token) > 8192:
                return None
            decoded = jwt.decode_complete(
                token, self.public_key, algorithms=["RS256"], issuer=self.issuer,
                audience=self.resource, subject=self.subject,
                options={"strict_aud": True, "require": [
                    "iss", "sub", "aud", "exp", "iat", "client_id", "scope", "jti"]},
            )
            h, p = decoded["header"], decoded["payload"]
            if (h.get("typ") != "at+jwt" or h.get("kid") != self.key_id
                    or "crit" in h or p["client_id"] != self.client or p["scope"] != SCOPE
                    or type(p["exp"]) is not int or type(p["iat"]) is not int
                    or not 0 < p["exp"] - p["iat"] <= 3600):
                return None
            return AccessToken(token=token, client_id=self.client, scopes=[SCOPE],
                               subject=self.subject, resource=self.resource, expires_at=p["exp"])
        except (jwt.InvalidTokenError, ValueError, TypeError, OverflowError):
            return None


def owner_app(owner: Owner, ledger: Ledger):
    # Stateless so that even a previously initialized client must authenticate again.
    return build_server(
        ledger, token_verifier=owner, stateless_http=True, json_response=True,
        auth=AuthSettings(issuer_url=owner.issuer, resource_server_url=owner.resource,
                          required_scopes=[SCOPE]),
    ).streamable_http_app()


def guarded_reader(database: Path, marker: Path):
    """Only inside the isolated reader. A separate process maintains WAL availability."""
    if (os.getenv("RESERVE_MCP_ENABLE_LIVE") != "1" or not database.is_absolute()
            or not marker.is_absolute() or database.is_symlink() or marker.parent.is_symlink()):
        raise ValueError("Live reader disabled")

    def source():
        try:
            # Reject stale file-only mounts, hidden marker directories and writable paths.
            for directory in (database.parent, marker.parent):
                if not os.statvfs(directory).f_flag & os.ST_RDONLY:
                    raise ValueError
                if not os.access(directory, os.X_OK):
                    raise ValueError
            if marker.is_symlink() or not database.is_file() or database.is_symlink():
                raise ValueError
            return snapshot_from_db(database, marker)
        except (OSError, ValueError):
            raise ValueError("RESERVE unavailable or in maintenance.") from None

    return Ledger(source, "live")
