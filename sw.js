// Guarda só as telas (nunca dados). Busca a versão nova na internet e usa a guardada quando está sem conexão.
const CACHE = 'financas-telas-b214481bd9';
const LEITOR = 'financas-leitor-6df3136c3c';   // leitor de PDF: pesado, por isso só baixa de novo quando ele mesmo muda
const TELAS = ['./', 'manifest.webmanifest', 'icone-192.png', 'icone-512.png'];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(TELAS))); });
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => (k.startsWith('financas-telas-') && k !== CACHE) || (k.startsWith('financas-leitor-') && k !== LEITOR)).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url), limpo = u.origin + u.pathname;   // nunca guarda o que vem depois de ? ou # (código do login)
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.includes('/leitor/')) {
    e.respondWith(caches.open(LEITOR).then(c => c.match(limpo).then(g => g || fetch(limpo, { cache: 'no-cache' }).then(r => { if (r.ok) { const copia = r.clone(); e.waitUntil(c.put(limpo, copia)); } return r; }))));
    return;
  }
  e.respondWith(fetch(limpo, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copia = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(limpo, copia))); }
    return r;
  }).catch(() => caches.match(limpo)));
});
