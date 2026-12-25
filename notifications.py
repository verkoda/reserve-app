"""Opt-in Web Push transport and RESERVE rules. No ledger writes or cached pages."""
import base64, calendar, datetime as dt, hashlib, json, os, re, time, uuid
from pathlib import Path
from urllib.parse import urlsplit
from contextlib import closing
from zoneinfo import ZoneInfo
from core import check, connect, read

CENTRAL = ZoneInfo("America/Chicago")
LEGACY_DEFAULTS = dict(auto=True, debt=True, details=False, hour=7, day=1)
EXTRA_DEFAULTS = dict(overdue=False, upcoming=False, renewal=False, reconcile=False, health=False)
DEFAULTS = {**LEGACY_DEFAULTS, **EXTRA_DEFAULTS}
CATEGORIES = ('auto','debt','overdue','upcoming','renewal','reconcile','backup','integrity')
ACTIVE_CATEGORIES = CATEGORIES  # Rollback build limits this to the original two rules.
MAX_DEVICES = 8
TEST_COOLDOWN = 60


def init_notifications(db):
    db.execute("create table if not exists push_devices(id text primary key, endpoint text unique not null, subscription text not null, prefs text not null, last_result text, last_test integer not null default 0)")
    db.execute("create table if not exists push_delivery(device text not null, event text not null, created integer not null, result text not null, primary key(device,event))")
    db.execute("create table if not exists push_test_cooldown(digest text primary key, tested integer not null)")
    # Additive, idempotent migration. Historical receipts do not need a claim ID;
    # the service is stopped during migration and no old claim can still finish.
    if "claim_id" not in {r[1] for r in db.execute("pragma table_info(push_delivery)")}:
        db.execute("alter table push_delivery add column claim_id text")
    db.execute("create index if not exists push_delivery_claim on push_delivery(claim_id)")


def settings(body):
    check(type(body) is dict and set(LEGACY_DEFAULTS) <= set(body) <= set(DEFAULTS), "Invalid reminder settings")
    body = {**DEFAULTS, **body}
    check(all(type(body[k]) is bool for k in ("auto","debt","details",*EXTRA_DEFAULTS)), "Invalid reminder switch")
    check(type(body["hour"]) is int and 5 <= body["hour"] <= 11, "Choose a morning hour")
    check(type(body["day"]) is int and 1 <= body["day"] <= 28, "Choose a review day (1–28)")
    return body


def merge_settings(incoming, previous=None):
    # Validate the supplied shape, then preserve omitted expansion flags only
    # when the caller has established this is the same registration.
    normalized=settings(incoming)
    if previous is not None:
        old=settings(previous)
        for k in EXTRA_DEFAULTS:
            if k not in incoming:
                normalized[k]=old[k]
    return normalized


def device_id(value):
    check(type(value) is str and re.fullmatch(r"[a-f0-9-]{36}", value) is not None, "Invalid device identifier")
    return value


def decode_key(s, n):
    check(type(s) is str and len(s) <= 128 and re.fullmatch(r"[A-Za-z0-9_-]+", s) is not None, "Invalid subscription key")
    raw = base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
    check(len(raw) == n, "Invalid subscription key length")
    return raw


def subscription(value):
    check(type(value) is dict, "Invalid subscription")
    endpoint = value.get("endpoint")
    check(type(endpoint) is str and 1 <= len(endpoint) <= 2048 and all(33 <= ord(c) <= 126 for c in endpoint), "Invalid push endpoint")
    u = urlsplit(endpoint)
    # iOS-first, narrowly allow APNs push hosts only. Never follow redirects.
    check(u.scheme == "https" and u.hostname and u.hostname.endswith(".push.apple.com")
          and u.netloc == u.hostname and not u.fragment and u.path.startswith("/") and len(u.path)>1, "Unsupported push provider")
    keys = value.get("keys")
    check(type(keys) is dict, "Invalid subscription keys")
    public = decode_key(keys.get("p256dh"),65)
    from cryptography.hazmat.primitives.asymmetric import ec
    ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), public)
    decode_key(keys.get("auth"),16)
    return dict(endpoint=endpoint, keys={k: keys[k] for k in ("p256dh","auth")})


