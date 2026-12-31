"use strict";
const VERSION = "0.0.44",
  MONTHS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ],
  STATES = {
    unmarked: "Unmarked",
    cleared: "Paid in full & cleared",
    partial: "Partially paid",
    pending: "Paid in full & pending",
    moved: "Moved to 2nd account",
    forecast: "Forecasted amount",
  },
  TABS = [
    ["ledger", "Ledger"],
    ["annual", "Annual"],
    ["calendar", "Calendar"],
    ["debt", "Debt"],
    ["trends", "Trends"],
    ["settings", "Settings"],
  ];
const now = new Date(),
  uid = () =>
    globalThis.crypto?.randomUUID?.() ||
    Date.now().toString(36) + Math.random().toString(36).slice(2),
  blank = () => ({
    amount: null,
    status: "unmarked",
    note: "",
    paid: null,
    date: null,
  }),
  cells = () => Array.from({ length: 12 }, blank);
function row(name, day, amount, opts = {}) {
  const r = {
    id: uid(),
    name,
    day: opts.kind === "income" ? day : null,
    kind: opts.kind || "bill",
    method: opts.method || "manual",
    annualMonth: opts.annualMonth ?? null,
    include: opts.include !== false,
    debt: !!opts.debt,
    notes: "",
    months: cells(),
  };
  for (let i = 0; i < 12; i++)
    if (r.annualMonth === null || r.annualMonth === i)
      r.months[i] = {
        ...blank(),
        amount: amount,
        date: r.kind === "bill" ? day : null,
        status: amount === null ? "unmarked" : "forecast",
      };
  return r;
}
function readPreference(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writePreference(key, value) {
  try { localStorage.setItem(key, value); } catch { /* Storage is optional. */ }
}
let periodScope;
function restorePeriod(scope) {
  if (scope === periodScope && db.years[year]) return;
  periodScope = scope;
  const saved = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(readPreference("reserve.period." + scope));
  if (saved && db.years[saved[1]]) {
    year = Number(saved[1]);
    month = Number(saved[2]) - 1;
    return;
  }
  const today = new Date();
  month = today.getMonth();
  year = today.getFullYear();
  if (!db.years[year]) year = Math.max(...Object.keys(db.years).map(Number));
}
function rememberPeriod() {
  if (periodScope && db.years[year])
    writePreference("reserve.period." + periodScope, year + "-" + String(month + 1).padStart(2, "0"));
}
function selectPeriod(y, m) {
  if (!db.years[y] || !Number.isInteger(m) || m < 0 || m > 11) return;
  const delta = (y - year) * 12 + m - month;
  year = y;
  month = m;
  rememberPeriod();
  render({jumpToMonth:true, motion:delta > 0 ? "forward" : delta < 0 ? "back" : ""});
}
let db,
  revision,
  commit,
  system,
  year = now.getFullYear(),
  month = now.getMonth(),
  tab = "ledger",
  calendarDay = null,
  calendarPeriod = null,
  hideCleared = readPreference("reserve.hideCleared") === "true",
  busy = false,
  online = false,
  updated = false,
  theme = readPreference("reserve.theme") || "dark";
const $ = (s) => document.querySelector(s),
  esc = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    ),
  money = (n) =>
    n === null || n === undefined
      ? "—"
      : Number(n).toLocaleString("en-US", {
          style: "currency",
          currency: "USD",
        }),
  num = (n) => (n === null || n === "" ? null : Number(n)),
  cents = (n) => Math.round((Number(n) || 0) * 100),
  sum = (a) => a.reduce((s, n) => s + cents(n), 0) / 100,
  records = () => db.years[year].rows,
  applies = (r, m) => r.annualMonth === null || r.annualMonth === m,
  amount = (r, m) => (applies(r, m) ? r.months[m].amount : null),
  dueDay = (r,m) => applies(r,m) ? (r.months[m].date ?? r.day) : null;
