"""Hold WAL sidecars open for a bounded supervised trial. No open read transaction."""
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import time


def hold(database: Path, marker: Path, seconds: int):
    if (not database.is_absolute() or not marker.is_absolute() or not 1 <= seconds <= 1800
            or database.is_symlink() or marker.is_symlink() or not marker.parent.is_dir()
            or marker.exists() or not database.is_file()):
        raise ValueError("Reader unavailable")
    original = database.stat()
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        if db.execute("PRAGMA journal_mode").fetchone() != ("wal",):
            raise ValueError("Expected WAL")
        db.execute("SELECT 1 FROM sqlite_schema LIMIT 1").fetchall()
        end = time.monotonic() + seconds
        print("ready", flush=True)
        while time.monotonic() < end:
            if (marker.exists() or marker.is_symlink()
                    or not os.path.samestat(original, database.stat())):
                raise ValueError("Maintenance or database replacement")
            time.sleep(0.5)


if __name__ == "__main__":
    if os.environ.get("RESERVE_MCP_ENABLE_LIVE") != "1":
        raise SystemExit("Disabled")
    os.umask(0o077)
    state = Path(os.environ["RESERVE_STATE"])
    hold(state / "data/reserve.db", state / "maintenance", 1800)
