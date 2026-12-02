/* ============================================================================
   trace.js — lecture d'un itinéraire GraphHopper : distances et temps cumulés,
   découpage en tronçons (entre étapes), parties payantes / gratuites, coût des
   péages par tronçon, horaires de passage avec les durées d'arrêt.
   ========================================================================== */
(function (global) {
  'use strict';
  const { hav } = global.LW2;
  const R = () => global.LW2.routage;
  const payant = (v) => v != null && (v === true || ['all', 'yes', 'true'].includes(String(v).toLowerCase()));
  const valAt = (arr, i) => { const e = (arr || []).find(([s, f]) => i >= s && i < f); return e ? e[2] : null; };

  // Indices des points de l'itinéraire les plus proches de chaque étape, dans l'ordre
  function indicesEtapes(ll, points, instructions) {
    const n = ll.length;
    if (!points || points.length < 2) return [0, n - 1];
    const via = (instructions || []).filter((x) => x.sign === 5).map((x) => x.interval[0]);
    if (via.length === points.length - 2) return [0, ...via, n - 1];
    const out = [0];
    let from = 0;
    for (let k = 1; k < points.length - 1; k++) {
      const p = [points[k].lat, points[k].lng];
      let best = from, bd = Infinity;
      for (let i = from; i < n; i++) { const d = hav(ll[i], p); if (d < bd) { bd = d; best = i; } }
      out.push(best); from = best;
    }
    out.push(n - 1);
    return out;
  }

  function analyser(path, points) {
    const ll = (path.points.coordinates || []).map(([lon, lat]) => [lat, lon]);
    const n = ll.length;
    const cumKm = new Float64Array(n), cumSec = new Float64Array(n);
    for (let i = 1; i < n; i++) cumKm[i] = cumKm[i - 1] + hav(ll[i - 1], ll[i]);
    // Temps : chaque consigne répartit son temps sur ses points, au prorata de la distance
    const step = new Float64Array(n);
    (path.instructions || []).forEach((ins) => {
      const [a, b] = ins.interval || [0, 0];
      const d = cumKm[b] - cumKm[a];
      for (let i = a + 1; i <= b; i++) step[i] = d > 0 ? (ins.time / 1000) * (cumKm[i] - cumKm[i - 1]) / d : 0;
    });
    for (let i = 1; i < n; i++) cumSec[i] = cumSec[i - 1] + step[i];
    if (!(path.instructions || []).length && n > 1) for (let i = 1; i < n; i++) cumSec[i] = cumKm[i] / 80 * 3600;

    const det = path.details || {}, tolls = det.toll || [], refs = det.street_ref || [];
    const etapes = indicesEtapes(ll, points, path.instructions);
    const cuts = new Set(etapes);
    tolls.forEach(([s, e]) => { cuts.add(s); cuts.add(e); });
    refs.forEach(([s, e]) => { cuts.add(s); cuts.add(e); });
    const b = [...cuts].filter((x) => x >= 0 && x < n).sort((x, y) => x - y);

    const legs = etapes.slice(0, -1).map((s, k) => ({ k, s, e: etapes[k + 1], km: cumKm[etapes[k + 1]] - cumKm[s], sec: cumSec[etapes[k + 1]] - cumSec[s], cout: 0, runs: [] }));
    const legOf = (i) => { for (let k = legs.length - 1; k >= 0; k--) if (i >= legs[k].s) return legs[k]; return legs[0]; };
    let lastRef = null, inconnu = false;
    for (let j = 0; j < b.length - 1; j++) {
      const s = b[j], e = b[j + 1];
      if (e <= s) continue;
      const leg = legOf(s), pay = payant(valAt(tolls, s)), ref = valAt(refs, s) || '';
      const km = cumKm[e] - cumKm[s], sec = cumSec[e] - cumSec[s];
      let cout = 0;
      if (pay) {
        const t = R().tarif(ref);
        if (!t) inconnu = true;
        else if (t.forfait) { if (ref !== lastRef) cout = t.coutTotal; }
        else cout = km * t.coutKm;
        lastRef = ref;
      } else lastRef = null;
      const last = leg.runs[leg.runs.length - 1];
      if (last && last.payant === pay && last.e === s) {
        last.e = e; last.km += km; last.sec += sec; last.cout += cout; if (ref) last.refs.add(ref);
      } else leg.runs.push({ payant: pay, s, e, km, sec, cout, refs: new Set(ref ? [ref] : []) });
      leg.cout += cout;
    }
    // Petits tronçons (< 300 m) fusionnés avec leur voisin, pour une lecture claire
    legs.forEach((leg) => {
      const out = [];
      leg.runs.forEach((r) => {
        const prev = out[out.length - 1];
        if (prev && (r.km < 0.3 || prev.payant === r.payant)) { prev.e = r.e; prev.km += r.km; prev.sec += r.sec; prev.cout += r.cout; r.refs.forEach((x) => prev.refs.add(x)); }
        else out.push(r);
      });
      leg.runs = out;
    });
    const runs = legs.flatMap((l) => l.runs);
    const peage = legs.reduce((a, l) => a + l.cout, 0);
    const kmPayant = runs.filter((r) => r.payant).reduce((a, r) => a + r.km, 0);
    return { ll, cumKm, cumSec, etapes, legs, runs, peage, kmPayant, km: cumKm[n - 1] || path.distance / 1000, sec: cumSec[n - 1] || path.time / 1000, inconnu };
  }

  // Horaires : arrivée et départ à chaque point (les étapes ajoutent leur durée d'arrêt)
  function horaires(a, points, depart) {
    let extra = 0;
    const res = a.etapes.map((idx, k) => {
      const arr = depart + (a.cumSec[idx] + extra) * 1000;
      const p = points[k] || {};
      const stop = (k > 0 && k < a.etapes.length - 1 && p.kind === 'stop') ? (p.arret || 0) * 60 : 0;
      extra += stop;
      return { arr, dep: arr + stop * 1000, stop };
    });
    return { pts: res, arrivee: res[res.length - 1].arr, total: a.sec + extra, arrets: extra };
  }

  // Indice du point de la trace à un kilomètre donné
  function indiceKm(a, km) { let lo = 0, hi = a.cumKm.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (a.cumKm[m] < km) lo = m + 1; else hi = m; } return lo; }

  // Point de la trace le plus proche d'un clic ; renvoie l'indice
  function plusProche(a, lat, lng) {
    let best = 0, bd = Infinity;
    for (let i = 0; i < a.ll.length; i++) { const d = hav(a.ll[i], [lat, lng]); if (d < bd) { bd = d; best = i; } }
    return { i: best, d: bd };
  }

  global.LW2.trace = { analyser, horaires, indiceKm, plusProche };
})(window);