function normalizeBillDates(d){
  for(const o of Object.values(d.years))for(const r of o.rows){
    if(r.kind!=="bill")continue;
    if(r.day!==null)for(let m=0;m<12;m++)if(applies(r,m)&&r.months[m].date===null)r.months[m].date=r.day;
    r.day=null;
  }
  return d;
}
function missingAmounts(rows,m) {
  return rows.filter(r=>applies(r,m)&&(r.include||r.kind==="income")&&amount(r,m)===null);
}
function totals(y, m, actual = false) {
  const rs = db.years[y].rows.filter(
      (r) => applies(r, m) && (!actual || r.months[m].status !== "forecast"),
    ),
    b = rs.filter((r) => r.kind === "bill" && r.include),
    income = sum(
      rs.filter((r) => r.kind === "income").map((r) => amount(r, m)),
    ),
    bills = sum(b.map((r) => amount(r, m))),
    debt = sum(b.filter((r) => r.debt).map((r) => amount(r, m)));
  return {
    income,
    bills,
    debt,
    after: (cents(income) - cents(bills)) / 100,
    unknown: missingAmounts(rs,m).length,
    forecast: b.filter(
      (r) => r.months[m].status === "forecast" && amount(r, m) !== null,
    ).length,
  };
}
function monthNav() {
  return (
    '<div class="toolbar month-nav no-print"><div class="group"><button data-act="prev" aria-label="Previous month">‹</button><select id="month">' +
    MONTHS.map(
      (n, i) =>
        '<option value="' +
        i +
        '" ' +
        (i === month ? "selected" : "") +
        ">" +
        n +
        "</option>",
    ).join("") +
    '</select><button data-act="next" aria-label="Next month">›</button></div><div class="group"><select id="year">' +
    Object.keys(db.years)
      .sort()
      .reverse()
      .map(
        (y) =>
          "<option " +
          (Number(y) === year ? "selected" : "") +
          ">" +
          y +
          "</option>",
      )
      .join("") +
    '</select><button data-act="newyear">+ Year</button></div></div>'
  );
}
// Still due is a reconciliation measure, not a bank balance.
// Pending/moved stay outstanding until cleared; a partial payment offsets
// only its own known scheduled amount, never another bill.
function reconciliation(y,m){
  const bills=db.years[y].rows.filter(r=>r.kind==="bill"&&r.include&&applies(r,m));
  let total=0,cleared=0,due=0,unknown=0,clearedCount=0,partialUnknown=0;
  for(const r of bills){
    const c=r.months[m];
    if(c.status==="cleared")clearedCount++;
    if(c.amount===null){unknown++;continue;}
    const a=cents(c.amount);total+=a;
    if(c.status==="cleared"){cleared+=a;continue;}
    if(c.status==="partial"){
      if(c.paid===null)partialUnknown++;
      due+=Math.max(0,a-Math.max(0,cents(c.paid)));
    }else due+=a;
  }
  return {due:due/100,cleared:cleared/100,total:total/100,unknown,partialUnknown,clearedCount,count:bills.length,percent:total>0?100*cleared/total:null};
}
function stillDueCard(r){
  const complete=r.due===0&&!r.unknown;
  const qualifier=r.unknown?" · "+r.unknown+" unknown amount"+(r.unknown===1?"":"s"):"";
  const progress=r.percent===null?0:Math.max(0,Math.min(100,r.percent));
  return '<button type="button" class="metric still-due '+(complete?"cleared":"pending")+'" data-act="outstanding" aria-label="Still due '+esc(money(r.due))+'. Show uncleared bills.">'+
    '<span class="still-due-top"><span><small>Still due'+(r.unknown?' (known amounts)':'')+'</small><strong>'+money(r.due)+'</strong></span>'+
    '<span class="still-due-side"><span class="cleared cleared-progress">'+(r.percent===null?"No positive scheduled amounts":Math.round(r.percent)+"% cleared")+'</span><small>'+money(r.cleared)+' cleared</small></span></span>'+
    '<progress class="clear-progress-track" max="100" value="'+progress+'" aria-label="Share of known scheduled bill amounts cleared"></progress>'+
    '<span class="still-due-bottom"><small>'+r.clearedCount+' of '+r.count+' tracked bills cleared'+qualifier+'</small><span>View bills ›</span></span>'+
    (r.partialUnknown?'<small class="still-due-note">Partial payment amount missing for '+r.partialUnknown+' bill'+(r.partialUnknown===1?"":"s")+'; full amount counted.</small>':'')+'</button>';
}
function metrics(t) {
  return (
    '<div class="metrics ledger-metrics">' +
    [
      ["After bill pay", t.after],
      ["Gross pay", t.income],
      ["Gross bills", t.bills],
      ["Debt (in bills)", t.debt],
    ]
      .map(
        (x) =>
          '<div class="metric' + (x[0] === "After bill pay" ? " metric-hero" : x[0] === "Debt (in bills)" ? " ledger-debt-metric" : "") + '">' +
          (x[0] === "Gross pay" || x[0] === "Gross bills" ? '<svg class="ivory-metric-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+(x[0] === "Gross pay" ? '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v5c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 10v5c0 1.7 3.6 3 8 3s8-1.3 8-3v-5M4 15v4c0 1.7 3.6 3 8 3s8-1.3 8-3v-4"/>' : '<path d="M5 3h14v18l-3-2-4 2-4-2-3 2V3zM8 7h8M8 11h8M8 15h5"/>')+'</svg>' : "") +
          "<small>" +
          x[0] +
          "</small><strong>" +
          money(x[1]) +
          "</strong></div>",
      )
      .join("") +
    stillDueCard(reconciliation(year,month))+
    "</div>"
  );
}
function stateLegend(annualCompact=false) {
  return (
    '<div class="legend">' +
    Object.entries(STATES)
      .map(([k, v]) => '<span class="' + k + '">' + (annualCompact?'<span class="annual-legend-dot" aria-hidden="true">● </span><span class="desktop-only annual-legend-glyph" aria-hidden="true">'+STATUS_GLYPH[k]+' </span>':"● ") + v + "</span>")
      .join("") +
    "</div>"
  );
}
const STATUS_CYCLE = ["unmarked","pending","cleared"];
const STATUS_MENU = ["unmarked","pending","cleared","partial","moved","forecast"];
const STATUS_SHORT = {unmarked:"Unmarked",forecast:"Forecast",partial:"Partial",pending:"Pending",cleared:"Cleared",moved:"Moved"};
// Different glyph shapes keep the desktop matrix readable without relying on color.
const STATUS_GLYPH = {unmarked:"○",forecast:"≈",partial:"◐",pending:"◷",cleared:"✓",moved:"→"};
function nextStatus(state) {
  const i=STATUS_CYCLE.indexOf(state);
  return i<0?"pending":STATUS_CYCLE[(i+1)%STATUS_CYCLE.length];
}
function statusButton(r,m,compact=false,annualCell=false) {
  const state=r.months[m].status;
  return '<button type="button" class="status-cycle '+state+(compact?' compact':'')+'" data-act="cycleStatus" data-id="'+esc(r.id)+'" data-m="'+m+'" aria-label="'+esc(r.name+' '+MONTHS[m]+': '+STATES[state]+'. Tap to change to '+STATES[nextStatus(state)]+'. Hold or right-click for all statuses.')+'" aria-haspopup="dialog" title="'+esc(annualCell?STATES[state]+" — click to cycle; right-click for all statuses":"Tap to cycle; hold for more statuses")+'"><span aria-hidden="true"'+(annualCell?' class="annual-status-dot"':'')+'>↻ </span>'+(annualCell?'<span class="desktop-only annual-status-glyph" aria-hidden="true">'+STATUS_GLYPH[state]+'</span>':'')+(annualCell?'<span class="annual-status-caption">'+esc(compact?STATUS_SHORT[state]:STATES[state])+'</span>':esc(compact?STATUS_SHORT[state]:STATES[state]))+'</button>';
}
function line(r, m) {
  let c = r.months[m],
    state = c.status;
  return (
    '<div class="line ' +
    state +
    '" data-act="cell" data-id="' +
    r.id +
    '" data-m="' +
    m +
    '"><div class="day">' +
    (dueDay(r,m) ?? "—") +
    '</div><div class="bar"></div><div class="line-info"><div class="line-name">' +
    esc(r.name) +
    '</div>' + statusButton(r,m,theme==="dark") + '<div class="line-detail muted">' +
    (r.kind === "bill"
      ? (r.method === "auto" ? "Auto" : "") +
        (!r.include ? (r.method === "auto" ? " · " : "") + "Detail only" : "")
      : "") +
    (r.kind === "income" ? (c.date !== null ? "This month: "+ordinal(c.date) : r.day ? "Scheduled: "+ordinal(r.day) : "No pay date") : "") +
    (c.note ? ((r.kind==="income" || r.method==="auto" || !r.include) ? " · " : "")+"Note" : "") +
    '</div></div><button type="button" class="amount amount-edit" data-act="cell" data-id="'+esc(r.id)+'" data-m="'+m+'" aria-label="'+esc('Edit '+r.name+' '+MONTHS[m]+' amount and details')+'">' +
    (c.amount === null ? "Unknown" : money(c.amount)) +
    "</button></div>"
  );
}
function ledger() {
  let t = totals(year, month),
    rs = records()
      .filter((r) => applies(r, month))
      .sort(
        (a, b) =>
          (dueDay(a,month) ?? 99) -
          (dueDay(b,month) ?? 99),
      ),
    b = rs.filter((r) => r.kind === "bill"),
    i = rs.filter((r) => r.kind === "income"),
    done = b.filter((r) => r.months[month].status === "cleared");
  return (
    '<div class="ledger-heading"><div class="ledger-title"><h1><span class="mobile-title">Bill Tracker</span><span class="desktop-only">Ledger</span></h1><div class="eyebrow">' +
    MONTHS[month] + " " + year +
    '<span class="mobile-title"> · Monthly ledger · Tap to cycle · Hold for more</span></div></div>' +
    monthNav() + '</div>' +
    metrics(t) +
    (t.unknown
      ? '<button type="button" class="notice missing-advisory" data-act="fixMissing"><span>' +
        (t.unknown===1?"1 entry has no amount.":t.unknown+" entries have no amount.") +
        ' Totals are incomplete.<small>Tap to fix</small></span><span aria-hidden="true" class="missing-chevron">›</span></button>'
      : "") +
    '<div class="muted">After bill pay is income minus tracked bills, not an account balance.</div><div class="ledger-columns"><section class="ledger-section bills-section" aria-label="Bills"><div class="toolbar" id="bills-heading"><h2>Bills · ' +
    done.length +
    " / " +
    b.length +
    ' cleared</h2><div class="group"><button data-act="collapse">' +
    (hideCleared ? "Show" : "Hide") +
    ' cleared</button><button class="primary" data-act="addbill">+ Bill</button></div></div><div class="panel ledger">' +
    (b
      .filter((r) => !hideCleared || r.months[month].status !== "cleared")
      .map((r) => line(r, month))
      .join("") || '<p class="empty">No items to show.</p>') +
    '</div><div class="desktop-only ledger-total"><span>Total gross bills</span><strong>'+money(t.bills)+'</strong></div></section><section class="ledger-section income-section" aria-label="Income"><div class="toolbar"><h2>Income</h2><div class="group"><button data-act="incomeSchedule">Pay schedule</button><button data-act="addincome">+ Income</button></div></div><div class="panel ledger">' +
    (i.map((r) => line(r, month)).join("") ||
      '<p class="empty">No income recorded.</p>') +
    '</div><div class="desktop-only ledger-total"><span>Total gross pay</span><strong>'+money(t.income)+'</strong></div></section></div>' +
    stateLegend()
  );
}
function annual() {
  let rs = records(),
    ts = MONTHS.map((_, m) => totals(year, m));
  // The compact desktop worksheet changes only the rendering of existing actions.
  const group = label => '<tr class="annual-group desktop-only"><td class="sticky">'+esc(label)+'</td><td colspan="13"></td></tr>';
  const matrixRow = (r) =>
    '<tr class="annual-data-row"><td class="sticky"><button data-act="row" data-id="' +
    esc(r.id) +
    '">' +
    esc(r.name) +
    "</button><br><small>" +
    (dueDay(r,r.annualMonth??month) ? "Due " + dueDay(r,r.annualMonth??month) : "No due date") +
    (r.annualMonth !== null ? " · " + MONTHS[r.annualMonth].slice(0, 3) : "") +
    "</small></td>" +
    r.months
      .map((c,m)=>{
        const selected=m===month?' annual-selected':'';
        if(!applies(r,m))return '<td class="annual-inactive'+selected+'">—</td>';
        const label=esc('Edit '+r.name+' '+MONTHS[m]+' amount and details');
        const compact=c.amount===null?"?":Number(c.amount).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});
        return '<td class="annual-value'+selected+(c.amount===null?' annual-unknown':'')+'"><div class="annual-cell-controls">'+
          '<button type="button" class="'+c.status+'" data-act="cell" data-id="'+esc(r.id)+'" data-m="'+m+'" aria-label="'+label+'">'+
          '<span class="annual-mobile-amount">'+(c.amount===null?"?":c.amount.toFixed(2))+'</span>'+
          '<span class="desktop-only annual-display-amount">'+compact+'</span></button>'+
          statusButton(r,m,true,true)+'</div></td>';
      }).join("") +
    '<td class="annual-row-total">' +
    money(sum(r.months.map((c, m) => amount(r, m)))) +
    "</td></tr>";
  return (
    '<div class="annual-heading"><h1>' +
    year +
    " · Annual ledger</h1>" +
    monthNav() + '</div>' +
    '<div class="toolbar annual-toolbar"><div class="group"><button class="primary" data-act="addbill">+ Bill</button><button data-act="addincome">+ Income</button><button type="button" data-act="annualReview">Annual Review</button></div><small class="mobile-title">Tap an amount to edit; tap status to cycle or hold for more.</small><small class="desktop-only">USD · Click an amount to edit; click a symbol to cycle, right-click for all statuses.</small></div>'+
    '<div class="panel scroll annual-scroll" data-year="'+year+'" role="region" aria-label="Scrollable annual ledger" tabindex="0"><table class="matrix annual-matrix"><colgroup><col class="annual-name-col">'+MONTHS.map(()=>'<col class="annual-month-col">').join("")+'<col class="annual-total-col"></colgroup><thead><tr><th class="sticky" scope="col">Line item / Due</th>' +
    MONTHS.map((n,m) => '<th scope="col" data-month="'+m+'"'+(m===month?' class="selected-month" aria-current="date"':'')+'>' + n.slice(0, 3).toUpperCase() + "</th>").join("") +
    '<th scope="col">Annual</th></tr></thead><tbody>' + group("Bills") +
    rs
      .filter((r) => r.kind === "bill")
      .sort((a, b) => (dueDay(a,a.annualMonth??month) ?? 99) - (dueDay(b,b.annualMonth??month) ?? 99))
      .map(matrixRow)
      .join("") +
    group("Income") +
    rs
      .filter((r) => r.kind === "income")
      .map(matrixRow)
      .join("") +
    group("Totals") +
    [
      ["Gross pay", "income"],
      ["Gross bills", "bills"],
      ["Total debt payments", "debt"],
      ["After bill pay", "after"],
    ]
      .map(
        ([n, k]) =>
          '<tr class="summary'+(k==="after"?' annual-net':'')+'"><td class="sticky">' +
          n +
          "</td>" +
          ts.map((t,m) => '<td'+(m===month?' class="annual-selected"':'')+'>' + money(t[k]) + "</td>").join("") +
          '<td class="annual-row-total">' +
          money(sum(ts.map((t) => t[k]))) +
          "</td></tr>",
      )
      .join("") +
    "</tbody></table></div>" +
    stateLegend(true) +
    '<div class="notice">Annual sums include all 12 months; blank amounts are unknown, not confirmed zero. Forecasts remain labeled.</div>'
  );
}
function calendarEvents() {
  return records()
    .filter((r) => applies(r, month))
    .map((r) => ({ r, c: r.months[month], d: dueDay(r,month) }))
    .sort(
      (a, b) => (a.d || 99) - (b.d || 99) || a.r.name.localeCompare(b.r.name),
    );
}
function event(x) {
  return (
    '<button class="event ' +
    (x.r.kind === "income" ? "income " : "") +
    x.c.status +
    '" data-act="cell" data-id="' +
    x.r.id +
    '" data-m="' +
    month +
    '">' +
    esc(x.r.name) +
    "<span>" +
    esc(STATES[x.c.status]) +
    " · " +
    money(x.c.amount) +
    (x.c.status === "cleared"
      ? " ✓"
      : x.c.status === "forecast"
        ? " · est."
        : "") +
    (!x.r.include && x.r.kind === "bill" ? " · detail" : "") +
    "</span></button>"
  );
}
// The selected date is view state only. Reset for a different month, retain on edits and sync.
function selectedCalendarDay(){
  const period=year+"-"+month,last=new Date(year,month+1,0).getDate(),today=new Date();
  if(calendarPeriod!==period||!Number.isInteger(calendarDay)||calendarDay<1||calendarDay>last){
    calendarPeriod=period;
    calendarDay=year===today.getFullYear()&&month===today.getMonth()?today.getDate():1;
  }
  return calendarDay;
}
function calendarDayPanel(ev,d){
  const entries=ev.filter(x=>x.d===d);
  const bills=entries.filter(x=>x.r.kind==="bill"),income=entries.filter(x=>x.r.kind==="income");
  const heading=new Date(year,month,d).toLocaleDateString("en-US",{weekday:"long",month:"long",day:"numeric"});
  const group=(label,items,kind)=>items.length?'<div class="calendar-day-group"><h3><span class="calendar-dot '+kind+'" aria-hidden="true"></span>'+label+' <small>'+items.length+'</small></h3><div class="calendar-day-events">'+items.map(event).join("")+'</div></div>':"";
  return '<div class="calendar-day-heading"><h2>'+esc(heading)+'</h2><small>'+entries.length+' scheduled '+(entries.length===1?"item":"items")+'</small></div>'+
    (entries.length?group("Income",income,"income")+group("Bills",bills,"bill"):'<p class="calendar-empty">Nothing scheduled for this day.</p>');
}
function selectCalendarDay(d){
  const last=new Date(year,month+1,0).getDate();
  if(tab!=="calendar"||!Number.isInteger(d)||d<1||d>last)return;
  selectedCalendarDay();calendarDay=d;
  // Update only the selection and agenda: keep the month grid and scroll position stable.
  const panel=$("#calendar-day-panel");
  if(!panel){render();return;}
  for(const button of document.querySelectorAll('[data-act="calendarDay"]')){
    const selected=Number(button.dataset.day)===d;
    button.classList.toggle("selected",selected);button.setAttribute("aria-pressed",String(selected));
  }
  panel.innerHTML=calendarDayPanel(calendarEvents(),d);
}
function calendar() {
  const t=totals(year,month),ev=calendarEvents(),selected=selectedCalendarDay(),today=new Date(),
    first=new Date(year,month,1).getDay(),last=new Date(year,month+1,0).getDate(),
    days=Math.ceil((first+last)/7)*7,undated=ev.filter(x=>!x.d||x.d>last),
    b=ev.filter(x=>x.r.kind==="bill"&&x.r.include),
    cleared=sum(b.filter(x=>x.c.status==="cleared").map(x=>x.c.amount)),
    remaining=(cents(t.bills)-cents(cleared))/100;
  const weekdays=["SUN","MON","TUE","WED","THU","FRI","SAT"];
  const compact='<div class="calendar-month-grid" aria-label="'+MONTHS[month]+' '+year+'">'+weekdays.map(d=>'<span class="calendar-weekday">'+d+'</span>').join("")+
    Array.from({length:days},(_,i)=>{
      const d=i-first+1;
      if(d<1||d>last)return '<span class="calendar-blank" aria-hidden="true"></span>';
      const items=ev.filter(x=>x.d===d),bills=items.filter(x=>x.r.kind==="bill").length,income=items.filter(x=>x.r.kind==="income").length;
      const current=year===today.getFullYear()&&month===today.getMonth()&&d===today.getDate();
      const label=MONTHS[month]+" "+d+", "+year+": "+bills+" "+(bills===1?"bill":"bills")+", "+income+" income "+(income===1?"item":"items");
      return '<button type="button" class="calendar-day'+(d===selected?' selected':'')+(current?' today':'')+'" data-act="calendarDay" data-day="'+d+'" aria-pressed="'+(d===selected)+'"'+(current?' aria-current="date"':'')+' aria-label="'+esc(label)+'"><span>'+d+'</span><span class="calendar-dots" aria-hidden="true">'+(bills?'<i class="calendar-dot bill"></i>':"")+(income?'<i class="calendar-dot income"></i>':"")+'</span></button>';
    }).join("")+'</div>';
  const metrics='<div class="metrics">'+[["Tracked bills",t.bills],["Cleared",cleared],["Not cleared (full scheduled amounts)",remaining],["Unknown amounts",t.unknown]].map(([n,v],i)=>'<div class="metric"><small>'+n+'</small><strong>'+(i===3?v:money(v))+'</strong></div>').join("")+'</div>';
  const undatedPanel=undated.length?'<details class="panel calendar-undated"><summary>Date needed / outside month <small>'+undated.length+'</small></summary><div class="calendar-day-events">'+undated.map(event).join("")+'</div></details>':"";
  // Retain the complete month for browser printing; server PDF and ICS remain independent.
  const printGrid='<div class="print-only"><div class="calendar-scroll"><div class="cal">'+weekdays.map(d=>'<div class="weekday">'+d+'</div>').join("")+Array.from({length:days},(_,i)=>{
    const d=i-first+1,valid=d>=1&&d<=last;
    return '<div class="date'+(valid?"":" outside")+'">'+(valid?"<small>"+d+"</small>"+ev.filter(x=>x.d===d).map(event).join(""):"")+'</div>';
  }).join("")+'</div></div>'+ (undated.length?'<div><h2>Date needed / outside month</h2>'+undated.map(event).join("")+'</div>':"")+metrics+stateLegend()+'<div>RESERVE · '+VERSION+' · '+(db.demo?"DEMO DATA":"Household calendar")+'</div></div>';
  return '<div class="calendar-workspace"><h1>'+MONTHS[month]+' '+year+' · Bill calendar</h1>'+monthNav()+
    '<div class="calendar-exports no-print"><button data-act="ics">Export .ICS</button><button class="primary" data-act="print">Export PDF</button></div>'+
    '<div class="panel calendar-month-card no-print">'+compact+'<div class="calendar-key"><span><i class="calendar-dot bill"></i> Bills</span><span><i class="calendar-dot income"></i> Income</span></div></div>'+
    '<div class="calendar-side no-print"><section id="calendar-day-panel" class="panel calendar-day-panel no-print" aria-live="polite" aria-label="Selected day">'+calendarDayPanel(ev,selected)+'</section>'+
    '<div class="calendar-summary-area no-print">'+undatedPanel+'<details class="panel calendar-month-summary"><summary>Month summary</summary>'+metrics+stateLegend()+'<small>Detail items are not included in tracked bills. Partial payments are not subtracted from the not-cleared scheduled total.</small></details></div></div>'+printGrid+'</div>';
}
// Presentation-only helpers: no payoff forecasts or account-type assumptions.
function debtFigures(d){
  const known=Number.isFinite(d.balance)&&Number.isFinite(d.limit)&&d.limit>0;
  const ratio=known?100*d.balance/d.limit:null;
  return {ratio,available:Number.isFinite(d.balance)&&Number.isFinite(d.limit)?d.limit-d.balance:null};
}
function debtMetric(label,value){
  return '<div class="debt-stat"><small>'+esc(label)+'</small><strong>'+esc(value)+'</strong></div>';
}
function debtCard(d){
  const f=debtFigures(d);
  const state=d.balance===0?"cleared":f.ratio!==null&&f.ratio>100?"debt-over-limit":"";
  const history=[...d.history].sort((a,b)=>b[0].localeCompare(a[0]));
  return '<article class="panel debt-card"><div class="debt-card-heading"><h2>'+esc(d.name)+'</h2><button type="button" data-act="debtedit" data-id="'+esc(d.id)+'" aria-label="'+esc("Edit "+d.name)+'">Edit</button></div>'+
    '<div class="debt-balance"><small>Outstanding balance</small><strong>'+money(d.balance)+'</strong></div>'+
    (f.ratio===null?'<div class="debt-utilization-label"><span>Recorded limit</span><span>'+money(d.limit)+'</span></div>':'<div class="debt-utilization '+state+'"><div class="debt-utilization-label"><span>'+f.ratio.toFixed(1)+'% of limit</span><span>'+money(d.limit)+' limit</span></div><progress class="debt-utilization-track" max="100" value="'+Math.max(0,Math.min(100,f.ratio))+'" aria-label="'+esc(d.name+" balance as percentage of limit")+'">'+f.ratio.toFixed(1)+'%</progress></div>')+
    '<div class="debt-stats">'+debtMetric("Monthly payment",money(d.payment))+debtMetric("APR",d.apr===null||d.apr===undefined?"—":d.apr+"%")+debtMetric("Limit remaining",money(f.available))+'</div>'+
    '<details class="debt-history" data-debt-history="'+esc(d.id)+'"'+(openDebtHistories.has(d.id)?' open':'')+'><summary>Balance history <small>'+history.length+' '+(history.length===1?"entry":"entries")+'</small></summary>'+
    (history.length?'<div class="debt-history-list">'+history.map(([date,v])=>'<div><time datetime="'+esc(date)+'">'+esc(date)+'</time><strong>'+money(v)+'</strong></div>').join("")+'</div>':'<p class="muted">No recorded balance history.</p>')+'</details></article>';
}
// Debt plans: estimates only, integer cents, monthly interest and fixed budget.
let debtPlans=[],selectedPlanId=null,planPage=0,planScheduleOpen=false,planScheduleMode="live";
const PLAN_LIMIT=999999999999;
const monthIndex=s=>Number(s.slice(0,4))*12+Number(s.slice(5,7))-1;
const monthKey=i=>Math.floor(i/12)+"-"+String(i%12+1).padStart(2,"0");
const currentPlanMonth=()=>{const d=new Date();return d.getFullYear()*12+d.getMonth();};
const planMonthLabel=s=>MONTHS[monthIndex(s)%12]+" "+s.slice(0,4);
const planMoney=c=>money(c==null?null:c/100);
const planSum=a=>a.reduce((s,v)=>s+v,0);
function projectDebt(accounts,budget,start){
  const error=message=>({error:message,rows:[],payoff:Object.create(null),complete:false});
  if(!Number.isSafeInteger(budget)||budget<1||budget>PLAN_LIMIT||!/^\d{4}-(0[1-9]|1[0-2])$/.test(start))return error("Enter a valid monthly budget and first payment month.");
  if(!accounts.length||accounts.length>20||new Set(accounts.map(a=>a.id)).size!==accounts.length)return error("Choose 1–20 distinct accounts.");
  if(accounts.some(a=>!Number.isSafeInteger(a.balance)||a.balance<0||a.balance>PLAN_LIMIT||!Number.isSafeInteger(a.payment)||a.payment<0||a.payment>PLAN_LIMIT||!Number.isFinite(a.apr)||a.apr<0||a.apr>1000))return error("Selected accounts need recorded balances, monthly payments and APRs.");
  let balances=accounts.map(a=>a.balance),rows=[],payoff=Object.create(null),interest=0,paid=0;
  for(let i=0;i<accounts.length;i++)if(balances[i]===0)payoff[accounts[i].id]=null;
  const base=planSum(accounts.map((a,i)=>balances[i]>0?a.payment:0));
  if(base>budget)return error("Budget is below recorded monthly payments.");
  if(balances.every(v=>v===0))return {rows,payoff,complete:true,finish:null,interest,paid,remaining:0};
  for(let m=0;m<360;m++){
    const date=monthKey(monthIndex(start)+m);
    const charges=balances.map((v,i)=>Math.round(v*accounts[i].apr/1200));
    balances=balances.map((v,i)=>v+charges[i]);
    if(balances.some(v=>!Number.isSafeInteger(v)||v>PLAN_LIMIT*10))break;
    const payments=balances.map((v,i)=>Math.min(v,accounts[i].payment));
    let pool=budget-planSum(payments);
    for(let i=0;i<balances.length&&pool>0;i++){
      const extra=Math.min(pool,balances[i]-payments[i]);payments[i]+=extra;pool-=extra;
    }
    balances=balances.map((v,i)=>v-payments[i]);
    const monthInterest=planSum(charges),monthPaid=planSum(payments);
    interest+=monthInterest;paid+=monthPaid;
    balances.forEach((v,i)=>{if(v===0&&!(accounts[i].id in payoff))payoff[accounts[i].id]=date;});
    rows.push({date,balances:[...balances],payments,interest:monthInterest,paid:monthPaid,total:planSum(balances)});
    if(balances.every(v=>v===0))return {rows,payoff,complete:true,finish:date,interest,paid,remaining:0};
  }
  return {rows,payoff,complete:false,finish:null,interest,paid,remaining:planSum(balances),error:"No full payoff within the 30-year forecast or balance safety limit."};
}
function planAccount(d){return {id:d.id,name:d.name,balance:d.balance==null?null:cents(d.balance),payment:d.payment==null?null:cents(d.payment),apr:d.apr};}
function livePlanAccounts(p){
  return p.accounts.map(a=>{const d=db.debts.find(x=>x.id===a.id);return d?planAccount(d):null;});
}
function planResults(p){
  const baseline=projectDebt(p.accounts,p.budget,p.start);
  const accounts=livePlanAccounts(p);
  const liveStart=monthKey(Math.max(monthIndex(p.start),currentPlanMonth()+1));
  const live=accounts.some(a=>!a)?{error:"A selected account is missing. The original plan is preserved; create a new scenario to change its targets.",rows:[],payoff:Object.create(null),complete:false}:projectDebt(accounts,p.budget,liveStart);
  return {baseline,live,accounts,liveStart};
}
function finishLabel(result){
  return result.complete?(result.finish?planMonthLabel(result.finish):"Already at zero"):"Not projected";
}
function baselineComparison(p,results){
  const prior=monthKey(currentPlanMonth()-1),b=results.baseline;
  let target=planSum(p.accounts.map(a=>a.balance)),label="Original starting balance";
  if(monthIndex(prior)>=monthIndex(p.start)){
    const row=b.rows.find(r=>r.date===prior);
    if(row){target=row.total;label="Original target · "+planMonthLabel(prior)+" end";}
    else if(b.complete&&b.finish&&monthIndex(prior)>monthIndex(b.finish)){target=0;label="Original target · "+planMonthLabel(prior)+" end";}
    else return "";
  }
  const actual=results.accounts;
  if(actual.some(a=>!a||!Number.isSafeInteger(a.balance)))return "";
  return '<div class="plan-compare">'+debtMetric(label,planMoney(target))+debtMetric("Latest recorded balance",planMoney(planSum(actual.map(a=>a.balance))))+'</div><small class="muted">The latest recorded balances may be from different dates; this is a comparison, not a verified month-end result.</small>';
}
function planSchedule(p,results){
  const result=planScheduleMode==="baseline"?results.baseline:results.live;
  const pages=Math.max(1,Math.ceil(result.rows.length/12));
  const page=Math.max(0,Math.min(planPage,pages-1));
  const rows=result.rows.slice(page*12,page*12+12);
  return '<details class="plan-schedule" id="plan-schedule"'+(planScheduleOpen?' open':'')+'><summary>Monthly projections <small>'+result.rows.length+' months</small></summary>'+
    '<div class="plan-presets plan-schedule-mode"><button type="button" data-act="planScheduleMode" data-id="live" aria-pressed="'+(planScheduleMode==="live")+'" class="'+(planScheduleMode==="live"?"active":"")+'">Current forecast</button><button type="button" data-act="planScheduleMode" data-id="baseline" aria-pressed="'+(planScheduleMode==="baseline")+'" class="'+(planScheduleMode==="baseline"?"active":"")+'">Original baseline</button></div>'+
    (rows.length?'<small>Each account shows estimated end-of-month balance and payment.</small><div class="history-scroll plan-table"><table class="matrix history-matrix"><thead><tr><th class="sticky">Month</th>'+p.accounts.map(a=>'<th>'+esc(a.name)+'</th>').join("")+'<th>Total left</th><th>Interest</th><th>Total paid</th></tr></thead><tbody>'+
    rows.map(r=>'<tr><td class="sticky">'+esc(planMonthLabel(r.date))+'</td>'+r.balances.map((v,i)=>'<td>'+planMoney(v)+'<small>Pay '+planMoney(r.payments[i])+'</small></td>').join("")+'<td>'+planMoney(r.total)+'</td><td>'+planMoney(r.interest)+'</td><td>'+planMoney(r.paid)+'</td></tr>').join("")+'</tbody></table></div>'+
    '<div class="plan-pager"><button type="button" data-act="planPrev"'+(page===0?' disabled':'')+'>‹ Previous</button><small>'+(page+1)+' / '+pages+'</small><button type="button" data-act="planNext"'+(page+1===pages?' disabled':'')+'>Next ›</button></div>':'<p class="muted">'+esc(result.error||"Selected balances are already at zero.")+'</p>')+'</details>';
}
function debtResolution(){
  if(!debtPlans.length)return '<section class="panel plan-workspace"><div class="plan-heading"><div><h2>Debt resolution</h2><small>Turn recorded balances into a payoff roadmap.</small></div><button type="button" class="primary" data-act="planNew">+ Plan</button></div><p class="muted">Create a scenario with a monthly budget and target order. Payments roll forward when a target reaches zero. Your original projections stay saved.</p></section>';
  const p=debtPlans.find(x=>x.id===selectedPlanId)||debtPlans[0];
  const r=planResults(p);
  return '<section class="panel plan-workspace"><div class="plan-heading"><div><h2>Debt resolution</h2><small>Compare saved scenarios</small></div><button type="button" class="primary" data-act="planNew">+ Plan</button></div>'+
    '<div class="plan-options">'+debtPlans.map(x=>{const v=x.id===p.id?r:planResults(x);return '<button type="button" data-act="planSelect" data-id="'+esc(x.id)+'" aria-pressed="'+(x.id===p.id)+'" class="'+(x.id===p.id?'active':'')+'"><strong>'+esc(x.name)+'</strong><small>'+planMoney(x.budget)+' / mo total</small><span>'+esc(finishLabel(v.live))+'</span></button>';}).join("")+'</div>'+
    '<div class="plan-hero"><small>Estimated payoff · selected debts</small><strong>'+esc(finishLabel(r.live))+'</strong><small>Reforecast from '+esc(planMonthLabel(r.liveStart))+' · '+planMoney(p.budget)+' monthly total</small></div>'+
    '<div class="plan-compare">'+debtMetric("Original payoff",finishLabel(r.baseline))+debtMetric("Estimated future interest",r.live.complete?planMoney(r.live.interest):"—")+'</div>'+
    (r.live.error?'<p class="notice">'+esc(r.live.error)+'</p>':'')+
    '<div class="plan-roadmap"><h3>Target order</h3>'+p.accounts.map((a,i)=>{const live=r.accounts[i],date=r.live.payoff[a.id],original=r.baseline.payoff[a.id];return '<div class="plan-step"><span class="day">'+(i+1)+'</span><div><strong>'+esc(live?.name||a.name)+'</strong><small>Recorded '+planMoney(live?.balance)+' · '+(live?.apr==null?'APR unknown':esc(live.apr)+'% APR')+'</small><small>Next estimated payment '+planMoney(r.live.rows[0]?.payments[i]??(live?.balance===0?0:null))+'</small></div><div class="plan-step-date"><strong>'+esc(live?.balance===0?"At zero":date?planMonthLabel(date):"—")+'</strong><small>Original '+esc(original?planMonthLabel(original):a.balance===0?"at zero":"—")+'</small></div></div>';}).join("")+'</div>'+
    baselineComparison(p,r)+planSchedule(p,r)+
    '<details class="plan-assumptions"><summary>Forecast assumptions</summary><p>Fixed total monthly budget, recorded monthly payments first, remaining money to the first unpaid target, same-month rollover, monthly interest at APR ÷ 12, no new purchases, fees or rate changes. Enter promotional APR changes in your accounts when they occur. Estimates are not lender payoff quotes. Only selected accounts are included.</p><p>Original snapshot: '+esc(p.created)+' · first payment '+esc(planMonthLabel(p.start))+'. Live estimates begin next month or the chosen start month, whichever is later; current-month payments are not assumed. The recorded balances are treated as opening balances for the forecast; interest and payments before its first month are not modeled.</p></details>'+
    '<div class="plan-actions"><button type="button" data-act="planCopy" data-id="'+esc(p.id)+'">New scenario from this plan</button><button type="button" class="danger" data-act="planDelete" data-id="'+esc(p.id)+'">Delete plan</button></div></section>';
}
function openPlanEditor(copy){
  if(failed){notice("Resolve unsaved ledger changes first.");return;}
  if(debtPlans.length>=6){notice("Six plans saved. Remove one before creating another.");return;}
  if(!db.debts.length){notice("Add debt accounts first.");return;}
  const ordered=copy?copy.accounts.map(a=>a.id).filter(id=>db.debts.some(d=>d.id===id)):db.debts.filter(d=>Number.isFinite(d.balance)&&d.balance>0&&Number.isFinite(d.payment)&&Number.isFinite(d.apr)).sort((a,b)=>b.apr-a.apr).slice(0,20).map(d=>d.id);
  const base=planSum(db.debts.filter(d=>ordered.includes(d.id)&&d.balance>0).map(d=>cents(d.payment)));
  const first=currentPlanMonth()+1;
  const start=copy?monthKey(Math.max(first,monthIndex(copy.start))):monthKey(first);
  const starts=Array.from({length:36},(_,i)=>monthKey(first+i));
  modal("New debt plan",
    '<div id="plan-draft">'+fld("planName","Plan name",copy?copy.name.slice(0,75)+" copy":"","text",'required maxlength="80" placeholder="e.g. $400 target"')+
    '<div class="editor-amount">'+fld("planBudget","Total monthly budget ($)",copy?copy.budget/100:base/100,"number",'required min="0.01" max="9999999999.99" step="0.01"')+'</div>'+
    '<small>Includes all selected accounts’ recorded monthly payments. The target receives whatever remains.</small>'+
    '<div class="plan-presets"><button type="button" data-act="planPreset" data-id="400">$400 first target</button><button type="button" data-act="planPreset" data-id="500">$500 first target</button></div>'+
    '<label>First payment month<select name="planStart">'+starts.map(x=>'<option value="'+x+'"'+(x===start?' selected':'')+'>'+planMonthLabel(x)+'</option>').join("")+'</select></label>'+
    '<h3>Repayment order</h3><small>Choose unique ranks 1–20. Exclude any account not in this plan. Default order uses recorded APR.</small>'+
    '<div class="plan-ranks">'+db.debts.map(d=>'<label><span>'+esc(d.name)+'<small>'+money(d.balance)+' · '+(d.apr==null?"APR unknown":esc(d.apr)+"% APR")+'</small></span><select aria-label="'+esc("Priority for "+d.name)+'" data-plan-account="'+esc(d.id)+'"><option value="">Exclude</option>'+Array.from({length:20},(_,i)=>'<option value="'+(i+1)+'"'+(ordered.indexOf(d.id)===i?' selected':'')+'>'+(i+1)+'</option>').join("")+'</select></label>').join("")+'</div>'+
    '<button type="button" data-act="planPreview">Preview estimate</button><div id="plan-preview" aria-live="polite"></div><small>Saving captures a new original snapshot of today’s recorded balances. Existing plans are unchanged.</small></div>',
    ()=>{},"Saved scenario · no payment execution",true);
  const submit=form.querySelector('button[type="submit"]');if(submit)submit.textContent="Save plan";
  form.querySelector("#plan-draft").addEventListener("input",()=>{const v=$("#plan-preview");if(v)v.textContent="";});
  form.querySelector("#plan-draft").addEventListener("change",()=>{const v=$("#plan-preview");if(v)v.textContent="";});
}
function planDraftOrder(){
  const picked=Array.from(form.querySelectorAll("[data-plan-account]")).filter(el=>el.value!=="").map(el=>({id:el.dataset.planAccount,rank:Number(el.value)})).sort((a,b)=>a.rank-b.rank);
  if(!picked.length||picked.length>20||new Set(picked.map(x=>x.rank)).size!==picked.length)throw Error("Choose distinct priority numbers for 1–20 accounts.");
  const accounts=picked.map(x=>planAccount(db.debts.find(d=>d.id===x.id)));
  if(accounts.some(a=>a.balance==null||a.payment==null||a.apr==null))throw Error("Enter balances, monthly payments and APRs for selected accounts first.");
  if(!accounts.some(a=>a.balance>0))throw Error("Selected accounts already have zero balances.");
  return accounts;
}
function planDraft(){
  const f=new FormData(form),accounts=planDraftOrder(),raw=f.get("planBudget"),amount=Number(raw),budget=cents(amount);
  if(raw===""||!Number.isFinite(amount)||amount<=0||budget>PLAN_LIMIT||Math.abs(amount*100-budget)>.0001)throw Error("Enter a valid monthly budget.");
  const start=String(f.get("planStart")||"");
  const result=projectDebt(accounts,budget,start);
  if(result.error&&!result.rows.length)throw Error(result.error);
  return {accounts,result,body:{action:"create",name:String(f.get("planName")||"").trim(),budget,start,order:accounts.map(a=>a.id)}};
}
function showPlanPreview(){
  try{const p=planDraft();$("#plan-preview").innerHTML='<div class="plan-compare">'+debtMetric("Estimated payoff",finishLabel(p.result))+debtMetric("Estimated interest",p.result.complete?planMoney(p.result.interest):"—")+'</div>'+(p.result.error?'<small class="muted">'+esc(p.result.error)+'</small>':'');}catch(e){alert(e.message);}
}
function planPreset(amount){
  try{
    const accounts=planDraftOrder().filter(a=>a.balance>0);
    const first=accounts[0],target=cents(amount);
    if(first.payment>target)throw Error("First target’s recorded monthly payment already exceeds this preset.");
    form.elements.planBudget.value=(target+planSum(accounts.slice(1).map(a=>a.payment)))/100;
    if(!form.elements.planName.value.trim())form.elements.planName.value="$"+amount+" target";
    dirty=true;showPlanPreview();
  }catch(e){alert(e.message);}
}
async function changePlan(body){
  if(busy||failed)return;
  busy=true;setSaveFeedback("saving");
  try{
    const value=await api("plan",body);
    if(value.selectedPlan){selectedPlanId=value.selectedPlan;planPage=0;planScheduleOpen=false;planScheduleMode="live";}
    dirty=false;if(dialog.open)dialog.close();install(value);setSaveFeedback("saved");
  }catch(e){setSaveFeedback("failed");notice("Plan not confirmed. "+e.message);alert(e.message);}
  finally{busy=false;}
}
function submitPlan(){
  try{const p=planDraft();if(!p.body.name||p.body.name.length>80)throw Error("Enter a plan name.");changePlan(p.body);}catch(e){alert(e.message);}
}

