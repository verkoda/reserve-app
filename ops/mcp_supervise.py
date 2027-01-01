"""Linux systemd-cgroup watchdog for a supervised MCP trial (not a hard RAM cap)."""
import argparse
from pathlib import Path
import subprocess
import time

MIB = 1024 * 1024
LIMIT = 192 * MIB
FLOOR = 150 * MIB
GUARD_TRIP = 75
GUARD_ERROR = 76


def read_kib(path, field):
    for line in path.read_text().splitlines():
        key, sep, value = line.partition(":")
        if sep and key == field:
            parts = value.split()
            if len(parts) != 2 or parts[1] != "kB" or int(parts[0]) < 0:
                raise ValueError(f"Invalid {field}")
            return int(parts[0]) * 1024
    raise ValueError(f"Missing {field}")


def service_cgroup(proc=Path("/proc"), root=Path("/sys/fs/cgroup")):
    rel = next((line[3:] for line in (proc / "self/cgroup").read_text().splitlines()
                if line.startswith("0::")), "")
    if not rel.startswith("/") or not rel.endswith(".service"):
        raise ValueError("Run under a dedicated cgroup v2 systemd service")
    directory = (root / rel.lstrip("/")).resolve()
    if not directory.is_relative_to(root.resolve()) or not (directory / "cgroup.procs").is_file():
        raise ValueError("Cannot identify service cgroup")
    return directory


def sample(directory, proc=Path("/proc")):
    # Include all descendants, including children that create a new process group.
    pids = set()
    for file in (directory / "cgroup.procs", *directory.glob("**/cgroup.procs")):
        pids.update(int(pid) for pid in file.read_text().split())
    if not pids:
        raise ValueError("Empty service cgroup")
    total = 0
    for pid in pids:
        try:
            total += read_kib(proc / str(pid) / "status", "VmRSS")
        except FileNotFoundError:
            continue  # Exited between enumeration and sample.
        except ValueError:
            # A zombie with no address space has no VmRSS.
            status = (proc / str(pid) / "status").read_text()
            if not any(line.startswith("State:") and line.split()[1] == "Z"
                       for line in status.splitlines()):
                raise
    return total, read_kib(proc / "meminfo", "MemAvailable")


def trip(rss, available):
    return rss >= LIMIT or available < FLOOR


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pass-socket", action="store_true")
    parser.add_argument("--require-hard-limit", action="store_true")
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command or not Path(command[0]).is_absolute():
        parser.error("An absolute executable path is required")
    child = None
    try:
        directory = service_cgroup()
        if args.require_hard_limit:
            maximum = (directory / "memory.max").read_text().strip()
            if maximum == "max" or not 0 < int(maximum) <= LIMIT:
                raise ValueError("Enforceable cgroup hard memory cap required")
        if trip(*sample(directory)):
            print("MCP watchdog: insufficient initial memory", flush=True)
            return GUARD_TRIP
        child = subprocess.Popen(command, start_new_session=True,
                                 pass_fds=(3,) if args.pass_socket else ())
        while child.poll() is None:
            rss, available = sample(directory)
            if trip(rss, available):
                print("MCP watchdog: resource threshold reached; stopping service", flush=True)
                return GUARD_TRIP
            time.sleep(1)
        return child.returncode if child.returncode >= 0 else 128 - child.returncode
    except (OSError, ValueError, StopIteration):
        print("MCP watchdog: monitoring unavailable; stopping service", flush=True)
        return GUARD_ERROR
    finally:
        if child is not None and child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        # systemd KillMode=control-group cleans up remaining descendants.


if __name__ == "__main__":
    raise SystemExit(main())
