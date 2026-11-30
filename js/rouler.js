/* ============================================================================
   rouler.js — guidage (phase 4 : repris de Roadbook VE)
   - Suivi GPS recollé sur la trace, prochaine manœuvre, heure d'arrivée
     (recharges et détour compris), km restants, annonces vocales
   - Vue : nord en haut, cap en haut, ou 3D (carte inclinée)
   - Détours : « Y aller » vers une borne, un lieu cherché ou un point de la
     carte (trajet violet), arrêt, puis retour sur la trace EN AVANT : 3 points
     candidats (+2, +5, +10 km), on garde la meilleure heure d'arrivée.
     La trace n'est jamais modifiée ; le détour s'efface une fois la trace rejointe.
   - Hors trace > 25 s : retour vers la trace (par défaut) ou nouveau calcul
     jusqu'à l'arrivée (réglage)
   - Batterie : compteur d'énergie « modèle » (facteur 1) de ce qui a été roulé,
     y compris les détours ; SoC = dernier repère (départ, recharge, relevé) −
     énergie depuis × facteur. Facteur appris = pente du SoC en fonction du
     compteur (moindres carrés sur les 50 derniers km), mélangé au facteur connu
   - Relevés : correction manuelle (pastille) ou OBD (obd.js)
   L'état (compteurs, relevés, détour) est gardé dans trajet.nav : reprise après
   fermeture de l'app.
   ========================================================================== */
