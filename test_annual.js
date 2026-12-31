"use strict";
const fs=require("node:fs"),assert=require("node:assert/strict");
const source=fs.readFileSync(require("node:path").join(__dirname,"app.js"),"utf8");
const start=source.indexOf("async function prepareCalendarPDF("),end=source.indexOf("let saveFeedbackTimer=",start);
assert(start>=0&&end>start);
const harness=`
let busy=false,failed=false,onSubmit=null,db={},year=2026,month=0,MONTHS=["January"],noticeText="",fetches=[],shared=[],revoked=[],timers=[],seq=0,mode="ok",supports=true;
let dialog={open:false,listeners:[],addEventListener(n,fn){this.listeners.push(fn);},close(){this.open=false;for(const fn of this.listeners.splice(0))fn();}};
let panel,options;
const form={html:"",get innerHTML(){return this.html;},set innerHTML(s){this.html=s;options=s.includes('id="annual-export-options"')?{dataset:{year:s.match(/data-year="(\\d{4})"/)[1]}}:null;const fields={};panel=s.includes('id="pdf-actions"')?{innerHTML:"",querySelector(s){return fields[s]??(fields[s]={});}}:null;},contains(p){return p!==null&&p===panel;},querySelector(s){return s==="#annual-export-options"?options:panel;}};
const $=s=>form.querySelector(s),openEditor=()=>{dialog.open=true;};
const queueEditorFit=()=>{},notice=s=>noticeText=s,esc=s=>String(s);
const setTimeout=(fn,ms)=>{let id=++seq;timers.push({fn,ms,id});return id;};
const clearTimeout=id=>{timers=timers.filter(t=>t.id!==id);};
class AbortController{constructor(){this.signal={aborted:false};}abort(){this.signal.aborted=true;}}
class File{constructor(parts,name,opts){this.parts=parts;this.name=name;this.type=opts.type;}}
const URL={createObjectURL:()=>"blob:fixture",revokeObjectURL:url=>revoked.push(url)};
const navigator={canShare:()=>supports,share:({files})=>{shared.push(files[0]);return Promise.resolve();}};
let resolveFetch;
const fetch=async(path,opts)=>{fetches.push({path,opts});if(mode==="deferred")await new Promise(resolve=>resolveFetch=resolve);return {ok:mode!=="http",headers:{get:()=>mode==="wrong"?"text/html":"application/pdf"},blob:async()=>({synthetic:true})};};
`;
const checks=`
return (async()=>{
failed=true;openAnnualReview();assert.match(noticeText,/unsaved/);assert.equal(dialog.open,false);failed=false;
openAnnualReview();assert.match(form.innerHTML,/Export annual records · 2026/);
for(const kind of ["report","ledger","archive"])assert.match(form.innerHTML,new RegExp('data-id="'+kind+'"'));
year=2027;await prepareAnnualPDF("archive");assert.equal(fetches[0].path,"/annual/2026/archive.pdf");assert.equal(fetches[0].opts.cache,"no-store");assert.equal(fetches[0].opts.redirect,"error");assert.equal(fetches[0].opts.credentials,"same-origin");
assert.equal(options,null);assert.match(form.innerHTML,/Done \\/ Back to Annual/);
assert.equal(panel.querySelector("#pdf-download").download,"RESERVE-2026-annual-archive.pdf");await panel.querySelector("#pdf-share").onclick();assert.equal(shared[0].name,"RESERVE-2026-annual-archive.pdf");
dialog.close();assert.equal(fetches[0].opts.signal.aborted,true);timers.find(t=>t.ms===30000).fn();assert.equal(revoked[0],"blob:fixture");
supports=false;openAnnualReview();await prepareAnnualPDF("ledger");assert.equal(panel.querySelector("#pdf-share").hidden,true);const common=panel.innerHTML;dialog.close();
await prepareCalendarPDF();assert.equal(fetches.at(-1).path,"/calendar/2027/1.pdf");assert.equal(panel.innerHTML,common);assert.equal(panel.querySelector("#pdf-download").download,"RESERVE-2027-01.pdf");dialog.close();
mode="wrong";openAnnualReview();await prepareAnnualPDF("report");assert.match(panel.innerHTML,/PDF unavailable/);dialog.close();
mode="deferred";openAnnualReview();const pending=prepareAnnualPDF("report");const count=fetches.length;await prepareAnnualPDF("ledger");assert.equal(fetches.length,count);const old=panel;dialog.close();resolveFetch();await pending;assert.doesNotMatch(old.innerHTML,/Download PDF/);
})();`;
new Function("assert",harness+source.slice(start,end)+checks)(assert).then(()=>{
  assert(source.includes('data-act="annualReview">Export'));
  console.log("Annual Export selected-year, shared calendar PDF screen, authorization-safe fetch, sharing, download and cancellation passed.");
}).catch(e=>{console.error(e);process.exitCode=1;});