const openDebtHistories=new Set();
function debt(){
  const ds=db.debts,knownBalances=ds.filter(d=>Number.isFinite(d.balance)),knownPayments=ds.filter(d=>Number.isFinite(d.payment));
  const cleared=ds.filter(d=>d.balance===0).length;
  return '<div class="debt-heading"><div><h1>Debt tracker</h1><div class="eyebrow">Balances and payment records</div></div><button class="primary" type="button" data-act="adddebt">+ Account</button></div>'+
    '<section class="panel debt-overview"><div class="debt-overview-main"><small>Recorded outstanding balance</small><strong>'+money(!ds.length?0:knownBalances.length?sum(knownBalances.map(d=>d.balance)):null)+'</strong></div>'+
    '<div class="debt-overview-stats">'+debtMetric("Monthly payments",money(!ds.length?0:knownPayments.length?sum(knownPayments.map(d=>d.payment)):null))+debtMetric("Accounts at zero",cleared+" / "+ds.length)+'</div>'+
    ((knownBalances.length!==ds.length||knownPayments.length!==ds.length)?'<small>Totals exclude unknown amounts.</small>':'')+'</section>'+
    debtResolution()+
    '<div class="debt-section-heading"><h2>Accounts</h2><small>'+ds.length+' tracked</small></div>'+
    (ds.length?'<div class="debt-card-list">'+ds.map(debtCard).join("")+'</div>':'<div class="panel"><p class="muted">Add balances manually to begin tracking your debt.</p></div>')+
    '<p class="muted debt-disclaimer">Recorded balances are separate from bill ledger payments. Limit remaining is calculated from the entered balance and limit; it is not a lender-reported available credit figure.</p>';
}
document.addEventListener("toggle",event=>{
  const el=event.target;
  if(el.id==="trend-raw"&&el.isConnected){trendRawOpen=el.open;return;}
  if(el.id==="plan-schedule"&&el.isConnected){planScheduleOpen=el.open;return;}
  if(!el.matches?.("details[data-debt-history]")||!el.isConnected)return;
  if(el.open)openDebtHistories.add(el.dataset.debtHistory);else openDebtHistories.delete(el.dataset.debtHistory);
},true);
function historicalAverages() {
  return (
    '<h3>Historical averages</h3><div class="notice">Averages include months with recorded numeric values in the relevant category; forecasts are excluded. Open entries may still be unpaid.</div><div class="panel scroll history-scroll"><table class="matrix history-matrix"><thead><tr><th class="sticky">Year</th><th>Avg income</th><th>Avg bills</th><th>Avg after bills</th></tr></thead><tbody>' +
    Object.keys(db.years)
      .sort()
      .reverse()
      .map((y) => {
        let ts = MONTHS.map((_, m) => totals(y, m, true)),
          rs = db.years[y].rows,
          has = (m, k) =>
            rs.some(
              (r) =>
                applies(r, m) &&
                r.months[m].status !== "forecast" &&
                r.kind === k &&
                (k === "income" || r.include) &&
                amount(r, m) !== null,
            ),
          avg = (k, filter) => {
            let a = ts.filter((t, m) => filter(m)).map((t) => t[k]);
            return a.length ? sum(a) / a.length : null;
          };
        return (
          '<tr><td class="sticky">' +
          y +
          "</td><td>" +
          money(avg("income", (m) => has(m, "income"))) +
          "</td><td>" +
          money(avg("bills", (m) => has(m, "bill"))) +
          "</td><td>" +
          money(avg("after", (m) => has(m, "income") && has(m, "bill"))) +
          "</td></tr>"
        );
      })
      .join("") +
    "</tbody></table></div>" +
    patterns()
  );
}

