"""Read-only annual archive PDFs, using the same saved ledger as the app."""
import calendar
import datetime as dt
import io
import os
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas
from calendar_pdf import draw_brand_mark
from core import summary

BOLD_PATH = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
BOLD = "AnnualBold" if os.path.exists(BOLD_PATH) else "Helvetica-Bold"
if BOLD == "AnnualBold":
    pdfmetrics.registerFont(TTFont(BOLD, BOLD_PATH))
REG = "Ledger"
INK, COPPER, MUTED = "#30231D", "#9A5C39", "#766659"
IVORY, STRIPE, TOTAL, BAND = "#FFF7EB", "#FBF8F3", "#F4EDE3", "#EFE6D9"
STATUS = {"cleared": ("C", "#356347"), "partial": ("H", "#9A5C39"),
          "pending": ("P", "#9A5C39"), "moved": ("M", "#766659"),
          "forecast": ("F", "#376A7B"), "unmarked": ("U", "#766659")}
KEYS = ("income", "bills", "debt", "after", "unknown", "forecast")


def money(cents, dollar=True):
    sign = "-" if cents < 0 else ""
    whole, fraction = divmod(abs(cents), 100)
    return f"{sign}{'$' if dollar else ''}{whole:,}.{fraction:02d}"


def applies(r, m):
    return r["annualMonth"] in (None, m)


def known(r):
    return sum(c["amount"] or 0 for m, c in enumerate(r["months"]) if applies(r, m))


def missing(r):
    return sum(c["amount"] is None for m, c in enumerate(r["months"]) if applies(r, m))


def annual_model(d, y):
    rows = d["years"][str(y)]["rows"]
    tracked = [r for r in rows if r["kind"] == "bill" and r["include"]]
    income = [r for r in rows if r["kind"] == "income"]
    detail = [r for r in rows if r["kind"] == "bill" and not r["include"]]
    months = [summary(d, y, m) for m in range(12)]
    totals = {k: sum(t[k] for t in months) for k in KEYS}
    # Only compare matched months in which tracked bill schedules are complete
    # and contain no forecasts. Neither payment status nor spending is inferred.
    def complete(rs, m):
        cells = [r["months"][m] for r in rs if applies(r, m)]
        return bool(cells) and all(c["amount"] is not None and c["status"] != "forecast" for c in cells)
    previous = d["years"].get(str(int(y) - 1))
    comparable = []
    if previous:
        old = [r for r in previous["rows"] if r["kind"] == "bill" and r["include"]]
        comparable = [m for m in range(12) if complete(tracked, m) and complete(old, m)]
    change = None if not comparable else sum(months[m]["bills"] - summary(d, int(y) - 1, m)["bills"] for m in comparable)
    histories = []
    for debt in d.get("debts", []):
        points = sorted((dt.date.fromisoformat(date), amount) for date, amount in debt.get("history", [])
                        if dt.date.fromisoformat(date).year == int(y) and amount is not None)
        if len(points) >= 2 and points[0][0] != points[-1][0]:
            histories.append(points[-1][1] - points[0][1])
    return dict(income=income, tracked=tracked, detail=detail, months=months, totals=totals,
                change=change, comparable=len(comparable), debt_change=sum(histories),
                debt_count=len(histories))


def wrap(text, width, size=8, font=REG):
    lines, current = [], ""
    for ch in text:
        if current and pdfmetrics.stringWidth(current + ch, font, size) > width:
            cut = current.rfind(" ")
            if cut > 0:
                lines.append(current[:cut])
                current = current[cut + 1:]
            else:
                lines.append(current)
                current = ""
        current += ch
    return lines + [current]


