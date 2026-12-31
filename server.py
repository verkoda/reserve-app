from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from contextlib import closing
import base64, json, os, re, socket, shutil, mimetypes, datetime as dt, hashlib
from core import connect, read, write, guard, check, Conflict, DB
from transfer import preview, export
from plans import list_plans, mutate_plan
from calendar_pdf import generate
from annual_pdf import generate_annual
from notifications import public_status, change as change_notifications, run_scheduler

ROOT = Path(__file__).resolve().parent
VERSION = (ROOT / "VERSION").read_text().split()[0]
STATE = Path(os.environ.get("RESERVE_STATE", "/opt/reserve"))


def load(p):
    try:
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return {}


def system():
    mount = Path(os.environ.get("RESERVE_MOUNT", "/mnt/household"))
    free = None
    try:
        device = Path("/dev/disk/by-uuid") / (STATE / "uuid").read_text().strip()
        if mount.is_mount() and mount.stat().st_dev == device.stat().st_rdev:
            free = shutil.disk_usage(mount).free
    except OSError:
        pass
    return dict(
        usb=free,
        backup=load(STATE / "reserve-backup.json"),
        forge=load(STATE / "forge-backup.json"),
        deploy=load(STATE / "deploy.json"),
        link=load(DB.parent / "link.json"),
    )


def backup():
    if "RESERVE_STATE" in os.environ:
        import subprocess

        subprocess.run(
            ["/usr/bin/python3", "-B", str(STATE / "ops/backup.py"), "import"],
            check=True,
            timeout=120,
        )
        return
    with socket.socket(socket.AF_UNIX) as s:
        s.settimeout(120)
        s.connect("/run/reserve-import.sock")
        if s.makefile().readline().strip() != "verified":
            raise OSError()


