"use strict";
// Cache only the public repository's static shell. Never intercept API,
 // exports, POST requests, arbitrary URLs, or authenticated ledger data.
const VERSION="0.0.41";
const PREFIX="reserve-shell-";
const CACHE=PREFIX+VERSION;
const versioned=path=>path+"?v="+VERSION;
const HTML=versioned("/index.html");
const STATIC_PATHS=[
  "/style.css","/app.js","/assets/reserve-icon.svg","/assets/patina-glass.svg",
  "/assets/blackened-copper.png","/assets/icon-180.png","/assets/manrope.ttf",
  "/assets/inter.ttf"
];
const ASSETS=new Set(STATIC_PATHS.map(versioned));
async function populate(){
  const cache=await caches.open(CACHE);
  await cache.addAll([HTML,...ASSETS].map(path=>new Request(path,{cache:"no-store",redirect:"error",credentials:"same-origin"})));
}
self.addEventListener("install",event=>event.waitUntil((async()=>{
  try{await populate();}catch(_){} // Push still works if shell prefetch fails.
  await self.skipWaiting();
})()));
self.addEventListener("activate",event=>event.waitUntil((async()=>{
  try{
    // Keep the preceding version for documents already starting during activation.
    const older=(await caches.keys()).filter(name=>name.startsWith(PREFIX)&&name!==CACHE);
    for(const name of older.slice(0,-1))await caches.delete(name);
  }catch(_){}
  await self.clients.claim();
})()));
self.addEventListener("message",event=>{
  const type=event.data?.type;
  if(type!=="prime-shell"&&type!=="repair-shell")return;
  event.waitUntil((async()=>{
    const port=event.ports?.[0];
    try{
      if(type==="prime-shell"){
        const cache=await caches.open(CACHE);
        if(!await cache.match(HTML))await populate();
      }else{
        await populate(); // addAll is atomic; a failed refresh keeps the existing cache.
        const older=(await caches.keys()).filter(name=>name.startsWith(PREFIX)&&name!==CACHE);
        for(const name of older.slice(0,-1))await caches.delete(name);
      }
      port?.postMessage({ok:true});
    }catch(_){port?.postMessage({ok:false});}
  })());
});
self.addEventListener("fetch",event=>{
  const request=event.request,url=new URL(request.url);
  if(request.method!=="GET"||url.origin!==self.location.origin)return;
  const key=url.pathname+url.search;
  if(request.mode==="navigate"&&(key==="/"||key==="/index.html")){
    // Static shell only. Fresh navigation (/?fresh=1) deliberately bypasses
    // this branch, and the app must authorize and fetch current-version state.
    event.respondWith((async()=>{
      try{
        const cache=await caches.open(CACHE);
        const shell=await cache.match(HTML);
        if(shell&&await cache.match(versioned("/app.js"))&&await cache.match(versioned("/style.css")))return shell;
      }catch(_){}
      return fetch(request,{cache:"no-store"});
    })());
    return;
  }
  if(!ASSETS.has(key)){
    // A worker may activate while a previous document is loading. Serve only
    // allowlisted static files from an existing version-specific cache.
    const match=/^\?v=(\d+\.\d+\.\d+)$/.exec(url.search);
    if(!match||!STATIC_PATHS.includes(url.pathname))return;
    event.respondWith((async()=>{
      try{
        const name=PREFIX+match[1];
        if((await caches.keys()).includes(name)){
          const cache=await caches.open(name),hit=await cache.match(key);
          if(hit)return hit;
        }
      }catch(_){}
      return fetch(request,{cache:"no-store"});
    })());
    return;
  }
  event.respondWith((async()=>{
    let cache;
    try{
      cache=await caches.open(CACHE);
      const hit=await cache.match(key);
      if(hit)return hit;
    }catch(_){}
    const response=await fetch(request,{cache:"no-store"});
    if(cache&&response.ok&&!response.redirected){
      try{await cache.put(key,response.clone());}catch(_){}
    }
    return response;
  })());
});
self.addEventListener("push",event=>{
  let data={};
  try{data=event.data?.json()||{};}catch(_){}
  const title=typeof data.title==="string"?data.title.slice(0,100):"RESERVE";
  const body=typeof data.body==="string"?data.body.slice(0,800):"Open RESERVE to review.";
  event.waitUntil(self.registration.showNotification(title,{
    body,tag:typeof data.tag==="string"?data.tag.slice(0,80):"reserve",
    icon:"/assets/icon-192.png"
  }));
});
self.addEventListener("notificationclick",event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
    const client=windows.find(c=>new URL(c.url).origin===self.location.origin);
    if(client){await client.focus();return;}
    await self.clients.openWindow("/");
  })());
});
