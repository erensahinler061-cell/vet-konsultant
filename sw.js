// Sürüm adını her güncellemede değiştirin (ör. vetkonsult-pilot-v33).
const V="vetkonsult-pilot-v59b";
const FILES=["./","index.html","manifest.webmanifest","logo-180.png","logo-192.png","logo-512.png"];
// Dosyalardan biri bulunamazsa kurulum bozulmasın: tek tek eklenir, hatalar yok sayılır.
self.addEventListener("install",e=>{e.waitUntil(caches.open(V).then(c=>Promise.all(FILES.map(f=>c.add(f).catch(()=>{})))).then(()=>self.skipWaiting()))});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
// Önce ağ, internet yoksa önbellek. Supabase gibi dış adreslere (hasta verisi, yapay zeka) hiç karışmaz ve hiçbir veriyi önbelleğe almaz.
self.addEventListener("fetch",e=>{
  const r=e.request;if(r.method!=="GET")return;
  if(new URL(r.url).origin!==location.origin)return;
  e.respondWith(fetch(r,{cache:"no-cache"}).then(res=>{if(res.ok){const cp=res.clone();caches.open(V).then(c=>c.put(r,cp))}return res})
    .catch(()=>caches.match(r,{ignoreSearch:true}).then(x=>x||(r.mode==="navigate"?caches.match("index.html"):undefined))));
});
