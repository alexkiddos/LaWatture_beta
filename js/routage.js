/* ============================================================================
   routage.js — recherche d'adresses (Photon, BAN en repli) et calcul
   d'itinéraires GraphHopper (api.lawatture.fr), avec trois variantes :
   « rapide » (par défaut), « eco » (évite les péages) et « court » (distance).
   ========================================================================== */
(function (global) {
  'use strict';
  const GH = 'https://api.lawatture.fr';

  async function chercher(q, centre) {
    const c = centre || { lat: 46.6, lng: 2.4 };
    try {
      const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&bbox=-5.2,41.3,9.6,51.1&lat=${c.lat}&lon=${c.lng}&lang=fr&limit=7`);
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
      const r = await fetch(`https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(q)}&lat=${c.lat}&lon=${c.lng}&limit=7`);
      const d = await r.json();
      return (d.features || []).map((f) => ({ nom: f.properties.name || f.properties.label, detail: [f.properties.postcode, f.properties.city].filter(Boolean).join(' '),
        lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] }));
    }
  }

  // points : [{lat, lng, kind}] ; options : { eviterPeages, eviterAutoroutes, eviterFerries, limite (km/h, 0 = aucune) }
  function charge(points, o, variante) {
    const priority = [], speed = [];
    if (o.eviterPeages || variante === 'eco') priority.push({ if: 'toll == ALL', multiply_by: variante === 'eco' ? '0.02' : '0.1' });
    if (o.eviterAutoroutes) priority.push({ if: 'road_class == MOTORWAY', multiply_by: '0.1' });
    if (o.eviterFerries) priority.push({ if: 'road_environment == FERRY', multiply_by: '0' });
    if (o.limite > 0) speed.push({ if: 'true', limit_to: String(o.limite) });   // plafond de vitesse sur toutes les routes
    const p = {
      points: points.map((x) => [x.lng, x.lat]), profile: 'car', points_encoded: false,
      details: ['street_ref', 'toll', 'road_class'], instructions: true, locale: 'fr', elevation: false,
    };
    const cm = {};
    if (priority.length) cm.priority = priority;
    if (speed.length) cm.speed = speed;
    if (variante === 'court') cm.distance_influence = 200;
    if (Object.keys(cm).length) { p.custom_model = cm; p['ch.disable'] = true; }
    if (points.slice(1, -1).some((x) => x.kind === 'pass')) { p.pass_through = true; p['ch.disable'] = true; }
    return p;
  }
  async function post(payload) {
    const r = await fetch(GH + '/route', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    let data = {};
    try { data = await r.json(); } catch (e) {}
    return { ok: r.ok, data };
  }
  async function calculer(points, o = {}, variante = 'rapide') {
    const p = charge(points, o, variante);
    let { ok, data } = await post(p);
    if (!ok && /detail/i.test((data && data.message) || '')) { p.details = ['street_ref', 'toll']; ({ ok, data } = await post(p)); }
    if (!ok || !data.paths || !data.paths.length) throw new Error((data && data.message) || "Impossible de calculer l'itinéraire.");
    return data.paths[0];
  }
  // Les trois variantes en parallèle ; celles qui échouent sont ignorées (au moins une doit réussir)
  async function variantes(points, o = {}) {
    const ids = o.eviterPeages ? ['rapide', 'court'] : ['rapide', 'eco', 'court'];
    const res = await Promise.allSettled(ids.map((v) => calculer(points, o, v)));
    const ok = res.map((r, i) => (r.status === 'fulfilled' ? { id: ids[i], path: r.value } : null)).filter(Boolean);
    if (!ok.length) throw res[0].reason || new Error("Impossible de calculer l'itinéraire.");
    return ok;
  }

  /* ----------------------- Tarifs des péages (CSV) ----------------------- */
  const norm = (s) => (s || '').toUpperCase().replace(/\s+/g, '');
  let tarifs = null;
  async function chargerTarifs() {
    if (tarifs) return tarifs;
    tarifs = new Map();
    try {
      const txt = await (await fetch('./synthese_par_route.csv')).text();
      const L = txt.trim().split('\n'), h = L[0].split(';').map((x) => x.trim());
      const iN = h.indexOf('numero_route'), iK = h.indexOf('cout_km'), iT = h.indexOf('cout_total'), iY = h.indexOf('type_tarif'), iO = h.indexOf('ouvrage_identifie');
      for (let i = 1; i < L.length; i++) {
        const c = L[i].split(';'), num = (c[iN] || '').trim();
        if (!num || num.includes('/')) continue;
        const coutKm = parseFloat(c[iK]), coutTotal = parseFloat(c[iT]);
        if (isNaN(coutKm)) continue;
        tarifs.set(norm(num), { coutKm, coutTotal: isNaN(coutTotal) ? 0 : coutTotal,
          forfait: (c[iY] || '').trim().toLowerCase() === 'forfait' && !isNaN(coutTotal), ouvrage: (c[iO] || '').trim() });
      }
    } catch (e) { /* sans tarifs : péages à 0 € */ }
    return tarifs;
  }
  const tarif = (ref) => (tarifs && tarifs.get(norm(ref))) || null;

  global.LW2.routage = { chercher, calculer, variantes, chargerTarifs, tarif, norm };
})(window);
