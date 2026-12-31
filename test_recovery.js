"use strict";
// Exercise the shipped API, startup, sync and period functions with synthetic state.
const assert = require("node:assert/strict");
const source = require("node:fs").readFileSync(__dirname + "/app.js", "utf8");
function part(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert(a >= 0 && b > a);
  return source.slice(a,b);
}
const version = require("node:fs").readFileSync(__dirname + "/VERSION","utf8").split(" ")[0];
const storage = () => {
  const map = new Map();
  return {getItem:k=>map.get(k), setItem:(k,v)=>map.set(k,v), removeItem:k=>map.delete(k)};
};
const blocked = new Proxy({}, {get(){throw Error("Storage unavailable");}});
const redirect = {type:"opaqueredirect"};
const json = data => ({ok:true,status:200,headers:{get:()=>"application/json"},json:async()=>data});
const ledger = (scope="a") => json({
  version, revision:1, commit:"fixture", preferenceScope:scope,
  data:{years:{2026:{},2027:{}}}
});
function launch(responses, {session=storage(),local=storage(),search="",hostname="reserve.bakerbuilt.dev"}={}) {
  const requests=[], navigations=[], elements={};
  const $ = id=>elements[id]??={dataset:{},sheet:true,addEventListener(){},setAttribute(){}};
  const fetch = async (url,opts)=>{
    requests.push(url);
    assert.equal(opts.redirect,"manual");
    assert.equal(opts.cache,"no-store");
    assert(!opts.body);
    const next=responses.shift();
    if(next instanceof Error) throw next;
    return next;
  };
  const script = new Function("$","fetch","VERSION","sessionStorage","localStorage","location",`
    let db, revision, commit, system, online, year, month, busy=false, dirty=false,
      failed=false, dialog={open:false}, annualGestureActive=false, statusHold=false, tab="ledger";
    const noop=()=>{}, document={body:{classList:{remove:noop}}}, navigator={onLine:true},
      history={replaceState:noop}, matchMedia=()=>({matches:true}), setTimeout=noop,
      clearTimeout=noop, notice=noop, render=noop, convert=x=>x;
    const Date=class extends globalThis.Date { constructor(){super(2026,11,15);} };
    ${part("function readPreference(", "let db,")}
    ${part("async function api(", "async function save()")}
    ${part("let startupComplete", "// Register without prompting")}
    ${part("async function sync(", "prepareShell();")}
    return {sync,loadInitialState,period:()=>[year,month],select:selectPeriod,
      draft:()=>{dirty=true;}, records:()=>db, ready:()=>startupComplete};
  `);
  return {...script($,fetch,version,session,local,{search,hostname,replace:url=>navigations.push(url)}),
    requests,navigations,message:()=>$("#startup-message").textContent};
}

async function run() {
  const session=storage(), local=storage();
  const initial=launch([ledger()],{local});
  await initial.sync();
  assert(initial.ready());
  assert.deepEqual(initial.period(),[2026,11]);
  const before=JSON.stringify(initial.records());
  initial.select(2027,1);
  initial.select(2030,1);
  initial.select(2026,12);
  assert.deepEqual(initial.period(),[2027,1]);
  assert.equal(JSON.stringify(initial.records()),before);
  assert.deepEqual(initial.requests,["/api/state"]);
  for (const challenge of [redirect,{status:401}]) {
    const start=launch([challenge],{session,local});
    await Promise.all([start.sync(),start.sync()]);
    await start.sync();
    assert.deepEqual(start.navigations,["/?fresh=1"]);
    assert.equal(start.requests.length,1);
    assert.match(start.message(),/Refreshing sign-in/);
    const stripped=launch([challenge],{session});
    await stripped.sync();
    assert.equal(stripped.navigations.length,0);
    const returned=launch([ledger()],{search:"?fresh=1",session,local});
    await returned.sync();
    assert(returned.ready());
    assert.deepEqual(returned.period(),[2027,1]);
  }
  for (const options of [{search:"?fresh=1",session:blocked},{hostname:"private.invalid"}]) {
    const app=launch([redirect,ledger()],options);
    await app.sync();
    await app.sync();
    assert.equal(app.requests.length,1);
    assert.equal(app.navigations.length,0);
    await app.loadInitialState(true);
    assert(app.ready());
  }
  for (const [failure,count,message] of [
    [new TypeError("offline"),2,/connection/], [{status:503,headers:{get:()=>"text/html"}},2,/service/],
    [{status:403},1,/denied/], [{status:200,headers:{get:()=>"text\/html"}},1,/Unexpected/],
    [json({}),1,/Could not open/]
  ]) {
    const app=launch([failure,failure]);
    for(let n=0;n<8;n++)await app.sync();
    assert.equal(app.requests.length,count);
    assert.equal(app.navigations.length,0);
    assert.match(app.message(),message);
  }
  for (const pending of [false,true]) {
    const app=launch([ledger(),redirect]);
    await app.sync();
    const resume=app.sync(true);
    if(pending)app.draft();
    await resume;
    assert.equal(app.navigations.length,pending?0:1);
    assert(app.records());
  }
  for(const [device,scope] of [[storage(),"a"],[local,"b"],[blocked,"a"]]){
    const app=launch([ledger(scope)],{local:device});
    await app.sync();
    assert.deepEqual(app.period(),[2026,11]);
    app.select(2027,0);
  }
  const switched=launch([ledger(),json({commit:"fixture",revision:1,preferenceScope:"b"}),ledger("b")],{local});
  await switched.sync();
  await switched.sync();
  assert.deepEqual(switched.period(),[2027,0]);
  const original=launch([ledger()],{local});
  await original.sync();
  assert.deepEqual(original.period(),[2027,1]);
  for(const bad of ["2027-13","2027-00","bad","2030-01"]){
    local.setItem("reserve.period.a",bad);
    const app=launch([ledger()],{local});
    await app.sync();
    assert.deepEqual(app.period(),[2026,11]);
  }
  console.log("Bounded recovery, resume, draft protection and local ledger periods passed.");
}
run().catch(e=>{console.error(e);process.exitCode=1;});