class Archive:
    def __init__(self, model, year, output, kind, preview=False):
        self.data, self.year = model, str(year)
        self.preview = preview
        # Large values get a wider paper size, not cropped numbers.
        amounts = [abs(v) for t in model["months"] + [model["totals"]]
                   for k, v in t.items() if k in KEYS[:4]]
        for r in model["income"] + model["tracked"] + model["detail"]:
            amounts += [known(r)] + [c["amount"] or 0 for c in r["months"]]
        self.w, self.h = (1224, 792) if any(
            pdfmetrics.stringWidth(money(v, False), REG, 7) > 36 for v in amounts
        ) else (792, 612)
        self.p = Canvas(output, pagesize=(self.w, self.h), pageCompression=1)
        self.p.setTitle(f"RESERVE {year} Annual {kind.title()}")
        self.p.setAuthor("RESERVE")
        self.page = 0
        self.left, self.right = 28, self.w - 28

    def txt(self, x, y, value, size=8, color=INK, font=REG, right=False, width=None):
        s = str(value)
        if width:
            actual = pdfmetrics.stringWidth(s, font, size)
            if actual > width:
                size *= width / actual
        self.p.setFont(font, size)
        self.p.setFillColor(color)
        (self.p.drawRightString if right else self.p.drawString)(x, y, s)

    def rect(self, x, y, w, h, color):
        self.p.setFillColor(color)
        self.p.rect(x, y, w, h, stroke=0, fill=1)

    def rule(self, y):
        self.p.setStrokeColor(COPPER)
        self.p.setLineWidth(.6)
        self.p.line(self.left, y, self.right, y)

    def header(self, title):
        self.page += 1
        h = self.h
        draw_brand_mark(self.p, 23, h-77, 55)
        self.txt(76, h-49, "reserve.", 25, font=BOLD)
        self.txt(77, h-65, "HOUSEHOLD LEDGER", 8, MUTED, BOLD)
        self.txt(self.right, h-49, self.year, 32, font=BOLD, right=True)
        self.txt(self.right, h-65, title + (" / FICTIONAL DATA" if self.preview else ""), 9, COPPER, BOLD, right=True)
        self.rule(h-78)
        width = (self.right-self.left-18)/4
        for n, (label, key) in enumerate(zip(
            ("GROSS PAY", "GROSS BILLS", "DEBT IN BILLS", "AFTER BILL PAY"), KEYS)):
            x = self.left+n*(width+6)
            self.rect(x, h-137, width, 48, IVORY)
            self.txt(x+9, h-104, label, 8, MUTED, BOLD)
            self.txt(x+9, h-126, money(self.data["totals"][key]), 17, COPPER if n == 3 else INK,
                     BOLD, width=width-18)
        return h-157

    def footer(self, ledger=False):
        if ledger:
            self.txt(28, 51, "C Cleared   H Partial   P Paid pending   M Moved   F Forecast   U Unmarked   - Not scheduled   ? Unknown   * Incomplete row total", 7.5)
        self.txt(28, 39, "Debt is included in bills, not deducted twice. After bill pay = income less tracked bills; not a cash balance. Forecasts included; unknowns omitted.", 7, MUTED)
        self.rule(29)
        self.txt(28, 17, "BUILT BY BAKER", 7, COPPER, BOLD)
        self.txt(self.w/2-65, 17, "RESERVE / ANNUAL ARCHIVE", 7, MUTED)
        self.txt(self.right, 17, f"{self.year} / {self.page}", 7, MUTED, right=True)
        self.p.showPage()

    def report(self):
        y = self.header("ANNUAL REPORT")
        t = self.data["totals"]
        left, right = self.left, self.right
        self.txt(left, y, "JANUARY – DECEMBER  |  USD", 8, MUTED, BOLD)
        self.txt(right, y, "Known scheduled amounts", 8, MUTED, right=True)
        y -= 24
        split = left + (right-left)*.62
        chart_w = split-left-22
        self.txt(left, y, "Monthly tracked bills", 13, font=BOLD)
        top, bottom = y-22, y-142
        scale = max(1, max(m["bills"] for m in self.data["months"]))
        for i, m in enumerate(self.data["months"]):
            bw = chart_w/12
            x = left+i*bw
            height = 95*m["bills"]/scale
            self.rect(x+4, bottom, bw-8, height, "#B6815E")
            self.txt(x+bw-3, bottom+height+5, money(m["bills"], False), 7,
                     right=True, width=bw-5)
            self.txt(x+5, bottom-11, calendar.month_abbr[i+1].upper(), 7, MUTED)
        self.txt(left, bottom-25, "Schedule totals, not confirmed bank transactions.", 7.5, MUTED)
        bx = split+4
        self.txt(bx, y, "Year at a glance", 13, font=BOLD)
        ratio = f"{t['bills']/t['income']:.1%}" if t["income"] else "Unavailable"
        entries = [("Bills / known income", ratio),
                   ("Known bills per month (12-month average)", money((t["bills"]+6)//12)),
                   ("Known detail-only obligations (excluded)", money(sum(known(r) for r in self.data["detail"]))),
                   ("Unknown / forecast schedule entries", f"{t['unknown']} / {t['forecast']}")]
        for i, (label, value) in enumerate(entries):
            yy = y-26-i*31
            self.txt(bx, yy, label, 8, MUTED, width=right-bx)
            self.txt(bx, yy-13, value, 12, font=BOLD, width=right-bx)
        low = bottom-49
        self.rule(low+12)
        self.txt(left, low-3, "Where tracked obligations go", 13, font=BOLD)
        ranked = sorted(self.data["tracked"], key=known, reverse=True)
        for i, r in enumerate(ranked[:5]):
            yy = low-24-i*24
            name = r["name"]
            amount = known(r)
            namew = chart_w*.67
            name_lines = wrap(name, namew, 8)
            # Report has finite space; full names remain in the ledger.
            label = name_lines[0] + ("…" if len(name_lines)>1 else "")
            self.txt(left, yy, label, 8, width=namew)
            self.txt(split-22, yy, money(amount) + (" *" if missing(r) else ""), 8, right=True,
                     width=chart_w*.32)
            self.rect(left, yy-6, chart_w*(amount/max(1,t["bills"])), 3, "#B6815E")
        if not ranked:
            self.txt(left, low-26, "No tracked bills recorded.", 9, MUTED)
        elif len(ranked)>5:
            self.txt(left, low-145, f"Other {len(ranked)-5} obligations", 8, MUTED)
            self.txt(split-22, low-145, money(sum(known(r) for r in ranked[5:])), 8, right=True)
        self.txt(left, low-160, "* Row includes unknown amounts; shown total is known only.", 7, MUTED)
        self.txt(bx, low-3, "Review for next year", 13, font=BOLD)
        renewals = [r for r in ranked if r["annualMonth"] is not None]
        review = [
            ("Annual renewals", f"{len(renewals)} tracked items · {money(sum(known(r) for r in renewals))} known"),
            ("Prior-year comparison", f"{money(self.data['change'])} change across {self.data['comparable']} matched, non-forecast complete months" if self.data["change"] is not None else "No comparable complete, non-forecast months"),
            ("Recorded debt balance change", f"{money(self.data['debt_change'])} across {self.data['debt_count']} accounts with dated balances" if self.data["debt_count"] else "Insufficient dated balances; not inferred from payments"),
        ]
        for i,(label,value) in enumerate(review):
            yy = low-25-i*47
            self.txt(bx, yy, label, 8, MUTED, BOLD)
            for j, line in enumerate(wrap(value, right-bx, 8.5)):
                self.txt(bx, yy-13-j*11, line, 8.5)
        self.footer()

    def ledger(self):
        label_w = 133 if self.w == 792 else 180
        total_w = 65 if self.w == 792 else 100
        cell_w = (self.right-self.left-label_w-total_w)/12
        first = self.left+label_w
        def start():
            y = self.header("ANNUAL LEDGER")
            self.txt(self.left, y, "JANUARY – DECEMBER  |  USD", 8, MUTED, BOLD)
            self.txt(self.right, y, f"{self.data['totals']['unknown']} unknown / {self.data['totals']['forecast']} forecasts in totals", 8, MUTED, right=True)
            y -= 9
            self.rect(self.left, y-20, self.right-self.left, 20, "#39291F")
            self.txt(self.left+5, y-13, "OBLIGATION / INCOME", 7.3, IVORY, BOLD)
            for m in range(12):
                self.txt(first+(m+1)*cell_w-4, y-13, calendar.month_abbr[m+1].upper(), 7.2, IVORY, BOLD, right=True)
            self.txt(self.right-5, y-13, "YEAR TOTAL", 7.3, IVORY, BOLD, right=True)
            return y-20
        def section(y, label):
            self.rect(self.left, y-17, self.right-self.left, 17, BAND)
            self.txt(self.left+5, y-11.5, label, 8, COPPER, BOLD)
            return y-17
        groups = [("01  INCOME", self.data["income"], [("TOTAL INCOME","income")]),
                  ("02  TRACKED BILLS", self.data["tracked"], [("TOTAL BILLS","bills"),("Debt in bills","debt"),("AFTER BILL PAY","after")]),
                  ("03  DETAIL ONLY / EXCLUDED FROM TOTALS", self.data["detail"], [])]
        y = start()
        for group, rows, summaries in groups:
            first_height = max(16, 7+10*len(wrap(rows[0]["name"], label_w-10))) if rows else 16
            if y-17-first_height < 62:
                self.footer(True)
                y = start()
            y = section(y, group)
            for i,r in enumerate(rows):
                lines = wrap(r["name"], label_w-10)
                height = max(16, 7+10*len(lines))
                if y-height < 62:
                    self.footer(True)
                    y = section(start(), group+" / CONTINUED")
                base = y-height
                self.rect(self.left, base, self.right-self.left, height, STRIPE if i%2==0 else "#FFFFFF")
                self.rect(self.right-total_w, base, total_w, height, TOTAL)
                for j,line in enumerate(lines):
                    self.txt(self.left+5, y-11-j*10, line)
                for m,c in enumerate(r["months"]):
                    x = first+m*cell_w
                    if not applies(r,m):
                        self.txt(x+cell_w-3, y-11, "-", 7.3, MUTED, right=True)
                        continue
                    letter,color = STATUS[c["status"]]
                    self.txt(x+2, y-11, letter, 6, color, BOLD)
                    self.txt(x+cell_w-3, y-11, "?" if c["amount"] is None else money(c["amount"],False),
                             7.3, right=True, width=cell_w-11)
                count = sum(applies(r,m) for m in range(12))
                miss = missing(r)
                value = "?" if miss==count else money(known(r),False)+("*" if miss else "")
                self.txt(self.right-5, y-11, value, 7.5, font=BOLD, right=True, width=total_w-10)
                y = base
            for label,key in summaries:
                if y-16 < 62:
                    self.footer(True)
                    y = section(start(), group+" / CONTINUED")
                self.rect(self.left, y-16, self.right-self.left, 16, "#EBDCC8" if key=="after" else "#F2E9DD")
                self.txt(self.left+5, y-10.5, label, 7.7, font=BOLD)
                for m,t in enumerate(self.data["months"]):
                    self.txt(first+(m+1)*cell_w-3, y-10.5, money(t[key],False), 7.3, right=True, width=cell_w-5)
                self.txt(self.right-5, y-10.5, money(self.data["totals"][key],False), 7.5,
                         font=BOLD, right=True, width=total_w-10)
                y -= 16
        self.footer(True)


def generate_annual(d, y, kind, *, preview=False):
    if kind not in ("report", "ledger", "archive"):
        raise ValueError("Unknown annual export")
    output = io.BytesIO()
    archive = Archive(annual_model(d, y), y, output, kind, preview)
    if kind in ("report", "archive"):
        archive.report()
    if kind in ("ledger", "archive"):
        archive.ledger()
    archive.p.save()
    return output.getvalue()
