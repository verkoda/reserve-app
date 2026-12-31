"use strict";
const fs=require("node:fs"),assert=require("node:assert/strict");
const source=fs.readFileSync(require("node:path").join(__dirname,"app.js"),"utf8");
const start=source.indexOf("function openAnnualReview("),end=source.indexOf("let saveFeedbackTimer=",start);
assert(start>=0&&end>start);
const harness=`
let busy=false,failed=false,onSubmit=null,db={},year=2026,noticeText="",fetches=[],shared=[],revoked=[],timers=[],seq=0,mode="ok",supports=true;
let dialog={open:false,listeners:[],addEventListener(n,fn){this.listeners.push(fn);},close(){this.open=false;for(const fn of this.listeners.splice(0))fn();}};
let panel,options;
const form={innerHTML:"",contains(p){return p===panel;},querySelector(s){return s==="#annual-export-options"?options:panel;}};
const openEditor=()=>{dialog.open=true;const fields={},buttons=[{disabled:false},{disabled:false},{disabled:false}];options={dataset:{year:String(year)},querySelectorAll:()=>buttons};panel={innerHTML:"",querySelector(s){return fields[s]??(fields[s]={});}};};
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
openAnnualReview();assert.match(form.innerHTML,/Annual Review · 2026/);
for(const kind of ["report","ledger","archive"])assert.match(form.innerHTML,new RegExp('data-id="'+kind+'"'));
year=2027;await prepareAnnualPDF("archive");assert.equal(fetches[0].path,"/annual/2026/archive.pdf");assert.equal(fetches[0].opts.cache,"no-store");assert.equal(fetches[0].opts.redirect,"error");assert.equal(fetches[0].opts.credentials,"same-origin");
assert.equal(panel.querySelector("#annual-pdf-download").download,"RESERVE-2026-annual-archive.pdf");await panel.querySelector("#annual-pdf-share").onclick();assert.equal(shared[0].name,"RESERVE-2026-annual-archive.pdf");
dialog.close();assert.equal(fetches[0].opts.signal.aborted,true);timers.find(t=>t.ms===30000).fn();assert.equal(revoked[0],"blob:fixture");
supports=false;openAnnualReview();await prepareAnnualPDF("ledger");assert.equal(panel.querySelector("#annual-pdf-share").hidden,true);
mode="wrong";await prepareAnnualPDF("report");assert.match(panel.innerHTML,/PDF unavailable/);assert.equal(options.dataset.loading,"false");
mode="deferred";const pending=prepareAnnualPDF("report");const count=fetches.length;await prepareAnnualPDF("ledger");assert.equal(fetches.length,count);const old=panel;dialog.close();resolveFetch();await pending;assert.doesNotMatch(old.innerHTML,/Download PDF/);
})();`;
new Function("assert",harness+source.slice(start,end)+checks)(assert).then(()=>{
  assert(source.includes('data-act="annualReview">Annual Review'));
  console.log("Annual Review selected-year, authorization-safe fetch, sharing, download and recovery checks passed.");
}).catch(e=>{console.error(e);process.exitCode=1;});
