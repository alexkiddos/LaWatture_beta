/* ============================================================================
   energie.js — trace et modèle d'énergie (repris de Roadbook VE)
   - Trace : points [lat, lng, ele] + km cumulés + secondes cumulées. Les
     durées viennent des instructions GraphHopper (temps réparti à la distance
     dans chaque instruction), donc chaque tronçon a sa vitesse prévue.
   - Énergie d'un tronçon : conso(v) = conso90 × (0,55 + 0,45 × (v/90)²),
     + montée m·g·Δh / 0,9, − descente m·g·Δh × 0,6 (altitudes lissées ±150 m),
     le tout × facteur appris du véhicule.
   ========================================================================== */
(function (global) {
  'use strict';
  const V_REF = 90, AERO = 0.45, DRIVE_EFF = 0.9, REGEN_EFF = 0.6, ELE_SMOOTH_KM = 0.15;
  const VMIN = 15, VMAX = 140;

  function hav(a, b) {
    const R = 6371, toR = Math.PI / 180;
    const dLat = (b[0] - a[0]) * toR, dLon = (b[1] - a[1]) * toR;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  // path GraphHopper (points_encoded=false) -> trace
  function trace(path) {
    const pts = (path.points.coordinates || []).map((c) => [c[1], c[0], c.length > 2 ? c[2] : null]);
    const n = pts.length;
    const km = new Array(n).fill(0);
    for (let i = 1; i < n; i++) km[i] = km[i - 1] + hav(pts[i - 1], pts[i]);
    // Secondes cumulées : temps de chaque instruction réparti à la distance sur son intervalle
    const sec = new Array(n).fill(null);
    sec[0] = 0;
    (path.instructions || []).forEach((ins) => {
      const [a, b] = ins.interval || [0, 0];
      if (b <= a) return;
      const t0 = sec[a] != null ? sec[a] : 0, span = km[b] - km[a], dt = (ins.time || 0) / 1000;
      for (let i = a + 1; i <= b; i++) sec[i] = t0 + (span > 0 ? dt * (km[i] - km[a]) / span : dt);
    });
    for (let i = 1; i < n; i++) if (sec[i] == null) sec[i] = sec[i - 1];
    return { pts, km, sec, totalKm: km[n - 1] || 0, totalS: sec[n - 1] || path.time / 1000 };
  }

  function lisserAltitudes(t) {
    const n = t.pts.length;
    const valid = t.pts.filter((p) => Number.isFinite(p[2])).length;
    if (n < 2 || valid < n * 0.9) return null;
    let last = null;
    const raw = t.pts.map((p) => { if (Number.isFinite(p[2])) last = p[2]; return last; });
    const first = raw.find((v) => v !== null);
    for (let i = 0; i < n && raw[i] === null; i++) raw[i] = first;
    const pre = [0];
    for (let i = 0; i < n; i++) pre.push(pre[i] + raw[i]);
    const out = new Array(n);
    let lo = 0, hi = 0;
    for (let i = 0; i < n; i++) {
      while (t.km[lo] < t.km[i] - ELE_SMOOTH_KM) lo++;
      while (hi + 1 < n && t.km[hi + 1] <= t.km[i] + ELE_SMOOTH_KM) hi++;
      out[i] = (pre[hi + 1] - pre[lo]) / (hi - lo + 1);
    }
    return out;
  }

  const consoA = (veh, kmh) => {
    const r = Math.max(VMIN, Math.min(VMAX, kmh || V_REF)) / V_REF;
    return veh.conso90 * (1 - AERO + AERO * r * r);
  };

  // Énergie cumulée (kWh) au point i, facteur appris compris
  function energie(t, veh) {
    const n = t.pts.length, cum = new Array(n).fill(0);
    if (!veh || n < 2) return { cum, totalKwh: 0, montee: 0, descente: 0 };
    const ele = lisserAltitudes(t);
    const g = veh.masseKg * 9.81 / 3.6e6;
    let montee = 0, descente = 0;
    for (let i = 1; i < n; i++) {
      const dkm = t.km[i] - t.km[i - 1], ds = t.sec[i] - t.sec[i - 1];
      const v = ds > 0 ? dkm / (ds / 3600) : V_REF;
      let e = dkm * consoA(veh, v) / 100;
      if (ele) {
        const dh = ele[i] - ele[i - 1];
        if (dh > 0) { e += g * dh / DRIVE_EFF; montee += dh; } else { e += g * dh * REGEN_EFF; descente -= dh; }
      }
      cum[i] = cum[i - 1] + e * (veh.facteur || 1);
    }
    return { cum, totalKwh: cum[n - 1], montee, descente, relief: !!ele };
  }

  // Estimation simple du besoin de recharge (le vrai plan, borne par borne, viendra en phase 3)
  function besoinRecharge(totalKwh, veh, socDepart, reserve = 10, cible = 80) {
    const dispo = Math.max(0, (socDepart - reserve) / 100 * veh.battKwh);
    const socArrivee = socDepart - totalKwh / veh.battKwh * 100;
    if (totalKwh <= dispo) return { socArrivee, arrets: 0, minutes: 0 };
    const manque = totalKwh - dispo;
    const parArret = Math.max(1, (cible - reserve) / 100 * veh.battKwh);
    const arrets = Math.ceil(manque / parArret);
    // Puissance moyenne réaliste entre 10 et 80 % : ~70 % de la puissance max, plafonnée par les bornes courantes
    const pMoy = Math.min(veh.dcMaxKw, 150) * 0.7;
    const minutes = Math.round(manque / pMoy * 60 + arrets * 4);
    return { socArrivee, arrets, minutes };
  }

  // Interpolation d'un tableau cumulé (énergie, secondes) au km donné
  function aKm(t, arr, km) {
    const K = t.km, n = K.length;
    if (km <= 0) return arr[0];
    if (km >= K[n - 1]) return arr[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (K[m] <= km) lo = m; else hi = m; }
    const span = K[hi] - K[lo];
    return arr[lo] + (arr[hi] - arr[lo]) * (span > 0 ? (km - K[lo]) / span : 0);
  }

  global.LWB.energie = { trace, energie, besoinRecharge, hav, consoA, aKm };
})(window);
