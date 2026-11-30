/* ============================================================================
   plan.js — plan de recharge selon le véhicule
   Programmation dynamique sur les stations compatibles du couloir :
   état = (station, SoC de départ par pas de 5 %), coût = temps total
   (route + détour + temps fixe d'arrêt + charge + pénalité petits sites).
   - Charge : puissance utile = min(borne, voiture) ; courbe DC pleine jusqu'à
     50 %, ½ à 80 %, ~15 % à 100 % ; en AC, puissance constante.
   - Arrivée minimale aux arrêts et à destination réglables.
   - Bornes imposées (l'itinéraire doit s'y arrêter) et bornes évitées.
   ========================================================================== */
(function (global) {
  'use strict';
  const E = global.LWB.energie;
  const LEVELS = []; for (let s = 10; s <= 100; s += 5) LEVELS.push(s);
  const RENDEMENT_CHARGE = 0.92;

  function courbe(soc, dc) {
    if (!dc) return soc < 95 ? 1 : 0.6;
    if (soc < 50) return 1;
    if (soc < 80) return 1 - 0.5 * (soc - 50) / 30;
    return Math.max(0.12, 0.5 - 0.38 * (soc - 80) / 20);
  }
  // Minutes pour passer de a à b % à la puissance utile pEff (kW)
  function minutesCharge(a, b, pEff, veh, dc = pEff >= 40) {
    if (b <= a || pEff <= 0) return 0;
    const kwhPct = veh.battKwh / 100;
    let h = 0;
    for (let s = Math.floor(a); s < Math.ceil(b); s++) {
      const part = Math.min(s + 1, b) - Math.max(s, a);
      if (part > 0) h += part * kwhPct / (pEff * courbe(s, dc) * RENDEMENT_CHARGE);
    }
    return h * 60;
  }

  // Garde au plus 2 stations par tranche de 8 km (les plus puissantes, puis les plus grandes), + les imposées
  function reduire(cands, forces) {
    const tranches = new Map();
    cands.forEach((c) => {
      const k = Math.floor(c.km / 8);
      if (!tranches.has(k)) tranches.set(k, []);
      tranches.get(k).push(c);
    });
    const out = [];
    tranches.forEach((l) => {
      l.sort((x, y) => (y.pEff - x.pEff) || (y.st.n - x.st.n) || (x.dKm - y.dKm));
      l.forEach((c, i) => { if (i < 2 || forces.has(c.st.id)) out.push(c); });
    });
    return out.sort((x, y) => x.km - y.km);
  }

  /* o : { socDepart, reserveArret, reserveDest, arretMin, detourKmh, petitSite, forces:Set, bannis:Set } */
  function planifier(t, en, veh, candsBruts, o = {}) {
    const socDep = o.socDepart != null ? o.socDepart : 80;
    const resA = o.reserveArret != null ? o.reserveArret : 10, resD = o.reserveDest != null ? o.reserveDest : 10;
    const arretMin = o.arretMin != null ? o.arretMin : 4, vDet = o.detourKmh || 50, petit = o.petitSite != null ? o.petitSite : 5;
    const forces = new Set(o.forces || []), bannis = o.bannis || new Set();
    const depForce = o.depForce || {};                 // id station -> SoC de fin de charge imposé
    Object.keys(depForce).forEach((id) => forces.add(id));
    const batt = veh.battKwh, fact = veh.facteur || 1;
    const flat = (d) => d * E.consoA(veh, vDet) / 100 * fact;
    const eAt = (km) => E.aKm(t, en.cum, km), sAt = (km) => E.aKm(t, t.sec, km);

    const cands = reduire(candsBruts.filter((c) => !bannis.has(c.st.id)), forces);
    const nodes = [{ km: 0, dKm: 0, start: true }, ...cands, { km: t.totalKm, dKm: 0, end: true }];
    const N = nodes.length, END = N - 1;
    const estForce = nodes.map((n) => !!(n.st && forces.has(n.st.id)));
    const forcesAbsentes = [...forces].filter((id) => !nodes.some((n) => n.st && n.st.id === id));
    // Plus proche station imposée après chaque nœud (on ne peut pas la sauter)
    const prochaineForcee = new Array(N).fill(END);
    for (let i = N - 2; i >= 0; i--) prochaineForcee[i] = estForce[i + 1] ? i + 1 : prochaineForcee[i + 1];

    // best[i] : Map niveau -> { cost, prev: [i, niveau], arr }
    const best = nodes.map(() => new Map());
    best[0].set(socDep, { cost: 0, prev: null, arr: socDep });
    let final = null;

    for (let i = 0; i < END; i++) {
      if (!best[i].size) continue;
      const ni = nodes[i], limite = prochaineForcee[i];
      for (const [s, st] of best[i]) {
        for (let j = i + 1; j <= limite; j++) {
          const nj = nodes[j];
          const e = eAt(nj.km) - eAt(ni.km) + flat(ni.dKm) + flat(nj.dKm);
          const a = s - e / batt * 100;
          if (a < -30) break;                                  // bien trop loin : les suivantes aussi
          const dt = (sAt(nj.km) - sAt(ni.km) + (ni.dKm + nj.dKm) / vDet * 3600) / 60;   // minutes
          if (j === END) {
            if (a >= resD && (!final || st.cost + dt < final.cost)) final = { cost: st.cost + dt, prev: [i, s], arr: a };
            continue;
          }
          if (a < resA) continue;
          const fixe = arretMin + (nj.st.n <= 2 ? petit : 0);
          const dF = depForce[nj.st.id];
          for (const L of (dF != null ? [Math.max(dF, Math.ceil(a))] : LEVELS)) {
            if (dF == null && L <= a + 2) continue;
            const c = st.cost + dt + fixe + minutesCharge(a, L, nj.pEff, veh, nj.dc);
            const cur = best[j].get(L);
            if (!cur || c < cur.cost) best[j].set(L, { cost: c, prev: [i, s], arr: a });
          }
        }
      }
    }
    if (!final) {
      return { ok: false, candidats: cands.length,
        raison: cands.length ? "Aucun enchaînement de bornes compatibles ne permet d'arriver avec la réserve demandée." : 'Aucune borne compatible le long du trajet.' };
    }

    // Reconstitution
    const arrets = [];
    let p = final.prev;
    while (p && p[0] !== 0) {
      const [i, L] = p, rec = best[i].get(L), n = nodes[i];
      arrets.unshift({ st: n.st, km: n.km, dKm: n.dKm, pEff: n.pEff, arr: rec.arr, dep: L, min: minutesCharge(rec.arr, L, n.pEff, veh, n.dc), force: estForce[i], depImpose: depForce[n.st.id] != null });
      p = rec.prev;
    }
    const chargeMin = arrets.reduce((x, a) => x + a.min, 0);
    const totalMin = final.cost;

    // Profil de batterie (km, %) pour le graphique
    const profil = [];
    let km0 = 0, soc0 = socDep;
    const pas = Math.max(1, t.totalKm / 120);
    const segment = (kmFin, extraFin) => {
      for (let k = km0; k < kmFin; k += pas) profil.push([k, soc0 - (eAt(k) - eAt(km0)) / batt * 100]);
      return soc0 - (eAt(kmFin) - eAt(km0) + extraFin) / batt * 100;
    };
    arrets.forEach((a) => {
      segment(a.km, flat(a.dKm));
      profil.push([a.km, a.arr], [a.km, a.dep]);
      km0 = a.km; soc0 = a.dep - flat(a.dKm) / batt * 100;
    });
    const arrivee = segment(t.totalKm, 0);
    profil.push([t.totalKm, arrivee]);

    return { ok: true, arrets, chargeMin, totalMin, arrivee, profil, candidats: cands, socDepart: socDep, reserveArret: resA, reserveDest: resD };
  }

  global.LWB.plan = { planifier, minutesCharge };
})(window);