// Historical analysis: recorded values only, missing is not zero.
const TREND_METRICS={bills:"Gross bills",income:"Gross income",after:"After bill pay",debt:"Debt payments"};
let trendYear=null,trendCompare="",trendMetric="bills",trendItem="",trendMonth=month,trendRawOpen=false;
function trendKey(r){return JSON.stringify([r.kind,r.name]);}
function trendCatalog(years){
  const map=new Map();
  for(const y of Object.values(years))for(const r of y.rows)map.set(trendKey(r),{key:trendKey(r),name:r.name,kind:r.kind});
  return [...map.values()].sort((a,b)=>a.name.localeCompare(b.name)||a.kind.localeCompare(b.kind));
}
function trendSeries(years,y,metric,item){
  const rows=years[y]?.rows||[];
  const relevant=r=>metric==="item"?trendKey(r)===item:metric==="income"?r.kind==="income":metric==="debt"?r.kind==="bill"&&r.include&&r.debt:metric==="bills"?r.kind==="bill"&&r.include:r.kind==="income"||(r.kind==="bill"&&r.include);
  return Array.from({length:12},(_,m)=>{
    const active=rows.filter(r=>relevant(r)&&(r.annualMonth===null||r.annualMonth===m));
    const known=active.filter(r=>r.months[m].status!=="forecast"&&Number.isFinite(r.months[m].amount));
    const income=known.filter(r=>r.kind==="income"),bills=known.filter(r=>r.kind==="bill");
    const total=xs=>xs.reduce((n,r)=>n+Math.round(r.months[m].amount*100),0);
    const value=metric==="after"?(income.length&&bills.length?total(income)-total(bills):null):known.length?total(known):null;
    return {value,known:known.length,expected:active.length,forecast:active.filter(r=>r.months[m].status==="forecast").length,partial:known.length<active.length};
  });
}
function trendStats(series){
  const valid=series.filter(p=>p.value!==null),values=valid.map(p=>p.value),total=values.reduce((a,b)=>a+b,0);
  return {count:values.length,total:values.length?total:null,avg:values.length?total/values.length:null,min:values.length?Math.min(...values):null,max:values.length?Math.max(...values):null,partial:valid.filter(p=>p.partial).length};
}
function trendMatched(a,b){
  const pairs=a.map((p,i)=>[p,b[i]]).filter(([x,y])=>x.value!==null&&y&&y.value!==null);
  return {count:pairs.length,delta:pairs.length?pairs.reduce((n,[x,y])=>n+x.value-y.value,0):null,partial:pairs.filter(([x,y])=>x.partial||y.partial).length};
}
const trendMoney=v=>money(v===null?null:v/100);
const trendSigned=v=>v===null?"—":(v>0?"+":v<0?"−":"")+trendMoney(Math.abs(v));
function trendChart(a,b,yr,other){
  const values=[...a,...b].filter(p=>p.value!==null).map(p=>p.value);
  if(!values.length)return '<div class="trend-empty">No recorded amounts for this selection.</div>';
  const lo=Math.min(0,...values),hi=Math.max(0,...values),span=hi-lo||1;
  const x=i=>45+i*23,y=v=>12+(hi-v)/span*130;
  function draw(points,cls){
    return points.map((p,i)=>{
      if(p.value===null)return "";
      const prev=points[i-1],style=cls+(p.partial?" trend-incomplete":"");
      const line=prev&&prev.value!==null?'<line class="'+cls+(prev.partial||p.partial?" trend-incomplete":"")+'" x1="'+x(i-1)+'" y1="'+y(prev.value)+'" x2="'+x(i)+'" y2="'+y(p.value)+'"/>':"";
      return line+'<circle class="'+style+'" cx="'+x(i)+'" cy="'+y(p.value)+'" r="3"/>';
    }).join("");
  }
  const axis=v=>{const n=v/100;return Math.abs(n)>=1000?(n/1000).toLocaleString("en-US",{maximumFractionDigits:1})+"k":n.toLocaleString("en-US",{maximumFractionDigits:1});};
  const ticks=[hi,(hi+lo)/2,lo].filter((v,i,all)=>all.indexOf(v)===i);
  return '<svg class="trend-chart" viewBox="0 0 320 170" role="img" aria-label="'+esc("Monthly amounts in "+yr+(other?" and "+other:"")+". Exact values are below.")+'">'+
    ticks.map(v=>'<line class="trend-grid" x1="45" y1="'+y(v)+'" x2="298" y2="'+y(v)+'"/><text x="40" y="'+(y(v)+3)+'" text-anchor="end">'+esc(axis(v))+'</text>').join("")+
    (lo<0&&hi>0?'<line class="trend-zero" x1="45" y1="'+y(0)+'" x2="298" y2="'+y(0)+'"/>':'')+
    '<line class="trend-selected" x1="'+x(trendMonth)+'" y1="9" x2="'+x(trendMonth)+'" y2="145"/>'+
    draw(b,"trend-secondary")+draw(a,"trend-primary")+
    [0,2,4,6,8,11].map(i=>'<text x="'+x(i)+'" y="163" text-anchor="middle">'+MONTHS[i].slice(0,3)+'</text>').join("")+'</svg>';
}
function trendOption(v,label,selected){return '<option value="'+esc(v)+'"'+(String(v)===String(selected)?' selected':'')+'>'+esc(label)+'</option>';}
function trendCoverage(p){return p.value===null?(p.expected===0?"Not scheduled":"No recorded total · "+p.known+" / "+p.expected+" entries"):(p.known+" / "+p.expected+" recorded"+(p.forecast?" · "+p.forecast+" forecast excluded":""));}
function trends(){
  const years=Object.keys(db.years).sort().reverse();
  if(!years.includes(String(trendYear)))trendYear=years.includes(String(year))?String(year):years[0];
  if(!years.includes(trendCompare)||trendCompare===trendYear)trendCompare="";
  const catalog=trendCatalog(db.years);
  if(!catalog.some(x=>x.key===trendItem))trendItem=catalog[0]?.key||"";
  const item=catalog.find(x=>x.key===trendItem),label=trendMetric==="item"?item?.name||"Line item":TREND_METRICS[trendMetric];
  const a=trendSeries(db.years,trendYear,trendMetric,trendItem),b=trendCompare?trendSeries(db.years,trendCompare,trendMetric,trendItem):[];
  const stats=trendStats(a),matched=trendMatched(a,b);
  const select=(id,title,options)=>'<label>'+title+'<select id="'+id+'">'+options+'</select></label>';
  const picked=[[trendYear,a[trendMonth]],...(trendCompare?[[trendCompare,b[trendMonth]]]:[])];
  const value=p=>trendMoney(p.value)+(p.value!==null&&p.partial?' <sup>*</sup>':'');
  const selectedDetail='<div class="trend-detail"><h3>'+MONTHS[trendMonth]+'</h3><div class="trend-detail-grid">'+picked.map(([yr,p])=>'<div><small>'+esc(yr)+'</small><strong>'+trendMoney(p.value)+'</strong><small>'+esc(trendCoverage(p))+'</small></div>').join("")+'</div>'+
    (trendCompare?'<small>Difference: '+trendSigned(a[trendMonth].value===null||b[trendMonth].value===null?null:a[trendMonth].value-b[trendMonth].value)+'</small>':'')+'</div>';
  return '<div class="trend-workspace"><div><h1>Historical insights</h1><div class="eyebrow">Recorded amounts · forecasts excluded</div></div>'+
    '<div class="panel trend-controls">'+select("trend-metric","Explore",Object.entries(TREND_METRICS).map(([v,n])=>trendOption(v,n,trendMetric)).join("")+trendOption("item","Individual line item",trendMetric))+
    (trendMetric==="item"?select("trend-item","Line item",catalog.map(x=>trendOption(x.key,x.name+" · "+x.kind,trendItem)).join(""))+'<small>Matched by exact name and type across years. Duplicate matching entries are added; renamed entries remain separate.</small>':'')+
    '<div class="trend-control-pair">'+select("trend-year","Year",years.map(y=>trendOption(y,y,trendYear)).join(""))+select("trend-compare","Compare with",trendOption("","None",trendCompare)+years.filter(y=>y!==trendYear).map(y=>trendOption(y,y,trendCompare)).join(""))+'</div></div>'+
    '<section class="panel trend-hero"><small>'+esc(label)+' · '+esc(trendYear)+'</small><strong class="trend-average">'+trendMoney(stats.avg)+'</strong><small>Average per recorded month · '+stats.count+' of 12'+(stats.partial?' · '+stats.partial+' incomplete':'')+'</small>'+
    trendChart(a,b,trendYear,trendCompare)+'<div class="trend-legend"><span><i class="trend-swatch"></i>'+esc(trendYear)+'</span>'+(trendCompare?'<span><i class="trend-swatch secondary-swatch"></i>'+esc(trendCompare)+'</span>':'')+'<span>Gaps = missing · hollow / dashed = incomplete</span></div>'+
    '<div class="trend-stats">'+debtMetric("Recorded total",trendMoney(stats.total))+debtMetric("Lowest month",trendMoney(stats.min))+debtMetric("Highest month",trendMoney(stats.max))+'</div>'+
    (trendCompare?'<div class="trend-comparison">'+debtMetric("Difference · matched months",trendSigned(matched.delta))+'<small>'+matched.count+' matching months'+(matched.partial?' · '+matched.partial+' incomplete':'')+'. '+esc(trendYear)+' minus '+esc(trendCompare)+'.</small></div>':'')+'</section>'+
    '<section class="panel trend-month-panel"><h2>Monthly breakdown</h2><small>Tap a month to see recording coverage.</small><div class="trend-months"><div class="trend-month-row trend-month-header"><span>Month</span><span>'+esc(trendYear)+'</span>'+(trendCompare?'<span>'+esc(trendCompare)+'</span>':'')+'</div>'+
    a.map((p,i)=>'<button type="button" class="trend-month-row'+(i===trendMonth?' active':'')+'" data-act="trendMonth" data-m="'+i+'" aria-pressed="'+(i===trendMonth)+'"><span>'+MONTHS[i].slice(0,3)+'</span><span>'+value(p)+'</span>'+(trendCompare?'<span>'+value(b[i])+'</span>':'')+'</button>'+(i===trendMonth?selectedDetail:'')).join("")+'</div>'+
    '<small>* Incomplete: scheduled entries are missing or forecast. Recorded amounts may still be unpaid.</small></section>'+
    '<details class="panel trend-raw" id="trend-raw"'+(trendRawOpen?' open':'')+'><summary>Raw tables & annual averages</summary>'+historicalAverages()+patterns(trendYear)+'</details></div>';
}

// Keep one scroll position per annual year for this app session.
const annualPositions=new Map();
let annualGestureActive=false, stopAnnualGesture=null;
function captureAnnualPosition(){
  const s=document.querySelector(".annual-scroll");
  if(s)annualPositions.set(Number(s.dataset.year),{x:s.scrollLeft,y:s.scrollTop});
  if(stopAnnualGesture)stopAnnualGesture();
  stopAnnualGesture=null;
}
function jumpAnnualMonth(s,m){
  const target=s.querySelector('th[data-month="'+m+'"]'), frozen=s.querySelector('th.sticky');
  if(!target||!frozen)return;
  const x=s.scrollLeft+target.getBoundingClientRect().left-frozen.getBoundingClientRect().right;
  s.scrollLeft=Math.max(0,Math.min(s.scrollWidth-s.clientWidth,x));
}
// Single-finger drags lock to the dominant axis. Mouse, wheel, keyboard
// keep their native behavior. Multi-touch ends the custom drag without zooming.
function wireAnnualTouch(s){
  let g=null,frame=0,blockedUntil=0;
  function stop(){if(frame){cancelAnimationFrame(frame);frame=0;}g=null;annualGestureActive=false;}
  stopAnnualGesture=stop;
  s.addEventListener("touchstart",e=>{
    stop();
    blockedUntil=0;
    if(e.touches.length!==1)return;
    const t=e.touches[0];
    g={id:t.identifier,x:t.clientX,y:t.clientY,lastX:t.clientX,lastY:t.clientY,lastTime:performance.now(),axis:null,v:0};
    annualGestureActive=true;
  },{passive:true});
  s.addEventListener("touchmove",e=>{
    if(!g)return;
    if(e.touches.length!==1){stop();return;}
    const t=e.touches[0];if(t.identifier!==g.id){stop();return;}
    const dx=t.clientX-g.x,dy=t.clientY-g.y;
    if(!g.axis){
      if(Math.max(Math.abs(dx),Math.abs(dy))<7)return;
      g.axis=Math.abs(dx)>Math.abs(dy)?"x":"y";
    }
    if(!e.cancelable){stop();return;}
    e.preventDefault();
    const now=performance.now(),delta=g.axis==="x"?g.lastX-t.clientX:g.lastY-t.clientY;
    const before=g.axis==="x"?s.scrollLeft:s.scrollTop;
    if(g.axis==="x")s.scrollLeft+=delta;else s.scrollTop+=delta;
    const after=g.axis==="x"?s.scrollLeft:s.scrollTop;
    const dt=Math.max(8,now-g.lastTime);
    g.v=0.65*(after-before)/dt+0.35*g.v;
    g.lastX=t.clientX;g.lastY=t.clientY;g.lastTime=now;
    blockedUntil=now+400;
  },{passive:false});
  s.addEventListener("touchend",e=>{
    if(!g)return;
    const {axis,v,lastTime}=g;g=null;
    if(!axis||e.touches.length){annualGestureActive=false;return;}
    blockedUntil=performance.now()+400;
    let speed=performance.now()-lastTime<100?Math.max(-2.5,Math.min(2.5,v)):0,last=performance.now();
    function coast(now){
      const dt=Math.min(32,now-last);last=now;
      const before=axis==="x"?s.scrollLeft:s.scrollTop;
      if(axis==="x")s.scrollLeft+=speed*dt;else s.scrollTop+=speed*dt;
      const after=axis==="x"?s.scrollLeft:s.scrollTop;
      speed*=Math.pow(0.92,dt/16);
      if(Math.abs(speed)<0.035||after===before){frame=0;annualGestureActive=false;return;}
      frame=requestAnimationFrame(coast);
    }
    if(Math.abs(speed)>0.12)frame=requestAnimationFrame(coast);else annualGestureActive=false;
  },{passive:true});
  s.addEventListener("touchcancel",stop,{passive:true});
  s.addEventListener("click",e=>{if(e.detail!==0&&performance.now()<blockedUntil){e.preventDefault();e.stopPropagation();}},true);
}
// Keep the rail mounted across data refreshes so the copper marker can glide.
const NAV_ICONS = {
  "ledger": "<rect x=\"5\" y=\"3\" width=\"14\" height=\"18\" rx=\"2\"/><path d=\"M8 8h8M8 12h8M8 16h5\"/>",
  "annual": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"2\"/><path d=\"M3 9h18M9 9v11M15 9v11M3 14h18\"/>",
  "calendar": "<rect x=\"3\" y=\"5\" width=\"18\" height=\"16\" rx=\"2\"/><path d=\"M7 3v4m10-4v4M3 10h18M8 14h2m4 0h2m-8 3h2\"/>",
  "debt": "<rect x=\"3\" y=\"5\" width=\"18\" height=\"14\" rx=\"3\"/><path d=\"M3 10h18M7 15h4\"/>",
  "trends": "<path d=\"M4 20V12m5 8V7m5 13v-5m5 5V4\"/>",
  "settings": "<circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2\"/><circle cx=\"12\" cy=\"12\" r=\"8\"/>"
};
function renderNav() {
  const nav = $("#nav");
  let rail = nav.querySelector(".nav-rail");
  if (!rail) {
    nav.innerHTML = '<div class="nav-rail">' + TABS.map(([k,n]) =>
      '<button type="button" data-act="tab" data-id="'+k+'"><svg class="nav-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'+NAV_ICONS[k]+'</svg><span>'+n+'</span></button>'
    ).join("") + '</div>';
    rail=nav.firstElementChild;
  }
  if(rail.dataset.active!==tab){
    rail.dataset.active=tab;
    for(const button of rail.querySelectorAll("button")){
      const selected=button.dataset.id===tab;
      button.classList.toggle("active",selected);
      if(selected)button.setAttribute("aria-current","page");else button.removeAttribute("aria-current");
    }
  }
}
let motionPhase=false, statusMotion=null;
function statusElement(id,m){
  return Array.from(document.querySelectorAll('button[data-act="cycleStatus"]')).find(el=>el.dataset.id===id&&Number(el.dataset.m)===m);
}
function applyStatusMotion(){
  if(!statusMotion)return;
  const elapsed=performance.now()-statusMotion.start;
  if(elapsed>=160 || theme!=="dark" || document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches){statusMotion=null;return;}
  const button=statusElement(statusMotion.id,statusMotion.m);
  if(!button || !button.classList.contains(statusMotion.to))return;
  button.style.setProperty("--status-from-color",statusMotion.color);
  button.style.setProperty("--status-from-bg",statusMotion.background);
  button.style.setProperty("--status-from-border",statusMotion.border);
  button.style.setProperty("--status-motion-delay",(-elapsed)+"ms");
  button.classList.add("status-morph");
}
function render({jumpToMonth=false,motion=""}={}) {
  cancelStatusHold();
  captureAnnualPosition();
  document.body.classList.toggle("light", theme === "light");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#F3E5D0" : "#0A0605");
  renderNav();
  const app=$("#app");
  if(motion && theme==="dark" && !document.hidden){
    motionPhase=!motionPhase;
    app.dataset.motionDirection=motion;
    app.dataset.motion=motionPhase?"a":"b";
  }else{
    delete app.dataset.motion;
    delete app.dataset.motionDirection;
  }
  $("#app").innerHTML =
    (db.demo
      ? '<div class="notice no-print">DEMO MODE · fictional financial data</div>'
      : "") + { ledger, annual, calendar, debt, trends, settings }[tab]();
  const annualScroll=document.querySelector(".annual-scroll");
  if(annualScroll){
    const saved=annualPositions.get(year);
    if(saved){annualScroll.scrollLeft=saved.x;annualScroll.scrollTop=saved.y;}
    if(jumpToMonth||!saved)jumpAnnualMonth(annualScroll,month);
    wireAnnualTouch(annualScroll);
  }
  applyStatusMotion();
}
const dialog = $("#editor"),
  form = $("#form");

/* The native keyboard shrinks the visual viewport, not necessarily the layout
   viewport. Fit the editor to the visible rectangle without changing page scroll. */
function editorViewportRect(view, width, height, safe={}){
  const w=Math.max(1,view?.width || width),h=Math.max(1,view?.height || height);
  const gap=Math.min(10,w/10,h/10);
  const l=Math.min(w/4,Math.max(gap,(safe.left||0)+gap)),r=Math.min(w/4,Math.max(gap,(safe.right||0)+gap));
  const t=Math.min(h/3,Math.max(gap,(safe.top||0)+gap));
  const b=Math.min(h/4,Math.max(gap,(safe.bottom||0)+gap));
  return {x:(view?.offsetLeft||0)+(l+w-r)/2,y:(view?.offsetTop||0)+(t+h-b)/2,
    width:Math.max(1,Math.min(480,w-l-r)),height:Math.max(1,h-t-b)};
}
// Dock a monthly ledger editor below Income if the actual desktop workspace
// has sufficient visible space. Otherwise center vertically on the right.
// Keep the same native modal, draft closure, viewport fitting and revision guard.
function desktopEditorDock(rect, width, height){
  if(!rect || width<1240 || rect.width<285 || rect.left<0 || rect.right>width ||
     rect.bottom<0 || height-rect.bottom<330)return null;
  const top=Math.max(12,rect.bottom+12);
  return {left:rect.left,top,width:Math.min(480,rect.width),height:height-top-12};
}
let editorFrame=0,editorViewportBound=false;
function fitEditor(){
  editorFrame=0;
  if(!dialog.open)return;
  const view=window.visualViewport,style=getComputedStyle(document.documentElement);
  const safe=Object.fromEntries(["top","bottom","left","right"].map(k=>[k,parseFloat(style.getPropertyValue("--editor-safe-"+k))||0]));
  // Home-indicator inset belongs to the full screen, not the keyboard edge.
  if(view&&window.innerHeight-view.height>120&&Math.abs(view.scale-1)<.05)safe.bottom=0;
  const r=editorViewportRect(view,window.innerWidth,window.innerHeight,safe);
  for(const [key,value] of Object.entries(r))dialog.style.setProperty("--editor-"+key,value+"px");
  for(const key of ["left","right","top","translate","width"])dialog.style.removeProperty("--desktop-editor-"+key);
  if(tab==="ledger"&&form.querySelector("#amount-preview")&&
     matchMedia("(min-width:1240px) and (hover:hover) and (pointer:fine)").matches){
    const dock=desktopEditorDock($(".income-section")?.getBoundingClientRect(),window.innerWidth,window.innerHeight);
    if(dock){
      for(const key of ["left","top","width"])dialog.style.setProperty("--desktop-editor-"+key,dock[key]+"px");
      dialog.style.setProperty("--desktop-editor-right","auto");
      dialog.style.setProperty("--desktop-editor-translate","0px");
      dialog.style.setProperty("--editor-height",dock.height+"px");
    }
  }
  dialog.classList.add("viewport-fit");
  dialog.classList.toggle("short-editor-viewport",r.height<230);
  // Scroll only the inner field region; never pull the page behind the modal.
  const active=document.activeElement,fields=dialog.classList.contains("short-editor-viewport")?dialog:form.querySelector(".editor-fields");
  if(fields&&active&&fields.contains(active)&&active.matches("input,textarea,select")){
    const a=active.getBoundingClientRect(),b=fields.getBoundingClientRect();
    if(a.bottom>b.bottom-4)fields.scrollTop+=a.bottom-b.bottom+8;
    else if(a.top<b.top+4)fields.scrollTop-=b.top-a.top+8;
  }
}
function queueEditorFit(){
  if(dialog.open&&!editorFrame)editorFrame=requestAnimationFrame(fitEditor);
}
function openEditor(){
  // Reset per-dialog layout, including custom non-form dialogs.
  dialog.classList.toggle("structured-editor",!!form.querySelector(".editor-actions"));
  dialog.showModal();
  const heading=form.querySelector("h2[autofocus]");
  if(heading)heading.focus({preventScroll:true});
  fitEditor();
  if(!editorViewportBound){
    window.visualViewport?.addEventListener("resize",queueEditorFit);
    window.visualViewport?.addEventListener("scroll",queueEditorFit);
    window.addEventListener("resize",queueEditorFit);
    dialog.addEventListener("focusin",queueEditorFit);
    editorViewportBound=true;
  }
  queueEditorFit();
}
function releaseEditorFit(){
  if(dialog.open)return; // A close event can arrive after another editor opens.
  if(editorFrame)cancelAnimationFrame(editorFrame);
  editorFrame=0;
  if(editorViewportBound){
    window.visualViewport?.removeEventListener("resize",queueEditorFit);
    window.visualViewport?.removeEventListener("scroll",queueEditorFit);
    window.removeEventListener("resize",queueEditorFit);
    dialog.removeEventListener("focusin",queueEditorFit);
    editorViewportBound=false;
  }
  dialog.classList.remove("viewport-fit","structured-editor","short-editor-viewport");
  for(const key of ["x","y","width","height"])dialog.style.removeProperty("--editor-"+key);
  for(const key of ["left","right","top","translate","width"])dialog.style.removeProperty("--desktop-editor-"+key);
}
dialog.addEventListener("close",releaseEditorFit);

