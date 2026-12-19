"use strict";
// Presentation regression tests. All records are fictional.
const assert=require("node:assert/strict"),fs=require("node:fs");
const source=fs.readFileSync(__dirname+"/app.js","utf8"),css=fs.readFileSync(__dirname+"/style.css","utf8");
const section=(a,b)=>{const i=source.indexOf(a),j=source.indexOf(b,i);assert(i>=0&&j>i);return source.slice(i,j);};
const scope=new Function("localStorage",
  section('"use strict";',"// Presentation-only helpers:")+section("function ordinal(","function incomeSchedule()")+
  "return {row,ledger,annual,calendar,totals,set(d,y,m,hide=false){db=d;year=y;month=m;hideCleared=hide;}};"
)({getItem:()=>null});
const bill=scope.row("Fictional housing",1,850),detail=scope.row("Detail only",5,25,{include:false}),income=scope.row("Pay 1",1,1200,{kind:"income"});
bill.months[11].status="cleared";
const data={years:{2026:{rows:[bill,detail,income]}},debts:[]};
scope.set(data,2026,11);
const before=structuredClone(data),markup=scope.ledger();
assert.match(markup,/class="ledger-heading"/);
assert.match(markup,/class="ledger-section bills-section".*Fictional housing.*Detail only.*Total gross bills.*\$850\.00.*class="ledger-section income-section".*Pay 1.*Total gross pay.*\$1,200\.00/s);
assert.match(markup,/aria-label="Edit Fictional housing December amount and details"/);
for(const action of ["prev","next","newyear","addbill","addincome","incomeSchedule","collapse","outstanding","cycleStatus","cell"])
  assert(markup.includes('data-act="'+action+'"'),action);
assert.equal((markup.match(/id="month"/g)||[]).length,1);
assert.equal((markup.match(/id="year"/g)||[]).length,1);
scope.set(data,2026,11,true);
const filtered=scope.ledger();
assert(!filtered.includes("Fictional housing"));
assert.match(filtered,/Detail only.*Total gross bills.*\$850\.00/s);
assert.deepEqual(scope.totals(2026,11),{income:1200,bills:850,debt:0,after:350,unknown:0,forecast:0});
assert.deepEqual(data,before); // render and filter never mutate amounts/statuses
// Annual presentation uses the same actions, independent of layout and status.
const seasonal=scope.row("Annual example",12,70,{annualMonth:10});
const multi=scope.row("Six statuses",11,1234.56);
const glyphs={unmarked:"○",forecast:"≈",partial:"◐",pending:"◷",cleared:"✓",moved:"→"};
Object.keys(glyphs).forEach((st,m)=>multi.months[m].status=st);
multi.months[6].amount=0;multi.months[7].amount=null;
const annualData={years:{2026:{rows:[multi,seasonal,income]}},debts:[]};
scope.set(annualData,2026,11);
const annualBefore=structuredClone(annualData),annual=scope.annual();
assert.match(annual,/annual-group desktop-only"><td class="sticky">Bills.*annual-group desktop-only"><td class="sticky">Income.*annual-group desktop-only"><td class="sticky">Totals/s);
assert.match(annual,/aria-label="Edit Six statuses January amount and details"/);
assert.match(annual,/annual-display-amount">1,234.56/);
assert.match(annual,/annual-display-amount">0.00/);
assert.match(annual,/annual-unknown"><div class="annual-cell-controls"/);
assert.match(annual,/annual-inactive[^"]*">—/);
assert.equal((annual.match(/data-act="cell"/g)||[]).length,25);
assert.equal((annual.match(/data-act="cycleStatus"/g)||[]).length,25);
for(const [state,glyph] of Object.entries(glyphs)){
  assert(annual.includes('status-cycle '+state+' compact'));
  assert(annual.includes('annual-status-glyph" aria-hidden="true">'+glyph+'</span>'));
}
assert.equal(Object.keys(glyphs).length,new Set(Object.values(glyphs)).size);
assert.match(annual,/annual-status-caption">Cleared/);
assert.match(annual,/annual-mobile-amount">1234.56/);
assert.match(annual,/aria-current="date">DEC/);
assert.deepEqual(annualData,annualBefore);
const cal=scope.calendar();
// Exactly one navigation area, and the day agenda + month summary share the side wrapper.
assert.equal((cal.match(/class="toolbar month-nav no-print"/g)||[]).length,1);
assert.match(cal,/calendar-workspace.*month-nav.*calendar-exports.*calendar-month-card.*calendar-side no-print"><section id="calendar-day-panel".*calendar-summary-area no-print">.*calendar-month-summary.*<\/details><\/div><\/div><div class="print-only">/s);
assert(css.includes('grid-template-areas:"heading heading" "nav exports" "month side"'));
for(const area of ["heading","nav","exports","month","side"])assert(css.includes("grid-area:"+area));
assert(!css.includes(".calendar-workspace>div.no-print:not("));
assert(css.includes(".annual-cell-controls,.calendar-side{display:contents}"));
assert(css.includes(".annual-matrix .annual-group.desktop-only{display:table-row!important}"));
assert.deepEqual(annualData,annualBefore);

const dock=new Function(section("function desktopEditorDock(","let editorFrame=")+"return desktopEditorDock;")();
assert.deepEqual(dock({left:950,right:1370,bottom:430,width:420},1440,900),{left:950,top:442,width:420,height:446});
assert.deepEqual(dock({left:1320,right:1870,bottom:280,width:550},1920,1080),{left:1320,top:292,width:480,height:776});
for(const [rect,w,h] of [[null,1440,900],[{left:900,right:1180,bottom:300,width:280},1200,900],[{left:900,right:1360,bottom:500,width:460},1440,750],[{left:900,right:1500,bottom:300,width:600},1440,900]])
  assert.equal(dock(rect,w,h),null);
assert(css.includes(".desktop-only{display:none!important}"));
assert(css.includes("@media screen and (min-width:1024px) and (hover:hover) and (pointer:fine)"));
assert(css.includes("@media screen and (min-width:1240px) and (hover:hover) and (pointer:fine)"));
assert(css.includes(".ledger-section,.settings-workspace{display:contents}"));
assert(source.includes('dialog.showModal()'));
assert(source.includes('if (busy || dialog.open || failed || document.hidden'));
console.log("Desktop layout, compact annual actions and shared totals, explicit calendar placement, mobile fallbacks and editor docking passed.");
