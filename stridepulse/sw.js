'use strict';
const cacheName='stride-ui-v4.0.3';
const shell=['./','./index.html','./style.css?v=042','./engine.js?v=043','./download.js?v=042','./app.js?v=043','./app.webmanifest','./icon.svg','./icon-192.png','./icon-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(cacheName).then(c=>c.addAll(shell.map(url=>new Request(url,{cache:"reload"})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  for(const k of await caches.keys())if(k.startsWith('stride-ui-')&&k!==cacheName)await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch',e=>{
  if(!shell.some(href=>new URL(href,self.registration.scope).href===e.request.url))return;
  e.respondWith(fetch(e.request).catch(()=>caches.match(e.request)));
});