let onSubmit = null;
function modal(title, body, fn, meta="", focusHeading=false) {
  onSubmit = fn;
  form.innerHTML =
    '<div class="editor-heading"><h2 tabindex="-1"'+(focusHeading?' autofocus':'')+'>' + title + '</h2>' +
    (meta ? '<div class="editor-meta">'+esc(meta)+'</div>' : '') +
    '</div><div class="editor-fields">' + body +
    '</div><div class="toolbar editor-actions"><button type="button" data-act="close">Cancel</button><button class="primary" type="submit">Save</button></div>';
  openEditor();
}
function fld(name, label, value = "", type = "text", extra = "") {
  // Keep native number validation, but request the appropriate mobile keypad.
  if (type === "number" && !/\binputmode\s*=/.test(extra)) {
    const step = extra.match(/\bstep="([^"]+)"/)?.[1];
    const decimal = step === "any" || (step !== undefined && !Number.isInteger(Number(step)));
    extra += ' inputmode="' + (decimal ? "decimal" : "numeric") + '"';
  }
  return (
    "<label>" +
    label +
    '<input name="' +
    name +
    '" type="' +
    type +
    '" value="' +
    esc(value) +
    '" ' +
    extra +
    "></label>"
  );
}
function opts(obj, selected) {
  return Object.entries(obj)
    .map(
      ([k, v]) =>
        '<option value="' +
        esc(k) +
        '" ' +
        (String(k) === String(selected) ? "selected" : "") +
        ">" +
        esc(v) +
        "</option>",
    )
    .join("");
}
function ordinal(n) {
  return n + ([11,12,13].includes(n%100) ? "th" : ({1:"st",2:"nd",3:"rd"}[n%10]||"th"));
}
function incomeSchedule() {
  if(failed){notice("Resolve unsaved changes before changing the pay schedule.");return;}
  const selectedYear=year;
  const income=records().filter(r=>r.kind==="income");
  if(!income.length){rowEdit("income");return;}
  const days='<option value="">Not scheduled</option>'+Array.from({length:31},(_,i)=>'<option value="'+(i+1)+'">'+ordinal(i+1)+'</option>').join("");
  const body='<p class="muted">Set recurring pay dates for '+selectedYear+'. These apply to all scheduled months. Individual month overrides stay in place.</p>'+
    '<div class="pay-schedule">'+income.map(r=>{
      const overrides=r.months.filter((c,m)=>applies(r,m)&&c.date!==null).length;
      return '<div class="pay-schedule-row"><label>'+esc(r.name)+(r.annualMonth!==null?' · '+MONTHS[r.annualMonth]:'')+
        '<select name="pay-'+esc(r.id)+'" data-pay-id="'+esc(r.id)+'">'+days+'</select></label>'+
        (overrides?'<small>'+overrides+' month-specific override'+(overrides===1?'':'s')+' retained</small>':'')+'</div>';
    }).join("")+'</div>'+
    (income.filter(r=>r.annualMonth===null&&/^pay\s*1$/i.test(r.name.trim())).length===1&&income.filter(r=>r.annualMonth===null&&/^pay\s*2$/i.test(r.name.trim())).length===1?
      '<button type="button" id="salary-preset">Use 1st &amp; 15th for Pay 1 / Pay 2</button>':'')+
    '<p class="muted">Dates are nominal calendar days; adjust individual months for early deposits, weekends or holidays.</p>';
  modal("Pay schedule · "+selectedYear,body,f=>{
    if(year!==selectedYear)throw Error("Year changed. Reopen Pay schedule.");
    const changes=income.map(r=>{
      const value=f.get("pay-"+r.id), day=value===""?null:Number(value);
      if(value===null||(day!==null&&(!Number.isInteger(day)||day<1||day>31)))throw Error("Invalid pay date.");
      return [r,day];
    });
    for(const [r,day] of changes)r.day=day;
  });
  const controls=Array.from(form.querySelectorAll("[data-pay-id]"));
  for(const el of controls)el.value=String(income.find(r=>r.id===el.dataset.payId).day??"");
  const preset=form.querySelector("#salary-preset");
  if(preset)preset.onclick=()=>{
    for(const el of controls){
      const r=income.find(x=>x.id===el.dataset.payId);
      if(r.annualMonth!==null)continue;
      if(/^pay\s*1$/i.test(r.name.trim()))el.value="1";
      if(/^pay\s*2$/i.test(r.name.trim()))el.value="15";
    }
    dirty=true;
  };
}
function openMissingAmount(id) {
  const r=missingAmounts(records(),month).find(x=>x.id===id);
  if(!r){if(dialog.open)dialog.close();render();return;}
  if(dialog.open)dialog.close();
  cellEdit(r.id,month);
  form.querySelector('input[name="amount"]')?.focus();
}
function fixMissingAmounts() {
  if(failed){notice("Resolve unsaved changes before editing amounts.");return;}
  const rows=missingAmounts(records(),month).sort((a,b)=>(dueDay(a,month)??99)-(dueDay(b,month)??99));
  if(!rows.length){render();return;}
  if(rows.length===1){openMissingAmount(rows[0].id);return;}
  onSubmit=null;
  form.innerHTML='<h2>Missing amounts · '+MONTHS[month]+' '+year+'</h2><p class="muted">Choose an entry to enter its amount.</p><div class="missing-list">'+rows.map(r=>'<button type="button" data-act="missingSelect" data-id="'+esc(r.id)+'"><span>'+esc(r.name)+'<small>'+ (r.kind==="income"?"Income":"Bill")+' · '+(dueDay(r,month)? "Day "+dueDay(r,month):"No date")+'</small></span><span aria-hidden="true">›</span></button>').join("")+'</div><button type="button" data-act="close">Back to ledger</button>';
  openEditor();
}
// Build the entire change set before touching a cell. Month indices are year-local.
function amountPlan(r, m, f) {
  const value = num(f.get("amount"));
  if (value === null || !Number.isFinite(value) || value < 0 ||
      value > 9999999999.99 || Math.abs(value * 100 - cents(value)) > 0.0001)
    throw Error("Enter an amount in dollars and cents. Use 0 for no charge.");
  const range = {
    previous: [0, m - 1], upcoming: [m + 1, 11], year: [0, 11],
    custom: [num(f.get("fromMonth")), num(f.get("toMonth"))],
  }[f.get("scope")];
  if (!range || !range.every(i => Number.isInteger(i) && i >= 0 && i < 12) || range[0] > range[1])
    throw Error("Select a valid month range, earliest month first.");
  const applicable = r.months.map((_, i) => i)
    .filter(i => i >= range[0] && i <= range[1] && applies(r, i));
  if (!applicable.length) throw Error("No scheduled months in this range.");
  const changes = applicable.filter(i => r.months[i].amount !== value);
  const conflicts = changes.filter(i => {
    const c = r.months[i];
    const fullPayment = c.status === "cleared" || c.status === "pending";
    // A recorded full payment must agree with the proposed scheduled amount.
    return (c.paid !== null && (c.paid > value || (fullPayment && c.paid !== value))) ||
      (c.status === "partial" && (c.paid === null || c.paid >= value));
  });
  if (conflicts.length)
    throw Error("Review payments individually before applying this amount in " +
      conflicts.map(i => MONTHS[i]).join(", ") + ".");
  const replaced = changes.filter(i => r.months[i].amount !== null).length;
  const span = MONTHS[applicable[0]] +
    (applicable.length > 1 ? "–" + MONTHS[applicable.at(-1)] : "");
  return {value, changes, replaced, span};
}
function applyAmounts(r, m, f) {
  const plan = amountPlan(r, m, f);
  if (!plan.changes.length) throw Error("All selected amounts already match.");
  if (plan.replaced && !f.has("overwrite")) throw Error("Confirm replacement of recorded amounts.");
  for (const i of plan.changes) r.months[i].amount = plan.value;
}
function amountControls(m) {
  const months = opts(MONTHS, m);
  return '<label>Apply amount to<select name="scope">' +
    '<option value="single">This month only</option>' +
    '<option value="previous"'+(m === 0 ? ' disabled' : '')+'>All previous months</option>' +
    '<option value="upcoming"'+(m === 11 ? ' disabled' : '')+'>All upcoming months</option>' +
    '<option value="year">Entire year</option><option value="custom">Custom month range</option></select></label>' +
    '<div class="editor-pair" id="amount-range" hidden><label>From<select name="fromMonth">'+months+
    '</select></label><label>Through<select name="toMonth">'+months+'</select></label></div>' +
    '<div id="amount-preview" role="status" hidden></div>' +
    '<label class="check" id="amount-confirm" hidden><input type="checkbox" name="overwrite"> Replace recorded amounts</label>';
}
function bindAmountPreview(r, m) {
  const fields = form.elements;
  const submit = form.querySelector('button[type="submit"]');
  const preview = $("#amount-preview");
  function refresh() {
    const bulk = fields.scope.value !== "single";
    fields.overwrite.checked = false;
    fields.overwrite.required = false;
    $("#amount-confirm").hidden = true;
    $("#amount-range").hidden = fields.scope.value !== "custom";
    preview.hidden = !bulk;
    for (const el of form.querySelectorAll(".monthly-detail")) el.hidden = bulk;
    fields.amount.required = bulk;
    submit.textContent = bulk ? "Apply amount" : "Save";
    submit.disabled = false;
    if (!bulk) return;
    try {
      const plan = amountPlan(r, m, new FormData(form));
      preview.textContent = r.name + " · " + plan.span + " " + year + " · " + money(plan.value) +
        " each. Changes " + plan.changes.length + (plan.changes.length === 1 ? " month" : " months") +
        " and replaces " + plan.replaced + " recorded " + (plan.replaced === 1 ? "amount." : "amounts.") +
        " Only amounts change.";
      submit.disabled = !plan.changes.length;
      fields.overwrite.required = plan.replaced > 0;
      $("#amount-confirm").hidden = !plan.replaced;
    } catch (e) {
      preview.textContent = e.message;
      submit.disabled = true;
    }
  }
  fields.amount.oninput = refresh;
  fields.scope.onchange = fields.fromMonth.onchange = fields.toMonth.onchange = refresh;
  // Never discard a draft note, date or payment when switching to a range.
  const details = [...form.querySelectorAll(".monthly-detail input, .monthly-detail textarea")];
  for (const el of details) el.oninput = () => {
    fields.scope.disabled = details.some(input => input.value !== input.defaultValue || input.validity.badInput);
  };
}
function cellEdit(id, m) {
  let r = records().find((x) => x.id === id),
    c = r.months[m];
  const selectedYear = year;
  modal(
    esc(r.name),
    '<div class="editor-amount">' +
    fld("amount","Amount ($)",c.amount ?? "","number",'step="0.01" min="0" placeholder="Unknown"') +
    '</div>' + amountControls(m) +
    '<div class="monthly-detail editor-status '+c.status+'"><span>Payment status</span><span class="editor-status-value"><span class="status-swatch" aria-hidden="true"></span>'+esc(STATES[c.status])+'</span></div>' +
    '<div class="monthly-detail editor-pair">' +
    fld("date",r.kind==="income"?"Pay day override":"Due day",(r.kind==="income"?c.date:dueDay(r,m)) ?? "","number",'min="1" max="31" placeholder="Optional"') +
    (c.status==="partial" ? fld("paid","Already paid ($)",c.paid ?? "","number",'step="0.01" min="0" placeholder="Optional"') : '<small class="editor-date-hint">'+(r.kind==="income"?"Blank = recurring pay day.":"Day of month · optional.")+'</small>') +
    '</div><details class="monthly-detail cell-note"><summary>Note' +
    (c.note.trim() ? ' <span class="cell-note-present">· Saved</span>' : ' <span class="muted">· Optional</span>') +
    '</summary><label>Monthly note<textarea name="note" rows="3">'+esc(c.note)+'</textarea></label></details>' +
    '<button type="button" class="monthly-detail editor-secondary" data-act="row" data-id="'+esc(id)+'">Line item settings <span aria-hidden="true">›</span></button>',
    (f) => {
      if (year !== selectedYear || !records().includes(r) || !applies(r, m))
        throw Error("Ledger changed. Reopen this entry.");
      if (f.has("scope") && f.get("scope") !== "single") return applyAmounts(r, m, f);
      const day=num(f.get("date"));
      if(day!==null&&(!Number.isInteger(day)||day<1||day>31))throw Error("Due day must be 1–31.");
      if(r.kind==="bill"&&r.day!==null){
        for(let i=0;i<12;i++)if(applies(r,i)&&r.months[i].date===null)r.months[i].date=r.day;
        r.day=null;
      }
      c.amount = num(f.get("amount"));
      if (c.status === "partial" && f.has("paid")) c.paid = num(f.get("paid"));
      c.date = day;
      if (f.has("note")) c.note = f.get("note");
    },
    MONTHS[m]+' '+year+' · Monthly entry',
  );
  bindAmountPreview(r, m);
}
function addIncome() {
  if(failed){notice("Resolve unsaved changes before adding income.");return;}
  const selectedYear=year, selectedMonth=month;
  modal("Add income",
    '<p class="muted">'+MONTHS[selectedMonth]+' '+selectedYear+'</p>'+
    fld("name","Income name","","text",'required maxlength="90" placeholder="e.g. Pay 1"')+
    '<div class="editor-pair editor-add-pair">'+fld("amount","Amount ($)","","number",'required min="0" max="9999999999.99" step="0.01" inputmode="decimal" placeholder="0.00"')+
    fld("day","Pay day (optional)","","number",'min="1" max="31" step="1" inputmode="numeric" placeholder="e.g. 15"')+'</div>'+
    '<label class="check"><input type="checkbox" name="repeat"> Repeat this amount through December</label>'+
    '<small>Repeating fills later months as forecasts.</small>',
    f=>{
      if(year!==selectedYear||month!==selectedMonth)throw Error("Month changed. Reopen Add income.");
      const name=String(f.get("name")||"").trim(), amount=Number(f.get("amount")), day=num(f.get("day"));
      if(!name||name.length>90||/[\u0000-\u001f\u007f]/.test(name))throw Error("Enter an income name.");
      if(f.get("amount")===""||f.get("amount")===null||!Number.isFinite(amount)||amount<0||amount>9999999999.99||Math.abs(amount*100-Math.round(amount*100))>0.0001)throw Error("Enter a valid dollar amount.");
      if(day!==null&&(!Number.isInteger(day)||day<1||day>31))throw Error("Pay day must be 1–31.");
      const target=row(name,day,null,{kind:"income"});
      target.months[selectedMonth]={...blank(),amount,status:"unmarked"};
      if(f.has("repeat"))for(let m=selectedMonth+1;m<12;m++)target.months[m]={...blank(),amount,status:"forecast"};
      records().push(target);
    });
  const submit=form.querySelector('button[type="submit"]');
  if(submit)submit.textContent="Add income";
}
function addBill() {
  if(failed){notice("Resolve unsaved changes before adding a bill.");return;}
  const selectedYear=year, selectedMonth=month;
  modal("Add bill",
    '<p class="muted">'+MONTHS[selectedMonth]+' '+selectedYear+'</p>'+
    fld("name","Bill name","","text",'required maxlength="90" placeholder="e.g. Electric"')+
    '<div class="editor-pair editor-add-pair">'+fld("amount","Amount ($)","","number",'min="0" max="9999999999.99" step="0.01" inputmode="decimal" placeholder="Unknown if blank"')+
    fld("day","Due day","","number",'min="1" max="31" step="1" inputmode="numeric" placeholder="e.g. 18"')+'</div>'+
    '<label>Frequency<select name="annual">'+opts({monthly:"Monthly",...Object.fromEntries(MONTHS.map((n,i)=>[i,"Annual · "+n]))},"monthly")+'</select></label>'+
    '<label class="check" id="bill-repeat"><input type="checkbox" name="repeat"> Repeat this amount through December</label>'+
    '<small id="bill-schedule-help">Repeating fills later months as forecasts.</small>'+
    '<details class="bill-advanced"><summary>More options</summary>'+
    '<label>Payment method<select name="method">'+opts({manual:"Manual",auto:"Automatic",card:"Credit card",other:"Other"},"manual")+'</select></label>'+
    '<label class="check"><input type="checkbox" name="debt"> Debt payment</label>'+
    '<label class="check"><input type="checkbox" name="include" checked> Include in Gross Bills</label>'+
    '</details>',
    f=>{
      if(year!==selectedYear||month!==selectedMonth)throw Error("Month changed. Reopen Add bill.");
      const name=String(f.get("name")||"").trim(), raw=f.get("amount"), amount=num(raw), day=num(f.get("day"));
      const schedule=f.get("annual"), annualMonth=schedule==="monthly"?null:Number(schedule);
      const method=f.get("method");
      if(!name||name.length>90||/[\u0000-\u001f\u007f]/.test(name))throw Error("Enter a bill name.");
      if(amount!==null&&(!Number.isFinite(amount)||amount<0||amount>9999999999.99||Math.abs(amount*100-Math.round(amount*100))>0.0001))throw Error("Enter a valid dollar amount or leave it blank.");
      if(day!==null&&(!Number.isInteger(day)||day<1||day>31))throw Error("Due day must be 1–31.");
      if(schedule===null||schedule===""||(annualMonth!==null&&(!Number.isInteger(annualMonth)||annualMonth<0||annualMonth>11)))throw Error("Invalid bill frequency.");
      if(!["manual","auto","card","other"].includes(method))throw Error("Invalid payment method.");
      const target=row(name,day,null,{kind:"bill",annualMonth,method,debt:f.has("debt"),include:f.has("include")});
      if(annualMonth!==null){
        target.months[annualMonth]={...target.months[annualMonth],amount,status:amount!==null&&annualMonth!==selectedMonth?"forecast":"unmarked"};
      }else{
        target.months[selectedMonth]={...target.months[selectedMonth],amount,status:"unmarked"};
        if(amount!==null&&f.has("repeat"))for(let m=selectedMonth+1;m<12;m++)target.months[m]={...target.months[m],amount,status:"forecast"};
      }
      records().push(target);
    });
  const submit=form.querySelector('button[type="submit"]');
  if(submit)submit.textContent="Add bill";
  const frequency=form.querySelector('select[name="annual"]'), repeat=form.querySelector('#bill-repeat'), help=form.querySelector('#bill-schedule-help');
  if(frequency&&repeat&&help)frequency.addEventListener("change",()=>{
    const monthly=frequency.value==="monthly";
    repeat.hidden=!monthly;
    const checkbox=repeat.querySelector("input");if(checkbox)checkbox.disabled=!monthly;
    help.textContent=monthly?"The amount applies to the selected month. Repeating fills later months as forecasts.":"The amount applies only to "+MONTHS[Number(frequency.value)]+".";
  });
}
function rowEdit(kind, id) {
  if(kind==="income"&&!id){addIncome();return;}
  if(kind==="bill"&&!id){addBill();return;}
  let r = id ? records().find((x) => x.id === id) : null;
  if (dialog.open) {
    if (dirty && !confirm("Discard the unsaved cell edit?")) return;
    dialog.close();
    dirty = false;
  }
  let k = r?.kind || kind;
  modal(
    r ? "Line item settings" : k === "income" ? "Add income" : "Add bill",
    fld("name", "Name", r?.name || "", "text", 'required maxlength="90"') +
      (k==="income"?fld(
        "day",
        "Recurring pay day",
        r?.day ?? "",
        "number",
        'min="1" max="31"',
      ):'<small>Due days are set in monthly entries.</small>') +
      '<label>Schedule<select name="annual">' +
      opts(
        {
          monthly: "Monthly",
          ...Object.fromEntries(MONTHS.map((n, i) => [i, "Annual · " + n])),
        },
        r?.annualMonth ?? "monthly",
      ) +
      "</select></label>" +
      (k === "bill"
        ? '<label>Payment method<select name="method">' +
          opts(
            {
              manual: "Manual",
              auto: "Automatic",
              card: "Credit card",
              other: "Other",
            },
            r?.method || "manual",
          ) +
          '</select></label><label class="check"><input type="checkbox" name="include" ' +
          (!r || r.include ? "checked" : "") +
          '> Include in Gross Bills</label><label class="check"><input type="checkbox" name="debt" ' +
          (r?.debt ? "checked" : "") +
          "> Count in debt payments</label>"
        : "") +
      (!r
        ? fld(
            "amount",
            "Initial amount (optional)",
            "",
            "number",
            'min="0" step="0.01"',
          ) +
          '<label class="check"><input type="checkbox" name="repeat" checked> Apply amount to scheduled months as forecast</label>'
        : '<button type="button" class="danger" data-act="deleteRow" data-id="' +
          id +
          '">Delete this line item for ' +
          year +
          "</button>"),
    (f) => {
      let a = f.get("annual") === "monthly" ? null : Number(f.get("annual")),
        target = r || row(f.get("name"), num(f.get("day")), null, { kind: k });
      // A frequency edit may discard date-only placeholders, never recorded amounts or statuses.
      if(k==="bill"&&a!==null&&a!==target.annualMonth){
        for(let m=0;m<12;m++)if(m!==a){
          const c=target.months[m];
          if(c.amount!==null||c.paid!==null||c.status!=="unmarked"||c.note)throw Error("Cannot hide recorded months. Keep the current schedule.");
        }
        for(let m=0;m<12;m++)if(m!==a)target.months[m].date=null;
      }
      Object.assign(target, {
        name: f.get("name").trim(),
        day: k==="income"?num(f.get("day")):null,
        annualMonth: a,
        method: f.get("method") || "manual",
        include: k === "income" || f.has("include"),
        debt: f.has("debt"),
      });
      if (!r) {
        let v = num(f.get("amount"));
        if (v !== null) {
          for (let i = 0; i < 12; i++)
            if (applies(target, i) && (f.has("repeat") || i === month))
              target.months[i] = { ...blank(), amount: v, status: "forecast" };
        }
        records().push(target);
      }
    },
    "",
    !!r,
  );
}
function debtEdit(id) {
  let d = db.debts.find((x) => x.id === id);
  modal(
    d ? "Edit debt account" : "Add debt account",
    fld("name", "Account name", d?.name || "", "text", "required") +
      '<div class="editor-amount">' + fld(
        "balance",
        "Balance ($)",
        d?.balance ?? "",
        "number",
        'min="0" step=".01" required',
      ) + '</div><div class="editor-pair">' +
      fld(
        "payment",
        "Monthly payment ($)",
        d?.payment ?? "",
        "number",
        'min="0" step=".01"',
      ) +
      fld(
        "limit",
        "Credit limit ($)",
        d?.limit ?? "",
        "number",
        'min="0" step=".01"',
      ) + '</div>' +
      fld(
        "apr",
        "APR % (optional)",
        d?.apr ?? "",
        "number",
        'min="0" step=".01"',
      ) +
      (d
        ? '<button type="button" data-act="deleteDebt" class="danger" data-id="' +
          id +
          '">Delete account</button>'
        : ""),
    (f) => {
      let target = d || { id: uid(), history: [] };
      Object.assign(target, {
        name: f.get("name").trim(),
        balance: num(f.get("balance")),
        payment: num(f.get("payment")),
        limit: num(f.get("limit")),
        apr: num(f.get("apr")),
      });
      if (!d) db.debts.push(target);
    },
    "",
    !!d,
  );
}
function newYear() {
  modal(
    "Create a year",
    fld(
      "year",
      "Year",
      Math.max(...Object.keys(db.years).map(Number)) + 1,
      "number",
      'required min="1900" max="2200"',
    ) +
      '<label class="check"><input name="copy" type="checkbox" checked> Carry current year scheduled values forward as forecasts</label>',
    (f) => {
      let y = Number(f.get("year"));
      if (db.years[y]) throw Error("That year already exists.");
      let rs = f.has("copy")
        ? records().map((r) => ({
            ...r,
            id: uid(),
            months: r.months.map((c, m) => ({
              ...blank(),
              amount: applies(r, m) ? c.amount : null,
              date: r.kind==="bill"?dueDay(r,m):null,
              status:
                applies(r, m) && c.amount !== null ? "forecast" : "unmarked",
            })),
          }))
        : [];
      db.years[y] = { rows: rs };
      year = y;
      rememberPeriod();
    },
  );
}
function download(name, data, type) {
  let a = document.createElement("a"),
    url = URL.createObjectURL(new Blob([data], { type }));
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportICS() {
  let e = (s) =>
      String(s)
        .replace(/\\/g, "\\\\")
        .replace(/\r?\n/g, "\\n")
        .replace(/,/g, "\\,")
        .replace(/;/g, "\\;"),
    pad = (n) => String(n).padStart(2, "0"),
    stamp = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z",
    end = new Date(year, month + 1, 0).getDate(),
    out = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//RESERVE//Calendar 0.0.44//EN",
      "CALSCALE:GREGORIAN",
    ];
  calendarEvents()
    .filter((x) => x.d && x.d <= end)
    .forEach((x) => {
      out.push(
        "BEGIN:VEVENT",
        "UID:" + x.r.id + "-" + year + "-" + pad(month + 1) + "@reserve.local",
        "DTSTAMP:" + stamp,
        "DTSTART;VALUE=DATE:" + year + pad(month + 1) + pad(x.d),
        "SUMMARY:" + e(x.r.name + " · " + money(x.c.amount)),
        "DESCRIPTION:" +
          e(STATES[x.c.status] + (!x.r.include ? " · Detail only" : "")),
        "END:VEVENT",
      );
    });
  out.push("END:VCALENDAR");
  const fold = (line) => {
    let parts = [],
      part = "",
      bytes = 0;
    for (const ch of line) {
      let size = new TextEncoder().encode(ch).length;
      if (bytes + size > 75) {
        parts.push(part);
        part = " ";
        bytes = 1;
      }
      part += ch;
      bytes += size;
    }
    parts.push(part);
    return parts.join("\r\n");
  };
  download(
    "reserve-" + year + "-" + pad(month + 1) + ".ics",
    out.map(fold).join("\r\n") + "\r\n",
    "text/calendar;charset=utf-8",
  );
}
// A hold opens the menu without also cycling the status. Movement cancels
// the hold (including the annual table's directional scrolling).
let statusHold=null, statusHoldTimer=0, suppressHoldClick=false;
function cancelStatusHold(){
  if(statusHoldTimer)clearTimeout(statusHoldTimer);
  statusHoldTimer=0;statusHold=null;
}
function openStatusMenu(id,m){
  if(!db||failed||busy||dialog.open)return false;
  const r=records().find(x=>x.id===id);
  if(!r||!Number.isInteger(m)||m<0||m>11||!applies(r,m))return false;
  const c=r.months[m];
  onSubmit=null;
  form.innerHTML='<h2>'+esc(r.name)+' · '+MONTHS[m]+'</h2><p class="muted">Choose payment status</p><div class="status-menu">'+
    STATUS_MENU.map(s=>'<button type="button" class="status-choice '+s+'" data-act="statusChoose" data-id="'+esc(id)+'" data-m="'+m+'" data-status="'+s+'"'+(s===c.status?' aria-current="true"':'')+'><span class="status-swatch"></span><span>'+esc(STATES[s])+'</span>'+(s===c.status?'<span class="status-current">Current ✓</span>':'')+'</button>').join("")+
    '</div><small>For a partial payment, enter the amount already paid in the amount editor.</small><button type="button" data-act="close">Cancel</button>';
  openEditor();
  return true;
}
function statusTarget(e){return e.target?.closest?.('button[data-act="cycleStatus"]');}
document.addEventListener("pointerdown",e=>{
  cancelStatusHold();
  suppressHoldClick=false;
  const b=statusTarget(e);
  if(!b||e.button!==0||e.isPrimary===false||busy||failed||dialog.open)return;
  const hold={pointer:e.pointerId,x:e.clientX,y:e.clientY,button:b,year,id:b.dataset.id,m:Number(b.dataset.m)};
  statusHold=hold;
  statusHoldTimer=setTimeout(()=>{
    statusHoldTimer=0;
    if(statusHold!==hold||year!==hold.year||!hold.button.isConnected)return;
    statusHold=null;
    if(openStatusMenu(hold.id,hold.m))suppressHoldClick=true;
  },500);
},true);
document.addEventListener("pointermove",e=>{
  if(statusHold&&e.pointerId===statusHold.pointer&&Math.max(Math.abs(e.clientX-statusHold.x),Math.abs(e.clientY-statusHold.y))>=7)cancelStatusHold();
},true);
document.addEventListener("pointerup",cancelStatusHold,true);
document.addEventListener("pointercancel",cancelStatusHold,true);
document.addEventListener("touchstart",e=>{if(e.touches.length>1)cancelStatusHold();},{capture:true,passive:true});
document.addEventListener("touchmove",e=>{
  if(!statusHold)return;
  const t=e.touches[0];
  if(e.touches.length!==1||Math.max(Math.abs(t.clientX-statusHold.x),Math.abs(t.clientY-statusHold.y))>=7)cancelStatusHold();
},{capture:true,passive:true});
document.addEventListener("visibilitychange",cancelStatusHold);
document.addEventListener("contextmenu",e=>{
  const b=statusTarget(e);if(!b)return;
  e.preventDefault();cancelStatusHold();
  if(openStatusMenu(b.dataset.id,Number(b.dataset.m)))suppressHoldClick=true;
});
document.addEventListener("click",e=>{
  if(suppressHoldClick&&e.detail!==0){suppressHoldClick=false;e.preventDefault();e.stopImmediatePropagation();}
},true);
document.addEventListener("click", (ev) => {
  let el = ev.target.closest("[data-act]");
  if (!el || (busy && !(statusWriting && el.dataset.act === "cycleStatus"))) return;
  let a = el.dataset.act,
    id = el.dataset.id,
    m = Number(el.dataset.m);
  switch (a) {
    case "tab":
      if(tab===id){window.scrollTo(0,0);break;}
      tab = id;
      render({motion:"tab"});
      window.scrollTo(0, 0);
      break;
    case "prev":
      if (month > 0) selectPeriod(year, month - 1);
      else selectPeriod(year - 1, 11);
      break;
    case "next":
      if (month < 11) selectPeriod(year, month + 1);
      else selectPeriod(year + 1, 0);
      break;
    case "newyear":
      newYear();
      break;
    case "cycleStatus":
      cycleStatus(id,m);
      break;
    case "statusChoose":
      if(!STATUS_MENU.includes(el.dataset.status))break;
      dialog.close();
      cycleStatus(id,m,el.dataset.status);
      break;
    case "outstanding":
      hideCleared=true;
      writePreference("reserve.hideCleared","true");
      render();
      $("#bills-heading")?.scrollIntoView({block:"start",behavior:"auto"});
      break;
    case "fixMissing":
      fixMissingAmounts();
      break;
    case "missingSelect":
      openMissingAmount(id);
      break;
    case "cell":
      cellEdit(id, m);
      break;
    case "row":
      rowEdit(null, id);
      break;
    case "addbill":
      rowEdit("bill");
      break;
    case "incomeSchedule":
      incomeSchedule();
      break;
    case "addincome":
      rowEdit("income");
      break;
    case "close":
      dialog.close();
      break;
    case "deleteRow":
      if (confirm("Delete all 12 months for this line item?")) {
        db.years[year].rows = records().filter((r) => r.id !== id);
        dialog.close();
        save();
      }
      break;
    case "collapse":
      hideCleared = !hideCleared;
      writePreference("reserve.hideCleared", String(hideCleared));
      render();
      break;
    case "calendarDay":
      selectCalendarDay(Number(el.dataset.day));
      break;
    case "annualReview":
      openAnnualReview();
      break;
    case "annualPDF":
      prepareAnnualPDF(id);
      break;
    case "print":
      prepareCalendarPDF();
      break;
    case "ics":
      exportICS();
      break;
    case "trendMonth":
      if(Number.isInteger(m)&&m>=0&&m<12){trendMonth=m;render();document.querySelector('[data-act="trendMonth"][data-m="'+m+'"]')?.focus({preventScroll:true});}
      break;
    case "pushSettings":openPushSettings();break;
    case "pushTest":testPush();break;
    case "pushDisable":disablePush();break;
    case "pushRenew":renewPush();break;
    case "planNew":openPlanEditor();break;
    case "planCopy":openPlanEditor(debtPlans.find(p=>p.id===id));break;
    case "planSelect":selectedPlanId=id;planPage=0;planScheduleOpen=false;planScheduleMode="live";render();break;
    case "planScheduleMode":if(id==="live"||id==="baseline"){planScheduleMode=id;planPage=0;planScheduleOpen=true;render();}break;
    case "planPrev":planPage=Math.max(0,planPage-1);planScheduleOpen=true;render();break;
    case "planNext":planPage++;planScheduleOpen=true;render();break;
    case "planPreset":planPreset(Number(id));break;
    case "planPreview":showPlanPreview();break;
    case "planDelete":
      if(confirm("Delete this saved plan and its original projection? Debt account records will not change."))changePlan({action:"delete",id});
      break;
    case "exportPlans":
      download("reserve-debt-plans.json",JSON.stringify({format:"reserve-debt-plans-1",plans:debtPlans},null,2),"application/json");break;
    case "adddebt":
      debtEdit();
      break;
    case "debtedit":
      debtEdit(id);
      break;
    case "deleteDebt":
      if (confirm("Delete this account record?")) {
        db.debts = db.debts.filter((d) => d.id !== id);
        dialog.close();
        save();
      }
      break;
    case "csvExport":
      prepareCSVExport(id);
      break;
    case "export":
      download(
        "reserve-backup.json",
        JSON.stringify(convert(db, true), null, 2),
        "application/json",
      );
      break;
    case "import":
      $("#import").click();
      break;
  }
});
document.addEventListener("keydown", (ev) => {
  const b=statusTarget(ev);
  if(b&&(ev.key==="ContextMenu"||(ev.shiftKey&&ev.key==="F10"))){
    ev.preventDefault();openStatusMenu(b.dataset.id,Number(b.dataset.m));return;
  }
  if ((ev.key === "Enter" || ev.key === " ") && ev.target.matches(".line")) {
    ev.preventDefault();
    ev.target.click();
  }
});
document.addEventListener("change", (ev) => {
  const t=ev.target;
  if(["trend-metric","trend-item","trend-year","trend-compare"].includes(t.id)){
    if(t.id==="trend-metric"&&(t.value==="item"||Object.hasOwn(TREND_METRICS,t.value)))trendMetric=t.value;
    if(t.id==="trend-item")trendItem=t.value;
    if(t.id==="trend-year"){trendYear=t.value;if(trendCompare===trendYear)trendCompare="";}
    if(t.id==="trend-compare")trendCompare=t.value;
    render();document.getElementById(t.id)?.focus({preventScroll:true});return;
  }
  if (busy && ["year","month"].includes(ev.target.id)) {render();return;}
  if (t.id === "year") selectPeriod(Number(t.value), month);
  if (t.id === "month") selectPeriod(year, Number(t.value));
});
function convert(data, toCents = false) {
  const d = normalizeBillDates(structuredClone(data)),
    value = (v) => (v == null ? null : toCents ? Math.round(v * 100) : v / 100);
  for (const o of Object.values(d.years))
    for (const r of o.rows)
      for (const c of r.months) {
        c.amount = value(c.amount);
        c.paid = value(c.paid);
      }
  for (const b of d.debts) {
    for (const k of ["balance", "limit", "payment"]) b[k] = value(b[k]);
    b.history = b.history.map(([date, v]) => [date, value(v)]);
  }
  return d;
}
function patterns(selectedYear=year) {
  return (
    "<h3>Recorded and forecast bills · " +
    esc(selectedYear) +
    "</h3>" +
    '<div class="panel scroll history-scroll"><table class="matrix history-matrix"><thead><tr><th class="sticky">Monthly bills</th>' +
    MONTHS.map((m) => "<th>" + m.slice(0, 3) + "</th>").join("") +
    "</tr></thead><tbody>" +
    db.years[selectedYear].rows
      .filter((r) => r.kind === "bill" && r.include)
      .sort(
        (a, b) =>
          Number(/water|electric|gas|utility|power|sewer/i.test(b.name)) -
          Number(/water|electric|gas|utility|power|sewer/i.test(a.name)),
      )
      .map(
        (r) =>
          '<tr><td class="sticky">' +
          esc(r.name) +
          "</td>" +
          r.months
            .map(
              (c, m) =>
                "<td>" +
                (applies(r, m)
                  ? money(c.amount) + (c.status === "forecast" ? " est." : "")
                  : "") +
                "</td>",
            )
            .join("") +
          "</tr>",
      )
      .join("") +
    "</tbody></table></div>"
  );
}

