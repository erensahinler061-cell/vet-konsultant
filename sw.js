// PWA/service worker tamamen kaldırıldı. Bu dosya artık yalnızca
// daha önce kayıt olmuş eski service worker'ları temizlemek için var:
// kendini siler, önbelleği boşaltır ve açık sekmeleri bir kez tazeler.
// Herkes temizlendikten bir süre sonra (örn. birkaç hafta) bu dosya
// (ve GitHub'daki içeriği) tamamen silinebilir.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    try { await self.clients.claim(); } catch (err) {}
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    } catch (err) {}
    try { await self.registration.unregister(); } catch (err) {}
    try {
      const list = await self.clients.matchAll({ type: "window" });
      list.forEach(c => c.navigate(c.url));
    } catch (err) {}
  })());
});