def transport_config():
    # Provision outside the repository; explicit opt-in at service configuration.
    path = os.environ.get("RESERVE_PUSH_KEY")
    subject = os.environ.get("RESERVE_PUSH_SUBJECT", "")
    if not path or not re.fullmatch(r"mailto:[^@\s]+@[^@\s]+|https://[^\s]+",subject):
        return None
    try:
        from pywebpush import webpush
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric import ec
        key = serialization.load_pem_private_key(Path(path).read_bytes(),password=None)
        if not isinstance(key,ec.EllipticCurvePrivateKey) or not isinstance(key.curve,ec.SECP256R1):
            return None
        pub = key.public_key().public_bytes(serialization.Encoding.X962,serialization.PublicFormat.UncompressedPoint)
        return dict(path=path,subject=subject,public=base64.urlsafe_b64encode(pub).decode().rstrip("="))
    except (ImportError,OSError,ValueError,TypeError):
        return None


def public_status(db, scope=""):
    conf = transport_config()
    return dict(available=bool(conf), publicKey=conf["public"] if conf else None,
                defaults=DEFAULTS, devices=[dict(id=i.removeprefix(scope),prefs=settings(json.loads(p)),lastResult=r)
                for i,p,r in db.execute("select id,prefs,last_result from push_devices")
                if i.rpartition(":")[0] == scope.rstrip(":")])


def send_push(sub, payload, conf, ttl):
    import requests
    from pywebpush import webpush, WebPushException

    class NoRedirect(requests.Session):
        def post(self, url, **kw):
            kw["allow_redirects"] = False
            return super().post(url, **kw)

    # Validate persisted endpoints again, including after restoring a backup.
    try:
        sub = subscription(sub)
        with NoRedirect() as session:
            session.trust_env = False
            r = webpush(subscription_info=sub, data=json.dumps(payload,ensure_ascii=True),
                        vapid_private_key=conf["path"], vapid_claims={"sub":conf["subject"]},
                        ttl=ttl, timeout=8, requests_session=session)
        code = r.status_code
    except WebPushException as e:
        code = e.response.status_code if e.response is not None else 0
    except Exception:
        return "failed"
    if code in (404,410):
        return "expired"
    return "accepted" if 200 <= code < 300 else "failed"


def payload(title, body, tag):
    return dict(title=title,body=body,tag=tag)


def due_autodrafts(ledger, date):
    m = date.month-1
    out=[]
    for r in ledger["years"].get(str(date.year),{}).get("rows",[]):
        if r["kind"]!="bill" or r["method"]!="auto" or not r["include"] or r["annualMonth"] not in (None,m):
            continue
        c=r["months"][m]
        if (c["date"] or r["day"])==date.day and c["status"]!="cleared" and c["amount"]!=0:
            out.append((r["name"],c["amount"]))
    return out


def month_bills(ledger, date):
    m=date.month-1
    for r in ledger["years"].get(str(date.year),{}).get("rows",[]):
        if r["kind"]!="bill" or not r["include"] or r["annualMonth"] not in (None,m):
            continue
        c=r["months"][m]
        if c["amount"]==0 or c["status"]=="cleared":
            continue
        day=c["date"] or r["day"]
        due=dt.date(date.year,date.month,day) if day and day<=calendar.monthrange(date.year,date.month)[1] else None
        if c["amount"] is None and due is None and c["status"]=="unmarked":
            continue
        yield r,c,due


def scheduled_bills(ledger, first, last):
    month=first.replace(day=1)
    while month<=last:
        for r,c,due in month_bills(ledger,month):
            if due is not None and first<=due<=last:
                yield r,c,due
        month=(month.replace(day=28)+dt.timedelta(days=4)).replace(day=1)


def describe_bills(items,prefs,generic):
    if not prefs["details"]:
        return generic
    items=sorted(items,key=lambda x:(x[2] or dt.date.max,x[0]["name"]))
    lines=[]
    for r,c,due in items[:5]:
        amount=c["amount"]
        if c["status"]=="partial" and amount is not None and c["paid"] is not None:
            amount=max(0,amount-c["paid"])
        value="$"+format(amount/100,",.2f") if amount is not None else "amount unknown"
        lines.append((due.strftime("%b %d")+" · " if due else "")+r["name"][:60]+" · "+value)
    return generic+" "+"; ".join(lines)+(f"; +{len(items)-5} more" if len(items)>5 else "")