// Notifications: one subscription and independent preferences per installed device.
// No automatic permission prompts and no financial data in browser caches.
let pushState=null,pushRegistration=null,pushSubscription=null;
function pushId(){
  let id=localStorage.getItem("reserve.push.device");
  if(!id){id=crypto.randomUUID();localStorage.setItem("reserve.push.device",id);}
  return id;
}
function pushDevice(){return pushState?.devices.find(d=>d.id===localStorage.getItem("reserve.push.device"));}
function pushPanel(){
  const d=pushDevice(),message=pushState&&!pushState.available?"Core push transport is not configured.":d?"Reminders enabled for this installation.":"Configure this device to receive reminders.";
  return '<section class="panel"><h2>Notifications</h2><p class="muted">'+esc(message)+'</p><button type="button" data-act="pushSettings">Notification settings</button></section>';
}
function pushKey(s){
  const b=atob(s.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-s.length%4)%4));
  return Uint8Array.from(b,c=>c.charCodeAt(0));
}
async function openPushSettings(){
  if(busy||failed)return;
  busy=true;
  pushRegistration=null;pushSubscription=null;
  try{
    pushState=await api("notifications");
    if(!pushState.available)throw Error("Core push transport needs to be configured first.");
    if(!isSecureContext||!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window))throw Error("Open RESERVE as an installed Home Screen web app while signed in.");
    if(!matchMedia("(display-mode: standalone)").matches&&navigator.standalone!==true)throw Error("Open RESERVE from its Home Screen icon, not a browser tab.");
    if(Notification.permission==="denied")throw Error("Notifications are blocked. Check iOS Settings → Notifications → RESERVE.");
    pushId();
    await navigator.serviceWorker.register("/sw.js",{scope:"/",updateViaCache:"none"});
    pushRegistration=await navigator.serviceWorker.ready;
    pushSubscription=await pushRegistration.pushManager.getSubscription();
    if(!pushSubscription)localStorage.removeItem("reserve.push.expired");
    const d=pushDevice(),p=d?.prefs||pushState.defaults,enabled=!!d&&!!pushSubscription;
    const check=(name,label)=>'<label class="check"><input type="checkbox" name="'+name+'"'+(p[name]?' checked':'')+'> '+label+'</label>';
    const hours=Object.fromEntries(Array.from({length:7},(_,i)=>[i+5,(i+5)+" AM"]));
    const days=Object.fromEntries(Array.from({length:28},(_,i)=>[i+1,String(i+1)]));
    modal("Notifications",
      '<div id="push-draft">'+check("auto","Autodraft reminders")+
      '<label>Autodraft delivery time<select name="hour">'+opts(hours,p.hour)+'</select></label>'+
      check("debt","Monthly debt review")+
      '<label>Review day of month · 9 AM<select name="day">'+opts(days,p.day)+'</select></label>'+
      '<h3>Additional reminders</h3>'+
      check("overdue","Past-due bill review")+'<small>Daily · 9 AM · this and last month</small>'+
      check("upcoming","Upcoming obligations")+'<small>Mondays · 9 AM · next seven days</small>'+
      check("renewal","Annual renewal reminders")+'<small>Seven days before renewal · 9 AM</small>'+
      check("reconcile","Monthly reconciliation")+'<small>Three days before month-end · 9 AM</small>'+
      check("health","Core health alerts")+'<small>Backup and database warnings when Core can send</small>'+
      check("details","Show bill names and amounts")+
      '<small>Central time. Financial details may be visible on the Lock Screen. Reminders never confirm bank transactions.</small>'+
      (enabled?'<p class="muted">Last send: '+esc(d.lastResult||"Not tested")+'</p><button type="button" data-act="pushTest">Send test notification</button><button type="button" class="danger" data-act="pushDisable">Disable on this device</button>':'<small>Saving will ask iOS to allow notifications. You can turn them off anytime.</small>')+
      (pushSubscription?'<button type="button" data-act="pushRenew">Renew browser subscription</button><small>Use renewal if an old subscription has expired. Then enable again.</small>':'')+
      '</div>',()=>{},"This device · opt-in only",true);
    form.querySelector("#push-draft").style.display="grid";
    form.querySelector("#push-draft").style.gap="10px";
    form.querySelector('button[type="submit"]').textContent=enabled?"Save":"Enable";
  }catch(e){
    // Revoking browser permission must not strand an enabled server record.
    if(pushDevice()){
      modal("Notifications",'<p class="muted">'+esc(e.message)+'</p><button type="button" class="danger" data-act="pushDisable">Disable on this device</button>',()=>{},"Server registration exists",true);
      form.querySelector('button[type="submit"]').disabled=true;
    }else{alert(e.message);if(db&&tab==="settings")render();}
  }
  finally{busy=false;}
}
async function submitPush(){
  if(busy||!pushState?.available||!pushRegistration)return;
  const f=new FormData(form);
  const prefs={auto:f.has("auto"),debt:f.has("debt"),details:f.has("details"),hour:Number(f.get("hour")),day:Number(f.get("day")),overdue:f.has("overdue"),upcoming:f.has("upcoming"),renewal:f.has("renewal"),reconcile:f.has("reconcile"),health:f.has("health")};
  busy=true;
  try{
    // The subscribe call must occur directly in the user's submit gesture.
    if(pushSubscription&&localStorage.getItem("reserve.push.expired"))throw Error("Renew the expired browser subscription before enabling.");
    if(!pushSubscription){
      pushSubscription=await pushRegistration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:pushKey(pushState.publicKey)});
    }
    // Re-register existing subscriptions too, so a lost server record can be repaired.
    pushState=await api("notifications",{action:"enable",id:pushId(),subscription:pushSubscription.toJSON(),prefs});
    dirty=false;dialog.close();render();notice("Notification preferences saved.",3000);
  }catch(e){alert("Could not enable notifications: "+e.message);}
  finally{busy=false;}
}
async function testPush(){
  if(busy||!pushDevice())return;
  busy=true;
  try{
    pushState=await api("notifications",{action:"test",id:pushId()});
    const result=pushState.testResult;
    alert(result==="accepted"?"Push service accepted the test. Check Notification Center; receipt is not yet confirmed.":result==="expired"?"Subscription expired. Enable notifications again.":"Test not accepted. Check Core configuration.");
    if(result==="expired"){
      // Do not re-register a browser subscription known to have expired.
      localStorage.setItem("reserve.push.expired","1");
      try{
        if(pushSubscription)await pushSubscription.unsubscribe();
        if(!await pushRegistration.pushManager.getSubscription())localStorage.removeItem("reserve.push.expired");
      }catch(_){}
      pushSubscription=null;dirty=false;dialog.close();render();
    }
  }catch(e){alert(e.message);}
  finally{busy=false;}
}
async function renewPush(){
  if(busy||!pushRegistration||!confirm("Renew this browser subscription? You will need to enable notifications again."))return;
  busy=true;
  try{
    // Disable delivery first; then revoke the browser registration.
    if(pushDevice())pushState=await api("notifications",{action:"disable",id:pushId()});
    const old=await pushRegistration.pushManager.getSubscription();
    if(old){
      await old.unsubscribe();
      if(await pushRegistration.pushManager.getSubscription())throw Error("Browser subscription could not be removed. Try renewal again.");
    }
    pushSubscription=null;
    localStorage.removeItem("reserve.push.expired");
    // Preserve the switches/day/hour already in the open editor.
    form.querySelector('button[type="submit"]').textContent="Enable";
    form.querySelectorAll('[data-act="pushTest"],[data-act="pushDisable"],[data-act="pushRenew"]').forEach(el=>el.remove());
    notice("Old subscription removed. Tap Enable to create a fresh one.",5000);
  }catch(e){alert(e.message);}
  finally{busy=false;}
}
async function disablePush(){
  if(busy||!confirm("Stop RESERVE reminders on this device?"))return;
  busy=true;
  try{
    pushState=await api("notifications",{action:"disable",id:pushId()});
    try{await pushSubscription?.unsubscribe();}catch(_){}
    pushSubscription=null;dirty=false;dialog.close();render();notice("Reminders disabled on this device.",3000);
  }catch(e){alert(e.message);}
  finally{busy=false;}
}

