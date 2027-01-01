"""Run from the checkout root on Linux with bubblewrap and the isolated Pi runtime."""
import hashlib
from pathlib import Path
import subprocess
import tempfile

venv = "/opt/reserve-fixture/venv"
base = ["bwrap", "--unshare-all", "--die-with-parent", "--clearenv",
        "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib",
        "--symlink", "usr/bin", "/bin", "--dev", "/dev", "--proc", "/proc",
        "--tmpfs", "/tmp", "--ro-bind", venv, venv, "--dir", "/src", "--dir", "/src/ops",
        "--chdir", "/src", "--setenv", "HOME", "/tmp", "--setenv", "RESERVE_DATA", "/tmp",
        "--setenv", "RESERVE_MCP_ENABLE_LIVE", "1"]
for file in ("core.py", "reserve_mcp.py", "reserve_owner.py", "ops/reserve_wal.py"):
    base.extend(["--ro-bind", str(Path.cwd() / file), "/src/" + file])


def run(directory):
    writer = base + ["--bind", directory, "/demo", venv + "/bin/python", "-B", "-c"]
    reader = base + ["--ro-bind", directory, "/demo", venv + "/bin/python", "-B", "-c"]
    subprocess.run(writer + ["""
import sqlite3, json
from reserve_mcp import fictional_snapshot
c = sqlite3.connect('/demo/reserve.db')
assert c.execute('pragma journal_mode=wal').fetchone() == ('wal',)
c.execute('create table ledger(id integer primary key,revision integer,body text)')
c.execute('insert into ledger values(1,1,?)', (json.dumps(fictional_snapshot()[1]),))
c.commit()
c.close()
"""], check=True, timeout=20)
    path = Path(directory) / "reserve.db"
    assert list(path.parent.iterdir()) == [path]
    before = hashlib.sha256(path.read_bytes()).digest()
    check = """
from pathlib import Path
import sys
from reserve_owner import guarded_reader
ledger = guarded_reader(Path('/demo/reserve.db'), Path('/demo/maintenance'))
if sys.argv[1] == 'blocked':
    try:
        ledger.monthly_summary(2030, 1)
    except ValueError:
        print("Maintenance denied")
    else:
        raise AssertionError("Expected maintenance refusal")
else:
    result = ledger.bills_due('2030-01-01', '2030-01-15')
    assert result['revision'] == int(sys.argv[1])
    assert result['buckets']['in_range']['known_cents'] == 16500
    print("Verified synthetic revision", sys.argv[1])
"""
    with subprocess.Popen(writer + ["""
from ops.reserve_wal import hold
from pathlib import Path
try:
    hold(Path("/demo/reserve.db"), Path("/demo/maintenance"), 120)
except ValueError as error:
    if str(error) != "Maintenance or database replacement":
        raise
    raise SystemExit(42)
"""], stdout=subprocess.PIPE) as holder:
        try:
            assert holder.stdout.readline() == b"ready\n"
            subprocess.run(reader + [check, "1"], check=True, timeout=45)
            assert hashlib.sha256(path.read_bytes()).digest() == before
            subprocess.run(writer + ["""
import sqlite3
c = sqlite3.connect('/demo/reserve.db')
c.execute('update ledger set revision=2')
c.commit()
c.close()
"""], check=True, timeout=20)
            subprocess.run(reader + [check, "2"], check=True, timeout=45)
            assert holder.poll() is None
            path.with_name("maintenance").touch()
            assert holder.wait(timeout=5) == 42
            subprocess.run(reader + [check, "blocked"], check=True, timeout=45)
        finally:
            if holder.poll() is None:
                holder.terminate()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        run(directory)
