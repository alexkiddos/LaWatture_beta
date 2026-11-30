/* ============================================================================
   bornes.js — bornes de recharge (fichier IRVE statique de data.gouv.fr)
   - Téléchargé une fois puis gardé 7 jours dans la base LWB (clé « irve2 »),
     déjà regroupé par station : { id, nom, op, adr, lat, lon, pwr, n, pdcs[], ccs, chademo, t2, libre }
   - Disponibilités en direct (fichier « dynamique » Qualicharge) : points libres /
     en service par station, à la demande, pour les stations qui nous intéressent
   - Lu en flux (PapaParse step) : on ne garde jamais les ~100 000 lignes en mémoire
   - couloir(trace, véhicule, réglages) : stations compatibles à moins de R km
     de la trace, avec leur km le long de la trace et la distance trace → borne
   ========================================================================== */
(function (global) {
  'use strict';
  const { idb } = global.LWB;
  const DATASET = 'https://www.data.gouv.fr/api/1/datasets/infrastructures-de-recharge-pour-vehicules-electriques-donnees-ouvertes/';
  const MAX_AGE = 7 * 86400e3;
  const vrai = (v) => v === true || /^(true|1|oui|vrai|yes)$/i.test(String(v == null ? '' : v).trim());
  const aInfo = (v) => v != null && String(v).trim() !== '';

  let stations = null, chargement = null;

  function telecharger(onProgress) {
    return fetch(DATASET).then((r) => r.json()).then((meta) => {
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
                pwr: 0, n: 0, pdcs: [], ccs: false, chademo: false, t2: false, info: false, libre: !/réserv/i.test(row.condition_acces || '') };
              parStation.set(id, st);
            }
            const p = parseFloat(row.puissance_nominale || row.puissance_max_kw || 0) || 0;
            // Certains fichiers donnent la puissance en W : au-delà de 1000, on ramène en kW
            const kw = p > 1000 ? p / 1000 : p;
            if (kw > st.pwr) st.pwr = Math.round(kw);
            st.n++;
            if (row.id_pdc_itinerance) st.pdcs.push(String(row.id_pdc_itinerance).trim());
            if (aInfo(row.prise_type_combo_ccs) || aInfo(row.prise_type_chademo) || aInfo(row.prise_type_2)) st.info = true;
            if (vrai(row.prise_type_combo_ccs)) st.ccs = true;
            if (vrai(row.prise_type_chademo)) st.chademo = true;
            if (vrai(row.prise_type_2)) st.t2 = true;
          },
          complete: () => resolve([...parStation.values()]),
          error: (e) => reject(e),
        });
      });
    });
  }

  // Charge les stations (cache local, sinon téléchargement). onProgress(n lignes lues) pendant un téléchargement.
  function charger(onProgress) {
    if (stations) return Promise.resolve(stations);
    if (chargement) return chargement;
    chargement = (async () => {
      const cache = await idb.get('irve2');
      if (cache && cache.stations && cache.stations.length) {
        stations = cache.stations.sort((a, b) => b.pwr - a.pwr);
        if (Date.now() - cache.ts > MAX_AGE && navigator.onLine) {
          telecharger().then((s) => { stations = s.sort((a, b) => b.pwr - a.pwr); idb.set('irve2', { ts: Date.now(), stations: s }); }).catch(() => {});
        }
        return stations;
      }
      const s = (await telecharger(onProgress)).sort((a, b) => b.pwr - a.pwr);
      stations = s;
      idb.set('irve2', { ts: Date.now(), stations: s });
      return s;
    })().catch((e) => { chargement = null; throw e; });
    return chargement;
  }
  const pret = () => !!stations;

  // La voiture peut-elle charger ici, et à quelle puissance ?
  function compatible(st, veh) {
    if (!veh) return st.pwr >= 50;
    if (!st.info) return true;   // prises non renseignées : on ne l'écarte pas
    if (veh.prise === 'ccs') return st.ccs || (st.t2 && st.pwr < 50);
    if (veh.prise === 'chademo') return st.chademo || (st.t2 && st.pwr < 50);
    return st.t2;
  }
  // Charge rapide (DC) possible ici pour cette voiture ?
  const enDC = (st, veh) => st.pwr >= 40 && ((veh.prise === 'ccs' && (st.ccs || !st.info)) || (veh.prise === 'chademo' && (st.chademo || !st.info)));
  function puissanceUtile(st, veh) {
    if (!veh) return st.pwr;
    return enDC(st, veh) ? Math.min(st.pwr, veh.dcMaxKw) : Math.min(st.pwr || 11, veh.acMaxKw || 11);
  }

  /* Stations du couloir. Trace échantillonnée tous les ~250 m, grille de 0,05° pour
     ne tester que les échantillons voisins. Renvoie [{ st, km, dKm, pEff }] trié par km. */
  function couloir(t, veh, o = {}) {
    if (!stations) return [];
    const rayon = o.rayonKm || 3, pMin = o.pMin || 0, kmMin = o.kmMin != null ? o.kmMin : 5;
    const samples = [];
    let lastKm = -1;
    for (let i = 0; i < t.pts.length; i++) if (t.km[i] - lastKm >= 0.25 || i === t.pts.length - 1) { samples.push([t.pts[i][0], t.pts[i][1], t.km[i]]); lastKm = t.km[i]; }
    const G = 0.05, grid = new Map(), key = (a, b) => a + ':' + b;
    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    samples.forEach((s) => {
      const k = key(Math.floor(s[0] / G), Math.floor(s[1] / G));
      if (!grid.has(k)) grid.set(k, []); grid.get(k).push(s);
      minLat = Math.min(minLat, s[0]); maxLat = Math.max(maxLat, s[0]); minLon = Math.min(minLon, s[1]); maxLon = Math.max(maxLon, s[1]);
    });
    const pad = rayon / 100 + G;
    const out = [];
    for (const st of stations) {
      if (st.lat < minLat - pad || st.lat > maxLat + pad || st.lon < minLon - pad || st.lon > maxLon + pad) continue;
      if (!compatible(st, veh) || !st.libre) continue;
      const pEff = puissanceUtile(st, veh);
      if (pEff < pMin) continue;
      const gi = Math.floor(st.lat / G), gj = Math.floor(st.lon / G);
      let best = null;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        const cell = grid.get(key(gi + a, gj + b)); if (!cell) continue;
        for (const s of cell) {
          const d = global.LWB.energie.hav([st.lat, st.lon], s);
          if (!best || d < best.d) best = { d, km: s[2] };
        }
      }
      if (!best || best.d > rayon || best.km < kmMin) continue;
      // Détour par la route ≈ 1,3 × la distance à vol d'oiseau
      out.push({ st, km: best.km, dKm: best.d * 1.3, pEff, dc: !veh || enDC(st, veh) });
    }
    return out.sort((x, y) => x.km - y.km);
  }

  // Stations dans une emprise (couche de la carte)
  function dans(b, pMin, max = 3000) {
    if (!stations) return [];
    const out = [];
    for (const st of stations) {
      if (st.pwr < pMin) continue;
      if (st.lat < b.s || st.lat > b.n || st.lon < b.w || st.lon > b.e) continue;
      out.push(st);
      if (out.length >= max) break;
    }
    return out;
  }

  /* -------------------- Disponibilités en direct (Qualicharge) --------------------
     dispo : Map id station -> { libres, enService, connus, total, h (horodatage le plus récent), ts (lecture) } */
  const dispo = new Map();
  let dispoEnCours = null, dispoTs = 0;
  const EN_SERVICE = ['en_service', 'active', 'available', 'disponible'];
  const LIBRE = ['libre', 'free', 'false', '0', 'available'];
  function majDispos(listeStations) {
    if (dispoEnCours) return dispoEnCours;
    const parPdc = new Map();
    listeStations.forEach((st) => (st.pdcs || []).forEach((id) => parPdc.set(id, st)));
    if (!parPdc.size) return Promise.resolve(0);
    dispoEnCours = fetch(DATASET).then((r) => r.json()).then((meta) => {
      const res = meta.resources.find((r) => /dynamique|disponibilit/i.test((r.title || '') + ' ' + (r.description || '')));
      const url = res ? (res.latest || res.url) : 'https://www.data.gouv.fr/fr/datasets/r/411443b1-6667-473f-8217-1c57c167408f';
      const acc = new Map();
      return new Promise((resolve, reject) => {
        global.Papa.parse(url, {
          download: true, header: true, skipEmptyLines: true,
          step: (r) => {
            const row = r.data, st = parPdc.get(String(row.id_pdc_itinerance || '').trim());
            if (!st) return;
            let a = acc.get(st.id);
            if (!a) { a = { libres: 0, enService: 0, connus: 0, total: st.n, h: '', pdcs: [] }; acc.set(st.id, a); }
            a.pdcs.push({ id: String(row.id_pdc_itinerance || '').trim(), etat: row.etat_pdc || '', occ: row.occupation_pdc || '', h: (row.horodatage || '').slice(0, 16).replace('T', ' ') });
            const etat = String(row.etat_pdc || '').trim().toLowerCase(), occ = String(row.occupation_pdc || '').trim().toLowerCase();
            a.connus++;
            const ok = EN_SERVICE.includes(etat);
            if (ok) a.enService++;
            if (ok && LIBRE.includes(occ)) a.libres++;
            if ((row.horodatage || '') > a.h) a.h = row.horodatage || '';
          },
          complete: () => resolve(acc), error: reject,
        });
      });
    }).then((acc) => {
      const ts = Date.now();
      acc.forEach((v, id) => dispo.set(id, Object.assign(v, { ts })));
      dispoTs = ts;
      return acc.size;
    }).finally(() => { dispoEnCours = null; });
    return dispoEnCours;
  }
  // Disponibilité connue et récente (moins de 30 min), sinon null
  function dispoDe(id) { const d = dispo.get(id); return d && Date.now() - d.ts < 30 * 60e3 ? d : null; }
  // Station hors service d'après le direct (tous ses points connus sont hors service)
  const horsService = (id) => { const d = dispoDe(id); return !!(d && d.connus > 0 && d.enService === 0); };
  function texteDispo(id) {
    const d = dispoDe(id);
    if (!d || !d.connus) return '';
    if (!d.enService) return 'hors service';
    const age = d.h ? Math.round((Date.now() - Date.parse(d.h)) / 60000) : null;
    return `${d.libres}/${d.connus} libre${d.libres > 1 ? 's' : ''}` + (age != null && isFinite(age) && age >= 0 ? (age < 60 ? ` (il y a ${age} min)` : ` (il y a ${Math.round(age / 60)} h)`) : '');
  }

  global.LWB.bornes = { charger, pret, couloir, dans, compatible, puissanceUtile, majDispos, dispoDe, horsService, texteDispo, dispoAge: () => dispoTs };
})(window);
