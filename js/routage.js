/* ============================================================================
   routage.js — recherche d'adresses, calcul d'itinéraire, coût des péages
   (logique reprise de GeoRouter, sans changement de principe)
   ========================================================================== */
(function (global) {
  'use strict';
  const GRAPHHOPPER = 'https://api.lawatture.fr';

  /* ------------------------------ Recherche ------------------------------ */
  // Photon par défaut (lieux, commerces), Base Adresse Nationale en repli
  async function chercher(q, centre) {
    const c = centre || { lat: 46.6, lng: 2.4 };
    try {
      const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&bbox=-5.2,41.3,9.6,51.1&lat=${c.lat}&lon=${c.lng}&lang=fr&limit=6`;
      const r = await fetch(url);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      return (d.features || []).map((f) => {
        const p = f.properties || {};
        let nom = p.name || p.street || '';
        if (p.housenumber && p.street && !p.name) nom = `${p.housenumber} ${p.street}`;
        const ville = p.city || p.town || p.village || '';
        return { nom: nom || ville, detail: [ville !== nom ? ville : '', p.postcode].filter(Boolean).join(' '),
          lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] };
      });
    } catch (e) {
      const r = await fetch(`https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(q)}&lat=${c.lat}&lon=${c.lng}&limit=6`);
      const d = await r.json();
      return (d.features || []).map((f) => ({ nom: f.properties.name || f.properties.label, detail: [f.properties.postcode, f.properties.city].filter(Boolean).join(' '),
        lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] }));
    }
  }

  /* ------------------------------ Itinéraire ----------------------------- */
  // options : { eviterPeages, eviterAutoroutes, vitesseMax ('none' | '110'…) }
  // alternatives : demander jusqu'à 3 itinéraires (seulement sans étape intermédiaire)
  async function calculer(points, options = {}, alternatives = false, passThrough = false) {
    const priority = [], speed = [];
    if (options.vitesseMax && options.vitesseMax !== 'none') speed.push({ if: 'true', limit_to: String(options.vitesseMax) });
    if (options.eviterPeages) priority.push({ if: 'toll == ALL', multiply_by: '0.1' });
    if (options.eviterAutoroutes) priority.push({ if: 'road_class == MOTORWAY', multiply_by: '0.1' });
    const payload = {
      points: points.map((p) => [p.lng, p.lat]),
      profile: 'car', points_encoded: false, details: ['street_ref', 'toll'],
      instructions: true, locale: 'fr', elevation: true,
    };
    if (priority.length || speed.length) {
      payload.custom_model = { priority: priority.length ? priority : undefined, speed: speed.length ? speed : undefined };
      payload['ch.disable'] = true;
    }
    // Points de passage : GraphHopper applique pass_through à TOUS les points intermédiaires (mode flexible)
    if (passThrough && points.length > 2) { payload.pass_through = true; payload['ch.disable'] = true; }
    if (alternatives && points.length === 2) { payload.algorithm = 'alternative_route'; payload['alternative_route.max_paths'] = 3; }
    let { ok, data } = await post(payload);
    if (!ok && payload.algorithm) { delete payload.algorithm; delete payload['alternative_route.max_paths']; ({ ok, data } = await post(payload)); }
    if (!ok && /elevation/i.test((data && data.message) || '')) { payload.elevation = false; ({ ok, data } = await post(payload)); }
    if (!ok || !data.paths || !data.paths.length) throw new Error((data && data.message) || "Impossible de calculer l'itinéraire.");
    return data;
  }
  async function post(payload) {
    const r = await fetch(GRAPHHOPPER + '/route', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    let data = {};
    try { data = await r.json(); } catch (e) {}
    return { ok: r.ok, data };
  }

  /* -------------------------------- Péages ------------------------------- */
  const norm = (s) => (s || '').toUpperCase().replace(/\s+/g, '');
  let tarifs = null;
  async function chargerTarifs() {
    if (tarifs) return tarifs;
    tarifs = new Map();
    try {
      const txt = await (await fetch('./synthese_par_route.csv')).text();
      const lignes = txt.trim().split('\n');
      const h = lignes[0].split(';').map((x) => x.trim());
      const iN = h.indexOf('numero_route'), iK = h.indexOf('cout_km'), iT = h.indexOf('cout_total'), iY = h.indexOf('type_tarif'), iO = h.indexOf('ouvrage_identifie');
      for (let i = 1; i < lignes.length; i++) {
        const c = lignes[i].split(';');
        const num = (c[iN] || '').trim();
        if (!num || num.includes('/')) continue;
        const coutKm = parseFloat(c[iK]), coutTotal = parseFloat(c[iT]);
        if (isNaN(coutKm)) continue;
        tarifs.set(norm(num), { coutKm, coutTotal: isNaN(coutTotal) ? 0 : coutTotal,
          forfait: (c[iY] || '').trim().toLowerCase() === 'forfait' && !isNaN(coutTotal), ouvrage: (c[iO] || '').trim() });
      }
    } catch (e) { /* sans tarifs : péages à 0 € */ }
    return tarifs;
  }
  const payant = (v) => v != null && (v === true || ['all', 'yes', 'true'].includes(String(v).toLowerCase()));

  // Coût depuis path.details.toll + street_ref ; renvoie aussi les segments payants (à surligner)
  function peages(path, t) {
    const d = path.details || {}, tollArr = d.toll || [], refArr = d.street_ref || [];
    const coords = (path.points.coordinates || []).map(([lon, lat]) => [lat, lon]);
    if (!tollArr.length || coords.length < 2) return { total: 0, segments: [], routes: [] };
    const fr = new Set([0, coords.length - 1]);
    tollArr.forEach(([s, e]) => { fr.add(s); fr.add(e); });
    refArr.forEach(([s, e]) => { fr.add(s); fr.add(e); });
    const b = [...fr].sort((x, y) => x - y);
    const at = (arr, i) => { const e = arr.find(([s, f]) => i >= s && i < f); return e ? e[2] : null; };
    let total = 0, cur = [], last;
    const segments = [], routes = new Map();
    for (let k = 0; k < b.length - 1; k++) {
      const s = b[k], e = b[k + 1];
      if (e <= s) continue;
      if (payant(at(tollArr, s))) {
        const num = at(refArr, s) || '?', info = t.get(norm(num));
        let km = 0;
        for (let i = s; i < e; i++) km += global.LWB.energie.hav(coords[i], coords[i + 1]);
        let cout = 0;
        if (info && info.forfait) { if (num !== last) cout = info.coutTotal; }
        else if (info) cout = km * info.coutKm;
        total += cout;
        const r = routes.get(num) || { route: num, km: 0, cout: 0, ouvrage: info ? info.ouvrage : '', connu: !!info };
        r.km += km; r.cout += cout; routes.set(num, r);
        const sub = coords.slice(s, e + 1);
        if (num === last && cur.length) cur.push(...sub.slice(1)); else { if (cur.length > 1) segments.push(cur); cur = sub; }
        last = num;
      } else { if (cur.length > 1) segments.push(cur); cur = []; last = undefined; }
    }
    if (cur.length > 1) segments.push(cur);
    return { total, segments, routes: [...routes.values()] };
  }

  global.LWB.routage = { chercher, calculer, chargerTarifs, peages };
})(window);