def mutate(db, path, body):
    rev, d = read(db)
    guard(rev, body["revision"])
    if path == "/api/save":
        new = body["data"]
        check(set(d["years"]) <= set(new["years"]), "Missing historical year")
        old = {b["id"]: b for b in d["debts"]}
        for b in new["debts"]:
            previous = old.get(b["id"], {})
            b["history"] = previous.get("history", [])
            if previous.get("balance") != b["balance"]:
                b["history"].append([dt.date.today().isoformat(), b["balance"]])
    else:
        raw = base64.b64decode(body["file"], validate=True)
        new, report = preview(d, raw, body["ext"], body["policy"])
        token = hashlib.sha256(
            raw + json.dumps([body["policy"], body["ext"], rev]).encode()
        ).hexdigest()
        if path == "/api/preview":
            return dict(report=report, token=token)
        check(
            report["ready"] and body["token"] == token, "Preview must be resolved first"
        )
        backup()
    with db:
        db.execute("begin immediate")
        guard(read(db)[0], rev)
        if path == "/api/import":
            db.execute(
                "insert into imports values(?,?,?)", (rev + 1, raw, json.dumps(report))
            )
        revision = write(db, rev, new)
        plans = list_plans(db)
    return dict(revision=revision, data=new, plans=plans)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, body, kind="application/json", status=200):
        if type(body) != bytes:
            body = json.dumps(body, allow_nan=False).encode()
        self.send_response(status)
        csp = "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
        # Installers may fetch icons without the Access cookie. Only these
        # public PNGs may load off-origin, and only as images.
        if kind.startswith("text/html") or self.path == "/manifest.webmanifest":
            csp += "; img-src 'self' " + " ".join(
                f"https://verkoda.github.io/reserve-app/assets/icon-{size}.png"
                for size in (180, 192, 512)
            )
        if kind.startswith("text/html"):
            # Permit only the exact embedded critical style, not arbitrary inline CSS.
            critical = re.search(rb'<style id="startup-critical">(.*?)</style>', body, re.S)
            if critical:
                digest = base64.b64encode(hashlib.sha256(critical.group(1)).digest()).decode("ascii")
                csp += "; style-src 'self' 'sha256-" + digest + "'"
        for k, v in {
            "Content-Type": kind,
            "Content-Length": str(len(body)),
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": csp,
        }.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def process(self):
        path = self.path
        post = self.command == "POST"
        h = self.headers
        host = self.server.host
        access = getattr(self.server, "access", None)
        scope = ""
        period_scope = "owner"
        health = (not access and path == "/health" and not post
                  and h.get_all("Host") == ["127.0.0.1:8775"])
        if not health:
            if (
                h.get_all("Host") != [host]
                or (h.get("Sec-Fetch-Site") == "cross-site" and not (
                    access and not post and h.get("Sec-Fetch-Mode") == "navigate"
                    and path in ("/", "/index.html", "/?fresh=1")))
                or (post or "Origin" in h)
                and h.get_all("Origin") != ["https://" + host]
                or post
                and (
                    h.get_all("X-Reserve") != ["1"]
                    or h.get_content_type() != "application/json"
                )
            ):
                return self.send({}, status=403)
            if access:
                identity = access.authenticate(h)
                if not identity:
                    return self.send({}, status=403)
                scope, period_scope = identity
            elif (h.get_all("Tailscale-User-Login") != [self.server.owner]
                  or "Cf-Access-Jwt-Assertion" in h or "Cf-Access-Authenticated-User-Email" in h):
                return self.send({}, status=403)
            if (STATE / "maintenance").exists():
                return self.send(dict(error="Updating"), status=503)
        # Explicit fresh navigation bypasses the static worker cache; auth and
        # maintenance checks above still apply.
        if not post and path == "/?fresh=1":
            path = "/index.html"
        # Version queries are permitted only for the explicitly allowlisted
        # static shell, never for API, exports or authorization checks.
        if not post and "?" in path:
            static_path, query = path.split("?", 1)
            if re.fullmatch(
                r"/(index\.html|style\.css|app\.js|assets/((?:reserve-icon|patina-glass)\.svg|blackened-copper\.png|icon-(180|192|512)\.png|(?:manrope|inter)\.ttf))",
                static_path,
            ):
                if query != "v=" + VERSION:
                    return self.send({}, status=404)
                path = static_path
        if path == "/":
            path = "/index.html"
        if not post and re.fullmatch(
            r"/(index\.html|style\.css|app\.js|sw\.js|manifest\.webmanifest|assets/((?:reserve-icon|patina-glass)\.svg|blackened-copper\.png|icon-(180|192|512)\.png|(?:manrope|inter)\.ttf))",
            path,
        ):
            return self.send(
                (ROOT / path[1:]).read_bytes(),
                "font/ttf" if path.endswith(".ttf") else mimetypes.guess_type(path)[0] or "application/manifest+json",
            )
        with closing(connect(self.server.database)) as db:
            info = dict(commit=ROOT.name, version=VERSION)
            if path == "/api/notifications":
                if not post:
                    return self.send(public_status(db, scope))
                size = int(h["Content-Length"])
                check(0 < size <= 8192, "Notification request too large")
                return self.send(change_notifications(db, json.loads(self.rfile.read(size)), scope))
            if post and path == "/api/plan":
                size = int(h["Content-Length"])
                check(0 < size <= 32000, "Plan request too large")
                return self.send(mutate_plan(db, json.loads(self.rfile.read(size))))
            if post and path in ("/api/save", "/api/import", "/api/preview"):
                size = int(h["Content-Length"])
                check(0 < size <= 16000000, "File too large")
                body = json.loads(self.rfile.read(size))
                return self.send(mutate(db, path, body))
            if post:
                return self.send({}, status=404)
            if path == "/api/version":
                return self.send(
                    dict(
                        **info,
                        preferenceScope=period_scope,
                        revision=db.execute("select revision from ledger").fetchone()[0]
                    )
                )
            if health or path in ("/api/system", "/api/state"):
                check(
                    db.execute("pragma quick_check").fetchone() == ("ok",),
                    "Integrity failure",
                )
                if health:
                    return self.send(info)
                with db:
                    db.execute("begin")
                    rev, d = read(db)
                    plans = list_plans(db) if path.endswith("state") else None
                return self.send(
                    dict(
                        **info,
                        preferenceScope=period_scope,
                        revision=rev,
                        system=system(),
                        data=d if path.endswith("state") else None,
                        plans=plans,
                    )
                )
            if path in ("/ledger.csv", "/template.csv"):
                return self.send(
                    export(read(db)[1] if path == "/ledger.csv" else None),
                    "text/csv; charset=utf-8",
                )
            annual = re.fullmatch(r"/annual/([0-9]{4})/(report|ledger|archive)\.pdf", path)
            if annual:
                _, data = read(db)
                if annual[1] not in data["years"]:
                    return self.send({}, status=404)
                return self.send(generate_annual(data, int(annual[1]), annual[2]), "application/pdf")
            match = re.fullmatch(r"/calendar/(\d{4})/(1[012]|[1-9])\.pdf", path)
            if match:
                return self.send(
                    generate(read(db)[1], int(match[1]), int(match[2]) - 1),
                    "application/pdf",
                )
            self.send({}, status=404)

    def do_GET(self):
        self.connection.settimeout(130)
        try:
            self.process()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Conflict:
            self.send(
                dict(error="Another device saved first. Reload before reapplying."),
                status=409,
            )
        except ValueError as e:
            self.send(dict(error=str(e)[:180]), status=400)
        except (KeyError, IndexError, TypeError, AttributeError):
            self.send(dict(error="Check required fields and file format."), status=400)
        except Exception as e:
            print(type(e).__name__, flush=True)
            self.send(
                dict(error="Request failed. Check database, upload and backup status."),
                status=503,
            )

    do_POST = do_GET


def serve(host, owner, database=DB, port=8775):
    check(host and owner)
    s = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    s.host = host
    s.owner = owner
    s.database = database
    return s


if __name__ == "__main__":
    import threading
    stop = threading.Event()
    server = serve(os.environ["HOST"], os.environ["OWNER"])
    household = None
    if os.environ.get("RESERVE_ACCESS_DIR"):
        try:
            from household_access import Access, HouseholdServer
            access = Access(os.environ["RESERVE_ACCESS_AUD"], os.environ["RESERVE_ACCESS_EMAILS"])
            household = HouseholdServer(os.environ["RESERVE_ACCESS_DIR"], Handler, server.database, access)
            threading.Thread(target=household.serve_forever, daemon=True).start()
        except Exception as error:
            # A connector fault must never disable the existing recovery path.
            print("Access listener unavailable", type(error).__name__, flush=True)
    worker = threading.Thread(target=run_scheduler, args=(server.database, STATE / "maintenance", stop), daemon=True)
    worker.start()
    try:
        server.serve_forever()
    finally:
        stop.set()
        if household:
            household.shutdown()
            household.server_close()
        server.server_close()
