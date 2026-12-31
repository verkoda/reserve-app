import datetime as dt, io, json, tempfile, unittest, uuid, threading, http.client, base64, re
from pathlib import Path
from unittest.mock import patch
import openpyxl
from openpyxl.styles import PatternFill
from core import (
    row,
    migrate,
    connect,
    read,
    write,
    guard,
    Conflict,
    validate,
    summary,
    prototype,
    normalize_bill_dates,
)
from server import serve, mutate
from transfer import preview, export
from calendar_pdf import generate, adaptive_calendar
from annual_pdf import annual_model, generate_annual, money, plan_ledger, ledger_groups
from link import process
from ops.backup import retain, snapshot


class Core(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "test.db"
        migrate(self.path)
        migrate(self.path)
        self.db = connect(self.path)
        self.addCleanup(self.db.close)
        self.rev, self.d = read(self.db)
        self.y = next(iter(self.d["years"]))
        self.rs = self.d["years"][self.y]["rows"]

    def test_annual_archive(self):
        for name, kind, include, debt, renewal, amount in [
            ("Income", "income", True, False, None, 600000),
            ("Loan", "bill", True, True, None, 40000),
            ("Renewal", "bill", True, False, 5, 12999),
            ("Unknown", "bill", True, False, None, None),
            ("Excluded", "bill", False, False, None, 99999),
            ("Zero", "bill", True, False, None, 0),
        ]:
            r = row(name, kind)
            r.update(include=include, debt=debt, annualMonth=renewal)
            for m in range(12):
                r["months"][m].update(amount=amount, status="forecast" if m==11 else "cleared")
            self.rs.append(r)
        before = json.dumps(self.d, sort_keys=True)
        model = annual_model(self.d, self.y)
        self.assertEqual(model["totals"], dict(income=7200000, bills=492999, debt=480000,
                                                after=6707001, unknown=12, forecast=3))
        self.assertEqual(model["detail"][0]["name"], "Excluded")
        self.assertEqual(model["comparable"], 0)
        self.assertEqual(money(-123456), "-$1,234.56")
        for kind in ("report", "ledger", "archive"):
            pdf = generate_annual(self.d, self.y, kind)
            self.assertTrue(pdf.startswith(b"%PDF"))
            self.assertIn(b"%%EOF", pdf)
        self.assertEqual(json.dumps(self.d, sort_keys=True), before)
        # Long records and large numbers are rendered, with continuation pages.
        for i in range(85):
            r = row("Long label " * 10 + str(i))
            r["months"][0]["amount"] = 999999999999
            self.rs.append(r)
        pdf = generate_annual(self.d, self.y, "archive")
        self.assertGreater(len(re.findall(rb"/Type /Page\b", pdf)), 2)

    def test_annual_one_sheet_layout(self):
        def model(count, long=False):
            rows=[]
            for i in range(count):
                r=row(f"Synthetic {i:03d} "+("Extensive descriptive label for a recurring household obligation " if long else ""),
                      "income" if i==0 else "bill")
                for m,c in enumerate(r["months"]):
                    c.update(amount=720000 if i==0 else 999 if m==0 else 2000, status="cleared")
                rows.append(r)
            return {"years": {self.y: {"rows":rows}}, "debts":[]}
        def pages(pdf):
            return len(re.findall(rb"/Type /Page\b", pdf))
        for n in (13, 25, 30):
            d=model(n)
            layout=plan_ledger(annual_model(d,self.y))
            self.assertEqual((layout.w,layout.h),(792,612))
            self.assertTrue(layout.fits(ledger_groups(annual_model(d,self.y))))
            self.assertGreaterEqual(layout.font,6.5)
            self.assertEqual(pages(generate_annual(d,self.y,"ledger")),1)
            self.assertEqual(pages(generate_annual(d,self.y,"archive")),2)
        d=model(43)
        layout=plan_ledger(annual_model(d,self.y))
        self.assertEqual((layout.w,layout.h),(1224,792))
        self.assertTrue(layout.fits(ledger_groups(annual_model(d,self.y))))
        self.assertEqual(pages(generate_annual(d,self.y,"ledger")),1)
        # No horizontal or vertical clipping with long names and extreme cents.
        d=model(85,long=True)
        for r in d["years"][self.y]["rows"]:
            for c in r["months"]:
                c["amount"]=999999999999
        layout=plan_ledger(annual_model(d,self.y))
        self.assertGreaterEqual(layout.font,6.5)
        self.assertGreaterEqual(layout.label_w,120)
        self.assertGreater(pages(generate_annual(d,self.y,"ledger")),1)

    def test_annual_comparison(self):
        r = row("Example bill")
        for c in r["months"]:
            c.update(amount=1000, status="cleared")
        self.rs.append(r)
        prev = str(int(self.y)-1)
        old = row("Example bill")
        for c in old["months"]:
            c.update(amount=2000, status="cleared")
        self.d["years"][prev] = dict(rows=[old])
        r["months"][0]["status"] = "forecast"
        old["months"][1]["amount"] = None
        self.d["debts"] = [dict(history=[[self.y+"-01-01", 10000],[self.y+"-12-01", 3000]])]
        m = annual_model(self.d, self.y)
        self.assertEqual((m["comparable"], m["change"]), (10,-10000))
        self.assertEqual((m["debt_count"],m["debt_change"]), (1,-7000))

    def test_ledger(self):
        for name, v in [
            ("Apple TV+", 1299),
            ("Apple Card", 30000),
            ("Water", 0),
            ("Fitbod", 500),
            ("Pay", 100000),
            ("Supplement", 10000),
            ("Detail", 100),
            ("Renewal", 4000),
        ]:
            r = row(name, "income" if name in ("Pay", "Supplement") else "bill")
            self.rs.append(r)
            r["debt"] = name == "Apple Card"
            r["include"] = name != "Detail"
            if name == "Renewal":
                r["annualMonth"] = 11
            for m in range(12):
                if r["annualMonth"] in (None, m):
                    r["months"][m]["amount"] = v
        self.d["years"]["2020"] = dict(rows=[])
        self.assertEqual(summary(self.d, "2020", 0)["bills"], 0)
        self.assertEqual(
            sum(summary(self.d, self.y, i)["bills"] for i in range(12)),
            31799 * 12 + 4000,
        )
        self.assertEqual(
            summary(self.d, self.y, 0),
            dict(
                bills=31799,
                income=110000,
                after=78201,
                debt=30000,
                unknown=0,
                forecast=0,
            ),
        )
        self.rs[2]["months"][0]["amount"] = None
        self.assertEqual(summary(self.d, self.y, 0)["unknown"], 1)
        self.assertEqual(write(self.db, 0, self.d), 1)
        with self.assertRaises(Conflict):
            write(self.db, 0, self.d)
        dst = self.path.with_suffix(".bak")
        snapshot(self.path, dst)
        from contextlib import closing

        with closing(connect(dst)) as restored:
            self.assertEqual(read(restored), (1, self.d))
        self.assertEqual(
            preview(self.d, json.dumps(self.d).encode(), "json", "review")[0], self.d
        )

    def test_csv(self):
        csv = (
            export()
            + b"2024,2,Water,bill,0,29,cleared,,,,test\n2024,3,Water,bill,,2,forecast\n"
        )
        d, r = preview(self.d, csv, "csv", "review")
        self.assertTrue(r["ready"], r)
        self.assertEqual(summary(d, 2024, 1)["unknown"], 0)
        self.assertEqual(summary(d, 2024, 2)["unknown"], 1)
        self.assertFalse(preview(d, csv, "csv", "review")[1]["ready"])
        self.assertFalse(preview(d, csv, "csv", "skip")[1]["ready"])
        self.assertTrue(preview(d, csv, "csv", "replace")[1]["ready"])
        self.assertFalse(
            preview(d, csv.replace(b",0,", b",1.003,"), "csv", "replace")[1]["ready"]
        )
        self.assertFalse(
            preview(d, csv + b"2024,2,Water,bill,2\n", "csv", "replace")[1]["ready"]
        )
        b = dict(
            file=base64.b64encode(csv).decode(), policy="review", revision=0, ext="csv"
        )
        b["token"] = mutate(self.db, "/api/preview", b)["token"]
        with patch("server.backup", side_effect=OSError), self.assertRaises(OSError):
            mutate(self.db, "/api/import", b)
        with patch("server.backup"), patch(
            "server.write", side_effect=ValueError
        ), self.assertRaises(ValueError):
            mutate(self.db, "/api/import", b)
        self.assertEqual(
            self.db.execute("select count(*) from imports").fetchone()[0], 0
        )
        with patch("server.backup"):
            self.assertEqual(mutate(self.db, "/api/import", b)["revision"], 1)

    def test_single_bill_due_date(self):
        r = row("Water")
        r["day"] = 18
        r["months"][1]["date"] = 20
        r["months"][2]["amount"] = 1234
        self.rs.append(r)
        annual = row("Renewal")
        annual["day"] = 9
        annual["annualMonth"] = 11
        self.rs.append(annual)
        income = row("Pay 1", "income")
        income["day"] = 1
        income["months"][1]["date"] = 2
        self.rs.append(income)
        # Simulate a legacy SQLite body, with no schema migration.
        self.db.execute("update ledger set body=? where revision=0", (json.dumps(self.d),))
        rev, d = read(self.db)
        a, b, c = d["years"][self.y]["rows"]
        self.assertIsNone(a["day"])
        self.assertEqual([x["date"] for x in a["months"]], [18, 20] + [18]*10)
        self.assertEqual(a["months"][2]["amount"], 1234)
        self.assertEqual([x["date"] for x in b["months"]], [None]*11+[9])
        self.assertEqual((c["day"], c["months"][1]["date"]), (1, 2))
        a["months"][1]["date"] = None
        write(self.db, rev, d)
        self.assertIsNone(read(self.db)[1]["years"][self.y]["rows"][0]["months"][1]["date"])
        self.assertEqual(normalize_bill_dates(d), d)
        template = export().decode("utf-8-sig").splitlines()[0].split(",")
        self.assertIn("due_date", template)
        self.assertNotIn("due_day", template)
        for key in ("due_date", "due_day", "Due"):
            raw = ("year,month,name,kind,amount," + key +
                   "\n2024,1,Test,bill,1,18\n2024,2,Test,bill,2,20\n").encode()
            imported, report = preview(self.d, raw, "csv", "review")
            self.assertTrue(report["ready"], report)
            record = imported["years"]["2024"]["rows"][0]
            self.assertIsNone(record["day"])
            self.assertEqual([x["date"] for x in record["months"][:2]], [18, 20])
        roundtrip, report = preview(dict(schema=2, years={self.y: dict(rows=[])}, debts=[]), export(d), "csv", "review")
        self.assertTrue(report["ready"], report)
        self.assertEqual([x["date"] for x in roundtrip["years"][self.y]["rows"][0]["months"]], [18, None]+[18]*10)
        self.assertTrue(generate(d, int(self.y), 1).startswith(b"%PDF"))

    def test_workbook(self):
        f = io.BytesIO()
        w = openpyxl.Workbook()
        s = w.active
        s.title = "2024 Bills"
        s.append(["Bill", "Due", "January", "February", "Total"])
        s.append(["Water", 3, 0, 20, 21])
        s["D2"].fill = PatternFill("solid", fgColor="FF00FF")
        s["D2"].comment = openpyxl.comments.Comment("note", "Test")
        s.append(["Paycheck", 2, 700, 700, 1400])
        s.append(["Gross Bills", None, 0, 22])
        s = w.create_sheet("CC Tracker")
        s.append(["Account", "Balance", "Limit"])
        s.append(["Card", 100, 900])
        w.create_sheet("Averages")
        w.save(f)
        d, r = preview(self.d, f.getvalue(), "xlsx", "review")
        self.assertTrue(r["ready"], r)
        self.assertIn("mismatch", str(r))
        c = d["years"]["2024"]["rows"][0]["months"][1]
        self.assertEqual(
            (c["amount"], c["status"], c["note"]), (2000, "partial", "note")
        )
        self.assertEqual(d["debts"][0]["balance"], 10000)
        self.assertEqual(summary(d, 2024, 1)["income"], 70000)

    def test_link(self):
        def cmd(a, p, rev):
            return [
                str(uuid.uuid4()),
                "reserve-link/1",
                a,
                json.dumps(dict(year=int(self.y), month=12, **p)),
                rev,
                "2026-12-12T05:00:00Z",
            ]

        add = cmd("add_bill", dict(name="Water", day=3, amount=100), 0)
        first = process(self.db, add)
        self.assertEqual(first[1], "saved")
        self.assertEqual(process(self.db, add), first)
        self.assertEqual(
            process(
                self.db,
                cmd("status", dict(name="Water", status="cleared", amount=8556), 1),
            )[2],
            2,
        )
        self.assertEqual(process(self.db, cmd("summary", {}, 1))[5], "stale revision")
        self.assertEqual(process(self.db, cmd("summary", {}, 2))[1], "read")
        self.assertEqual(process(self.db, cmd("delete", {}, 2))[1], "rejected")
        self.assertEqual(process(self.db, ["bad"])[1], "rejected")
        rev, d = read(self.db)
        d["years"][self.y]["rows"].append(row("Water"))
        write(self.db, rev, d)
        self.assertEqual(
            process(self.db, cmd("amount", dict(name="Water", amount=0), 3))[5],
            "ambiguous or missing",
        )

    def test_installation_icons(self):
        from html.parser import HTMLParser

        class Links(HTMLParser):
            def __init__(self):
                super().__init__()
                self.links = {}

            def handle_starttag(self, tag, attrs):
                if tag == "link":
                    link = dict(attrs)
                    self.links[link["rel"]] = link

        server = serve("host:8443", "test", self.path, 0)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        icons = {n: f"https://verkoda.github.io/reserve-app/assets/icon-{n}.png"
                 for n in (180, 192, 512)}

        def fetch(path, authorized=True):
            conn = http.client.HTTPConnection(*server.server_address)
            self.addCleanup(conn.close)
            headers = {"Host": "host:8443"}
            if authorized:
                headers["Tailscale-User-Login"] = "test"
            conn.request("GET", path, headers=headers)
            response = conn.getresponse()
            self.assertEqual(response.status, 200 if authorized else 403)
            self.assertIn("no-store", response.getheader("Cache-Control"))
            policy = response.getheader("Content-Security-Policy").split("; ")
            self.assertIn("default-src 'self'", policy)
            self.assertIn("img-src 'self' " + " ".join(icons.values()), policy)
            return response.read()

        page = Links()
        page.feed(fetch("/").decode())
        touch = page.links["apple-touch-icon"]
        self.assertEqual((touch["sizes"], touch["href"]), ("180x180", icons[180]))
        manifest = page.links["manifest"]
        self.assertEqual(manifest["crossorigin"], "use-credentials")
        self.assertEqual(manifest["href"], "/manifest.webmanifest")
        fetch(manifest["href"], authorized=False)
        app = json.loads(fetch(manifest["href"]))
        self.assertEqual(app["start_url"], "/")
        self.assertEqual({i["sizes"]: i["src"] for i in app["icons"]},
                         {"192x192": icons[192], "512x512": icons[512]})

    def test_http(self):
        s = serve("host:8443", "test", self.path, 0)
        threading.Thread(target=s.serve_forever, daemon=True).start()
        self.addCleanup(s.server_close)
        self.addCleanup(s.shutdown)

        def get(path, method="GET", payload=None, **headers):
            c = http.client.HTTPConnection(*s.server_address)
            c.request(method, path, body=payload, headers={"Host": "host:8443", **headers})
            r = c.getresponse()
            body = r.read()
            c.close()
            self.assertIn("no-store", r.getheader("Cache-Control"))
            return r.status, body

        h = {"Tailscale-User-Login": "test"}
        self.assertEqual(get("/api/state")[0], 403)
        self.assertEqual(get("/api/notifications")[0], 403)
        self.assertEqual(get("/sw.js")[0], 403)
        self.assertEqual(get("/sw.js", **h)[0], 200)
        self.assertEqual(get("/api/notifications", **h)[0], 200)
        self.assertEqual(get("/api/notifications", "POST", Origin="https://evil", **h)[0], 403)
        status, state = get("/api/state", **h)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(state)["plans"], [])
        self.assertEqual(get("/api/plan", "POST", Origin="https://evil", **h)[0], 403)
        self.d["debts"] = [dict(id="http-example", name="HTTP example", balance=10000, payment=1000, limit=None, apr=0, history=[])]
        write(self.db, 0, self.d)
        body = dict(action="create", revision=1, name="HTTP scenario", budget=5000, start=dt.date.today().strftime("%Y-%m"), order=["http-example"])
        headers = {**h, "Origin": "https://host:8443", "X-Reserve": "1", "Content-Type": "application/json"}
        status, data = get("/api/plan", "POST", payload=json.dumps(body), **headers)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(data)["plans"][0]["budget"], 5000)
        self.assertEqual(get("/api/plan", "POST", payload=json.dumps(body), **headers)[0], 409)
        self.assertEqual(len(json.loads(get("/api/state", **h)[1])["plans"]), 1)
        self.assertEqual(get("/api/save", "POST", Origin="https://evil", **h)[0], 403)
        self.assertTrue(
            get("/calendar/" + self.y + "/1.pdf", **h)[1].startswith(b"%PDF")
        )
        saved = read(self.db)
        for kind in ("report", "ledger", "archive"):
            path = f"/annual/{self.y}/{kind}.pdf"
            self.assertEqual(get(path)[0], 403)
            status, pdf = get(path, **h)
            self.assertEqual(status, 200)
            self.assertTrue(pdf.startswith(b"%PDF"))
        self.assertEqual(get("/annual/1900/archive.pdf", **h)[0], 404)
        self.assertEqual(get("/annual/" + self.y + "/other.pdf", **h)[0], 404)
        self.assertEqual(read(self.db), saved)


    def test_debt_plan_persistence_and_revision(self):
        from plans import mutate_plan, list_plans
        a = dict(id="fiction-a", name="Example A", balance=100000, payment=10000, limit=200000, apr=25.0, history=[])
        b = dict(id="fiction-b", name="Example B", balance=50000, payment=5000, limit=None, apr=0.0, history=[])
        self.d["debts"] = [a, b]
        write(self.db, 0, self.d)
        original = self.db.execute("select body from ledger").fetchone()[0]
        start = dt.date.today().strftime("%Y-%m")
        body = dict(action="create", revision=1, name="Example scenario", budget=45000, start=start, order=[a["id"], b["id"]])
        result = mutate_plan(self.db, body)
        plan = result["plans"][0]
        self.assertEqual(result["revision"], 2)
        self.assertEqual(plan["accounts"][0]["balance"], 100000)
        self.assertEqual(plan["budget"], 45000)
        self.assertEqual(result["selectedPlan"], plan["id"])
        self.assertEqual(self.db.execute("select body from ledger").fetchone()[0], original)
        self.assertEqual(self.db.execute("pragma user_version").fetchone()[0], 1)
        with self.assertRaises(Conflict):
            mutate_plan(self.db, body)
        rev, data = read(self.db)
        data["debts"][0]["balance"] = 80000
        write(self.db, rev, data)
        self.assertEqual(list_plans(self.db)[0], plan)
        dst = self.path.with_suffix(".plans.bak")
        snapshot(self.path, dst)
        from contextlib import closing
        with closing(connect(dst)) as restored:
            self.assertEqual(list_plans(restored), [plan])
            self.assertEqual(read(restored)[1]["debts"][0]["balance"], 80000)
        migrate(self.path)
        self.assertEqual(list_plans(self.db), [plan])
        deleted = mutate_plan(self.db, dict(action="delete", revision=3, id=plan["id"]))
        self.assertEqual(deleted["revision"], 4)
        self.assertEqual(deleted["plans"], [])
        self.assertEqual(read(self.db)[1]["debts"][0]["balance"], 80000)

    def test_debt_plan_validation(self):
        from plans import mutate_plan, list_plans, make_plan
        self.d["debts"] = [dict(id="example", name="Example", balance=100000, payment=10000, limit=None, apr=20, history=[])]
        write(self.db, 0, self.d)
        body = dict(action="create", revision=1, name="Example", budget=30000, start=dt.date.today().strftime("%Y-%m"), order=["example"])
        for changes in (dict(budget=9999), dict(budget=True), dict(budget=10000.5), dict(order=["example","example"]), dict(order=["missing"]), dict(order=[]), dict(start="invalid"), dict(name=" ")):
            with self.assertRaises(ValueError):
                mutate_plan(self.db, {**body, **changes})
        self.assertEqual(read(self.db)[0], 1)
        self.assertEqual(list_plans(self.db), [])
        self.d["debts"][0]["apr"] = None
        with self.assertRaises(ValueError):
            make_plan(self.d, body)
        self.d["debts"][0]["apr"] = 0
        self.assertEqual(make_plan(self.d, body)["accounts"][0]["apr"], 0)
        for i in range(6):
            mutate_plan(self.db, {**body, "revision": i+1})
        with self.assertRaises(ValueError):
            mutate_plan(self.db, {**body, "revision": 7})
        self.assertEqual(read(self.db)[0], 7)
        self.assertEqual(len(list_plans(self.db)), 6)

    def test_rotation(self):
        names = [
            (dt.date(2024, 1, 1) + dt.timedelta(days=i)).strftime("%Y%m%d")
            for i in range(365)
        ]
        kept = retain(names)
        self.assertTrue(set(names[-7:]) <= kept)
        self.assertEqual(len({n[:6] for n in kept}), 6)
        self.assertEqual(retain(names[:1]), set(names[:1]))

    def test_adaptive_calendar(self):
        for i in range(6):
            r = row("Fictional bill " + str(i), "income" if i == 5 else "bill")
            r["day"] = 1
            r["months"][11]["amount"] = 10000
            self.rs.append(r)
        r = row("Undated test")
        self.rs.append(r)
        content = adaptive_calendar(self.d, int(self.y), 11)
        self.assertIsNotNone(content)
        self.assertIn(b"/Count 1", content)
        self.assertIn(b"/Author (RESERVE)", content)
        self.assertTrue(generate(self.d, int(self.y), 11).startswith(b"%PDF"))
        for i in range(100):
            r = row("Very busy day " + str(i))
            r["day"] = 1
            self.rs.append(r)
        self.assertIsNone(adaptive_calendar(self.d, int(self.y), 11))
        overflow = generate(self.d, int(self.y), 11)
        self.assertTrue(overflow.startswith(b"%PDF"))
        self.assertIn(b"/Author (RESERVE)", overflow)

    def test_notification_rules_and_deduplication(self):
        from notifications import due_autodrafts, due_events, DEFAULTS, CENTRAL, deliver, settings
        day = dt.date(2027, 1, 15)
        rows = []
        for name, method, status, amount, include, renewal, due in (
            ("A", "auto", "unmarked", 1299, True, None, 15),
            ("B", "auto", "forecast", None, True, 0, 15),
            ("Cleared", "auto", "cleared", 100, True, None, 15),
            ("Manual", "manual", "unmarked", 100, True, None, 15),
            ("Detail", "auto", "unmarked", 100, False, None, 15),
            ("Zero", "auto", "unmarked", 0, True, None, 15),
            ("Other month", "auto", "unmarked", 100, True, 1, 15),
            ("Tomorrow", "auto", "unmarked", 100, True, None, 16),
        ):
            r = row(name)
            r.update(method=method, include=include, annualMonth=renewal)
            r["months"][0].update(date=due, status=status, amount=amount)
            rows.append(r)
        ledger = {"years": {"2027": {"rows": rows}}, "debts": []}
        self.assertEqual(due_autodrafts(ledger, day), [("A",1299),("B",None)])
        now = dt.datetime(2027,1,15,7,tzinfo=CENTRAL)
        p = {**DEFAULTS, "day":15}
        events = list(due_events(ledger, now, p))
        self.assertEqual(len(events),1)
        self.assertNotIn("12.99",events[0][1]["body"])
        details = list(due_events(ledger,now,{**p,"details":True}))[0][1]["body"]
        self.assertIn("$12.99",details)
        self.assertIn("amount unknown",details)
        self.assertEqual(len(list(due_events(ledger,now.replace(hour=9),p))),2)
        self.assertEqual(list(due_events(ledger,now.replace(hour=15),p)),[])
        self.assertEqual(list(due_events(ledger,now,{**p,"auto":False})),[])
        with self.assertRaises(ValueError):
            settings({**p,"hour":True})
        sub={"endpoint":"https://web.push.apple.com/example","keys":{}}
        ident="a"*36
        self.db.execute("insert into push_devices(id,endpoint,subscription,prefs) values(?,?,?,?)",(ident,sub["endpoint"],json.dumps(sub),json.dumps(p)))
        calls=[]
        def fake(sub, message, conf, ttl):
            calls.append(message)
            return "accepted"
        # The pure eligibility fixture intentionally includes a malformed annual
        # month; persist only schema-valid rows for the claim test.
        self.d["years"]["2027"]={"rows":[r for r in rows if r["annualMonth"] in (None,0)]}
        write(self.db,self.rev,self.d)
        before=read(self.db)
        self.assertEqual(deliver(self.db,ident,sub,*events[0],{},fake,now=int(now.timestamp())),"accepted")
        self.assertEqual(deliver(self.db,ident,sub,*events[0],{},fake,now=int(now.timestamp())),"duplicate")
        self.assertEqual(len(calls),1)
        self.assertEqual(read(self.db),before)

    def test_notification_preferences_revalidated_at_claim(self):
        from notifications import CENTRAL, DEFAULTS, tick
        from contextlib import closing
        now=dt.datetime(2027,1,15,9,tzinfo=CENTRAL)
        bill=row("Fictional private bill")
        bill["method"]="auto"
        bill["months"][0].update(date=15,amount=12345)
        self.d["years"]["2027"]={"rows":[bill]}
        write(self.db,self.rev,self.d)
        before=read(self.db)
        p={**DEFAULTS,"day":15,"details":True}
        ids=["a"*36,"b"*36]
        subs=[{"endpoint":"https://web.push.apple.com/"+i,"keys":{}} for i in ids]
        for change, expected in (
            ("disable_auto",["debt"]),
            ("hide_details",["auto","debt"]),
            ("disable_debt",["auto"]),
            ("hour",["debt"]),
            ("day",["auto"]),
            ("remove",[]),
            ("replace",[]),
            ("replace_keys",[]),
        ):
            with self.subTest(change=change):
                self.db.execute("delete from push_devices")
                self.db.execute("delete from push_delivery")
                for ident,sub in zip(ids,subs):
                    self.db.execute("insert into push_devices(id,endpoint,subscription,prefs) values(?,?,?,?)",(ident,sub["endpoint"],json.dumps(sub),json.dumps(p)))
                calls=[]
                def fake(sub,message,conf,ttl):
                    self.assertFalse(self.db.in_transaction)
                    calls.append((sub["endpoint"],message))
                    if len(calls)==1:
                        with closing(connect(self.path)) as other:
                            if change=="remove":
                                other.execute("delete from push_devices where id=?",(ids[1],))
                            elif change in ("replace","replace_keys"):
                                new={**subs[1],"keys":{"changed":"true"}}
                                if change=="replace":
                                    new["endpoint"]="https://web.push.apple.com/new"
                                other.execute("update push_devices set endpoint=?,subscription=? where id=?",(new["endpoint"],json.dumps(new),ids[1]))
                            else:
                                updated={**p}
                                k,v={"disable_auto":("auto",False),"hide_details":("details",False),"disable_debt":("debt",False),"hour":("hour",10),"day":("day",16)}[change]
                                updated[k]=v
                                other.execute("update push_devices set prefs=? where id=?",(json.dumps(updated),ids[1]))
                    return "accepted"
                tick(self.db,now,{"test":True},fake)
                second=[m for endpoint,m in calls if endpoint==subs[1]["endpoint"]]
                self.assertEqual([m["tag"].split("-")[0] for m in second],expected)
                if change=="hide_details":
                    self.assertNotIn("Fictional private bill",second[0]["body"])
                    self.assertNotIn("123.45",second[0]["body"])
                    self.assertIn("1 automatic payment",second[0]["body"])
                    # Re-enable details after the first claim; no repeat.
                    self.db.execute("update push_devices set prefs=? where id=?",(json.dumps(p),ids[1]))
                    count=len(calls)
                    tick(self.db,now,{"test":True},fake)
                    self.assertEqual(len(calls),count)
                self.assertEqual(read(self.db),before)

    def test_notification_test_cooldown_across_identity_changes(self):
        from notifications import DEFAULTS, change, cooldown_digests
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives import serialization
        public=ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(serialization.Encoding.X962,serialization.PublicFormat.UncompressedPoint)
        enc=lambda b:base64.urlsafe_b64encode(b).decode().rstrip("=")
        subs=[{"endpoint":"https://web.push.apple.com/"+str(i),"keys":{"p256dh":enc(public),"auth":enc(b"x"*16)}} for i in range(3)]
        a,b,c,d=("a"*36,"b"*36,"c"*36,"d"*36)
        before=read(self.db)
        calls=[]
        def fake(sub,message,conf,ttl):
            self.assertFalse(self.db.in_transaction)
            self.assertEqual(ttl,120)
            calls.append(sub["endpoint"])
            return "accepted"
        def act(at,action,ident,sub=None):
            body=dict(action=action,id=ident)
            if sub is not None:
                body.update(subscription=sub,prefs=DEFAULTS)
            with patch("notifications.time.time",return_value=at),patch("notifications.transport_config",return_value={"public":"fictional"}),patch("notifications.send_push",side_effect=fake):
                return change(self.db,body)
        def blocked(at,ident):
            with self.assertRaisesRegex(ValueError,"Wait 60 seconds"):
                act(at,"test",ident)
        act(1000,"enable",a,subs[0])
        self.assertEqual(act(1000,"test",a)["testResult"],"accepted")
        blocked(1001,a)
        blocked(1059,a)
        self.assertEqual(act(1060,"test",a)["testResult"],"accepted")
        act(1061,"enable",b,subs[0])
        blocked(1061,b)
        self.assertEqual(self.db.execute("select last_test from push_devices where id=?",(b,)).fetchone()[0],1060)
        self.assertEqual(self.db.execute("select result from push_delivery where device=? and event='test:1000'",(b,)).fetchone(),("accepted",))
        self.assertEqual(self.db.execute("select result from push_delivery where device=? and event='test:1060'",(b,)).fetchone(),("accepted",))
        # Target already exists and has a more recent cooldown and receipt.
        act(1065,"enable",c,subs[1])
        self.assertEqual(act(1065,"test",c)["testResult"],"accepted")
        act(1066,"enable",c,subs[0])
        blocked(1124,c)
        self.assertEqual(self.db.execute("select last_test from push_devices where id=?",(c,)).fetchone()[0],1065)
        self.assertEqual(self.db.execute("select count(*) from push_delivery where device=?",(c,)).fetchone()[0],3)
        # Disable/re-enable with the same endpoint but a new UUID.
        act(1124,"disable",c)
        self.assertIsNone(self.db.execute("select endpoint from push_devices where id=?",(c,)).fetchone())
        act(1124,"enable",d,subs[0])
        blocked(1124,d)
        self.assertEqual(act(1125,"test",d)["testResult"],"accepted")
        # Same device, changed endpoint after unsubscribe: device digest survives.
        act(1126,"disable",d)
        act(1126,"enable",d,subs[2])
        blocked(1184,d)
        self.assertEqual(act(1185,"test",d)["testResult"],"accepted")
        self.assertEqual(len(calls),5)
        stored=self.db.execute("select digest,tested from push_test_cooldown").fetchall()
        self.assertEqual(set(key for key,_ in stored),set(cooldown_digests(d,subs[2]["endpoint"])))
        self.assertTrue(all(len(key)==64 and tested==1185 for key,tested in stored))
        self.assertEqual(read(self.db),before)

    def test_notification_inflight_expiry_does_not_remove_replacement(self):
        from notifications import DEFAULTS,deliver
        from contextlib import closing
        ident="a"*36
        sub={"endpoint":"https://web.push.apple.com/example","keys":{"old":"true"}}
        replacement={**sub,"keys":{"new":"true"}}
        self.db.execute("insert into push_devices(id,endpoint,subscription,prefs) values(?,?,?,?)",(ident,sub["endpoint"],json.dumps(sub),json.dumps(DEFAULTS)))
        def fake(sub,message,conf,ttl):
            with closing(connect(self.path)) as other:
                other.execute("update push_devices set subscription=? where id=?",(json.dumps(replacement),ident))
            return "expired"
        self.assertEqual(deliver(self.db,ident,sub,"test:1000",{"body":"test"},{},fake,now=1000),"expired")
        self.assertEqual(json.loads(self.db.execute("select subscription from push_devices where id=?",(ident,)).fetchone()[0]),replacement)

    def test_notification_expansion_rules(self):
        from notifications import CENTRAL, DEFAULTS, LEGACY_DEFAULTS, EXTRA_DEFAULTS, ACTIVE_CATEGORIES, settings, event_key, extra_event, tick
        # Existing subscriptions do not silently opt in to new reminders.
        self.assertEqual(settings(LEGACY_DEFAULTS),DEFAULTS)
        self.assertTrue(all(not settings(LEGACY_DEFAULTS)[k] for k in EXTRA_DEFAULTS))
        with self.assertRaises(ValueError):
            settings({**DEFAULTS,"health":1})
        p={**DEFAULTS,**dict.fromkeys(EXTRA_DEFAULTS,True),"auto":False,"debt":False}
        def bill(name,month,day,amount,status="unmarked",annual=False,include=True):
            r=row(name)
            r["annualMonth"]=month if annual else None
            r["include"]=include
            r["months"][month].update(date=day,amount=amount,status=status)
            return r
        self.d["years"]["2026"]={"rows":[bill("Private past",11,20,5000,"partial"),bill("Cleared",11,21,5000,"cleared"),bill("Pending",11,22,5000,"pending"),bill("Forecast",11,23,5000,"forecast"),bill("Moved",11,24,5000,"moved"),bill("Upcoming Dec",11,30,5000),bill("Excluded",11,20,5000,include=False)]}
        self.d["years"]["2027"]={"rows":[bill("Private renewal",0,4,12345,annual=True),bill("Upcoming Jan",0,2,1000),bill("Zero",0,2,0),bill("Unknown",0,3,None)]}
        write(self.db,self.rev,self.d)
        before=read(self.db)
        ledger=before[1]
        now=dt.datetime(2026,12,28,9,tzinfo=CENTRAL) # Monday and three days before month end
        self.assertEqual(event_key("upcoming",now,p),"upcoming:2026-12-28")
        self.assertEqual(event_key("reconcile",now,p),"reconcile:2026-12")
        self.assertIsNone(event_key("upcoming",now+dt.timedelta(days=1),p))
        self.assertIsNone(event_key("reconcile",now+dt.timedelta(days=1),p))
        self.assertIn("1 scheduled bill(s)",extra_event(ledger,"overdue",now,p)["body"])
        self.assertIn("3 tracked bill(s)",extra_event(ledger,"upcoming",now,p)["body"])
        self.assertIn("1 tracked annual renewal(s)",extra_event(ledger,"renewal",now,p)["body"])
        self.assertIn("5 tracked bill(s)",extra_event(ledger,"reconcile",now,p)["body"])
        self.assertNotIn("Private renewal",extra_event(ledger,"renewal",now,p)["body"])
        self.assertIn("Private renewal",extra_event(ledger,"renewal",now,{**p,"details":True})["body"])
        self.assertIn("$123.45",extra_event(ledger,"renewal",now,{**p,"details":True})["body"])
        self.assertEqual(event_key("reconcile",dt.datetime(2028,2,26,9,tzinfo=CENTRAL),p),"reconcile:2028-02")
        ident="a"*36
        sub={"endpoint":"https://web.push.apple.com/example","keys":{}}
        self.db.execute("insert into push_devices(id,endpoint,subscription,prefs) values(?,?,?,?)",(ident,sub["endpoint"],json.dumps(sub),json.dumps(p)))
        sent=[]
        def fake(sub,message,conf,ttl):
            self.assertFalse(self.db.in_transaction)
            sent.append(message)
            return "accepted"
        tick(self.db,now,{"fictional":True},fake)
        expected=[k for k in ("overdue","upcoming","renewal","reconcile") if k in ACTIVE_CATEGORIES]
        self.assertEqual([x["tag"].split("-")[0] for x in sent],expected)
        tick(self.db,now,{"fictional":True},fake)
        self.assertEqual(len(sent),len(expected))
        self.assertEqual(read(self.db),before)

    def test_notification_health_alerts(self):
        from notifications import CENTRAL, DEFAULTS, ACTIVE_CATEGORIES, health_message, tick
        now=dt.datetime(2026,12,28,9,tzinfo=CENTRAL)
        state=Path(self.tmp.name)
        file=state/"reserve-backup.json"
        before=read(self.db)
        self.assertIn("unavailable",health_message(self.db,"backup",now,state)["body"])
        file.write_text(json.dumps({"result":"verified","verified":now.isoformat()}))
        self.assertIsNone(health_message(self.db,"backup",now,state))
        self.assertIsNone(health_message(self.db,"integrity",now,state))
        file.write_text(json.dumps({"result":"verified","verified":(now-dt.timedelta(hours=37)).isoformat()}))
        self.assertIn("36 hours",health_message(self.db,"backup",now,state)["body"])
        file.write_text(json.dumps({"result":"failed FictionalPrivateException"}))
        sub={"endpoint":"https://web.push.apple.com/example","keys":{}}
        ident="a"*36
        prefs={**DEFAULTS,"auto":False,"debt":False,"health":True}
        self.db.execute("insert into push_devices(id,endpoint,subscription,prefs) values(?,?,?,?)",(ident,sub["endpoint"],json.dumps(sub),json.dumps(prefs)))
        calls=[]
        def fake(sub,message,conf,ttl):
            self.assertFalse(self.db.in_transaction)
            calls.append(message)
            return "accepted"
        tick(self.db,now,{"fictional":True},fake,state=state)
        tick(self.db,now+dt.timedelta(minutes=15),{"fictional":True},fake,state=state)
        self.assertEqual(len(calls),1 if "backup" in ACTIVE_CATEGORIES else 0)
        if calls:
            self.assertIn("failed",calls[0]["body"])
            self.assertNotIn("FictionalPrivateException",calls[0]["body"])
        self.assertEqual(read(self.db),before)

    def test_notification_mixed_version_preference_writes(self):
        from notifications import DEFAULTS, LEGACY_DEFAULTS, EXTRA_DEFAULTS, change
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives import serialization
        public=ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(serialization.Encoding.X962,serialization.PublicFormat.UncompressedPoint)
        enc=lambda b:base64.urlsafe_b64encode(b).decode().rstrip("=")
        sub={"endpoint":"https://web.push.apple.com/example","keys":{"p256dh":enc(public),"auth":enc(b"x"*16)}}
        replacement={**sub,"keys":{**sub["keys"],"auth":enc(b"y"*16)}}
        unrelated={**sub,"endpoint":"https://web.push.apple.com/unrelated"}
        a,b,c=("a"*36,"b"*36,"c"*36)
        all_on={**DEFAULTS,**dict.fromkeys(EXTRA_DEFAULTS,True),"details":True}
        before=read(self.db)
        def act(action,ident,prefs,subscription=None):
            body=dict(action=action,id=ident,prefs=prefs)
            if subscription is not None:
                body["subscription"]=subscription
            with patch("notifications.transport_config",return_value={"public":"fictional"}):
                return change(self.db,body)
        def stored(ident):
            return json.loads(self.db.execute("select prefs from push_devices where id=?",(ident,)).fetchone()[0])
        act("enable",a,all_on,sub)
        for action in ("enable","prefs"):
            with self.subTest(action=action):
                args=(sub,) if action=="enable" else ()
                act(action,a,all_on,*args)
                act(action,a,{**LEGACY_DEFAULTS,"day":9},*args)
                self.assertEqual(stored(a),{**all_on,**LEGACY_DEFAULTS,"day":9,**dict.fromkeys(EXTRA_DEFAULTS,True)})
                for flag in EXTRA_DEFAULTS:
                    act(action,a,{**LEGACY_DEFAULTS,flag:False},*args)
                    self.assertFalse(stored(a)[flag])
                self.assertTrue(all(not stored(a)[k] for k in EXTRA_DEFAULTS))
        act("enable",a,all_on,sub)
        act("enable",b,LEGACY_DEFAULTS,unrelated)
        self.assertEqual(stored(b),DEFAULTS)
        # Same UUID, changed encryption identity is a fresh registration.
        act("enable",a,LEGACY_DEFAULTS,replacement)
        self.assertEqual(stored(a),DEFAULTS)
        act("enable",a,all_on,replacement)
        # New UUID, even on same endpoint, cannot inherit undisclosed opt-ins.
        act("enable",c,LEGACY_DEFAULTS,replacement)
        self.assertEqual(stored(c),DEFAULTS)
        self.assertIsNone(self.db.execute("select id from push_devices where id=?",(a,)).fetchone())
        self.assertEqual(read(self.db),before)

    def test_notification_inflight_receipt_identity_transfer(self):
        from notifications import DEFAULTS, change, deliver
        from contextlib import closing
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives import serialization
        public=ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(serialization.Encoding.X962,serialization.PublicFormat.UncompressedPoint)
        enc=lambda b:base64.urlsafe_b64encode(b).decode().rstrip("=")
        sub={"endpoint":"https://web.push.apple.com/example","keys":{"p256dh":enc(public),"auth":enc(b"x"*16)}}
        replacement={**sub,"keys":{**sub["keys"],"auth":enc(b"y"*16)}}
        a,b=("a"*36,"b"*36)
        before=read(self.db)
        for result in ("accepted","failed","expired"):
            for new_sub in (sub,replacement):
                with self.subTest(result=result,replaced=new_sub!=sub):
                    self.db.execute("delete from push_devices")
                    self.db.execute("delete from push_delivery")
                    self.db.execute("insert into push_devices(id,endpoint,subscription,prefs) values(?,?,?,?)",(a,sub["endpoint"],json.dumps(sub),json.dumps(DEFAULTS)))
                    def fake(sub,message,conf,ttl):
                        self.assertFalse(self.db.in_transaction)
                        with closing(connect(self.path)) as other,patch("notifications.transport_config",return_value={"public":"fictional"}):
                            change(other,dict(action="enable",id=b,subscription=new_sub,prefs=DEFAULTS))
                        return result
                    self.assertEqual(deliver(self.db,a,sub,"test:1000",{"body":"test"},{},fake,now=1000),result)
                    receipts=self.db.execute("select device,result,claim_id from push_delivery order by device").fetchall()
                    self.assertEqual([x[:2] for x in receipts],[(a,result),(b,result)])
                    self.assertTrue(receipts[0][2])
                    self.assertEqual(receipts[0][2],receipts[1][2])
                    found=self.db.execute("select subscription,last_result from push_devices where id=?",(b,)).fetchone()
                    if result=="expired" and new_sub==sub:
                        self.assertIsNone(found)
                    else:
                        self.assertEqual(json.loads(found[0]),new_sub)
                        self.assertEqual(found[1],result if new_sub==sub else None)
                    self.assertEqual(read(self.db),before)
        # A receipt collision must not finalize the target's independent claim.
        self.db.execute("delete from push_devices")
        self.db.execute("delete from push_delivery")
        self.db.execute("insert into push_devices(id,endpoint,subscription,prefs) values(?,?,?,?)",(a,sub["endpoint"],json.dumps(sub),json.dumps(DEFAULTS)))
        self.db.execute("insert into push_delivery(device,event,created,result,claim_id) values(?,?,?,?,?)",(b,"test:1000",1000,"claimed","independent"))
        def collide(sub,message,conf,ttl):
            with closing(connect(self.path)) as other,patch("notifications.transport_config",return_value={"public":"fictional"}):
                change(other,dict(action="enable",id=b,subscription=sub,prefs=DEFAULTS))
            return "accepted"
        self.assertEqual(deliver(self.db,a,sub,"test:1000",{"body":"test"},{},collide,now=1000),"accepted")
        self.assertEqual(self.db.execute("select result,claim_id from push_delivery where device=?",(b,)).fetchone(),("claimed","independent"))
        self.assertEqual(read(self.db),before)

    def test_notification_claim_migration_and_legacy_mode(self):
        from notifications import CENTRAL, DEFAULTS, LEGACY_DEFAULTS, EXTRA_DEFAULTS, ACTIVE_CATEGORIES, tick
        # Recreate the exact pre-expansion receipt table in a temporary database.
        self.db.execute("drop table push_delivery")
        self.db.execute("create table push_delivery(device text not null,event text not null,created integer not null,result text not null,primary key(device,event))")
        self.db.execute("insert into push_delivery values(?,?,?,?)",("a"*36,"test:1000",1000,"accepted"))
        before=read(self.db)
        migrate(self.path)
        migrate(self.path)
        self.assertEqual(self.db.execute("select result,claim_id from push_delivery").fetchone(),("accepted",None))
        self.assertEqual(read(self.db),before)
        # Mixed settings remain valid even with only legacy delivery enabled.
        now=dt.datetime(2027,1,4,9,tzinfo=CENTRAL)
        r=row("Fictional overdue")
        r["months"][0].update(date=2,amount=1000)
        self.d["years"]["2027"]={"rows":[r]}
        write(self.db,self.rev,self.d)
        before=read(self.db)
        a,b=("a"*36,"b"*36)
        p={**DEFAULTS,**dict.fromkeys(EXTRA_DEFAULTS,True),"day":4}
        for ident,prefs in ((a,{**LEGACY_DEFAULTS,"day":4}),(b,p)):
            sub={"endpoint":"https://web.push.apple.com/"+ident,"keys":{}}
            self.db.execute("insert into push_devices(id,endpoint,subscription,prefs) values(?,?,?,?)",(ident,sub["endpoint"],json.dumps(sub),json.dumps(prefs)))
        original=self.db.execute("select id,subscription,prefs from push_devices order by id").fetchall()
        sent=[]
        def fake(sub,message,conf,ttl):
            sent.append(message["tag"])
            return "accepted"
        with patch("notifications.ACTIVE_CATEGORIES",("auto","debt")):
            tick(self.db,now,{"test":True},fake)
            tick(self.db,now,{"test":True},fake)
        self.assertEqual(sent,["debt-2027-01","debt-2027-01"])
        self.assertEqual(self.db.execute("select id,subscription,prefs from push_devices order by id").fetchall(),original)
        self.assertEqual(read(self.db),before)

    def test_notification_endpoint_validation(self):
        from notifications import subscription
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives import serialization
        public=ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(serialization.Encoding.X962,serialization.PublicFormat.UncompressedPoint)
        enc=lambda b:base64.urlsafe_b64encode(b).decode().rstrip("=")
        sub={"endpoint":"https://web.push.apple.com/example","keys":{"p256dh":enc(public),"auth":enc(b"x"*16)}}
        self.assertEqual(subscription(sub),sub)
        for endpoint in ("http://web.push.apple.com/a","https://web.push.apple.com.evil.test/a","https://web.push.apple.com@127.0.0.1/a","https://web.push.apple.com:444/a","https://127.0.0.1/a"):
            with self.assertRaises(ValueError):
                subscription({**sub,"endpoint":endpoint})

    def test_busy(self):
        for i in range(50):
            r = row("Long fictional subscription " + str(i))
            r["day"] = 3
            self.rs.append(r)
        self.assertTrue(generate(self.d, int(self.y), 0).startswith(b"%PDF"))