def event_key(category, now, prefs):
    now=now.astimezone(CENTRAL)
    date=now.date()
    stamp=date.isoformat()
    if category=="auto":
        return "auto:"+stamp if prefs["auto"] and prefs["hour"]<=now.hour<prefs["hour"]+4 else None
    if category=="debt":
        return "debt:"+stamp[:7] if prefs["debt"] and date.day==prefs["day"] and 9<=now.hour<13 else None
    if category in ("backup","integrity"):
        return category+":"+stamp if prefs["health"] and now.minute%15<2 else None
    if category not in EXTRA_DEFAULTS or not prefs[category] or not 9<=now.hour<13:
        return None
    if category=="upcoming" and date.weekday()!=0:
        return None
    if category=="reconcile":
        if date.day!=calendar.monthrange(date.year,date.month)[1]-3:
            return None
        return category+":"+stamp[:7]
    return category+":"+stamp


def health_message(db, category, now, state):
    if category=="backup":
        try:
            status=json.loads((state/"reserve-backup.json").read_text())
            if str(status.get("result","")).startswith("failed"):
                body="The latest RESERVE backup attempt failed. Check Core."
            else:
                verified=dt.datetime.fromisoformat(status["verified"])
                if verified.tzinfo is None or verified>now+dt.timedelta(minutes=5):
                    raise ValueError("invalid timestamp")
                if now-verified>dt.timedelta(hours=36):
                    body="No verified RESERVE backup in the last 36 hours. Check Core."
                elif status.get("result")=="verified":
                    return None
                else:
                    body="RESERVE backup status needs verification. Check Core."
        except (OSError,ValueError,TypeError,KeyError,AttributeError):
            body="RESERVE backup status is unavailable. Check Core."
        return payload("RESERVE backup needs attention",body,"backup-"+now.astimezone(CENTRAL).date().isoformat())
    try:
        if db.execute("pragma quick_check").fetchall()==[("ok",)]:
            return None
    except Exception:
        pass
    return payload("RESERVE database needs attention","A database integrity check did not pass. Check Core before making further edits.","integrity-"+now.astimezone(CENTRAL).date().isoformat())


def extra_event(ledger, category, now, prefs):
    date=now.astimezone(CENTRAL).date()
    if category=="overdue":
        first=(date.replace(day=1)-dt.timedelta(days=1)).replace(day=1)
        items=[x for x in scheduled_bills(ledger,first,date-dt.timedelta(days=1)) if x[1]["status"] in ("unmarked","partial")]
        title="Past-due bill review"
        generic=f"{len(items)} scheduled bill(s) have past due dates and need reconciliation."
    elif category=="upcoming":
        items=list(scheduled_bills(ledger,date,date+dt.timedelta(days=6)))
        title="Upcoming obligations"
        generic=f"{len(items)} tracked bill(s) are scheduled in the next seven days."
    elif category=="renewal":
        target=date+dt.timedelta(days=7)
        items=[x for x in scheduled_bills(ledger,target,target) if x[0]["annualMonth"] is not None]
        title="Annual renewal reminder"
        generic=f"{len(items)} tracked annual renewal(s) are scheduled in seven days."
    elif category=="reconcile":
        items=list(month_bills(ledger,date))
        title="Monthly reconciliation"
        generic=f"{len(items)} tracked bill(s) remain uncleared this month. Review before month-end."
    else:
        return None
    if not items:
        return None
    return payload(title,describe_bills(items,prefs,generic),category+"-"+date.isoformat())


def due_events(ledger, now, prefs):
    prefs=settings(prefs)
    # Local wall-clock rules; four-hour catch-up window avoids stale late reminders.
    now=now.astimezone(CENTRAL)
    date=now.date()
    stamp=date.isoformat()
    if prefs["auto"] and prefs["hour"] <= now.hour < prefs["hour"]+4:
        bills=due_autodrafts(ledger,date)
        if bills:
            n=len(bills)
            body=f"{n} automatic payment"+("s are" if n!=1 else " is")+" scheduled today. Verify funds and clearance."
            if prefs["details"]:
                items=[name[:72]+(" · "+f"${amount/100:,.2f}" if amount is not None else " · amount unknown") for name,amount in bills[:5]]
                body="; ".join(items)+ (f"; +{n-5} more" if n>5 else "")+". Verify funds and clearance."
            yield "auto:"+stamp,payload("Autodrafts scheduled today",body,"auto-"+stamp)
    if prefs["debt"] and date.day==prefs["day"] and 9<=now.hour<13:
        yield "debt:"+stamp[:7],payload("Monthly debt review","Verify your recorded balances and refresh your debt resolution projections.","debt-"+stamp[:7])


