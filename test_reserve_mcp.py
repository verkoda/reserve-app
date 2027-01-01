"""Synthetic-only query, SQLite and genuine MCP stdio smoke tests."""
from contextlib import closing
import datetime as dt
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

from mcp import ClientSession
from mcp.client.stdio import StdioServerParameters, stdio_client

from core import row, validate
from reserve_mcp import Ledger, fictional_snapshot, snapshot_from_db


class Queries(unittest.TestCase):
    def setUp(self):
        self.data = {"schema": 2, "years": {"2029": {"rows": []}, "2030": {"rows": []}}, "debts": []}
        self.ledger = Ledger(lambda: (42, self.data), "fictional")

    def add(self, name, *, year=2030, month=1, kind="bill", amount=1000,
            paid=None, day=10, status="unmarked", annual=None, include=True, legacy=None):
        r = row(name, kind)
        r.update(annualMonth=annual, include=include, day=legacy, notes="PRIVATE_LINE_NOTE")
        r["months"][month - 1].update(
            amount=amount, date=day, status=status, paid=paid, note="PRIVATE_MONTH_NOTE")
        self.data["years"][str(year)]["rows"].append(r)
        return r

    def test_still_due_all_states(self):
        self.add("Open", amount=1000)
        self.add("Pending", amount=2000, status="pending")
        self.add("Moved", amount=3000, status="moved")
        self.add("Partial", amount=4000, paid=1500, status="partial")
        self.add("Partial missing", amount=5000, status="partial")
        self.add("Cleared", amount=6000, status="cleared")
        self.add("Forecast", amount=7000, status="forecast")
        self.add("Unknown", amount=None)
        self.add("Zero", amount=0)
        self.add("Overpaid", amount=1000, paid=2000, status="partial")
        self.add("Excluded", amount=99999, include=False)
        self.add("Income", kind="income", amount=100000)
        result = self.ledger.monthly_summary(2030, 1)["totals"]
        self.assertEqual(result["outstanding_known_cents"], 20500)
        self.assertEqual(result["outstanding_unknown_amount_count"], 1)
        self.assertEqual(result["partial_payment_unknown_count"], 1)
        self.assertEqual(result["tracked_bill_count"], 10)
        self.assertEqual(result["cleared_bill_count"], 1)
        self.assertEqual(result["gross_bills_cents"], 29000)
        self.assertEqual(result["after_bill_pay_cents"], 71000)
        self.assertEqual(result["bill_forecast_count"], 1)

    def test_dated_buckets_and_pagination(self):
        self.add("Before", day=1)
        self.add("Boundary start", day=5)
        self.add("Boundary end", day=15, amount=2000)
        self.add("After", day=16)
        self.add("Missing date", day=None, amount=5000)
        self.add("Cleared", day=10, status="cleared")
        self.add("Detail", include=False)
        self.add("Unknown", day=12, amount=None)
        r = self.ledger.bills_due("2030-01-05", "2030-01-15", limit=2)
        self.assertEqual(r["item_count"], 5)
        self.assertEqual(r["next_offset"], 2)
        self.assertEqual(r["buckets"]["in_range"]["known_cents"], 3000)
        self.assertEqual(r["buckets"]["in_range"]["unknown_amount_count"], 1)
        self.assertEqual(r["buckets"]["overdue_before_start"]["known_cents"], 1000)
        self.assertEqual(r["buckets"]["undated"]["known_cents"], 5000)
        self.assertNotIn("PRIVATE", json.dumps(r))
        r2 = self.ledger.bills_due("2030-01-05", "2030-01-15", offset=2, limit=3)
        self.assertIsNone(r2["next_offset"])
        self.assertEqual(r2["buckets"], r["buckets"])
        self.assertEqual(r2["revision"], 42)
        self.assertEqual(len(r2["items"]), 3)
        no_overdue = self.ledger.bills_due("2030-01-05", "2030-01-15", include_overdue=False)
        self.assertEqual(no_overdue["buckets"]["overdue_before_start"]["count"], 0)

    def test_invalid_date_annual_and_cross_year(self):
        self.add("Renewal", year=2029, month=12, day=31, annual=11)
        self.add("Jan renewal", annual=0, day=2)
        self.add("Invalid February", month=2, day=31, annual=1)
        r = self.ledger.bills_due("2029-12-31", "2030-02-10", include_overdue=False)
        in_range = [x for x in r["items"] if x["bucket"] == "in_range"]
        self.assertEqual([x["date"] for x in in_range], ["2029-12-31", "2030-01-02"])
        invalid = next(x for x in r["items"] if x["name"] == "Invalid February")
        self.assertIsNone(invalid["date"])
        self.assertEqual(invalid["date_state"], "invalid_for_month")

    def test_income_legacy_and_missing_year(self):
        self.add("Pay", kind="income", day=None, legacy=15, status="forecast")
        r = self.ledger.upcoming_income("2030-01-10", "2030-01-15")
        self.assertEqual(r["items"][0]["date"], "2030-01-15")
        self.assertEqual(r["buckets"]["in_range"]["forecast_count"], 1)
        self.assertEqual(self.ledger.monthly_summary(2031, 1)["status"], "missing_year")
        self.assertIsNone(self.ledger.annual_ledger(2031)["months"])
        self.assertEqual(self.ledger.bills_due("2030-12-31", "2031-01-15")["missing_years"], [2031])

    def test_history_zero_not_forecast_duplicates_and_missing(self):
        self.add("Bill", amount=0)
        self.add("Bill", amount=250)
        self.add("Bill", amount=700, status="forecast")
        self.add("Bill", amount=900, include=False)
        self.add("Bill", year=2029, amount=None)
        self.add("Bill", kind="income", amount=3000)
        years = self.ledger.bill_history("Bill", 2029, 2031)["years"]
        self.assertIsNone(years[0]["months"][0]["recorded_known_cents"])
        self.assertEqual(years[1]["months"][0]["recorded_known_cents"], 250)
        self.assertEqual(years[1]["months"][0]["recorded_count"], 2)
        self.assertTrue(years[1]["months"][0]["partial_coverage"])
        self.assertEqual(years[2]["status"], "missing_year")
        result = self.ledger.annual_ledger(2030, limit=1)
        self.assertEqual(result["line_count"], 2)
        self.assertEqual(result["next_offset"], 1)
        self.assertEqual(result["lines"][0]["recorded_known_cents"], 250)
        self.assertEqual(result["lines"][0]["scheduled_known_cents"], 950)
        self.assertEqual(self.ledger.bill_history("bill", 2030, 2030)["years"][0]["status"], "not_found")
        self.assertNotIn("PRIVATE", json.dumps(result))

    def test_reject_invalid_inputs(self):
        for start, end in (("2030-1-01", "2030-01-15"),
                           ("2030-01-15", "2030-01-01"),
                           ("2030-01-01", "2031-01-03")):
            with self.assertRaises(ValueError):
                self.ledger.bills_due(start, end)
        with self.assertRaises(ValueError):
            self.ledger.monthly_summary(2030, 0)
        with self.assertRaises(ValueError):
            self.ledger.annual_ledger(2030, limit=101)
        with self.assertRaises(ValueError):
            self.ledger.bill_history("Bill", 2020, 2030)


