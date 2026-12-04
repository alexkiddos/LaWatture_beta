/* ============================================================================
   bornes.js — bornes de recharge pour l'accueil (fichier IRVE statique de data.gouv.fr)
   - Téléchargé une fois (lu en flux avec PapaParse), regroupé par station, puis gardé
     7 jours dans IndexedDB (base « LW2 », clé « irve »).
     Station : { id, nom, op, adr, lat, lon, pwr (kW max), n (points de charge), libre }
   - autour(centre, filtre) : stations triées par distance ou puissance
   - dans(emprise, filtre) : stations visibles pour la couche de la carte
   Filtre : { vitesse: 'tout'|'ac'|50|150|250, nMin, ops: [opérateurs], libre }
   ========================================================================== */
(function (global) {
  'use strict';
  const { hav } = global.LW2;
  const DATASET = 'https://www.data.gouv.fr/api/1/datasets/infrastructures-de-recharge-pour-vehicules-electriques-donnees-ouvertes/';
  const MAX_AGE = 7 * 86400e3, CLE = 'irve';

  /* ---- IndexedDB : un seul magasin clé -> valeur ---- */
  let dbP = null;
  function db() {
    if (dbP) return dbP;
    dbP = new Promise((res, rej) => {
      if (!('indexedDB' in global)) { rej(new Error('IndexedDB indisponible')); return; }
      const r = indexedDB.open('LW2', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    return dbP;
  }
  const idbGet = (k) => db().then((d) => new Promise((res) => { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(undefined); })).catch(() => undefined);
  const idbSet = (k, v) => db().then((d) => new Promise((res) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = res; })).catch(() => {});

  /* ---- Téléchargement et regroupement par station ---- */
  function telecharger(onProgress) {
    if (!global.Papa) return Promise.reject(new Error('Lecteur CSV indisponible (hors ligne ?)'));
    return fetch(DATASET).then((r) => { if (!r.ok) throw new Error('data.gouv.fr indisponible'); return r.json(); }).then((meta) => {
      const res = meta.resources.find((r) => /statique/i.test(r.title || '')) || meta.resources[0];
      const url = res.latest || res.url;
      return new Promise((resolve, reject) => {
        const parStation = new Map();
        let lignes = 0;
        global.Papa.parse(url, {
          download: true, header: true, skipEmptyLines: true, worker: false,
          step: (r) => {
            const row = r.data; lignes++;
            if (onProgress && lignes % 20000 === 0) onProgress(lignes);
            const xy = row.coordonneesXY || row.xy_coords || row.coordonnees;
            if (!xy) return;
            const c = String(xy).replace(/[[\]]/g, '').split(',');
            const lon = parseFloat(c[0]), lat = parseFloat(c[1]);
            if (!isFinite(lat) || !isFinite(lon)) return;
            const id = row.id_station_itinerance || row.nom_station || `${lat.toFixed(5)},${lon.toFixed(5)}`;
            let st = parStation.get(id);
            if (!st) {
              st = { id, nom: (row.nom_station || '').trim(), op: (row.nom_operateur || row.nom_amenageur || 'Opérateur inconnu').trim(),
                adr: (row.adresse_station || '').trim(), lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5,
                pwr: 0, n: 0, libre: !/réserv/i.test(row.condition_acces || '') };
              parStation.set(id, st);
            }
            const p = parseFloat(row.puissance_nominale || row.puissance_max_kw || 0) || 0;
            const kw = p > 1000 ? p / 1000 : p;   // certains fichiers donnent des W
            if (kw > st.pwr) st.pwr = Math.round(kw);
            st.n++;
          },
          complete: () => resolve([...parStation.values()]),
          error: (e) => reject(e),
        });
      });
    });
  }

  let stations = null, chargement = null;
  function charger(onProgress) {
    if (stations) return Promise.resolve(stations);
    if (chargement) return chargement;
    chargement = (async () => {
      const cache = await idbGet(CLE);
      if (cache && cache.stations && cache.stations.length) {
        stations = cache.stations;
        if (Date.now() - cache.ts > MAX_AGE && navigator.onLine) {
          telecharger().then((s) => { stations = s; idbSet(CLE, { ts: Date.now(), stations: s }); }).catch(() => {});
        }
        return stations;
      }
      const s = await telecharger(onProgress);
      stations = s;
      idbSet(CLE, { ts: Date.now(), stations: s });
      return s;
    })().catch((e) => { chargement = null; throw e; });
    return chargement;
  }
  const pret = () => !!stations;

  /* ---- Filtres ---- */
  const FILTRE0 = { vitesse: 'tout', nMin: 0, ops: [], libre: false };
  function passe(st, f) {
    if (f.vitesse === 'ac' && st.pwr >= 50) return false;
    if (typeof f.vitesse === 'number' && st.pwr < f.vitesse) return false;
    if (f.nMin && st.n < f.nMin) return false;
    if (f.libre && !st.libre) return false;
    if (f.ops && f.ops.length && !f.ops.includes(st.op)) return false;
    return true;
  }
  // Niveau de vitesse (0 : AC, 1 : ≥ 50, 2 : ≥ 150, 3 : ≥ 250)
  const niveau = (kw) => (kw >= 250 ? 3 : kw >= 150 ? 2 : kw >= 50 ? 1 : 0);

  // Stations à moins de rayonKm du centre, avec leur distance (d, km à vol d'oiseau)
  function autour(c, f, o = {}) {
    if (!stations) return [];
    const rayon = o.rayonKm || 30, max = o.max || 60;
    const dLat = rayon / 111, dLon = rayon / (111 * Math.cos(c.lat * Math.PI / 180));
    const out = [];
    for (const st of stations) {
      if (Math.abs(st.lat - c.lat) > dLat || Math.abs(st.lon - c.lng) > dLon) continue;
      if (f && !passe(st, f)) continue;
      const d = hav([c.lat, c.lng], [st.lat, st.lon]);
      if (d <= rayon) out.push({ st, d });
    }
    out.sort(o.tri === 'puissance' ? (a, b) => b.st.pwr - a.st.pwr || a.d - b.d : (a, b) => a.d - b.d);
    return out.slice(0, max);
  }
  // Opérateurs présents autour du centre, les plus fréquents d'abord
  function operateurs(c, n = 12) {
    const cpt = new Map();
    autour(c, null, { rayonKm: 30, max: 5000 }).forEach(({ st }) => cpt.set(st.op, (cpt.get(st.op) || 0) + 1));
    return [...cpt.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map((x) => x[0]);
  }
  function dans(b, f, max = 2500) {
    if (!stations) return [];
    const out = [];
    for (const st of stations) {
      if (st.lat < b.s || st.lat > b.n || st.lon < b.w || st.lon > b.e) continue;
      if (f && !passe(st, f)) continue;
      out.push(st);
      if (out.length >= max) break;
    }
    return out;
  }

  global.LW2.bornes = { charger, pret, autour, dans, operateurs, passe, niveau, FILTRE0 };
})(window);