def cooldown_digests(ident, endpoint):
    # No raw endpoint or browser identifier is retained by the cooldown table.
    return tuple(hashlib.sha256((kind + ":" + value).encode()).hexdigest()
                 for kind,value in (("device",ident),("endpoint",endpoint)))


def prune_cooldowns(db, now):
    db.execute("delete from push_test_cooldown where tested <= ?",(now-TEST_COOLDOWN,))


def recent_test(db, ident, endpoint, recorded=0):
    a,b=cooldown_digests(ident,endpoint)
    return max(recorded,db.execute("select coalesce(max(tested),0) from push_test_cooldown where digest in (?,?)",(a,b)).fetchone()[0])


def remember_test(db, ident, endpoint, tested):
    if tested:
        for digest in cooldown_digests(ident,endpoint):
            db.execute("insert into push_test_cooldown values(?,?) on conflict(digest) do update set tested=max(tested,excluded.tested)",(digest,tested))


def deliver(db, ident, sub, event, message, conf, sender=None, ttl=3600, now=None, state=None):
    # The claim is the linearization point: a committed preference edit before
    # this transaction wins. Already claimed/in-flight pushes cannot be recalled.
    # Never hold the write lock during provider I/O.
    now=int(time.time()) if now is None else now
    with db:
        db.execute("begin immediate")
        current=db.execute("select subscription,prefs from push_devices where id=? and endpoint=?",(ident,sub["endpoint"])).fetchone()
        if not current or json.loads(current[0]) != sub:
            return "disabled"
        raw=current[0]
        category=event.split(":",1)[0]
        if category in CATEGORIES:
            if category not in ACTIVE_CATEGORIES:
                return "disabled"
            at=dt.datetime.fromtimestamp(now,dt.timezone.utc)
            prefs=settings(json.loads(current[1]))
            if event_key(category,at,prefs)!=event:
                return "disabled"
            if db.execute("select 1 from push_delivery where device=? and event=?",(ident,event)).fetchone():
                return "duplicate"
            if category in ("backup","integrity"):
                if state is None:
                    return "disabled"
                message=health_message(db,category,at,state)
            else:
                _,ledger=read(db)
                if category in ("auto","debt"):
                    message=dict(due_events(ledger,at,prefs)).get(event)
                else:
                    message=extra_event(ledger,category,at,prefs)
            if message is None:
                return "disabled"
        elif not event.startswith("test:") or message is None:
            raise ValueError("Invalid notification event")
        claim=uuid.uuid4().hex
        if not db.execute("insert or ignore into push_delivery(device,event,created,result,claim_id) values(?,?,?,?,?)",(ident,event,now,"claimed",claim)).rowcount:
            return "duplicate"
    try:
        result=(sender or send_push)(sub,message,conf,ttl)
    except Exception:
        result="failed"
    if result not in ("accepted","expired","failed"):
        result="failed"
    with db:
        db.execute("begin immediate")
        # Copies created by identity transfer share the original claim ID.
        # A colliding receipt for a different claim is never finalized here.
        db.execute("update push_delivery set result=? where claim_id=? and result='claimed'",(result,claim))
        # Only the still-current, exact subscription with a matching receipt
        # may receive diagnostics or be removed after expiry.
        if result=="expired":
            db.execute("delete from push_devices where endpoint=? and subscription=? and id in (select device from push_delivery where claim_id=?)",(sub["endpoint"],raw,claim))
        else:
            db.execute("update push_devices set last_result=? where endpoint=? and subscription=? and id in (select device from push_delivery where claim_id=?)",(result,sub["endpoint"],raw,claim))
    return result


def tick(db, now, conf, sender=None, clock=None, state=None):
    if not conf:
        return
    # Snapshot registrations only. No preference or payload snapshot survives
    # across sends. Production refreshes wall time before each individual claim.
    rows=db.execute("select id,subscription from push_devices order by id").fetchall()
    for ident,raw in rows:
        sub=json.loads(raw)
        for category in ACTIVE_CATEGORIES:
            at=clock() if clock else now
            stamp=at.astimezone(CENTRAL).date().isoformat()
            event=category+":"+(stamp[:7] if category in ("debt","reconcile") else stamp)
            deliver(db,ident,sub,event,None,conf,sender,now=int(at.timestamp()),state=state)
    cutoff=int((clock() if clock else now).timestamp())
    with db:
        db.execute("begin immediate")
        db.execute("delete from push_delivery where created < ?",(cutoff-90*86400,))
        prune_cooldowns(db,cutoff)