(function (global) {
  'use strict';
  const { energie: E, ls } = global.LWB;
  const LW = global.LW;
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

  const OFF_KM = 0.08, OFF_S = 25, LEG_LEAVE_KM = 0.09, REROUTE_S = 20, ARRIVE_KM = 0.05, STOP_LEAVE_KM = 0.15;
  const REJOIN_KM = [2, 5, 10], REJOIN_CONFIRM_KM = 0.15;
  const CONSO_MIN_KM = 15, CONSO_WINDOW_KM = 50, OBD_MIN_KM = 2, CHARGE_JUMP = 3;
  const DETOUR_COLOR = '#9333EA';

  let S = null;   // état du guidage
  const now = () => Date.now();

  /* --------------------------- Chemins (trace, détour) --------------------------- */
  function chemin(path, veh) {
    const t = E.trace(path);
    const veh1 = veh ? Object.assign({}, veh, { facteur: 1 }) : null;
    return { path, t, en1: veh1 ? E.energie(t, veh1).cum : null, ins: path.instructions || [] };
  }
  const enAt = (ch, km) => ch.en1 ? E.aKm(ch.t, ch.en1, km) : 0;
  const secAt = (ch, km) => E.aKm(ch.t, ch.t.sec, km);
  function pointA(ch, km) {
    const K = ch.t.km; let j = K.findIndex((x) => x >= km);
    if (j <= 0) return ch.t.pts[Math.max(0, j)];
    if (j < 0) return ch.t.pts[ch.t.pts.length - 1];
    const f = (km - K[j - 1]) / Math.max(1e-9, K[j] - K[j - 1]), a = ch.t.pts[j - 1], b = ch.t.pts[j];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  }
  function cap(ch, km) {
    const a = pointA(ch, Math.max(0, km - 0.02)), b = pointA(ch, Math.min(ch.t.totalKm, km + 0.06));
    const toR = Math.PI / 180, y = Math.sin((b[1] - a[1]) * toR) * Math.cos(b[0] * toR);
    const x = Math.cos(a[0] * toR) * Math.sin(b[0] * toR) - Math.sin(a[0] * toR) * Math.cos(b[0] * toR) * Math.cos((b[1] - a[1]) * toR);
    return (Math.atan2(y, x) / toR + 360) % 360;
  }
  // Projection de p sur un chemin (fenêtre autour de l'indice précédent, puis tout le chemin si perdu)
  function projeter(ch, p, hint = 0) {
    const pts = ch.t.pts, n = pts.length, cos = Math.cos(p[0] * Math.PI / 180);
    const X = (q) => [(q[1] - p[1]) * cos * 111.32, (q[0] - p[0]) * 110.57];
    let best = { d: Infinity, i: 0, f: 0 };
    const scan = (a, b) => {
      for (let i = Math.max(0, a); i < Math.min(n - 1, b); i++) {
        const A = X(pts[i]), B = X(pts[i + 1]), dx = B[0] - A[0], dy = B[1] - A[1], L = dx * dx + dy * dy;
        let f = L > 0 ? -(A[0] * dx + A[1] * dy) / L : 0;
        f = Math.max(0, Math.min(1, f));
        const d = Math.hypot(A[0] + f * dx, A[1] + f * dy);
        if (d < best.d) best = { d, i, f };
      }
    };
    scan(hint - 30, hint + 600);
    if (best.d > 0.3) scan(0, n - 1);
    if (n < 2) return { i: 0, f: 0, km: 0, dist: Infinity };
    return { i: best.i, f: best.f, km: ch.t.km[best.i] + best.f * (ch.t.km[best.i + 1] - ch.t.km[best.i]), dist: best.d };
  }

  /* --------------------------------- Démarrage --------------------------------- */
  function demarrer(ctx) {
    arreter(true);
    const veh = ctx.veh;
    const main = chemin(ctx.trajet.gh.paths[0], veh);
    const nav = ctx.trajet.nav || (ctx.trajet.nav = {});
    S = { ctx, veh, main, idx: 0, along: 0, follow: true, me: null, lastP: null, offSince: 0, busy: false,
      annonces: new Set(), sim: null, wake: null, heading: 0, nav, D: null, legLayer: null, mTarget: null, mRejoin: null, lastSave: 0 };
    if (nav.mOdo == null) Object.assign(nav, { mOdo: 0, odoKm: 0, releves: [], ref: { soc: ctx.trajet.socDepart, m: 0 }, prior: veh ? (veh.facteur || 1) : 1, passes: [] });
    // Un relevé manuel d'avant la phase 4 (trajet repris) devient le repère
    if (ctx.trajet.socRelevé && !nav.releves.length) { nav.ref = { soc: ctx.trajet.socRelevé.soc, m: nav.mOdo }; delete ctx.trajet.socRelevé; }
    // Étapes (vias + arrêts recharge) le long de la trace
    S.etapes = (ctx.etapes || []).map((e) => Object.assign({}, e, { km: projeter(main, [e.lat, e.lng]).km })).sort((a, b) => a.km - b.km);
    S.etapes.forEach((e) => { e.passee = nav.passes.some((k) => Math.abs(k[0] - e.lat) < 1e-6 && Math.abs(k[1] - e.lng) < 1e-6); });
    S.me = LW.marker(main.t.pts[0], { html: '<div class="me-marker"><span class="me-arrow"></span></div>', zIndex: 5, interactive: false }).addTo(ctx.map);
    S.legLayer = LW.polyline([], { id: 'detour', before: 'top', z: 430, color: DETOUR_COLOR, weight: 6 });
    ctx.map.gl.on('dragstart', onDrag);
    remplirTimeline();
    // Détour en cours sauvegardé
    if (nav.detour && now() - (nav.detour.ts || 0) < 3 * 3600e3) {
      const d = nav.detour;
      S.D = Object.assign({}, d, { leg: d.legPath ? chemin(d.legPath, veh) : null, legIdx: 0, legOffSince: 0, rejoinAcc: null });
      dessinerDetour();
    } else nav.detour = null;
    rendre(main.t.pts[0]);
    if ('geolocation' in navigator && !ctx.simulation) {
      S.watch = navigator.geolocation.watchPosition((p) => surFix([p.coords.latitude, p.coords.longitude], p.coords.speed, p.coords.heading),
        (err) => { $('manText').textContent = 'Position GPS indisponible : ' + err.message; },
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
    }
    garderEcran();
    majVoix();
  }

  function arreter(silencieux) {
    if (!S) return;
    sauver(true);
    if (S.watch != null) navigator.geolocation.clearWatch(S.watch);
    if (S.sim) clearInterval(S.sim);
    [S.me, S.mTarget, S.mRejoin].forEach((m) => m && m.remove());
    if (S.legLayer) S.legLayer.remove();
    if (S.wake) S.wake.release().catch(() => {});
    S.ctx.map.gl.off('dragstart', onDrag);
    try { S.ctx.map.gl.easeTo({ bearing: 0, pitch: 0, duration: 400 }); } catch (e) {}
    if ('speechSynthesis' in global && !silencieux) speechSynthesis.cancel();
    $('detourBar').hidden = true;
    S = null;
  }

  function sauver(force) {
    if (!S || !S.ctx.onSave) return;
    if (!force && now() - S.lastSave < 10000) return;
    S.lastSave = now();
    const D = S.D;
    S.nav.along = S.along;
    S.nav.detour = D ? { phase: D.phase, target: D.target, startKm: D.startKm, rejoinKm: D.rejoinKm, legPath: D.leg ? D.leg.path : null,
      legKm: D.legKm, offline: D.offline, backEstKm: D.backEstKm, ts: now() } : null;
    S.ctx.onSave();
  }

  function onDrag() { if (S) { S.follow = false; $('recenterHint').hidden = false; } }
  function recentrer() { if (!S) return; S.follow = true; $('recenterHint').hidden = true; camera(S.me.getLatLng(), 0, true); }
  async function garderEcran() { try { if ('wakeLock' in navigator) S.wake = await navigator.wakeLock.request('screen'); } catch (e) {} }

  /* ---------------------------------- Vue ---------------------------------- */
  const VUES = ['cap', '3d', 'nord'];
  const vue = () => ls.get('vue', 'cap');
  function changerVue() {
    const v = VUES[(VUES.indexOf(vue()) + 1) % VUES.length];
    ls.set('vue', v);
    if (S) { S.follow = true; $('recenterHint').hidden = true; camera(S.me.getLatLng(), 0, true); }
    return v;
  }
  function camera(p, vitesse, immediat) {
    if (!S || !S.follow || !p) return;
    const gl = S.ctx.map.gl, v = vue();
    const lat = Array.isArray(p) ? p[0] : p.lat, lng = Array.isArray(p) ? p[1] : p.lng;
    const zoom = vitesse > 25 ? 15 : 16.2;
    const h = gl.getContainer().clientHeight;
    const opts = v === 'nord' ? { center: [lng, lat], zoom, bearing: 0, pitch: 0 }
      : { center: [lng, lat], zoom: v === '3d' ? zoom + 0.6 : zoom, bearing: S.heading, pitch: v === '3d' ? 58 : 0, offset: [0, Math.round(h * (v === '3d' ? 0.22 : 0.15))] };
    gl.easeTo(Object.assign(opts, { duration: immediat ? 600 : 900, essential: true }));
  }
  function orienterMarqueur() {
    const el = S && S.me && S.me.getElement && S.me.getElement();
    const a = el && el.querySelector('.me-arrow');
    if (a) a.style.transform = `rotate(${S.heading - S.ctx.map.gl.getBearing()}deg)`;
  }

  /* ---------------------------------- Fix GPS ---------------------------------- */
  function surFix(p, vitesse, capGps) {
    if (!S) return;
    const veh1 = S.veh ? Object.assign({}, S.veh, { facteur: 1 }) : null;
    // Compteur kilométrique GPS (sauts > 1 km ignorés : reprise, GPS perdu)
    let dKm = 0;
    if (S.lastP) { dKm = E.hav(S.lastP, p); if (dKm < 1) S.nav.odoKm += dKm; else dKm = 0; }
    S.lastP = p;
    const prM = projeter(S.main, p, S.idx);
    const D = S.D;
    let energieAjoutee = false;
    let headingCh = null, headingKm = 0;

    if (D) {
      if (D.leg && !S.busy) {
        const pl = projeter(D.leg, p, D.legIdx || 0);
        D.legDist = pl.dist; D.legIdx = pl.i;
        if (pl.dist <= LEG_LEAVE_KM && pl.km > (D.legKm || 0)) {
          if (pl.km - (D.legKm || 0) < 2) S.nav.mOdo += enAt(D.leg, pl.km) - enAt(D.leg, D.legKm || 0);
          D.legKm = pl.km; energieAjoutee = true;
        }
        if (pl.dist <= 0.05) { headingCh = D.leg; headingKm = D.legKm; }
        // Hors du trajet du détour : nouveau calcul après 20 s
        if (pl.dist > LEG_LEAVE_KM && !S.sim) {
          if (!D.legOffSince) D.legOffSince = now();
          else if (now() - D.legOffSince > REROUTE_S * 1000) {
            D.legOffSince = 0;
            if (D.phase === 'back') calculerRetour(p, 'nouvel écart'); else if (D.phase === 'go') allerVers(D.target, p);
          }
        } else D.legOffSince = 0;
      }
      // Trace rejointe : collé à la trace sur 150 m, en avant du point de départ du détour
      if ((D.phase === 'back' || (D.phase === 'stop' && !D.target)) && prM.dist < OFF_KM && prM.km >= D.startKm - 0.3) {
        if (D.rejoinAcc == null) D.rejoinAcc = prM.km;
        else if (prM.km - D.rejoinAcc >= REJOIN_CONFIRM_KM) { finDetour(prM); }
      } else if (S.D) S.D.rejoinAcc = null;
      if (S.D && S.D.phase === 'go' && S.D.target) {
        const reste = S.D.leg ? S.D.leg.t.totalKm - (S.D.legKm || 0) : Infinity;
        if (reste <= ARRIVE_KM || E.hav(p, [S.D.target.lat, S.D.target.lng]) <= ARRIVE_KM) {
          S.D.phase = 'stop'; S.D.stopMs = now();
          dire(`Vous êtes arrivé. Touchez Reprendre la route pour rejoindre votre trace.`);
          sauver(true);
        }
      } else if (S.D && S.D.phase === 'stop' && S.D.target && !S.busy && E.hav(p, [S.D.target.lat, S.D.target.lng]) > STOP_LEAVE_KM) {
        reprendre();
      }
    } else {
      if (prM.dist < OFF_KM) {
        if (prM.km > S.along) {
          if (prM.km - S.along < 2) S.nav.mOdo += enAt(S.main, prM.km) - enAt(S.main, S.along);
          energieAjoutee = true;
          S.along = prM.km; S.idx = prM.i;
          passerEtapes();
        }
        S.offSince = 0;
        headingCh = S.main; headingKm = S.along;
      } else {
        if (!S.offSince) S.offSince = now();
        else if (now() - S.offSince > OFF_S * 1000 && !S.busy) {
          S.offSince = 0;
          if ((S.ctx.horsTrace || 'rejoindre') === 'rejoindre' || !S.ctx.onHorsTrace) { dire('Vous avez quitté votre trace.'); rejoindre('écart à la trace'); }
          else S.ctx.onHorsTrace(p);
        }
      }
    }
    // Hors de tout chemin connu : énergie estimée à plat à la vitesse mesurée
    if (!energieAjoutee && veh1 && dKm > 0) S.nav.mOdo += dKm * E.consoA(veh1, vitesse > 0 ? vitesse * 3.6 : 50) / 100;

    if (headingCh) S.heading = cap(headingCh, headingKm);
    else if (capGps != null && isFinite(capGps) && vitesse > 2) S.heading = capGps;
    S.me.setLatLng(p);
    camera(p, vitesse);
    orienterMarqueur();
    rendre(p, vitesse);
    sauver(false);
  }

  // Étapes et recharges atteintes sur la trace
  function passerEtapes() {
    S.etapes.forEach((e) => {
      if (e.passee || e.km > S.along + 0.03) return;
      e.passee = true;
      S.nav.passes.push([e.lat, e.lng]);
      if (e.charge && S.veh) {
        // Recharge prévue : la batterie repart du niveau prévu (un relevé ou l'OBD le corrigera)
        S.nav.prior = facteur().ratio;
        S.nav.releves = [];
        S.nav.ref = { soc: e.charge.dep, m: S.nav.mOdo };
      }
      sauver(true);
    });
  }

  /* ---------------------------------- Détours ---------------------------------- */
  function posActuelle() {
    if (S.lastP) return S.lastP;
    return pointA(S.main, S.along);
  }
  async function route(a, b) {
    const gh = await S.ctx.calculer([{ lat: a[0], lng: a[1] }, { lat: b[0], lng: b[1] }]);
    return chemin(gh.paths[0], S.veh);
  }
  function commencer(state) {
    S.D = Object.assign({ legKm: 0, legIdx: 0, rejoinAcc: null, legOffSince: 0, offline: false }, state);
    S.offSince = 0;
    S.ctx.map.closePopup && S.ctx.map.closePopup();
  }
  // Détour vers une cible : { lat, lng, nom }
  async function detourVers(target) {
    if (!S || S.busy) return;
    const lt = projeter(S.main, [target.lat, target.lng]);
    commencer({ phase: 'go', target, startKm: S.along, leg: null, rejoinKm: null, backEstKm: lt.dist * 1.3 });
    await allerVers(target, posActuelle());
  }
  async function allerVers(target, from) {
    S.busy = true; rendre(from);
    try {
      const leg = await route(from, [target.lat, target.lng]);
      if (!S || !S.D) return;
      S.D.leg = leg; S.D.legKm = 0; S.D.legIdx = 0; S.D.offline = false; S.annonces = new Set();
      dire(`Détour vers ${target.nom || 'le point choisi'} : ${fmtDist(leg.t.totalKm).replace(',', ' virgule ')}.`);
    } catch (e) {
      if (S && S.D) { S.D.offline = true; S.D.leg = null; }
    } finally { if (S) { S.busy = false; dessinerDetour(); cadrerDetour(); sauver(true); rendre(posActuelle()); } }
  }
  // Retour vers la trace en avant : 3 candidats, meilleure heure d'arrivée à un même point plus loin
  async function calculerRetour(from, why) {
    if (!S || !S.D || S.busy) return;
    S.busy = true; rendre(from);
    const total = S.main.t.totalKm;
    const lt = projeter(S.main, from, S.idx);
    const base = Math.max(S.D.startKm || 0, lt.dist < 3 ? lt.km : 0);
    let kms = REJOIN_KM.map((d) => Math.min(total, base + d));
    kms = kms.filter((k, i) => kms.indexOf(k) === i);
    const refKm = Math.max(...kms);
    const essais = await Promise.allSettled(kms.map((k) => route(from, pointA(S.main, k)).then((leg) => ({ k, leg }))));
    if (!S || !S.D) return;
    S.busy = false;
    const ok = essais.filter((x) => x.status === 'fulfilled').map((x) => x.value);
    if (ok.length) {
      ok.forEach((c) => { c.score = c.leg.t.totalS + secAt(S.main, refKm) - secAt(S.main, c.k); });
      ok.sort((a, b) => a.score - b.score);
      const best = ok[0];
      const last = best.leg.ins[best.leg.ins.length - 1];
      if (last) last.text = 'Rejoignez votre trace';
      Object.assign(S.D, { phase: 'back', rejoinKm: best.k, leg: best.leg, legKm: 0, legIdx: 0, offline: false });
      S.annonces = new Set();
      dire(`Retour vers votre trace : ${fmtDist(best.leg.t.totalKm).replace(',', ' virgule ')}.`);
    } else {
      Object.assign(S.D, { phase: 'back', rejoinKm: kms[0], leg: null, offline: true });
    }
    dessinerDetour(); cadrerDetour(); sauver(true); rendre(from);
  }
  function rejoindre(why) {
    if (!S) return;
    if (!S.D) commencer({ phase: 'back', target: null, startKm: S.along, leg: null, rejoinKm: null });
    calculerRetour(posActuelle(), why || 'demandé');
  }
  function reprendre() { if (S && S.D) calculerRetour(posActuelle(), 'reprise après l\'arrêt'); }
  function finDetour(prM) {
    const D = S.D;
    S.D = null;
    if (prM) { S.along = prM.km; S.idx = prM.i; passerEtapes(); }
    S.legLayer.remove();
    [S.mTarget, S.mRejoin].forEach((m) => m && m.remove()); S.mTarget = S.mRejoin = null;
    S.annonces = new Set();
    if (D && D.phase === 'back') dire('Vous avez rejoint votre trace.');
    sauver(true);
  }
  function annulerDetour() {
    if (!S || !S.D) return;
    if (S.D.phase === 'back') finDetour(null); else reprendre();
  }
  function dessinerDetour() {
    const D = S.D, map = S.ctx.map;
    [S.mTarget, S.mRejoin].forEach((m) => m && m.remove()); S.mTarget = S.mRejoin = null;
    if (!D) { S.legLayer.remove(); return; }
    if (D.leg) { S.legLayer.setLatLngs(D.leg.t.pts.map((q) => [q[0], q[1]])); S.legLayer.addTo(map); } else S.legLayer.remove();
    if (D.target) S.mTarget = LW.marker([D.target.lat, D.target.lng], { html: '<div class="detour-pin">↪</div>', zIndex: 6, interactive: false }).addTo(map);
    if (D.rejoinKm != null) S.mRejoin = LW.marker(pointA(S.main, D.rejoinKm), { html: '<div class="rejoin-pin">↩</div>', zIndex: 6, interactive: false }).addTo(map);
  }
  function cadrerDetour() {
    if (!S || !S.D || !S.D.leg || S.follow) return;
    S.ctx.map.fitBounds(LW.latLngBounds(S.D.leg.t.pts.map((q) => [q[0], q[1]])), { padding: [60, 60] });
  }

  /* --------------------------------- Batterie --------------------------------- */
  function facteur() {
    const nav = S.nav, prior = nav.prior || 1, r = nav.releves;
    if (!S.veh || r.length < 2) return { ratio: prior, km: 0, n: r.length };
    const last = r[r.length - 1];
    let w = r.filter((x) => last.odo - x.odo <= CONSO_WINDOW_KM);
    if (w.length < 2) w = r.slice(-2);
    const span = last.odo - w[0].odo;
    if (span < CONSO_MIN_KM) return { ratio: prior, km: span, n: w.length };
    const n = w.length, mx = w.reduce((s, x) => s + x.m, 0) / n, my = w.reduce((s, x) => s + x.soc, 0) / n;
    let num = 0, den = 0;
    w.forEach((x) => { num += (x.m - mx) * (x.soc - my); den += (x.m - mx) ** 2; });
    if (den <= 0) return { ratio: prior, km: span, n };
    const raw = -(num / den) * S.veh.battKwh / 100;
    if (!(raw > 0)) return { ratio: prior, km: span, n };
    const wt = Math.min(1, span / CONSO_WINDOW_KM);
    return { ratio: Math.max(0.4, Math.min(3, wt * raw + (1 - wt) * prior)), raw, km: span, n, mesure: true };
  }
  const socMaintenant = () => {
    if (!S.veh) return null;
    const { ref, mOdo } = S.nav;
    return ref.soc - (mOdo - ref.m) * facteur().ratio / S.veh.battKwh * 100;
  };
  // Relevé de SoC : manuel (pastille) ou OBD. Les relevés OBD sont espacés d'au moins 2 km (sauf recharge).
  function releve(soc, source) {
    if (!S || !S.veh) return;
    const nav = S.nav, last = nav.releves[nav.releves.length - 1];
    const prevu = socMaintenant();
    const recharge = soc >= prevu + CHARGE_JUMP && (!last || soc >= last.soc + CHARGE_JUMP);
    if (recharge) {
      nav.prior = facteur().ratio; nav.releves = [];
    } else if (source === 'obd' && last && nav.odoKm - last.odo < OBD_MIN_KM) {
      nav.ref = { soc, m: nav.mOdo };          // simple recalage de l'affichage
      rendre(posActuelle()); return;
    }
    nav.releves.push({ soc, m: nav.mOdo, odo: nav.odoKm, t: now() });
    nav.ref = { soc, m: nav.mOdo };
    sauver(true); rendre(posActuelle());
  }

  /* ---------------------------------- Affichage ---------------------------------- */
  function rendre(p, vitesse) {
    if (!S) return;
    const { main, D } = S;
    const ralliement = D ? (D.rejoinKm != null ? D.rejoinKm : D.startKm) : S.along;   // km où l'on reprend la trace

    // Manœuvre : celle du détour pendant un détour, sinon celle de la trace
    let ins, dKm, k = -1, cle = 'm';
    if (D && D.leg && D.phase !== 'stop') {
      const li = D.leg.ins;
      let j = li.findIndex((x, i) => i > 0 && D.leg.t.km[x.interval[0]] > D.legKm + 0.005);
      if (j < 0) j = li.length - 1;
      ins = li[j]; dKm = Math.max(0, D.leg.t.km[ins.interval[0]] - D.legKm); cle = 'd' + D.phase + D.leg.t.totalKm.toFixed(2) + ':' + j;
    } else if (D && D.phase === 'stop') {
      ins = { sign: 4, text: `Arrivé : ${D.target ? D.target.nom : ''}` }; dKm = 0;
    } else if (D && D.offline) {
      const cible = D.phase === 'go' && D.target ? [D.target.lat, D.target.lng] : pointA(main, ralliement);
      ins = { sign: 0, text: D.phase === 'go' ? `Sans réseau : ${D.target.nom} à vol d'oiseau` : "Sans réseau : rejoignez la trace (à vol d'oiseau)" };
      dKm = p ? E.hav(p, cible) : 0;
    } else {
      k = main.ins.findIndex((x, i) => i > 0 && main.t.km[x.interval[0]] > S.along + 0.005);
      if (k < 0) k = main.ins.length - 1;
      ins = main.ins[k]; dKm = Math.max(0, main.t.km[ins.interval[0]] - S.along); cle = 'm' + k;
    }
    $('manIcon').innerHTML = imgIcone(ins.sign, false);
    $('manDist').textContent = ins.sign === 4 && dKm < 0.03 ? 'Arrivée' : fmtDist(dKm);
    const horsTrace = !D && S.offSince && S.lastP;
    $('manText').textContent = horsTrace ? 'Hors itinéraire…' : (ins.text || '');
    $('manText').classList.toggle('offroute', !!horsTrace);

    // Temps et distance restants (détour + trace depuis le point de ralliement + recharges)
    let resteS = Math.max(0, main.t.totalS - secAt(main, ralliement)), resteKm = Math.max(0, main.t.totalKm - ralliement);
    if (D) {
      if (D.leg) { resteS += Math.max(0, D.leg.t.totalS - secAt(D.leg, D.legKm)); resteKm += Math.max(0, D.leg.t.totalKm - D.legKm); }
      if (D.phase !== 'back' && D.backEstKm) { resteS += D.backEstKm / 50 * 3600; resteKm += D.backEstKm; }
    }
    const aVenir = S.etapes.filter((e) => e.charge && !e.passee && e.km >= ralliement - 0.05);
    resteS += aVenir.reduce((x, e) => x + (e.charge.min + 4) * 60, 0);
    $('etaTime').textContent = fmtHeure(new Date(now() + resteS * 1000));
    $('remKm').textContent = fmtDist(resteKm);

    // Batterie
    const pill = $('socPill'), ns = $('nextStop');
    if (S.veh && main.en1) {
      const f = facteur().ratio, batt = S.veh.battKwh;
      const socNow = socMaintenant();
      // énergie (facteur 1) encore à rouler sur le détour avant de reprendre la trace
      let attente = 0;
      if (D) {
        if (D.leg) attente += enAt(D.leg, D.leg.t.totalKm) - enAt(D.leg, D.legKm);
        if (D.phase !== 'back' && D.backEstKm) attente += D.backEstKm * S.veh.conso90 / 100;
      }
      const prochaine = aVenir[0];
      const kmFin = prochaine ? prochaine.km : main.t.totalKm;
      const socCible = socNow - (attente + enAt(main, kmFin) - enAt(main, ralliement)) * f / batt * 100;
      let socArr = socCible;
      if (prochaine) {
        const derniere = aVenir[aVenir.length - 1];
        socArr = derniere.charge.dep - (enAt(main, main.t.totalKm) - enAt(main, derniere.km)) * f / batt * 100;
      }
      $('socNow').textContent = `${Math.round(socNow)} %`;
      $('socArr').textContent = prochaine ? `→ ${Math.round(socCible)} % à la borne` : `→ ${Math.round(socCible)} % à l'arrivée`;
      pill.classList.toggle('low', socCible < 8);
      pill.hidden = false;
      S.socNow = socNow;
      if (prochaine) {
        ns.hidden = false;
        const dispo = S.ctx.dispo ? S.ctx.dispo(prochaine) : '';
        ns.textContent = `⚡ Recharge dans ${fmtDist(Math.max(0, prochaine.km - ralliement) + (D && D.leg ? D.leg.t.totalKm - D.legKm : 0))} : ${prochaine.nom} — jusqu'à ${Math.round(prochaine.charge.dep)} % (≈ ${Math.round(prochaine.charge.min)} min)${dispo ? ' · ' + dispo : ''}`;
      } else ns.hidden = true;
      const fa = facteur();
      $('factorInfo').textContent = `Facteur ×${fa.ratio.toFixed(2)}` + (fa.mesure ? ` (mesuré sur ${Math.round(fa.km)} km, ${fa.n} relevés)` : fa.n ? ` (${fa.n} relevé${fa.n > 1 ? 's' : ''}, mesure à partir de ${CONSO_MIN_KM} km)` : ' (connu du véhicule)')
        + ` · ≈ ${(S.veh.conso90 * fa.ratio).toFixed(1).replace('.', ',')} kWh/100 km à 90 km/h`;
    } else { pill.hidden = true; ns.hidden = true; $('factorInfo').textContent = ''; }

    // Bandeau de détour
    const bar = $('detourBar');
    if (D) {
      bar.hidden = false;
      const nom = D.target ? D.target.nom : '';
      const reste = D.leg ? fmtDist(Math.max(0, D.leg.t.totalKm - D.legKm)) : '';
      $('detourText').textContent = S.busy ? 'Calcul de l\'itinéraire…'
        : D.phase === 'go' ? `↪ Détour vers ${nom}${reste ? ' · ' + reste : ''}`
        : D.phase === 'stop' ? `Arrivé à ${nom}`
        : `↩ Retour vers la trace (km ${Math.round(D.rejoinKm || 0)})${reste ? ' · ' + reste : ''}`;
      $('detourAct').textContent = D.phase === 'stop' ? 'Reprendre la route' : D.phase === 'go' ? 'Revenir à la trace' : 'Masquer';
      $('detourAct').hidden = S.busy;
    } else bar.hidden = true;

    if (!D) marquerTimeline(k);
    annoncer(ins, cle, dKm, vitesse);
  }

  function remplirTimeline() {
    const ul = $('timeline'), t = S.main.t;
    ul.innerHTML = '';
    const items = S.main.ins.map((x, j) => ({ km: t.km[x.interval[0]], ins: x, j }));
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
    const kmMan = S.main.t.km[(S.main.ins[k] || { interval: [0] }).interval[0]];
    document.querySelectorAll('#timeline li').forEach((li) => { li.hidden = li.dataset.k != null ? +li.dataset.k < k : +li.dataset.km < Math.min(kmMan, S.along) - 0.2; });
  }

  /* ---------------------------------- Voix ---------------------------------- */
  const voixActive = () => ls.get('voix', true);
  function majVoix() { const b = $('voiceBtn'); if (b) b.textContent = voixActive() ? '🔊 Voix activée' : '🔇 Voix coupée'; }
  function basculerVoix() { ls.set('voix', !voixActive()); majVoix(); if (!voixActive() && 'speechSynthesis' in global) speechSynthesis.cancel(); }
  function dire(txt) {
    if (!voixActive() || !('speechSynthesis' in global)) return;
    const u = new SpeechSynthesisUtterance(txt); u.lang = 'fr-FR';
    speechSynthesis.speak(u);
  }
  function annoncer(ins, cle, dKm, vitesse) {
    if (!ins || cle === 'm') return;
    const v = vitesse && vitesse > 0 ? vitesse * 3.6 : 50;
    const loin = v > 80 ? 2 : v > 50 ? 1 : 0.4, proche = Math.max(0.06, v / 3.6 * 12 / 1000);
    const txt = ins.text || '';
    if (dKm <= proche && !S.annonces.has(cle + 'p')) { S.annonces.add(cle + 'p'); S.annonces.add(cle + 'l'); dire(txt); }
    else if (dKm <= loin && dKm > proche * 2 && !S.annonces.has(cle + 'l')) { S.annonces.add(cle + 'l'); dire(`Dans ${fmtDist(dKm).replace(',', ' virgule ')}, ${txt}`); }
  }

  /* --------------------------------- Simulation --------------------------------- */
  function simuler(facteurVitesse = 6) {
    if (!S) return false;
    if (S.sim) { clearInterval(S.sim); S.sim = null; return false; }
    if (S.watch != null) { navigator.geolocation.clearWatch(S.watch); S.watch = null; }
    S.follow = true;
    let arret = 0;
    S.sim = setInterval(() => {
      if (!S || S.busy) return;
      const D = S.D;
      if (D && D.phase === 'stop') { if (++arret > 4) { arret = 0; reprendre(); } return; }
      const ch = D && D.leg ? D.leg : S.main;
      const km0 = D && D.leg ? D.legKm : S.along;
      const t = ch.t;
      let j = t.km.findIndex((x) => x > km0);
      if (j < 1) {
        if (!D) { clearInterval(S.sim); S.sim = null; }
        else if (D.phase === 'back' && D.rejoinKm != null) {   // bout du retour : on avance sur la trace
          const q = pointA(S.main, Math.min(S.main.t.totalKm, D.rejoinKm + 0.3));
          surFix(q, 20);
        }
        return;
      }
      const ds = t.sec[j] - t.sec[j - 1], dk = t.km[j] - t.km[j - 1];
      const vKmh = ds > 0 ? dk / (ds / 3600) : 50;
      const km = km0 + vKmh / 3600 * 0.5 * facteurVitesse;
      surFix(pointA(ch, Math.min(t.totalKm, km)), vKmh / 3.6);
    }, 500);
    return true;
  }

  global.LWB.rouler = {
    demarrer, arreter, recentrer, simuler, basculerVoix, changerVue, vue, detourVers, rejoindre, annulerDetour, releve,
    corrigerSoc: (v) => releve(v, 'manuel'),
    actif: () => !!S, socNow: () => (S ? S.socNow : null), enDetour: () => !!(S && S.D),
    restantes: () => (S ? S.etapes.filter((e) => !e.passee && e.km > S.along + 0.2) : []),
    facteurAppris: () => (S && S.veh ? facteur() : null),
    position: () => (S ? posActuelle() : null),
  };
})(window);