class ReadOnlySQLite(unittest.TestCase):
    def test_database_read_only_and_maintenance(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fake.db"
            marker = Path(directory) / "maintenance"
            _, data = fictional_snapshot()
            with closing(sqlite3.connect(path)) as db, db:
                db.execute("CREATE TABLE ledger (id INTEGER PRIMARY KEY, revision INTEGER, body TEXT)")
                db.execute("INSERT INTO ledger VALUES (1, 12, ?)", (json.dumps(validate(data)),))
            before = path.read_bytes()
            rev, _ = snapshot_from_db(path, marker)
            self.assertEqual(rev, 12)
            self.assertEqual(before, path.read_bytes())
            marker.touch()
            with self.assertRaisesRegex(ValueError, "maintenance"):
                snapshot_from_db(path, marker)
            with self.assertRaises(ValueError):
                snapshot_from_db(Path(directory) / "missing.db")
            self.assertFalse((Path(directory) / "missing.db").exists())


class Stdio(unittest.IsolatedAsyncioTestCase):
    async def test_actual_mcp_protocol(self):
        server = Path(__file__).with_name("reserve_mcp.py")
        async with stdio_client(StdioServerParameters(
            command=sys.executable, args=["-B", str(server), "--fixture"]
        )) as (read_stream, write_stream):
            async with ClientSession(read_stream, write_stream) as session:
                await session.initialize()
                tools = (await session.list_tools()).tools
                self.assertEqual({t.name for t in tools}, {
                    "get_bills_due", "get_monthly_summary", "get_upcoming_income",
                    "get_annual_ledger", "get_bill_history"})
                self.assertTrue(all(t.annotations.readOnlyHint and
                                    not t.annotations.destructiveHint for t in tools))
                cases = [
                    ("get_bills_due", {"start_date": "2030-01-01", "end_date": "2030-01-15"}),
                    ("get_monthly_summary", {"year": 2030, "month": 1}),
                    ("get_upcoming_income", {"start_date": "2030-01-01", "end_date": "2030-01-15"}),
                    ("get_annual_ledger", {"year": 2030}),
                    ("get_bill_history", {"name": "DEMO Internet", "start_year": 2030, "end_year": 2030}),
                ]
                for tool, args in cases:
                    with self.subTest(tool=tool):
                        result = await session.call_tool(tool, args)
                        self.assertFalse(result.isError, result)
                        self.assertEqual(result.structuredContent["source"], "fictional")
                        if tool == "get_bills_due":
                            self.assertEqual(result.structuredContent["buckets"]["in_range"]["known_cents"], 16500)
                invalid = await session.call_tool("get_bills_due", {"start_date": "bad", "end_date": "2030-01-15"})
                self.assertTrue(invalid.isError)

    def test_live_fails_closed_without_opt_in(self):
        env = dict(os.environ)
        env.pop("RESERVE_MCP_ENABLE_LIVE", None)
        server = Path(__file__).with_name("reserve_mcp.py")
        result = subprocess.run([sys.executable, "-B", str(server), "--live",
                                 "--database", "/tmp/nonexistent.db",
                                 "--maintenance-marker", "/tmp/nonexistent-marker"],
                                env=env, capture_output=True, text=True, timeout=15)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Live mode disabled", result.stderr)
        self.assertEqual(result.stdout, "")

    def test_rejected_modes_need_no_sdk(self):
        # -E -S removes PYTHONPATH and site packages. An eager SDK import would
        # fail before the explicit policy denial, even on a fast test machine.
        server = Path(__file__).with_name("reserve_mcp.py")
        env = dict(os.environ)
        env.pop("RESERVE_MCP_ENABLE_LIVE", None)
        cases = [
            (["--live", "--database", "/tmp/nonexistent.db",
              "--maintenance-marker", "/tmp/nonexistent-marker"], "Live mode disabled"),
            (["--fixture", "--database", "/tmp/nonexistent.db"], "Fixture mode never accepts"),
            (["--fixture", "--maintenance-marker", "/tmp/nonexistent-marker"],
             "Fixture mode never accepts"),
        ]
        for args, reason in cases:
            with self.subTest(args=args):
                result = subprocess.run(
                    [sys.executable, "-E", "-S", "-B", str(server), *args],
                    env=env, capture_output=True, text=True, timeout=15,
                )
                self.assertEqual(result.returncode, 2)
                self.assertIn(reason, result.stderr)
                self.assertEqual(result.stdout, "")


if __name__ == "__main__":
    unittest.main()
