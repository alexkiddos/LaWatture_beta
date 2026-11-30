/* Service Worker de la beta : portée ./ (dossier beta uniquement), cache propre « lwb-… ».
   Réseau d'abord, repli sur le cache hors ligne. Incrémenter CACHE_NAME à chaque modification. */
const CACHE_NAME = 'lwb-v4';
const APP_SHELL = [
  './', './index.html', './app.css', './carte.css', './carte.js', './commun.js', './manifest.json',
  './js/stockage.js', './js/vehicules.js', './js/energie.js', './js/routage.js', './js/bornes.js', './js/plan.js', './js/import.js', './js/obd.js',
  './js/rouler.js', './js/app.js',
  './synthese_par_route.csv', './styles/lawatture-jour.json', './styles/lawatture-nuit.json',
  './icon-192.png', './icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('lwb-') && k !== CACHE_NAME).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Calcul d'itinéraire, recherche d'adresses : toujours en direct, jamais mis en cache
  if (/api\.lawatture\.fr|photon\.komoot\.io|api-adresse\.data\.gouv\.fr|data\.gouv\.fr/.test(url.hostname)) return;
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok && (url.origin === self.location.origin || /tiles\.openfreemap\.org|unpkg\.com|cdnjs\.cloudflare\.com|fonts\.(googleapis|gstatic)\.com/.test(url.hostname))) {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(req))
  );
});