function settings() {
  const date = (s) => (s ? new Date(s).toLocaleString() : "None verified"),
    fresh = (s) => s && Date.now() - Date.parse(s) < 150000;
  let info = [
    ["Core", "v" + VERSION + " · " + commit.slice(0, 12)],
    ["Server", online ? "Connected" : "Unavailable"],
    ["SQLite", online ? "Quick check passed at last load" : "Unknown"],
    ["Database revision", revision],
    [
      "USB free",
      system.usb == null
        ? "Unavailable"
        : (system.usb / 2 ** 30).toFixed(2) + " GiB",
    ],
    ["Last backup attempt", system.backup.result || "Unknown"],
    ["Verified RESERVE backup", date(system.backup.verified)],
    [
      "Auto deployment",
      fresh(system.deploy.checked) ? system.deploy.result : "No recent check",
    ],
    ["Last activation", date(system.deploy.activated)],
    [
      "RESERVE Link",
      fresh(system.link.checked) ? system.link.state : "No recent heartbeat",
    ],
  ];
  return (
    '<div class="settings-workspace"><h1>Settings</h1>'+pushPanel()+'<div class="panel"><h2>Data & recovery</h2><div class="toolbar"><button data-act="import" class="primary">Preview import</button><button type="button" data-act="csvExport" data-id="template">CSV template</button><button type="button" data-act="csvExport" data-id="ledger">Ledger CSV</button><button data-act="export">Export JSON</button><button data-act="exportPlans">Export debt plans</button></div><p class="muted">Ledger JSON excludes separately saved debt plans. The debt-plan export is a read-only reference; full SQLite backups restore both. Files contain private financial data.</p></div><div class="panel"><h2>System</h2><dl>' +
    info.map(([k, v]) => "<dt>" + k + "</dt><dd>" + esc(v) + "</dd>").join("") +
    "</dl></div><small>RESERVE · Dakoda Baker</small></div>"
  );
}
let dirty = false,
  failed = false;
