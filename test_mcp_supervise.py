import tempfile
import unittest
from pathlib import Path
from ops.mcp_supervise import MIB, LIMIT, FLOOR, read_kib, sample, service_cgroup, trip


class ResourceGuard(unittest.TestCase):
    def test_thresholds(self):
        self.assertFalse(trip(LIMIT - 1, FLOOR))
        self.assertTrue(trip(LIMIT, FLOOR))
        self.assertTrue(trip(0, FLOOR - 1))

    def test_recursive_cgroup_and_shared_pid_dedup(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            proc, groups = root / "proc", root / "groups"
            group = groups / "system.slice" / "trial.service"
            (group / "child").mkdir(parents=True)
            (proc / "self").mkdir(parents=True)
            (proc / "self/cgroup").write_text("0::/system.slice/trial.service\n")
            (group / "cgroup.procs").write_text("10\n11\n")
            (group / "child/cgroup.procs").write_text("11\n12\n")
            for pid, rss in [(10, 100), (11, 200), (12, 300)]:
                (proc / str(pid)).mkdir()
                (proc / str(pid) / "status").write_text(f"VmRSS: {rss} kB\n")
            (proc / "meminfo").write_text("MemAvailable: 204800 kB\n")
            self.assertEqual(service_cgroup(proc, groups), group)
            self.assertEqual(sample(group, proc), (600 * 1024, 200 * MIB))
            (proc / "meminfo").write_text("MemTotal: 10 kB\n")
            with self.assertRaises(ValueError):
                sample(group, proc)
            (proc / "self/cgroup").write_text("0::/\n")
            with self.assertRaises(ValueError):
                service_cgroup(proc, groups)

    def test_units_and_missing_fields_fail_closed(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "status"
            p.write_text("VmRSS: 30 MB\n")
            with self.assertRaises(ValueError):
                read_kib(p, "VmRSS")
            p.write_text("VmSize: 30 kB\n")
            with self.assertRaises(ValueError):
                read_kib(p, "VmRSS")


if __name__ == "__main__":
    unittest.main()
