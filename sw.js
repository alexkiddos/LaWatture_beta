/* Service worker de LaWatture β : portée ./, cache « lw2-… » (les anciens caches « lwb-… » sont supprimés).
   Réseau d'abord, repli sur le cache hors ligne. Incrémenter CACHE à chaque modification. */
const CACHE = 'lw2-v19';
const SHELL = ['./', './index.html', './app.css', './carte.css', './carte.js', './commun.js', './manifest.json',
  './js/base.js', './js/routage.js', './js/trace.js', './js/import.js', './js/bornes.js', './js/app.js',
  './synthese_par_route.csv', './styles/lawatture-jour.json', './styles/lawatture-nuit.json', './icon-192.png', './icon-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => (k.startsWith('lw2-') || k.startsWith('lwb-')) && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (/api\.lawatture\.fr|photon\.komoot\.io|api-adresse\.data\.gouv\.fr|geo\.api\.gouv\.fr/.test(url.hostname)) return;
  e.respondWith(fetch(req).then((res) => {
    if (res.ok && (url.origin === self.location.origin || /tiles\.openfreemap\.org|unpkg\.com|fonts\.(googleapis|gstatic)\.com/.test(url.hostname))) {
      const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
    }
    return res;
  }).catch(() => caches.match(req)));
});