let statusWriting = false, statusGeneration = 0;
function renderStatusUpdate(id,m) {
  const scroller=document.querySelector(".matrix")?.parentElement;
  const x=scroller?.scrollLeft||0,y=scroller?.scrollTop||0;
  const active=document.activeElement;
  const restore=active?.dataset?.act==="cycleStatus";
  render();
  const nextScroller=document.querySelector(".matrix")?.parentElement;
  if(nextScroller){nextScroller.scrollLeft=x;nextScroller.scrollTop=y;}
  if(restore) {
    const button=Array.from(document.querySelectorAll('[data-act="cycleStatus"]')).find(el=>el.dataset.id===id&&Number(el.dataset.m)===m);
    button?.focus({preventScroll:true});
  }
}
async function cycleStatus(id,m,requested=null) {
  if(!db || failed || dialog.open || (busy&&!statusWriting)) {
    if(failed) notice("Resolve unsaved changes before changing another status.");
    return;
  }
  const r=records().find(x=>x.id===id);
  if(!r || !Number.isInteger(m) || m<0 || m>11 || !applies(r,m))return;
  const next=requested===null?nextStatus(r.months[m].status):requested;
  if(!STATUS_MENU.includes(next)||next===r.months[m].status)return;
  // The old DOM still represents the previous state. Capture just this pill.
  statusMotion=null;
  if(theme==="dark"&&!document.hidden&&!matchMedia("(prefers-reduced-motion: reduce)").matches){
    const old=statusElement(id,m);
    if(old){
      const styles=getComputedStyle(old);
      statusMotion={id,m,to:next,start:performance.now(),color:styles.color,background:styles.backgroundColor,border:styles.borderTopColor};
    }
  }
  r.months[m].status=next;
  statusGeneration++;
  renderStatusUpdate(id,m);
  if(statusWriting)return;
  statusWriting=true;busy=true;
  setSaveFeedback("saving");
  try{
    while(true){
      const sent=statusGeneration;
      const value=await api("save",{data:convert(db,true)});
      revision=value.revision;
      if(sent===statusGeneration){
        const scroll=document.querySelector(".matrix")?.parentElement;
        const x=scroll?.scrollLeft||0,y=scroll?.scrollTop||0;
        const active=document.activeElement;
        const focusId=active?.dataset?.act==="cycleStatus"?active.dataset.id:null;
        const focusMonth=active?.dataset?.m;
        install(value);
        setSaveFeedback("saved");
        const next=document.querySelector(".matrix")?.parentElement;
        if(next){next.scrollLeft=x;next.scrollTop=y;}
        if(focusId)Array.from(document.querySelectorAll('[data-act="cycleStatus"]')).find(el=>el.dataset.id===focusId&&el.dataset.m===focusMonth)?.focus({preventScroll:true});
        break;
      }
      // Later taps are still in the local document. Persist them against the acknowledged revision.
    }
  }catch(e){
    failed=true;
    setSaveFeedback("failed");
    notice("Status changes not confirmed. "+e.message+" Export JSON in Settings before reloading if needed.");
    renderStatusUpdate(id,m);
  }finally{
    statusWriting=false;busy=false;
  }
}
// CSV export follows the existing PDF sharing pattern without navigating the PWA.
async function prepareCSVExport(kind){
  if(kind!=="ledger"&&kind!=="template")return;
  if(busy||dialog.open)return;
  if(kind==="ledger"&&failed){notice("Resolve unsaved changes before exporting the server ledger CSV.");return;}
  const ledger=kind==="ledger",path=ledger?"/ledger.csv":"/template.csv",name=ledger?"reserve-ledger.csv":"reserve-template.csv";
  onSubmit=null;
  form.innerHTML='<h2>'+ (ledger?"Export ledger CSV":"CSV template") +'</h2><p class="muted">'+(ledger?"This file contains private household financial records.":"Blank import template.")+'</p><div id="csv-actions" class="pdf-actions"><p role="status">Preparing CSV…</p></div><button type="button" data-act="close">Done / Back to Settings</button>';
  openEditor();
  const panel=$("#csv-actions"),stillOpen=()=>dialog.open&&form.contains(panel);
  let url=null;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),15000);
  const release=()=>{controller.abort();if(url)setTimeout(()=>URL.revokeObjectURL(url),30000);};
  dialog.addEventListener("close",release,{once:true});
  try{
    const res=await fetch(path,{cache:"no-store",redirect:"error",credentials:"same-origin",signal:controller.signal});
    if(!res.ok||(res.headers.get("content-type")||"").split(";")[0].trim().toLowerCase()!=="text/csv")throw Error("CSV unavailable. Check connection and try again.");
    const blob=await res.blob();
    if(!stillOpen())return;
    const file=new File([blob],name,{type:"text/csv"});
    url=URL.createObjectURL(file);
    panel.innerHTML='<p role="status" id="csv-message">CSV ready. Share to save or send a copy.</p><button type="button" class="primary" id="csv-share">Share CSV</button><a class="pdf-download" id="csv-download" download>Download CSV</a>';
    const share=panel.querySelector("#csv-share"),download=panel.querySelector("#csv-download"),message=panel.querySelector("#csv-message");
    download.href=url;download.download=name;
    let supported=false;
    try{supported=typeof navigator.share==="function"&&typeof navigator.canShare==="function"&&navigator.canShare({files:[file]});}catch(_){}
    if(!supported){share.hidden=true;message.textContent="File sharing is unavailable in this browser. Use Download CSV, then open the saved file.";}
    share.onclick=async()=>{
      try{
        await navigator.share({files:[file]});
        if(stillOpen())message.textContent="CSV shared. Tap Done to return.";
      }catch(e){
        if(stillOpen()&&e.name!=="AbortError")message.textContent="Sharing unavailable. Try again or use Download CSV.";
      }
    };
  }catch(e){
    if(stillOpen())panel.innerHTML='<p role="status">'+esc(e.name==="AbortError"?"CSV request timed out. Tap Done and try again.":e.message)+'</p>';
  }finally{clearTimeout(timeout);}
}
async function prepareCalendarPDF() {
  if(failed){notice("Resolve unsaved changes before exporting a calendar.");return;}
  const y=year,m=month+1;
  const name="RESERVE-"+y+"-"+String(m).padStart(2,"0")+".pdf";
  onSubmit=null;
  form.innerHTML='<h2>Export calendar PDF</h2><p class="muted">'+MONTHS[m-1]+' '+y+' · Landscape Letter</p><div id="pdf-actions" class="pdf-actions"><p role="status">Preparing PDF…</p></div><button type="button" data-act="close">Done / Back to calendar</button>';
  openEditor();
  const panel=$("#pdf-actions");
  const stillOpen=()=>dialog.open&&form.contains(panel);
  try {
    const res=await fetch("/calendar/"+y+"/"+m+".pdf",{cache:"no-store",redirect:"error",credentials:"same-origin"});
    if(!res.ok||(res.headers.get("content-type")||"").split(";")[0].trim().toLowerCase()!=="application/pdf")throw Error("PDF unavailable. Check connection and try again.");
    const blob=await res.blob();
    if(!stillOpen())return;
    const file=new File([blob],name,{type:"application/pdf"});
    const url=URL.createObjectURL(file);
    dialog.addEventListener("close",()=>setTimeout(()=>URL.revokeObjectURL(url),30000),{once:true});
    panel.innerHTML='<p role="status" id="pdf-message">PDF ready. Share a copy to print, send or save it.</p><button type="button" class="primary" id="pdf-share">Share / Print PDF</button><a class="pdf-download" id="pdf-download" download>Download PDF</a>';
    const share=panel.querySelector("#pdf-share"),download=panel.querySelector("#pdf-download"),message=panel.querySelector("#pdf-message");
    download.href=url;download.download=name;
    let supported=false;
    try{supported=typeof navigator.share==="function"&&typeof navigator.canShare==="function"&&navigator.canShare({files:[file]});}catch(e){}
    if(!supported){share.hidden=true;message.textContent="File sharing is unavailable in this browser. Download the PDF, then open it in Files or Safari to share or print.";}
    share.onclick=()=>{
      try{
        navigator.share({files:[file]}).then(()=>{message.textContent="PDF shared. Tap Done to return.";}).catch(e=>{if(e.name!=="AbortError")message.textContent="Sharing unavailable. Use Download PDF, then share or print the saved file.";});
      }catch(e){message.textContent="Sharing unavailable. Use Download PDF, then share or print the saved file.";}
    };
  }catch(e){if(stillOpen())panel.innerHTML='<p role="status">'+esc(e.message)+'</p>';}
}
// Annual Review exports one saved server snapshot, not browser-only edits.
function openAnnualReview(){
  if(busy||dialog.open||!db)return;
  if(failed){notice("Resolve unsaved changes before exporting the annual archive.");return;}
  onSubmit=null;
  form.innerHTML='<h2>Annual Review · '+esc(String(year))+'</h2><p class="muted">Printable records for the selected year. Includes known forecasts; not a bank statement.</p>'+
    '<div id="annual-export-options" class="annual-export-options" data-year="'+esc(String(year))+'">'+
    '<button type="button" data-act="annualPDF" data-id="report"><strong>Annual report</strong><small>Year-end summary, patterns and review opportunities</small></button>'+
    '<button type="button" data-act="annualPDF" data-id="ledger"><strong>Annual ledger</strong><small>Every line item, all twelve months and statuses</small></button>'+
    '<button type="button" class="primary" data-act="annualPDF" data-id="archive"><strong>Complete archive</strong><small>Report and ledger in one PDF</small></button></div>'+
    '<div id="annual-export-result" class="pdf-actions" aria-live="polite"></div><button type="button" data-act="close">Done / Back to Annual</button>';
  openEditor();
}
async function prepareAnnualPDF(kind){
  if(!["report","ledger","archive"].includes(kind)||!dialog.open||busy||failed)return;
  const options=form.querySelector("#annual-export-options"),panel=form.querySelector("#annual-export-result");
  if(!options||!panel||options.dataset.loading==="true")return;
  const y=options.dataset.year;
  if(!/^\d{4}$/.test(y))return;
  const name="RESERVE-"+y+"-annual-"+kind+".pdf",stillOpen=()=>dialog.open&&form.contains(panel);
  const buttons=options.querySelectorAll("button");
  let url=null;
  options.dataset.loading="true";
  buttons.forEach(b=>b.disabled=true);
  panel.innerHTML='<p role="status">Preparing PDF…</p>';
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),60000);
  const release=()=>{controller.abort();if(url)setTimeout(()=>URL.revokeObjectURL(url),30000);};
  dialog.addEventListener("close",release,{once:true});
  try{
    const res=await fetch("/annual/"+y+"/"+kind+".pdf",{cache:"no-store",redirect:"error",credentials:"same-origin",signal:controller.signal});
    if(!res.ok||(res.headers.get("content-type")||"").split(";")[0].trim().toLowerCase()!=="application/pdf")throw Error("PDF unavailable. Check connection and try again.");
    const blob=await res.blob();
    if(!stillOpen())return;
    const file=new File([blob],name,{type:"application/pdf"});
    url=URL.createObjectURL(file);
    panel.innerHTML='<p role="status" id="annual-pdf-message">PDF ready to save, share or print.</p><button type="button" class="primary" id="annual-pdf-share">Share / Print PDF</button><a class="pdf-download" id="annual-pdf-download" download>Download PDF</a>';
    const share=panel.querySelector("#annual-pdf-share"),download=panel.querySelector("#annual-pdf-download"),message=panel.querySelector("#annual-pdf-message");
    download.href=url;download.download=name;
    let supported=false;
    try{supported=typeof navigator.share==="function"&&typeof navigator.canShare==="function"&&navigator.canShare({files:[file]});}catch(_){}
    if(!supported){share.hidden=true;message.textContent="PDF ready. Download it, then open the saved file to share or print.";}
    share.onclick=async()=>{
      try{await navigator.share({files:[file]});if(stillOpen())message.textContent="PDF shared.";}
      catch(e){if(stillOpen()&&e.name!=="AbortError")message.textContent="Sharing unavailable. Use Download PDF.";}
    };
  }catch(e){
    if(stillOpen())panel.innerHTML='<p role="status">'+esc(e.name==="AbortError"?"PDF request timed out. Choose an export to retry.":e.message)+'</p>';
  }finally{
    clearTimeout(timeout);
    if(stillOpen()){options.dataset.loading="false";buttons.forEach(b=>b.disabled=false);queueEditorFit();}
  }
}
let saveFeedbackTimer=0;
function setSaveFeedback(state){
  if(saveFeedbackTimer)clearTimeout(saveFeedbackTimer);
  saveFeedbackTimer=0;
  const indicator=$("#save-indicator");
  const labels={idle:"Ready",saving:"Saving…",saved:"Saved",failed:"Not saved"};
  indicator.dataset.state=state;
  indicator.title=labels[state];
  $("#save-label").textContent=labels[state];
  if(state==="saved")saveFeedbackTimer=setTimeout(()=>setSaveFeedback("idle"),2000);
}
let noticeTimer=0;
function notice(message, duration=0) {
  // Persistent warnings must never be hidden by a success message.
  if(duration>0 && (updated || failed || !online))return;
  if(noticeTimer)clearTimeout(noticeTimer);
  noticeTimer=0;
  // All general notices float above navigation; none change document flow.
  $("#alert").textContent = message;
  if(duration>0 && message){
    noticeTimer=setTimeout(()=>{
      noticeTimer=0;
      if($("#alert").textContent===message)$("#alert").textContent="";
    },duration);
  }
  if (updated && !busy && !failed && !dialog.open) {
    const b = document.createElement("button");
    b.textContent = "Reload";
    b.onclick = reloadFresh;
    $("#alert").append(" ", b);
  }
}
async function api(path, body, signal) {
  const opts = body
    ? {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Reserve": "1" },
        body: JSON.stringify({ ...body, revision }),
      }
    : {};
  // Never forward financial POST bodies to a sign-in redirect or replay a save.
  const problem = (kind, message) => Object.assign(Error(message), {kind});
  let res;
  try {
    res = await fetch("/api/" + path, {
      ...opts, cache: "no-store", credentials: "same-origin", redirect: "manual", signal,
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw problem("network", "Could not reach RESERVE. Check your connection.");
  }
  const advice = body ? " Keep this window open and sign in again in a separate window. Check the latest ledger before reapplying edits." : "";
  if (res.type === "opaqueredirect" || res.status === 401)
    throw problem("auth", "Sign-in required." + advice);
  if (res.status === 403)
    throw problem("denied", "Access denied. Check the account used to sign in." + advice);
  const isJson = /^application\/json(?:;|$)/i.test(res.headers.get("content-type") || "");
  if (res.status >= 500 && (!body || !isJson))
    throw problem("service", body
      ? "Ledger service unavailable. Check the latest ledger before retrying."
      : "Ledger service unavailable. Try again shortly.");
  if (!isJson) throw problem("response", "Unexpected response from RESERVE." + advice);
  const value = await res.json();
  if (!res.ok)
    throw Error(value.error || "Access denied or service unavailable");
  return value;
}
function install(value) {
  revision = value.revision;
  db = convert(value.data);
  if(Array.isArray(value.plans)){debtPlans=value.plans;if(!debtPlans.some(p=>p.id===selectedPlanId)){selectedPlanId=debtPlans[0]?.id||null;planPage=0;planScheduleOpen=false;planScheduleMode="live";}}
  // Mutation responses omit identity. Keep the active selection during edits.
  if (value.preferenceScope) restorePeriod(value.preferenceScope);
  else if (!db.years[year]) year = Math.max(...Object.keys(db.years).map(Number));
  if (value.system) system = value.system;
  if (value.commit) commit = value.commit;
  online = true;
  failed = false;
  notice("");
  render();
}
async function save() {
  if (busy) return;
  busy = true;
  setSaveFeedback("saving");
  try {
    const value = await api("save", { data: convert(db, true) });
    dirty = false;
    dialog.close();
    install(value);
    setSaveFeedback("saved");
  } catch (e) {
    failed = true;
    setSaveFeedback("failed");
    notice("Unsaved changes. " + e.message);
    alert(
      e.message +
        " Your local edits have not been confirmed. Export JSON in Settings before reloading if needed.",
    );
    render();
  } finally {
    busy = false;
  }
}
form.addEventListener("input", () => (dirty = true));
form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (busy) return;
  if(form.querySelector("#push-draft")){submitPush();return;}
  if(form.querySelector("#plan-draft")){submitPlan();return;}
  try {
    onSubmit(new FormData(form));
    save();
  } catch (err) {
    alert(err.message);
  }
});
dialog.addEventListener("close", () => (dirty = false));
dialog.addEventListener("cancel", (e) => {
  if (busy) e.preventDefault();
});
window.addEventListener("beforeunload", (e) => {
  if (dirty || failed || busy) {
    e.preventDefault();
    e.returnValue = "";
  }
});
$("#theme").onclick = () => {
  theme = theme === "light" ? "dark" : "light";
  writePreference("reserve.theme", theme);
  if (db) render();
};
$("#import").onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f || busy || failed) return;
  busy = true;
  try {
    if (f.size > 10000000) throw Error("Upload limit is 10 MB");
    const file = await new Promise((resolve, reject) => {
      let reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.onerror = reject;
      reader.readAsDataURL(f);
    });
    const body = {
      file,
      ext: f.name.split(".").pop().toLowerCase(),
      policy: "review",
    };
    async function review() {
      busy = true;
      try {
        const { report: r, token } = await api("preview", body);
        if (dialog.open) dialog.close();
        modal(
          "Import preview · " + r.count,
          "<p>Amounts in cents. Review every warning before applying changes.</p>" +
            ["errors", "warnings", "conflicts", "items"]
              .map((k) =>
                r[k].length
                  ? "<details " +
                    (k === "items" ? "" : "open") +
                    "><summary>" +
                    k +
                    " · " +
                    r[k].length +
                    "</summary><pre>" +
                    esc(
                      r[k]
                        .map((v) =>
                          typeof v === "string" ? v : JSON.stringify(v),
                        )
                        .join("\n"),
                    ) +
                    "</pre></details>"
                  : "",
              )
              .join("") +
            (r.conflicts.length
              ? '<select id="policy">' +
                opts(
                  {
                    review: "Resolve conflicts…",
                    skip: "Skip existing entries",
                    replace: "Replace matching entries",
                  },
                  body.policy,
                ) +
                "</select>"
              : ""),
          () => {},
        );
        const button = form.querySelector("[type=submit]");
        button.type = "button";
        button.disabled = !r.ready;
        button.textContent =
          body.ext === "json" ? "Back up & replace ledger" : "Back up & import";
        button.onclick = async () => {
          if (busy) return;
          busy = true;
          button.disabled = true;
          setSaveFeedback("saving");
          try {
            const value = await api("import", { ...body, token });
            dialog.close();
            install(value);
            setSaveFeedback("saved");
            notice("Imported " + r.count + " entries · revision " + revision, 4000);
          } catch (err) {
            setSaveFeedback("failed");
            notice("Import not confirmed. "+err.message);
            alert(err.message);
          } finally {
            busy = false;
            button.disabled = false;
          }
        };
        if ($("#policy"))
          $("#policy").onchange = (e) => {
            body.policy = e.target.value;
            review();
          };
      } catch (err) {
        alert(err.message);
      } finally {
        busy = false;
      }
    }
    await review();
  } catch (err) {
    alert(err.message);
  } finally {
    busy = false;
  }
};
// Cold start: display the original branded shell until a full ledger has rendered.
let startupComplete = false, startupRequest = false;
const freshLaunch=location.search==="?fresh=1";
function reloadFresh(){location.replace("/?fresh=1");}
// The branded splash can paint without waiting for the complete app stylesheet.
const appStyleReady=new Promise(resolve=>{
  const link=$("#app-style");
  if(!link){resolve(false);return;}
  let settled=false;
  const finish=ok=>{
    if(settled)return;
    settled=true;
    clearTimeout(timer);
    if(ok)link.media="all";
    resolve(ok);
  };
  const timer=setTimeout(()=>finish(false),10000);
  link.addEventListener("load",()=>finish(true),{once:true});
  link.addEventListener("error",()=>finish(false),{once:true});
  if(link.sheet)finish(true);
});
function finishStartup(){
  startupComplete = true;
  const splash = $("#startup");
  document.body.classList.remove("startup-active");
  if(!splash)return;
  splash.dataset.phase = "ready";
  splash.setAttribute("aria-hidden","true");
  if(matchMedia("(prefers-reduced-motion: reduce)").matches)splash.hidden=true;
  else setTimeout(()=>{splash.hidden=true;},180);
}
let startupPaused = false, waitForNetwork = false, retriedStartup = false;
const recoveryKey = "reserve.auth.started";
function recoverSignIn() {
  // Recheck after the read. An edit may have started while it was in flight.
  if (location.hostname !== "reserve.bakerbuilt.dev" || document.hidden ||
      (startupComplete ? annualGestureActive || statusHold : freshLaunch || db) ||
      busy || dirty || failed || dialog.open || navigator.onLine === false) return false;
  try {
    const last = Number(sessionStorage.getItem(recoveryKey));
    if (last && Date.now() - last < 120000) return false;
    sessionStorage.setItem(recoveryKey, String(Date.now()));
  } catch { /* The fresh URL also bounds recovery without storage. */ }
  startupPaused = true;
  if (startupComplete) notice("Refreshing sign-in…");
  else $("#startup-message").textContent = "Refreshing sign-in…";
  reloadFresh();
  return true;
}
function startupProblem(message){
  startupPaused = true;
  const splash=$("#startup");
  if(!splash)return;
  splash.dataset.phase="error";
  $("#startup-message").textContent=message;
  $("#startup-retry").hidden=false;
  $("#startup-reload").hidden=false;
  $("#startup-repair").hidden=!("serviceWorker" in navigator && "caches" in window);
}
async function loadInitialState(manual=false){
  if(startupComplete||startupRequest||document.hidden||(startupPaused&&!manual))return;
  startupPaused = waitForNetwork = false;
  startupRequest=true;
  const splash=$("#startup");
  if(splash){
    splash.dataset.phase="loading";
    $("#startup-message").textContent="Opening ledger…";
    $("#startup-retry").hidden=true;
    $("#startup-reload").hidden=true;
    $("#startup-repair").hidden=true;
  }
  const controller=new AbortController();
  const deadline=setTimeout(()=>controller.abort(),10000);
  try{
    const value=await api("state",undefined,controller.signal);
    if (typeof value?.version !== "string") throw Error("Invalid state");
    if (value.version !== VERSION) {
      // Cache-first navigation must never strand a previous-version client.
      if(!freshLaunch){startupPaused=true;reloadFresh();return;}
      startupProblem("New release available. Reload RESERVE to continue.");
      return;
    }
    if(!await appStyleReady){
      startupProblem("App styling could not load. Reload RESERVE to continue.");
      return;
    }
    install(value);
    try { sessionStorage.removeItem(recoveryKey); } catch {}
    if(freshLaunch)history.replaceState(null,"","/");
    finishStartup();
  }catch(e){
    online=false;
    // A backgrounded launch will be checked by the next visibility event.
    if (document.hidden) return;
    if (e.kind === "auth" && recoverSignIn()) return;
    waitForNetwork = e.kind === "network" || e.name === "AbortError" || navigator.onLine === false;
    // Allow one transient failure on launch, then wait for an explicit signal.
    if (!manual && !retriedStartup && navigator.onLine !== false &&
        (waitForNetwork || e.kind === "service")) {
      retriedStartup = true;
      $("#startup-message").textContent = waitForNetwork
        ? "Reconnecting to RESERVE…" : "Ledger service unavailable. Retrying…";
      return; // The next normal sync tick performs the single retry.
    }
    if (waitForNetwork) startupProblem(location.hostname === "reserve.bakerbuilt.dev"
      ? "Could not reach RESERVE. Check your connection and retry."
      : "Connection unavailable. Check Tailscale and try again.");
    else if (e.kind === "auth") startupProblem("Sign-in incomplete. Reload RESERVE to try again.");
    else startupProblem(e.kind ? e.message : "Could not open the ledger. Retry or reload RESERVE.");
  }finally{
    clearTimeout(deadline);
    startupRequest=false;
  }
}
// Register without prompting for notifications; keep the existing push registration.
function prepareShell(){
  if(!isSecureContext||!("serviceWorker" in navigator))return;
  navigator.serviceWorker.register("/sw.js",{scope:"/",updateViaCache:"none"})
    .then(registration=>{
      registration.active?.postMessage({type:"prime-shell"});
      return registration.update();
    })
    .catch(()=>{}); // Caching is optional; the ledger remains network-only.
}
$("#startup-retry")?.addEventListener("click",()=>loadInitialState(true));
$("#startup-reload")?.addEventListener("click",reloadFresh);
$("#startup-repair")?.addEventListener("click",async()=>{
  const button=$("#startup-repair");
  button.disabled=true;
  try{
    const registration=await navigator.serviceWorker.getRegistration("/");
    if(!registration)throw Error("No cache installed");
    await registration.update();
    if(!registration.active)throw Error("No active worker");
    // Refill atomically before removing older shell caches. Keep push and preferences.
    await new Promise((resolve,reject)=>{
      const channel=new MessageChannel();
      const timer=setTimeout(()=>{channel.port1.close();reject(Error("Refresh timed out"));},15000);
      channel.port1.onmessage=event=>{
        clearTimeout(timer);channel.port1.close();
        if(event.data?.ok)resolve();else reject(Error("Refresh failed"));
      };
      registration.active.postMessage({type:"repair-shell"},[channel.port2]);
    });
    reloadFresh();
  }catch(_){
    $("#startup-message").textContent="Could not refresh app files. Check your connection and reload.";
    button.disabled=false;
  }
});
async function sync(resuming = false) {
  if (busy || dialog.open || failed || document.hidden || annualGestureActive || statusHold) return;
  if (!startupComplete) return loadInitialState();
  try {
    const v = await api("version");
    if (busy || dialog.open || failed || annualGestureActive || statusHold) return;
    if (v.commit !== commit) {
      updated = true;
      notice("New version available. Reload when you’re finished editing.");
      return;
    }
    if (v.revision !== revision || !online || periodScope !== v.preferenceScope) {
      const data = await api("state");
      if (!busy && !dialog.open && !failed && !annualGestureActive && !statusHold && data.revision >= revision)
        install(data);
    } else if (tab === "settings") {
      const data = await api("system");
      if (!busy && !dialog.open && !failed && tab === "settings") {
        system = data.system;
        render();
      }
    }
  } catch (e) {
    online = false;
    if (resuming && e.kind === "auth" && recoverSignIn()) return;
    const reason = e.kind === "auth"
      ? "Keep this window open and sign in again in a separate window."
      : e.kind ? e.message : "Could not refresh the ledger.";
    notice("Showing last loaded records. " + reason);
    if (db && tab === "settings" && !dialog.open) render();
  }
}
prepareShell(); // Do not await update discovery or cache warming before live state.
window.addEventListener("online", () => {
  if (waitForNetwork) {
    startupPaused = false;
    loadInitialState(true);
  }
});
sync();
setInterval(sync, 5000);
document.addEventListener("visibilitychange", () => sync(true));
