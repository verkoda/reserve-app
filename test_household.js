"use strict";
const assert = require("node:assert/strict");
const source = require("node:fs").readFileSync(__dirname+"/app.js","utf8");
const apiSource = source.slice(source.indexOf("async function api("),source.indexOf("function install(value)"));
const saveSource = source.slice(source.indexOf("async function save()"),source.indexOf('form.addEventListener("input"'));
async function check(response) {
  let calls = 0;
  const fetch = async (url, opts) => {
    calls++;
    assert.equal(url,"/api/save");
    assert.equal(opts.redirect,"manual");
    assert.equal(opts.credentials,"same-origin");
    assert.equal(JSON.parse(opts.body).revision,7);
    return response;
  };
  const run = new Function("fetch", `
    let revision=7,dirty=true,busy=false,failed=false,db={draft:"fixture"},warning="";
    const convert=x=>x,notice=x=>warning=x,setSaveFeedback=()=>{},alert=()=>{},render=()=>{};
    const dialog={open:true,close(){this.open=false;}};
    ${apiSource}
    ${saveSource}
    return save().then(()=>({failed,busy,dirty,db,warning,open:dialog.open,revision}));
  `);
  const state = await run(fetch);
  assert.equal(calls,1);
  assert(state.failed && state.dirty && state.open && !state.busy);
  assert.equal(state.db.draft,"fixture");
  assert.equal(state.revision,7);
  assert.match(state.warning,/sign in again/);
}
Promise.all([{type:"opaqueredirect"},{status:401},{status:403},
  {status:200,headers:{get:()=>"text/html"}}].map(check))
  .then(()=>console.log("Expired sessions retain drafts without replaying writes."));
