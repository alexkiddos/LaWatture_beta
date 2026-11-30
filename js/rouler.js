/* ============================================================================
   rouler.js — guidage (version socle)
   - Suivi GPS recollé sur la trace (projection sur le segment le plus proche)
   - Prochaine manœuvre + distance, heure d'arrivée, km restants
   - Pastille SoC : SoC estimé maintenant → à l'arrivée ; un appui corrige
   - Annonces vocales (lointaine + proche), écran maintenu allumé
   - Hors trace > 25 s : nouveau calcul vers la destination
   - Simulation (?debug=1) pour tester sans rouler
   La reprise complète de Roadbook (boussole 3D, détours avec retour à la trace,
   bornes en direct…) arrive en phase 4.
   ========================================================================== */
(function (global) {
  'use strict';
  const { energie: E, ls } = global.LWB;
  const $ = (id) => document.getElementById(id);

  const ICONES = { '-98': 'uturn', '-8': 'uturn', '8': 'uturn', '-3': 'turn_sharp_left', '-2': 'turn_left', '-1': 'turn_slight_left',
    '0': 'continue_straight', '1': 'turn_slight_right', '2': 'turn_right', '3': 'turn_sharp_right', '4': 'arrive', '5': 'arrive',
    '6': 'roundabout', '-6': 'roundabout', '-7': 'fork_left', '7': 'fork_right' };
  const nomIcone = (sign, first) => first ? 'depart' : (ICONES[String(sign)] || 'continue_straight');
  const imgIcone = (sign, first) => {
    const n = nomIcone(sign, first);
    return `<img class="ico-light-theme" src="icons/dark/direction_${n}.png" alt=""><img class="ico-dark-theme" src="icons/light/direction_${n}.png" alt="">`;
  };
  const fmtDist = (km) => km >= 10 ? `${Math.round(km)} km` : km >= 1 ? `${km.toFixed(1).replace('.', ',')} km` : `${Math.max(10, Math.round(km * 1000 / 10) * 10)} m`;
  const fmtHeure = (d) => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

  let S = null;   // état du guidage en cours

  function demarrer(ctx) {
    arreter(true);
    const path = ctx.trajet.gh.paths[0];
    const t = E.trace(path);
    const en = ctx.veh ? E.energie(t, ctx.veh) : null;
    S = { ctx, path, t, en, idx: 0, along: 0, socBase: ctx.trajet.socDepart, socOffsetKm: 0, watch: null, follow: true,
      me: null, lastFix: 0, offSince: 0, recalcul: false, annonces: new Set(), sim: null, wake: null, etapes: [] };
    // Étapes (vias + arrêts recharge) situées le long de la trace : km du point le plus proche
    S.etapes = (ctx.etapes || []).map((e) => {
      let best = 0, d = Infinity;
      for (let i = 0; i < t.pts.length; i++) { const x = E.hav([e.lat, e.lng], t.pts[i]); if (x < d) { d = x; best = t.km[i]; } }
      return Object.assign({}, e, { km: best });
    }).sort((a, b) => a.km - b.km);
    // Dernier relevé de SoC sauvegardé (reprise après fermeture)
    if (ctx.trajet.socRelevé) { S.socBase = ctx.trajet.socRelevé.soc; S.socOffsetKm = ctx.trajet.socRelevé.km; S.socRel = true; }
    S.me = global.LW.marker(t.pts[0], { html: '<div class="me-marker"></div>', zIndex: 5, interactive: false }).addTo(ctx.map);
    ctx.map.gl.on('dragstart', onDrag);
    remplirTimeline();
    maj(t.pts[0], 0, true);
    if ('geolocation' in navigator && !ctx.simulation) {
      S.watch = navigator.geolocation.watchPosition((p) => surFix([p.coords.latitude, p.coords.longitude], p.coords.speed),
        (err) => { $('manText').textContent = 'Position GPS indisponible : ' + err.message; },
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
    }
    garderEcran();
    majVoix();
  }

  function arreter(silencieux) {
    if (!S) return;
    if (S.watch != null) navigator.geolocation.clearWatch(S.watch);
    if (S.sim) clearInterval(S.sim);
    if (S.me) S.me.remove();
    if (S.wake) S.wake.release().catch(() => {});
    S.ctx.map.gl.off('dragstart', onDrag);
    if ('speechSynthesis' in global && !silencieux) speechSynthesis.cancel();
    S = null;
  }

  function onDrag() { if (S) S.follow = false; }
  function recentrer() { if (!S) return; S.follow = true; S.ctx.map.setView(S.me.getLatLng(), 16); }

  async function garderEcran() {
    try { if ('wakeLock' in navigator) S.wake = await navigator.wakeLock.request('screen'); } catch (e) {}
  }

  /* ------------------------- Recollage sur la trace ------------------------ */
  function projeter(p) {
    const pts = S.t.pts, n = pts.length;
    const cos = Math.cos(p[0] * Math.PI / 180);
    const X = (q) => [(q[1] - p[1]) * cos * 111.32, (q[0] - p[0]) * 110.57];   // km, repère local centré sur p
    let best = { d: Infinity, i: 0, f: 0 };
    const scan = (a, b) => {
      for (let i = Math.max(0, a); i < Math.min(n - 1, b); i++) {
        const A = X(pts[i]), B = X(pts[i + 1]), dx = B[0] - A[0], dy = B[1] - A[1], L = dx * dx + dy * dy;
        let f = L > 0 ? -(A[0] * dx + A[1] * dy) / L : 0;
        f = Math.max(0, Math.min(1, f));
        const cx = A[0] + f * dx, cy = A[1] + f * dy, d = Math.hypot(cx, cy);
        if (d < best.d) best = { d, i, f };
      }
    };
    scan(S.idx - 30, S.idx + 600);           // fenêtre autour de la position précédente
    if (best.d > 0.3) scan(0, n - 1);        // perdu : toute la trace
    const km = S.t.km[best.i] + best.f * (S.t.km[best.i + 1] - S.t.km[best.i]);
    return { i: best.i, f: best.f, km, distKm: best.d };
  }
  const interp = (arr, i, f) => arr[i] + f * ((arr[i + 1] != null ? arr[i + 1] : arr[i]) - arr[i]);

  function surFix(p, vitesse) {
    if (!S) return;
    const pr = projeter(p);
    const sur = pr.distKm < 0.08;
    if (sur) { S.idx = pr.i; S.along = pr.km; S.offSince = 0; } else if (!S.offSince) S.offSince = Date.now();
    S.me.setLatLng(p);
    if (S.follow) S.ctx.map.setView(p, vitesse > 25 ? 15 : 16, { animate: true });
    maj(p, pr, false, vitesse);
    // Hors trace depuis plus de 25 s : on recalcule depuis la position
    if (!sur && S.offSince && Date.now() - S.offSince > 25000 && !S.recalcul && S.ctx.onHorsTrace) {
      S.recalcul = true;
      S.ctx.onHorsTrace(p).finally(() => { if (S) { S.recalcul = false; S.offSince = 0; } });
    }
  }

  /* ------------------------------ Affichage ------------------------------- */
  function maj(p, pr, initial, vitesse) {
    const { t, path } = S;
    const along = S.along;
    const i = initial ? 0 : S.idx, f = initial ? 0 : (pr && pr.distKm < 0.08 ? pr.f : 0);
    // Prochaine manœuvre : première instruction qui commence après la position
    const ins = (path.instructions || []);
    let k = ins.findIndex((x, j) => j > 0 && t.km[x.interval[0]] > along + 0.005);
    if (k < 0) k = ins.length - 1;
    const prochaine = ins[k];
    const dKm = Math.max(0, t.km[prochaine.interval[0]] - along);
    $('manIcon').outerHTML = `<span id="manIcon">${imgIcone(prochaine.sign, false)}</span>`;
    $('manDist').textContent = prochaine.sign === 4 && dKm < 0.03 ? 'Arrivée' : fmtDist(dKm);
    $('manText').textContent = prochaine.text || '';
    const hors = !initial && pr && pr.distKm >= 0.08;
    $('manText').classList.toggle('offroute', !!hors);
    if (hors) $('manText').textContent = 'Hors itinéraire — nouveau calcul dans un instant…';

    // Temps et distance restants
    const secNow = interp(t.sec, i, f);
    // + temps des recharges encore à faire (charge prévue + 4 min d'arrêt)
    const recharges = S.etapes.filter((e) => e.charge && e.km > along - 0.2).reduce((x, e) => x + (e.charge.min + 4) * 60, 0);
    const resteS = Math.max(0, t.totalS - secNow) + recharges;
    $('etaTime').textContent = fmtHeure(new Date(Date.now() + resteS * 1000));
    $('remKm').textContent = fmtDist(Math.max(0, t.totalKm - along));

    // Batterie : on repart du dernier événement connu (départ, recharge passée, ou relevé de l'utilisateur)
    const pill = $('socPill');
    if (S.en && S.ctx.veh) {
      const batt = S.ctx.veh.battKwh;
      const eAt = (km) => E.aKm(S.t, S.en.cum, km);
      const socDepuis = (base, km0, km) => base - (eAt(km) - eAt(km0)) / batt * 100;
      const refAvant = (km) => {
        let ref = { soc: S.ctx.trajet.socDepart, km: 0 };
        S.etapes.forEach((e) => { if (e.charge && e.km <= km + 0.05 && e.km >= ref.km) ref = { soc: e.charge.dep, km: e.km }; });
        if (S.socOffsetKm <= km + 0.05 && S.socOffsetKm >= ref.km && S.socRel) ref = { soc: S.socBase, km: S.socOffsetKm };
        return ref;
      };
      const passees = (e) => e.km < along - 0.2;
      const rNow = refAvant(along - 0.2);
      const socNow = socDepuis(rNow.soc, rNow.km, along);
      // Prochaine recharge : SoC prévu à l'arrivée depuis la valeur actuelle
      const prochaine = S.etapes.find((e) => e.charge && !passees(e));
      const rFin = refAvant(S.t.totalKm);
      const socArr = prochaine ? socDepuis(socNow, along, prochaine.km) : socDepuis(rFin.soc, rFin.km, S.t.totalKm);
      $('socNow').textContent = `${Math.round(socNow)} %`;
      $('socArr').textContent = prochaine ? `→ ${Math.round(socArr)} % à la borne` : `→ ${Math.round(socArr)} % à l'arrivée`;
      pill.classList.toggle('low', socArr < 8);
      pill.hidden = false;
      S.socNow = socNow;
      const ns = $('nextStop');
      if (prochaine) {
        ns.hidden = false;
        ns.textContent = `⚡ Recharge dans ${fmtDist(Math.max(0, prochaine.km - along))} : ${prochaine.nom} — charger jusqu'à ${Math.round(prochaine.charge.dep)} % (≈ ${Math.round(prochaine.charge.min)} min)`;
      } else ns.hidden = true;
    } else { pill.hidden = true; $('nextStop').hidden = true; }

    marquerTimeline(k);
    if (!initial) annoncer(prochaine, k, dKm, vitesse);
  }

  function remplirTimeline() {
    const ul = $('timeline'), t = S.t;
    ul.innerHTML = '';
    const items = (S.path.instructions || []).map((x, j) => ({ km: t.km[x.interval[0]], ins: x, j }));
    S.etapes.filter((e) => e.charge).forEach((e) => items.push({ km: e.km + 0.001, charge: e }));
    items.sort((a, b) => a.km - b.km);
    items.forEach((it) => {
      const li = document.createElement('li');
      li.dataset.km = it.km;
      if (it.charge) {
        li.className = 'charge';
        li.innerHTML = `<span class="bolt">⚡</span><span></span><span class="km">${fmtDist(it.km)}</span>`;
        li.children[1].textContent = `Recharge : ${it.charge.nom} — de ${Math.round(it.charge.charge.arr)} à ${Math.round(it.charge.charge.dep)} % (≈ ${Math.round(it.charge.charge.min)} min)`;
      } else {
        li.dataset.k = it.j;
        li.innerHTML = `${imgIcone(it.ins.sign, it.j === 0)}<span></span><span class="km">${fmtDist(it.km)}</span>`;
        li.children[li.children.length - 2].textContent = it.ins.text || '';
      }
      ul.appendChild(li);
    });
  }
  function marquerTimeline(k) {
    const kmMan = S.t.km[(S.path.instructions[k] || { interval: [0] }).interval[0]];
    document.querySelectorAll('#timeline li').forEach((li) => { li.hidden = li.dataset.k != null ? +li.dataset.k < k : +li.dataset.km < Math.min(kmMan, S.along) - 0.2; });
  }

  /* ------------------------------ Annonces -------------------------------- */
  const voixActive = () => ls.get('voix', true);
  function majVoix() { const b = $('voiceBtn'); if (b) b.textContent = voixActive() ? '🔊 Voix activée' : '🔇 Voix coupée'; }
  function basculerVoix() { ls.set('voix', !voixActive()); majVoix(); if (!voixActive() && 'speechSynthesis' in global) speechSynthesis.cancel(); }
  function dire(txt) {
    if (!voixActive() || !('speechSynthesis' in global)) return;
    const u = new SpeechSynthesisUtterance(txt); u.lang = 'fr-FR';
    speechSynthesis.speak(u);
  }
  function annoncer(ins, k, dKm, vitesse) {
    const v = vitesse && vitesse > 0 ? vitesse * 3.6 : 50;
    const loin = v > 80 ? 2 : v > 50 ? 1 : 0.4, proche = Math.max(0.06, v / 3.6 * 12 / 1000);
    const txt = ins.text || '';
    if (dKm <= proche && !S.annonces.has(k + 'p')) { S.annonces.add(k + 'p'); S.annonces.add(k + 'l'); dire(txt); }
    else if (dKm <= loin && dKm > proche * 2 && !S.annonces.has(k + 'l')) { S.annonces.add(k + 'l'); dire(`Dans ${fmtDist(dKm).replace(',', ' virgule ')}, ${txt}`); }
  }

  /* ------------------------------ Batterie --------------------------------- */
  function corrigerSoc(v) {
    if (!S) return;
    S.socBase = v; S.socOffsetKm = S.along; S.socRel = true;
    S.ctx.trajet.socRelevé = { soc: v, km: S.along };
    if (S.ctx.onSave) S.ctx.onSave();
    maj(S.me.getLatLng(), null, false);
  }

  /* ------------------------------ Simulation -------------------------------- */
  function simuler(facteur = 6) {
    if (!S) return false;
    if (S.sim) { clearInterval(S.sim); S.sim = null; return false; }
    if (S.watch != null) { navigator.geolocation.clearWatch(S.watch); S.watch = null; }
    S.follow = true;
    let km = S.along;
    S.sim = setInterval(() => {
      const t = S.t;
      let j = t.km.findIndex((x) => x > km);
      if (j < 1) { clearInterval(S.sim); S.sim = null; return; }
      const ds = t.sec[j] - t.sec[j - 1], dk = t.km[j] - t.km[j - 1];
      const vKmh = ds > 0 ? dk / (ds / 3600) : 50;
      km += vKmh / 3600 * 0.5 * facteur;
      j = Math.max(1, t.km.findIndex((x) => x > km));
      const f = (km - t.km[j - 1]) / Math.max(1e-6, t.km[j] - t.km[j - 1]);
      const a = t.pts[j - 1], b = t.pts[j];
      surFix([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], vKmh / 3.6);
    }, 500);
    return true;
  }

  // Étapes pas encore atteintes (pour recalculer l'itinéraire après une sortie de route)
  const restantes = () => (S ? S.etapes.filter((e) => e.km > S.along + 0.2) : []);

  global.LWB.rouler = { demarrer, arreter, recentrer, corrigerSoc, simuler, basculerVoix, restantes, actif: () => !!S, socNow: () => S && S.socNow };
})(window);
