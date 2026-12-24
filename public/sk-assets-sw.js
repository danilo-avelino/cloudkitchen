// Guarda só os arquivos do build (/assets/nome-hash.js|css). O nome muda quando o conteúdo muda,
// então nunca fica velho. Página, dados e imagens passam direto pela internet, como sempre.
const CACHE = "sk-assets";
const BASE = new URL("assets/", self.registration.scope).href;
const ours = (url) => url.startsWith(BASE) && /-[\w-]{8}\.(js|css)$/.test(url);

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || !ours(e.request.url)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(e.request.url);
    if (hit) return hit;
    const res = await fetch(e.request);
    if (res.ok) e.waitUntil(cache.put(e.request.url, res.clone()).catch(() => {})); // disco cheio: segue sem guardar
    return res;
  })());
});

// Depois de abrir, a página manda a lista do que usou: guarda o que falta e apaga o das versões antigas.
self.addEventListener("message", (e) => {
  if (!Array.isArray(e.data)) return;
  e.waitUntil((async () => {
    const now = new Set(e.data.filter((u) => typeof u === "string" && ours(u)));
    if (!now.size) return;
    const cache = await caches.open(CACHE);
    const have = new Set((await cache.keys()).map((r) => r.url));
    await Promise.all([...have].filter((u) => !now.has(u)).map((u) => cache.delete(u)));
    await Promise.allSettled([...now].filter((u) => !have.has(u)).map((u) => cache.add(u)));
  })());
});