def change(db, body, scope=""):
    action=body.get("action")
    ident=scope+device_id(body.get("id"))
    now=int(time.time())
    if action=="disable":
        with db:
            db.execute("begin immediate")
            prune_cooldowns(db,now)
            old=db.execute("select endpoint,last_test from push_devices where id=?",(ident,)).fetchone()
            if old and now-old[1]<TEST_COOLDOWN:
                remember_test(db,ident,old[0],old[1])
            db.execute("delete from push_devices where id=?",(ident,))
        return public_status(db, scope)
    conf=transport_config()
    check(conf is not None,"Push transport not configured on Core")
    if action=="enable":
        sub=subscription(body.get("subscription"))
        incoming=body.get("prefs")
        settings(incoming)
        endpoint=sub["endpoint"]
        raw=json.dumps(sub)
        with db:
            db.execute("begin immediate")
            prune_cooldowns(db,now)
            source=db.execute("select id,last_test from push_devices where endpoint=?",(endpoint,)).fetchone()
            check(not source or source[0].rpartition(":")[0] == scope.rstrip(":"),
                  "Disable reminders in the original account before switching accounts")
            target=db.execute("select endpoint,last_test,subscription,prefs from push_devices where id=?",(ident,)).fetchone()
            prefs=merge_settings(incoming,json.loads(target[3]) if target and json.loads(target[2])==sub else None)
            last=recent_test(db,ident,endpoint,max(source[1] if source else 0,target[1] if target else 0))
            if source:
                last=max(last,recent_test(db,source[0],endpoint,source[1]))
            if target:
                last=max(last,recent_test(db,ident,target[0],target[1]))
            if source and source[0]!=ident:
                db.execute("delete from push_devices where id=?",(source[0],))
                # Union receipts rather than replacing either device's history.
                db.execute("insert or ignore into push_delivery(device,event,created,result,claim_id) select ?,event,created,result,claim_id from push_delivery where device=?",(ident,source[0]))
            check(target or db.execute("select count(*) from push_devices").fetchone()[0]<MAX_DEVICES,"Device limit reached")
            db.execute("insert into push_devices(id,endpoint,subscription,prefs,last_test) values(?,?,?,?,?) on conflict(id) do update set endpoint=excluded.endpoint,subscription=excluded.subscription,prefs=excluded.prefs,last_test=excluded.last_test,last_result=case when push_devices.subscription=excluded.subscription then push_devices.last_result else null end",(ident,endpoint,raw,json.dumps(prefs),last))
            if now-last<TEST_COOLDOWN:
                remember_test(db,ident,endpoint,last)
    elif action=="prefs":
        incoming=body.get("prefs")
        settings(incoming)
        with db:
            db.execute("begin immediate")
            current=db.execute("select prefs from push_devices where id=?",(ident,)).fetchone()
            check(current is not None,"Enable this device first")
            prefs=merge_settings(incoming,json.loads(current[0]))
            db.execute("update push_devices set prefs=? where id=?",(json.dumps(prefs),ident))
    elif action=="test":
        with db:
            db.execute("begin immediate")
            prune_cooldowns(db,now)
            found=db.execute("select subscription,last_test,endpoint from push_devices where id=?",(ident,)).fetchone()
            check(found is not None,"Enable this device first")
            check(now-recent_test(db,ident,found[2],found[1])>=TEST_COOLDOWN,"Wait 60 seconds between tests")
            remember_test(db,ident,found[2],now)
            db.execute("update push_devices set last_test=? where id=?",(now,ident))
        result=deliver(db,ident,json.loads(found[0]),"test:"+str(now),payload("RESERVE notifications","Your notification channel is working if you can read this.","test"),conf,ttl=120,now=now)
        return dict(**public_status(db, scope),testResult=result)
    else:
        raise ValueError("Unknown notification action")
    return public_status(db, scope)


def run_scheduler(database, maintenance, stop):
    # One sleeping worker in the existing unprivileged service. No system unit
    # installation, new daemon, or client polling is necessary.
    while not stop.is_set():
        try:
            conf=transport_config()
            if conf and not maintenance.exists():
                with closing(connect(database)) as db:
                    tick(db,dt.datetime.now(dt.timezone.utc),conf,clock=lambda:dt.datetime.now(dt.timezone.utc),state=maintenance.parent)
        except Exception as e:
            # Never log subscriptions, payloads, amounts, or private keys.
            print("Notification scheduler: "+type(e).__name__,flush=True)
        stop.wait(60)
