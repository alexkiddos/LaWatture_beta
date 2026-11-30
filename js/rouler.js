/* ============================================================================
   rouler.js — guidage (repris de Roadbook VE)
   - Moteur de suivi : chaque fix GPS fixe une cible ; une boucle d'animation
     fait avancer le curseur LE LONG du tracé à la vitesse mesurée (prédiction
     corrigée en douceur), lisse le cap et déplace la caméra dans la même image
     (regard devant, zoom selon la vitesse, +1 à l'approche d'une manœuvre).
     Un geste sur la carte met le recentrage en pause (reprise après 8 s, ou
     bouton). Pincement = écart de zoom gardé par rapport au zoom automatique.
   - Curseur : disque bleu à liseré blanc et flèche blanche, couché sur la carte
     (suit la rotation et l'inclinaison) ; orange hors tracé, gris si GPS imprécis ;
     cercle de précision ; taille selon le zoom ; halo hors guidage.
   - Vue : cap en haut, 3D (inclinée) ou nord en haut. Recadrer : trajet restant
     puis jusqu'à la prochaine étape.
   - Trace parcourue effacée derrière le curseur (réglage).
   - Détours avec retour vers la trace en avant (3 candidats +2/+5/+10 km).
   - Hors trace > 25 s : retour auto, proposition, nouveau calcul ou rien (réglage).
   - Batterie : compteur d'énergie roulée (détours compris), repères (départ,
     recharge, relevé), facteur appris (moindres carrés sur 50 km). Relevés
     manuels (avec annulation) ou OBD.
   - Simulation sur le tracé, pour tous : 30 à 550 km/h, reprise où elle s'est arrêtée.
   État gardé dans trajet.nav (reprise après fermeture de l'app).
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
  const fmtDist = (km) => km >= 10 ? `${Math.round(km)} km` : km >= 1 ? `${km.toFixed(1).replace('.', ',')} km` : `${Math.max(0, Math.round(km * 1000 / 50) * 50)} m`;
  const fmtHeure = (d) => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

  const OFF_KM = 0.08, ON_KM = 0.05, OFF_S = 25, LEG_LEAVE_KM = 0.09, REROUTE_S = 20, ARRIVE_KM = 0.05, STOP_LEAVE_KM = 0.15;
  const REJOIN_KM = [2, 5, 10], REJOIN_CONFIRM_KM = 0.15;
  const CONSO_MIN_KM = 15, CONSO_WINDOW_KM = 50, OBD_MIN_KM = 2, CHARGE_JUMP = 3;
  const DETOUR_COLOR = '#9333EA', MAX_ACCURACY_M = 50, FOLLOW_RESUME_MS = 8000;
  const NAV_LOOK_SEC = 28, ZOOM_MIN = 12, ZOOM_MAX = 17.5, ZOOM_3D_BONUS = 0.75, MANEUVER_BOOST = 1, ZOOM_DEADBAND = 0.35, ZOOM_MIN_MS = 3000;
  const PITCH_3D = 58, PREDICT_MAX_MS = 2000, KM_TAU = 400, BLEND_MS = 400, TRANS_MS = 700;
  const SIM_SPEEDS = [30, 50, 90, 110, 130, 220, 330, 550];

  /* --------------------------------- Réglages --------------------------------- */
  const reglage = {
    voix: () => ls.get('voix', true),
    vue: () => ls.get('vue', 'cap'),                       // 'cap' | '3d' | 'nord'
    zoomAuto: () => ls.get('zoomAuto', true),
    effacer: () => ls.get('effacer', true),
    horsTrace: () => { const v = ls.get('horsTrace', 'auto'); return v === 'rejoindre' ? 'auto' : v; },   // 'auto' | 'ask' | 'recalculer' | 'off'
    simVitesse: () => ls.get('simVitesse', 110),
  };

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
    const K = ch.t.km; const j = K.findIndex((x) => x >= km);
    if (j === 0) return ch.t.pts[0];
    if (j < 0) return ch.t.pts[ch.t.pts.length - 1];
    const f = (km - K[j - 1]) / Math.max(1e-9, K[j] - K[j - 1]), a = ch.t.pts[j - 1], b = ch.t.pts[j];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  }
  function azimut(a, b) {
    const toR = Math.PI / 180, y = Math.sin((b[1] - a[1]) * toR) * Math.cos(b[0] * toR);
    const x = Math.cos(a[0] * toR) * Math.sin(b[0] * toR) - Math.sin(a[0] * toR) * Math.cos(b[0] * toR) * Math.cos((b[1] - a[1]) * toR);
    return (Math.atan2(y, x) / toR + 360) % 360;
  }
  // Cap de la route au km donné, arrondi sur ~r km autour des sommets
  const cap = (ch, km, r = 0.01) => azimut(pointA(ch, Math.max(0, km - r)), pointA(ch, Math.min(ch.t.totalKm, km + Math.max(r, 0.02))));
  function projeter(ch, p, hint = 0) {
    const pts = ch.t.pts, n = pts.length, cos = Math.cos(p[0] * Math.PI / 180);
    if (n < 2) return { i: 0, f: 0, km: 0, dist: Infinity };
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
    return { i: best.i, f: best.f, km: ch.t.km[best.i] + best.f * (ch.t.km[best.i + 1] - ch.t.km[best.i]), dist: best.d };
  }
  const delta = (a, b) => { let d = (b - a) % 360; if (d > 180) d -= 360; if (d < -180) d += 360; return d; };

  /* --------------------------------- Démarrage --------------------------------- */
  function demarrer(ctx) {
    arreter(true);
    const veh = ctx.veh;
    const main = chemin(ctx.trajet.gh.paths[0], veh);
    const nav = ctx.trajet.nav || (ctx.trajet.nav = {});
    const gl = ctx.map.gl;
    S = { ctx, veh, main, idx: 0, along: 0, follow: true, lastP: null, offSince: 0, busy: false, prompt: false,
      annonces: new Set(), sim: null, simLegKm: 0, simLeg: null, wake: null, nav, D: null, legLayer: null, mTarget: null, mRejoin: null, lastSave: 0,
      vKmh: null, acc: 0, overview: null, followTimer: null,
      // moteur d'affichage
      tr: { mode: null, ch: null, kmFix: 0, tFix: 0, kmSpeed: 0, kmShown: null, from: null, to: null, t0: 0, dur: 1000, blendFrom: null, blendT0: 0 },
      shown: null, arrow: 0, headingTarget: 0, headingTau: 150, raf: null, lastT: 0,
      cam: { bearing: gl.getBearing(), pitch: gl.getPitch(), zoomTarget: null, lastZoomMs: 0, offset: 0, userZooming: false, touch: false, lookK: 0, trans: null, boost: 0 },
      eraseKm: -1, eraseT: 0 };
    if (nav.mOdo == null) Object.assign(nav, { mOdo: 0, odoKm: 0, releves: [], ref: { soc: ctx.trajet.socDepart, m: 0 }, prior: veh ? (veh.facteur || 1) : 1, passes: [] });
    if (ctx.trajet.socRelevé && !nav.releves.length) { nav.ref = { soc: ctx.trajet.socRelevé.soc, m: nav.mOdo }; delete ctx.trajet.socRelevé; }
    S.etapes = (ctx.etapes || []).map((e) => Object.assign({}, e, { km: projeter(main, [e.lat, e.lng]).km })).sort((a, b) => a.km - b.km);
    S.etapes.forEach((e) => { e.passee = nav.passes.some((k) => Math.abs(k[0] - e.lat) < 1e-6 && Math.abs(k[1] - e.lng) < 1e-6); });
    creerCurseur(main.t.pts[0]);
    S.legLayer = LW.polyline([], { id: 'detour', before: 'top', z: 430, color: DETOUR_COLOR, weight: 6, opacity: ls.get('opacite', 1) * 0.95 });
    installerGestes();
    remplirTimeline();
    if (nav.detour && now() - (nav.detour.ts || 0) < 3 * 3600e3) {
      const d = nav.detour;
      S.D = Object.assign({}, d, { leg: d.legPath ? chemin(d.legPath, veh) : null, legIdx: 0, legOffSince: 0, rejoinAcc: null });
      dessinerDetour();
    } else nav.detour = null;
    // Position de départ affichée : dernier km connu de la trace
    const p0 = pointA(main, nav.along || 0);
    S.shown = { lat: p0[0], lng: p0[1] }; S.arrow = cap(main, nav.along || 0);
    majCurseur();
    rendre(p0);
    demarrerGps();
    garderEcran();
    majVoix();
    camera(true);
  }
  function demarrerGps() {
    if (!('geolocation' in navigator) || S.watch != null || S.sim) return;
    S.watch = navigator.geolocation.watchPosition(
      (p) => surFix([p.coords.latitude, p.coords.longitude], p.coords.speed, p.coords.heading, p.coords.accuracy),
      (err) => { if (S && !S.lastP) $('manText').textContent = 'Position GPS indisponible : ' + err.message; },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  }

  function arreter(silencieux) {
    if (!S) return;
    sauver(true);
    if (S.watch != null) navigator.geolocation.clearWatch(S.watch);
    if (S.sim) clearInterval(S.sim);
    if (S.raf) cancelAnimationFrame(S.raf);
    clearTimeout(S.followTimer);
    if (S.puck) S.puck.remove();
    [S.mTarget, S.mRejoin].forEach((m) => m && m.remove());
    if (S.legLayer) S.legLayer.remove();
    if (S.wake) S.wake.release().catch(() => {});
    retirerGestes();
    if (S.ctx.traceLine && S.ctx.traceCoords) S.ctx.traceLine.setLatLngs(S.ctx.traceCoords);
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
  async function garderEcran() { try { if ('wakeLock' in navigator) S.wake = await navigator.wakeLock.request('screen'); } catch (e) {} }

  /* ----------------------------------- Curseur ----------------------------------- */
  function creerCurseur(p) {
    const el = document.createElement('div');
    el.className = 'user-puck';
    el.innerHTML = '<div class="user-puck-acc"></div><div class="user-puck-inner"><div class="user-puck-halo"></div>'
      + '<svg class="user-puck-svg" viewBox="0 0 46 46" aria-hidden="true"><circle class="user-puck-disc" cx="23" cy="23" r="19" stroke="#fff" stroke-width="3"/>'
      + '<path d="M23 11L31.5 33L23 28L14.5 33Z" fill="#fff"/></svg></div>';
    S.puckEl = el; S.puckAcc = el.firstChild; S.puckInner = el.children[1];
    S.puck = new global.maplibregl.Marker({ element: el, anchor: 'center', rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([p[1], p[0]]).addTo(S.ctx.map.gl);
    S.onZoomCurseur = () => { echelleCurseur(); precision(S.acc); };
    S.ctx.map.gl.on('zoom', S.onZoomCurseur);
    echelleCurseur();
  }
  function majCurseur() {
    if (!S.puck || !S.shown) return;
    S.puck.setLngLat([S.shown.lng, S.shown.lat]);
    S.puck.setRotation(S.arrow);
    S.puckEl.classList.toggle('pulse', !S.lastP && !S.sim);
  }
  function etatCurseur(st) {   // 'track' | 'off' | 'poor'
    if (!S.puckEl) return;
    S.puckEl.classList.toggle('st-off', st === 'off');
    S.puckEl.classList.toggle('st-poor', st === 'poor');
  }
  function echelleCurseur() {
    if (!S || !S.puckInner) return;
    const t = Math.max(0, Math.min(1, (S.ctx.map.gl.getZoom() - 8) / 6));
    S.puckInner.style.transform = `scale(${(0.45 + 0.55 * t).toFixed(3)})`;
    S.puckScale = 0.45 + 0.55 * t;
  }
  function precision(acc) {
    if (!S || !S.puckAcc || !S.shown) return;
    const mPerPx = 40075016.686 * Math.cos(S.shown.lat * Math.PI / 180) / (512 * Math.pow(2, S.ctx.map.gl.getZoom()));
    const d = acc > 0 ? 2 * acc / mPerPx : 0;
    if (d > 46 * (S.puckScale || 1) + 6) { S.puckAcc.style.width = S.puckAcc.style.height = Math.min(d, 4000).toFixed(0) + 'px'; S.puckAcc.style.display = 'block'; }
    else S.puckAcc.style.display = 'none';
  }

  /* ------------------------------- Gestes et caméra ------------------------------- */
  function installerGestes() {
    const gl = S.ctx.map.gl, mc = gl.getContainer();
    const g = S.gestes = {
      dragstart: () => pauseSuivi(true),
      dragend: () => { if (!S.follow) pauseSuivi(false); },
      zoom: (e) => { if (e && e.originalEvent && !S.cam.userZooming && now() > (S.zoomGuard || 0)) { S.cam.userZooming = true; pauseSuivi(false); } },
      zoomend: () => finZoomUtilisateur(),
      touchstart: (e) => { S.cam.touch = true; if (e.touches.length >= 2 && !S.cam.userZooming) { S.cam.userZooming = true; pauseSuivi(false); } },
      touchend: (e) => { if (e.touches.length) return; S.cam.touch = false; setTimeout(() => { if (S && S.cam.userZooming && !gl.isZooming()) finZoomUtilisateur(); }, 600); lancerImage(); },
      rotatestart: (e) => { if (e && e.originalEvent && !S.rotating && reglage.vue() !== 'nord') { ls.set('vue', 'nord'); majBoutonVue(); } },
    };
    gl.on('dragstart', g.dragstart); gl.on('dragend', g.dragend);
    gl.on('zoomstart', g.zoom); gl.on('zoom', g.zoom); gl.on('zoomend', g.zoomend); gl.on('rotatestart', g.rotatestart);
    mc.addEventListener('touchstart', g.touchstart, { passive: true, capture: true });
    mc.addEventListener('touchend', g.touchend, { passive: true, capture: true });
    mc.addEventListener('touchcancel', g.touchend, { passive: true, capture: true });
  }
  function retirerGestes() {
    const gl = S.ctx.map.gl, mc = gl.getContainer(), g = S.gestes;
    if (!g) return;
    gl.off('dragstart', g.dragstart); gl.off('dragend', g.dragend);
    gl.off('zoomstart', g.zoom); gl.off('zoom', g.zoom); gl.off('zoomend', g.zoomend); gl.off('rotatestart', g.rotatestart);
    if (S.onZoomCurseur) gl.off('zoom', S.onZoomCurseur);
    mc.removeEventListener('touchstart', g.touchstart, { capture: true });
    mc.removeEventListener('touchend', g.touchend, { capture: true });
    mc.removeEventListener('touchcancel', g.touchend, { capture: true });
  }
  function finZoomUtilisateur() {
    if (!S || !S.cam.userZooming || S.cam.touch) return;
    S.cam.userZooming = false;
    if (S.overview) return;
    S.cam.offset = Math.max(-4, Math.min(4, S.ctx.map.gl.getZoom() - zoomAuto()));
    S.cam.zoomTarget = S.ctx.map.gl.getZoom(); S.cam.lastZoomMs = now();
  }
  function pauseSuivi(tenir) {
    S.follow = false;
    $('recenterHint').hidden = false;
    clearTimeout(S.followTimer);
    S.followTimer = tenir ? null : setTimeout(() => { if (S && !S.overview) reprendreSuivi(); }, FOLLOW_RESUME_MS);
  }
  function reprendreSuivi() {
    if (!S) return;
    clearTimeout(S.followTimer); S.followTimer = null;
    S.follow = true; S.overview = null;
    $('recenterHint').hidden = true;
    transition();
  }
  function recentrer() { if (!S) return; S.cam.offset = 0; S.cam.zoomTarget = null; reprendreSuivi(); }
  function transition() {
    const c = S.ctx.map.gl.getCenter();
    S.cam.trans = { from: { lat: c.lat, lng: c.lng }, t0: performance.now() };
    lancerImage();
  }
  function camera(immediat) { if (S && immediat) transition(); }

  // Zoom qui montre ~28 s de route devant le curseur, +1 à l'approche d'une manœuvre
  function zoomAuto() {
    const gl = S.ctx.map.gl, is3d = reglage.vue() === '3d';
    if (!reglage.zoomAuto()) return 16 + (is3d ? ZOOM_3D_BONUS : 0) + S.cam.boost;
    const v = Math.max(S.vKmh == null ? 50 : S.vKmh, 15) / 3.6;
    const c = gl.getContainer(), h = c.clientHeight, w = c.clientWidth;
    const pxAhead = Math.max(120, h / 2 + Math.min(w, h) * (is3d ? 0.32 : 0.2));
    const lat = S.shown ? S.shown.lat : 46.5;
    const z = Math.log2(156543.03392 * Math.cos(lat * Math.PI / 180) * pxAhead / (v * NAV_LOOK_SEC));
    return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z)) + (is3d ? ZOOM_3D_BONUS : 0) + S.cam.boost;
  }
  function adapterZoom() {
    if (S.cam.userZooming) return;
    // +1 de 200-600 m avant une vraie manœuvre
    const prev = S.cam.boost;
    S.cam.boost = 0;
    const ch = S.tr.mode === 'track' ? (S.tr.ch === 'leg' && S.D && S.D.leg ? S.D.leg : S.main) : null;
    if (ch && S.tr.kmShown != null) {
      const v = Math.max(S.vKmh || 50, 20) / 3.6, avant = Math.max(0.2, Math.min(0.6, v * 20 / 1000));
      const m = ch.ins.find((x, i) => i > 0 && x.sign !== 0 && x.sign !== 5 && x.sign !== 4 && ch.t.km[x.interval[0]] > S.tr.kmShown - 0.07);
      if (m && ch.t.km[m.interval[0]] - S.tr.kmShown <= avant) S.cam.boost = MANEUVER_BOOST;
    }
    const z = Math.max(5, Math.min(19, zoomAuto() + S.cam.offset)), t = now();
    if (S.cam.zoomTarget === null || prev !== S.cam.boost || (Math.abs(z - S.cam.zoomTarget) > ZOOM_DEADBAND && t - S.cam.lastZoomMs > ZOOM_MIN_MS)) {
      S.cam.zoomTarget = z; S.cam.lastZoomMs = t; lancerImage();
    }
  }
  // Centre de la carte placé devant le curseur, dans l'axe de la caméra
  function centreDevant(ll, dt) {
    const gl = S.ctx.map.gl, c = gl.getContainer();
    const want = (S.vKmh !== null && S.vKmh < 8) ? 0 : (reglage.vue() === '3d' ? 0.32 : 0.2);
    S.cam.lookK += (want - S.cam.lookK) * (1 - Math.exp(-(dt || 16) / 800));
    if (Math.abs(want - S.cam.lookK) < 0.001) S.cam.lookK = want;
    const off = Math.min(c.clientWidth, c.clientHeight) * S.cam.lookK;
    if (!off) return ll;
    const hDeg = reglage.vue() !== 'nord' ? S.cam.bearing : S.arrow;
    const cosLat = Math.cos(ll.lat * Math.PI / 180), h = hDeg * Math.PI / 180;
    const d = off * 156543.03392 * cosLat / Math.pow(2, gl.getZoom());
    return { lat: ll.lat + d * Math.cos(h) / 111320, lng: ll.lng + d * Math.sin(h) / (111320 * cosLat) };
  }
  function cheminActif() { return S.tr.ch === 'leg' && S.D && S.D.leg ? S.D.leg : S.main; }

  function lancerImage() { if (S && !S.raf) { S.lastT = 0; S.raf = requestAnimationFrame(image); } }
  function image(t) {
    if (!S) return;
    S.raf = null;
    const dt = S.lastT ? Math.min(t - S.lastT, 100) : 16; S.lastT = t;
    const tr = S.tr;
    let k = 1, bouge = false, look = null;
    if (tr.mode === 'track' && tr.kmShown != null) {
      const ch = cheminActif();
      const since = t - tr.tFix, pred = since < PREDICT_MAX_MS;
      const kmPred = tr.kmFix + tr.kmSpeed * Math.min(since, PREDICT_MAX_MS);
      const adv = tr.kmShown + (pred ? tr.kmSpeed * dt : 0);
      let next = adv + (kmPred - adv) * (1 - Math.exp(-dt / KM_TAU));
      if (next < tr.kmShown) next = tr.kmShown;
      next = Math.min(next, ch.t.totalKm);
      bouge = next - tr.kmShown > 1e-6;
      tr.kmShown = next;
      const p = pointA(ch, next);
      let ll = { lat: p[0], lng: p[1] };
      if (tr.blendFrom) {
        const b = (t - tr.blendT0) / BLEND_MS;
        if (b >= 1) tr.blendFrom = null;
        else { const e = b * (2 - b); ll = { lat: tr.blendFrom.lat + (ll.lat - tr.blendFrom.lat) * e, lng: tr.blendFrom.lng + (ll.lng - tr.blendFrom.lng) * e }; bouge = true; }
      }
      S.shown = ll;
      const vms = Math.max(0, S.vKmh || 0) / 3.6;
      S.headingTarget = cap(ch, next, Math.max(0.005, Math.min(0.015, vms * 0.4 / 1000))); S.headingTau = 100;
      const ahead = next + Math.max(0.1, Math.min(0.25, vms * 5 / 1000));
      look = ahead < ch.t.totalKm - 0.005 ? pointA(ch, ahead) : null;
      if (ch === S.main) effacerTrace(next);
    } else if (tr.from && tr.to) {
      k = Math.min((t - tr.t0) / tr.dur, 1);
      S.shown = { lat: tr.from.lat + (tr.to.lat - tr.from.lat) * k, lng: tr.from.lng + (tr.to.lng - tr.from.lng) * k };
    }
    const dh = delta(S.arrow, S.headingTarget);
    S.arrow = (((S.arrow + dh * (1 - Math.exp(-dt / S.headingTau))) % 360) + 360) % 360;
    let camBouge = false;
    const gl = S.ctx.map.gl;
    if (S.shown && S.follow && !S.overview && !S.cam.touch && !gl.isZooming()) {
      const kc = 1 - Math.exp(-dt / 300), vue = reglage.vue();
      const wantB = vue === 'nord' ? 0 : (look ? azimut([S.shown.lat, S.shown.lng], look) : S.arrow);
      const wantP = vue === '3d' ? PITCH_3D : 0;
      const db = delta(S.cam.bearing, wantB), dp = wantP - S.cam.pitch;
      S.cam.bearing = (((S.cam.bearing + db * kc) % 360) + 360) % 360;
      S.cam.pitch += dp * kc;
      if (Math.abs(db) < 0.2) S.cam.bearing = wantB;
      if (Math.abs(dp) < 0.2) S.cam.pitch = wantP;
      camBouge = Math.abs(db) >= 0.2 || Math.abs(dp) >= 0.2;
      let z = gl.getZoom();
      if (S.cam.zoomTarget !== null && !S.cam.userZooming) {
        const dz = S.cam.zoomTarget - z;
        if (Math.abs(dz) > 0.005) { z = z + dz * (1 - Math.exp(-dt / (S.cam.trans ? 350 : 1200))); camBouge = true; }
        else z = S.cam.zoomTarget;
      }
      const lk = S.cam.lookK;
      let centre = centreDevant(S.shown, dt);
      if (S.cam.lookK !== lk) camBouge = true;
      if (S.cam.trans) {
        const u = Math.min(1, (t - S.cam.trans.t0) / TRANS_MS), e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
        centre = { lat: S.cam.trans.from.lat + (centre.lat - S.cam.trans.from.lat) * e, lng: S.cam.trans.from.lng + (centre.lng - S.cam.trans.from.lng) * e };
        if (u >= 1) S.cam.trans = null; else camBouge = true;
      }
      S.rotating = true;
      gl.jumpTo({ center: [centre.lng, centre.lat], zoom: z, bearing: S.cam.bearing, pitch: S.cam.pitch });
      S.rotating = false;
    }
    majCurseur();
    if (k < 1 || bouge || Math.abs(dh) > 0.3 || camBouge) S.raf = requestAnimationFrame(image);
  }
  function effacerTrace(km) {
    const ctx = S.ctx;
    if (!ctx.traceLine || !ctx.traceCoords) return;
    if (!reglage.effacer() || S.D) { if (S.eraseKm !== -1) { ctx.traceLine.setLatLngs(ctx.traceCoords); S.eraseKm = -1; } return; }
    const t = performance.now();
    if (S.eraseKm >= 0 && Math.abs(km - S.eraseKm) < 0.025 && t - S.eraseT < 1500) return;
    if (t - S.eraseT < 250) return;
    S.eraseKm = km; S.eraseT = t;
    const K = S.main.t.km; let j = K.findIndex((x) => x > km); if (j < 0) j = K.length - 1;
    const p = pointA(S.main, km);
    ctx.traceLine.setLatLngs([[p[0], p[1]]].concat(ctx.traceCoords.slice(j)));
  }
  // Fix collé à un chemin : nouvelle référence pour la prédiction le long de la ligne
  function suivreChemin(ch, km) {
    const tr = S.tr, t = performance.now();
    tr.t0 = t;
    tr.kmSpeed = Math.max(0, S.vKmh || 0) / 3600000;
    if (tr.mode !== 'track' || tr.ch !== ch || tr.kmShown === null || Math.abs(km - tr.kmShown) > 0.3) {
      tr.blendFrom = S.shown ? { ...S.shown } : null; tr.blendT0 = t; tr.kmShown = km;
    }
    tr.mode = 'track'; tr.ch = ch; tr.kmFix = km; tr.tFix = t;
    lancerImage();
  }
  function suivreLibre(p) {
    const tr = S.tr, t = performance.now();
    tr.dur = Math.min(Math.max(t - tr.t0, 250), 2000); tr.t0 = t;
    tr.mode = 'free'; tr.kmShown = null; tr.blendFrom = null;
    tr.from = S.shown || { lat: p[0], lng: p[1] }; tr.to = { lat: p[0], lng: p[1] };
    if (E.hav([tr.from.lat, tr.from.lng], p) > 0.3) tr.from = tr.to;
    lancerImage();
  }

  /* ----------------------------------- Vue ----------------------------------- */
  const VUES = ['cap', '3d', 'nord'];
  const vue = () => reglage.vue();
  function changerVue(v) {
    v = v || VUES[(VUES.indexOf(vue()) + 1) % VUES.length];
    ls.set('vue', v);
    majBoutonVue();
    if (S) { S.cam.zoomTarget = null; reprendreSuivi(); adapterZoom(); }
    return v;
  }
  function majBoutonVue() { if (S && S.ctx.onVue) S.ctx.onVue(vue()); }
  // Recadrer : trajet restant, puis jusqu'à la prochaine étape (le bouton de position revient au suivi)
  function recadrer() {
    if (!S) return null;
    S.overview = S.overview === 'trip' ? 'next' : 'trip';
    pauseSuivi(true);
    const ch = S.main, km0 = S.along;
    let km1 = ch.t.totalKm, label = 'trajet restant';
    if (S.overview === 'next') {
      const e = S.etapes.find((x) => !x.passee && !x.pass && x.km > km0 + 0.05);
      if (e) { km1 = e.km; label = e.charge ? 'prochaine recharge' : 'prochaine étape'; } else label = "jusqu'à l'arrivée";
    }
    const pts = [];
    for (let i = 0; i < ch.t.pts.length; i++) if (ch.t.km[i] >= km0 - 0.01 && ch.t.km[i] <= km1 + 0.01) pts.push([ch.t.pts[i][0], ch.t.pts[i][1]]);
    if (S.shown) pts.push([S.shown.lat, S.shown.lng]);
    if (S.D && S.D.leg) S.D.leg.t.pts.forEach((q) => pts.push([q[0], q[1]]));
    S.ctx.map.gl.easeTo({ bearing: 0, pitch: 0, duration: 300 });
    S.cam.bearing = 0; S.cam.pitch = 0;
    if (pts.length) setTimeout(() => S && S.ctx.map.fitBounds(LW.latLngBounds(pts), { padding: [60, 60] }), 320);
    return label;
  }

  /* ---------------------------------- Fix GPS ---------------------------------- */
  function surFix(p, vitesse, capGps, acc) {
    if (!S) return;
    if (acc && acc > MAX_ACCURACY_M && S.lastP) { etatCurseur('poor'); S.acc = acc; precision(acc); return; }
    S.acc = acc || 0;
    const veh1 = S.veh ? Object.assign({}, S.veh, { facteur: 1 }) : null;
    let dKm = 0;
    const t = now();
    if (S.lastP) {
      dKm = E.hav(S.lastP, p);
      if (dKm < 1) S.nav.odoKm += dKm; else dKm = 0;
      if (!(vitesse >= 0) && S.lastFixT && t > S.lastFixT) vitesse = dKm * 1000 / ((t - S.lastFixT) / 1000);
    }
    S.lastP = p; S.lastFixT = t;
    if (vitesse >= 0) S.vKmh = S.vKmh == null ? vitesse * 3.6 : S.vKmh + (vitesse * 3.6 - S.vKmh) * 0.5;
    const prM = projeter(S.main, p, S.idx);
    const D = S.D;
    let energieAjoutee = false, piste = null;

    if (D) {
      if (D.leg && !S.busy) {
        const pl = projeter(D.leg, p, D.legIdx || 0);
        D.legDist = pl.dist; D.legIdx = pl.i;
        if (pl.dist <= LEG_LEAVE_KM && pl.km > (D.legKm || 0)) {
          if (pl.km - (D.legKm || 0) < 2) S.nav.mOdo += enAt(D.leg, pl.km) - enAt(D.leg, D.legKm || 0);
          D.legKm = pl.km; energieAjoutee = true;
        }
        if (pl.dist <= ON_KM && D.phase !== 'stop') piste = ['leg', D.legKm];
        if (pl.dist > LEG_LEAVE_KM && !S.sim) {
          if (!D.legOffSince) D.legOffSince = now();
          else if (now() - D.legOffSince > REROUTE_S * 1000) {
            D.legOffSince = 0;
            if (D.phase === 'back') calculerRetour(p, 'nouvel écart'); else if (D.phase === 'go') allerVers(D.target, p);
          }
        } else D.legOffSince = 0;
      }
      if ((D.phase === 'back' || (D.phase === 'stop' && !D.target)) && prM.dist < OFF_KM && prM.km >= D.startKm - 0.3) {
        if (D.rejoinAcc == null) D.rejoinAcc = prM.km;
        else if (prM.km - D.rejoinAcc >= REJOIN_CONFIRM_KM) { finDetour(prM); piste = ['main', S.along]; }
      } else if (S.D) S.D.rejoinAcc = null;
      if (S.D && S.D.phase === 'go' && S.D.target) {
        const reste = S.D.leg ? S.D.leg.t.totalKm - (S.D.legKm || 0) : Infinity;
        if (reste <= ARRIVE_KM || E.hav(p, [S.D.target.lat, S.D.target.lng]) <= ARRIVE_KM) {
          S.D.phase = 'stop'; S.D.stopMs = now();
          dire('Vous êtes arrivé. Touchez Reprendre la route pour rejoindre votre trace.');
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
        S.offSince = 0; S.prompt = false;
        if (prM.dist < ON_KM || S.tr.mode === 'track') piste = ['main', Math.max(S.along, prM.km)];
      } else {
        if (!S.offSince) S.offSince = now();
        else if (now() - S.offSince > OFF_S * 1000 && !S.busy && !S.prompt) {
          const mode = S.ctx.horsTrace === 'rejoindre' ? 'auto' : (S.ctx.horsTrace || reglage.horsTrace());
          S.offSince = 0;
          if (mode === 'auto') { dire('Vous avez quitté votre trace.'); rejoindre('écart à la trace'); }
          else if (mode === 'ask') { S.prompt = true; dire('Vous avez quitté votre trace.'); }
          else if (mode === 'recalculer' && S.ctx.onHorsTrace) S.ctx.onHorsTrace(p);
        }
      }
    }
    if (!energieAjoutee && veh1 && dKm > 0) S.nav.mOdo += dKm * E.consoA(veh1, S.vKmh || 50) / 100;

    // Affichage : collé au chemin suivi, sinon position GPS
    if (piste) { suivreChemin(piste[0], piste[1]); etatCurseur('track'); }
    else {
      suivreLibre(p);
      etatCurseur(D ? 'track' : 'off');
      if (capGps != null && isFinite(capGps) && vitesse > 1) { S.headingTarget = capGps; S.headingTau = 300; }
    }
    precision(S.acc);
    adapterZoom();
    rendre(p, vitesse);
    sauver(false);
  }

  function passerEtapes() {
    S.etapes.forEach((e) => {
      if (e.passee || e.km > S.along + 0.03) return;
      e.passee = true;
      S.nav.passes.push([e.lat, e.lng]);
      if (e.charge && S.veh) {
        S.nav.prior = facteur().ratio;
        S.nav.releves = [];
        S.nav.ref = { soc: e.charge.dep, m: S.nav.mOdo };
      }
      sauver(true);
    });
  }

  /* ---------------------------------- Détours ---------------------------------- */
  function posActuelle() { return S.lastP || pointA(S.main, S.along); }
  async function route(a, b) {
    const gh = await S.ctx.calculer([{ lat: a[0], lng: a[1] }, { lat: b[0], lng: b[1] }]);
    return chemin(gh.paths[0], S.veh);
  }
  function commencer(state) {
    S.D = Object.assign({ legKm: 0, legIdx: 0, rejoinAcc: null, legOffSince: 0, offline: false }, state);
    S.offSince = 0; S.prompt = false;
    if (S.ctx.map.closePopup) S.ctx.map.closePopup();
  }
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
    } finally { if (S) { S.busy = false; dessinerDetour(); sauver(true); rendre(posActuelle()); } }
  }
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
    dessinerDetour(); sauver(true); rendre(from);
  }
  function rejoindre(why) {
    if (!S) return;
    S.prompt = false;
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
    S.annonces = new Set(); S.simLeg = null;
    if (D && D.phase === 'back') dire('Vous avez rejoint votre trace.');
    sauver(true);
  }
  function annulerDetour() {
    if (!S) return;
    if (S.prompt && !S.D) { rejoindre('proposé'); return; }
    if (!S.D) return;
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
  function opacite(v) { if (S && S.legLayer) S.legLayer.setStyle({ opacity: v * 0.95 }); }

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
  function releve(soc, source) {
    if (!S || !S.veh) return;
    const nav = S.nav, last = nav.releves[nav.releves.length - 1];
    const prevu = socMaintenant();
    const recharge = soc >= prevu + CHARGE_JUMP && (!last || soc >= last.soc + CHARGE_JUMP);
    nav.annul = { releves: nav.releves.slice(), ref: Object.assign({}, nav.ref), prior: nav.prior };
    if (recharge) { nav.prior = facteur().ratio; nav.releves = []; }
    else if (source === 'obd' && last && nav.odoKm - last.odo < OBD_MIN_KM) { nav.ref = { soc, m: nav.mOdo }; rendre(posActuelle()); return; }
    nav.releves.push({ soc, m: nav.mOdo, odo: nav.odoKm, t: now() });
    nav.ref = { soc, m: nav.mOdo };
    sauver(true); rendre(posActuelle());
  }
  function annulerReleve() {
    if (!S || !S.nav.annul) return false;
    Object.assign(S.nav, S.nav.annul); S.nav.annul = null;
    sauver(true); rendre(posActuelle());
    return true;
  }
  // SoC prévu à l'arrivée au km `km` de la trace (recharges prévues entre-temps comprises), + `extraKm` à plat (détour vers une borne)
  function socAuKm(km, extraKm = 0) {
    if (!S || !S.veh || !S.main.en1) return null;
    const f = facteur().ratio, batt = S.veh.battKwh, D = S.D;
    const depart = D ? (D.rejoinKm != null ? D.rejoinKm : D.startKm) : S.along;
    let soc = socMaintenant(), km0 = depart;
    if (D) {
      let att = 0;
      if (D.leg) att += enAt(D.leg, D.leg.t.totalKm) - enAt(D.leg, D.legKm);
      if (D.phase !== 'back' && D.backEstKm) att += D.backEstKm * S.veh.conso90 / 100;
      soc -= att * f / batt * 100;
    }
    S.etapes.filter((e) => e.charge && !e.passee && e.km > km0 - 0.05 && e.km < km - 0.05).forEach((e) => {
      soc = e.charge.dep; km0 = e.km;
    });
    return soc - (enAt(S.main, km) - enAt(S.main, km0) + extraKm * S.veh.conso90 / 100) * f / batt * 100;
  }
  // Secondes d'ici au km de la trace (détour, recharges prévues entre-temps comprises)
  function secondesJusque(km) {
    if (!S) return 0;
    const D = S.D, depart = D ? (D.rejoinKm != null ? D.rejoinKm : D.startKm) : S.along;
    let s = Math.max(0, secAt(S.main, km) - secAt(S.main, depart));
    if (D) {
      if (D.leg) s += Math.max(0, D.leg.t.totalS - secAt(D.leg, D.legKm));
      if (D.phase !== 'back' && D.backEstKm) s += D.backEstKm / 50 * 3600;
    }
    S.etapes.filter((e) => e.charge && !e.passee && e.km > depart - 0.05 && e.km < km - 0.05).forEach((e) => { s += (e.charge.min + 4) * 60; });
    return s;
  }

  /* ---------------------------------- Affichage ---------------------------------- */
  function rendre(p, vitesse) {
    if (!S) return;
    const { main, D } = S;
    const ralliement = D ? (D.rejoinKm != null ? D.rejoinKm : D.startKm) : S.along;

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
    $('manText').textContent = (horsTrace || S.prompt) ? 'Hors itinéraire…' : (ins.text || '');
    $('manText').classList.toggle('offroute', !!(horsTrace || S.prompt));
    const man = $('maneuver');
    man.classList.toggle('near', dKm <= 0.2); man.classList.toggle('mid', dKm > 0.2 && dKm <= 1);

    const resteS = secondesJusque(main.t.totalKm);
    let resteKm = Math.max(0, main.t.totalKm - ralliement);
    if (D) { if (D.leg) resteKm += Math.max(0, D.leg.t.totalKm - D.legKm); if (D.phase !== 'back' && D.backEstKm) resteKm += D.backEstKm; }
    $('etaTime').textContent = fmtHeure(new Date(now() + resteS * 1000));
    $('remKm').textContent = fmtDist(resteKm);

    const aVenir = S.etapes.filter((e) => e.charge && !e.passee && e.km >= ralliement - 0.05);
    const pill = $('socPill'), ns = $('nextStop');
    if (S.veh && main.en1) {
      const socNow = socMaintenant(), prochaine = aVenir[0];
      const socCible = prochaine ? socAuKm(prochaine.km) : socAuKm(main.t.totalKm);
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

    const bar = $('detourBar');
    if (D || S.prompt) {
      bar.hidden = false;
      const nom = D && D.target ? D.target.nom : '';
      const reste = D && D.leg ? fmtDist(Math.max(0, D.leg.t.totalKm - D.legKm)) : '';
      $('detourText').textContent = !D ? 'Vous avez quitté votre trace.'
        : S.busy ? 'Calcul de l\'itinéraire…'
        : D.phase === 'go' ? `↪ Détour vers ${nom}${reste ? ' · ' + reste : ''}`
        : D.phase === 'stop' ? `Arrivé à ${nom}`
        : `↩ Retour vers la trace (km ${Math.round(D.rejoinKm || 0)})${reste ? ' · ' + reste : ''}`;
      $('detourAct').textContent = !D ? 'Rejoindre' : D.phase === 'stop' ? 'Reprendre la route' : D.phase === 'go' ? 'Revenir à la trace' : 'Masquer';
      $('detourAct').hidden = !!(D && S.busy);
    } else bar.hidden = true;

    if (!D) marquerTimeline(k);
    annoncer(ins, cle, dKm, vitesse);
    if (S.ctx.onRendu) S.ctx.onRendu();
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
        li.innerHTML = `<span class="bolt">⚡</span><span></span><span class="km"></span>`;
        li.children[1].textContent = `Recharge : ${it.charge.nom} — de ${Math.round(it.charge.charge.arr)} à ${Math.round(it.charge.charge.dep)} % (≈ ${Math.round(it.charge.charge.min)} min)`;
      } else {
        li.dataset.k = it.j;
        li.innerHTML = `${imgIcone(it.ins.sign, it.j === 0)}<span></span><span class="km"></span>`;
        li.children[li.children.length - 2].textContent = it.ins.text || '';
      }
      li.onclick = () => { const p = pointA(S.main, it.km); pauseSuivi(false); S.ctx.map.setView([p[0], p[1]], 16); };
      ul.appendChild(li);
    });
  }
  // Instructions restantes, distance depuis la position (la prochaine en tête, colorée à l'approche)
  function marquerTimeline(k) {
    const kmMan = S.main.t.km[(S.main.ins[k] || { interval: [0] }).interval[0]];
    let premier = true, n = 0;
    document.querySelectorAll('#timeline li').forEach((li) => {
      const km = +li.dataset.km;
      const cache = li.dataset.k != null ? +li.dataset.k < k : km < Math.min(kmMan, S.along) - 0.2;
      li.hidden = cache;
      if (cache || n++ > 40) return;
      const d = Math.max(0, km - S.along);
      li.querySelector('.km').textContent = fmtDist(d);
      li.classList.toggle('next', premier && li.dataset.k != null);
      li.classList.toggle('near', premier && d <= 0.2); li.classList.toggle('mid', premier && d > 0.2 && d <= 1);
      if (li.dataset.k != null) premier = false;
    });
  }

  /* ---------------------------------- Voix ---------------------------------- */
  const voixActive = () => reglage.voix();
  function majVoix() { const b = $('voiceBtn'); if (b) b.textContent = voixActive() ? '🔊 Voix activée' : '🔇 Voix coupée'; }
  function basculerVoix(v) {
    ls.set('voix', v != null ? !!v : !voixActive()); majVoix();
    if (!voixActive() && 'speechSynthesis' in global) speechSynthesis.cancel();
    else dire('Annonces vocales activées.');
  }
  function dire(txt) {
    if (!voixActive() || !('speechSynthesis' in global)) return;
    const u = new SpeechSynthesisUtterance(txt); u.lang = 'fr-FR';
    const v = speechSynthesis.getVoices().find((x) => /^fr/i.test(x.lang));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  }
  function annoncer(ins, cle, dKm, vitesse) {
    if (!ins || cle === 'm' || ins.pass) return;
    const v = vitesse && vitesse > 0 ? vitesse * 3.6 : 50;
    const loin = v > 80 ? 2 : v > 50 ? 1 : 0.4, proche = Math.max(0.06, v / 3.6 * 12 / 1000);
    const txt = ins.text || '';
    if (dKm <= proche && !S.annonces.has(cle + 'p')) { S.annonces.add(cle + 'p'); S.annonces.add(cle + 'l'); dire(txt); }
    else if (dKm <= loin && dKm > proche * 2 && !S.annonces.has(cle + 'l')) { S.annonces.add(cle + 'l'); dire(`Dans ${fmtDist(dKm).replace(',', ' virgule ')}, ${txt}`); }
  }

  /* --------------------------------- Simulation --------------------------------- */
  // Roule sur le tracé (et sur le détour) à la vitesse choisie, avec un léger bruit GPS ; reprend où elle s'est arrêtée
  function simuler() {
    if (!S) return false;
    if (S.sim) {
      clearInterval(S.sim); S.sim = null; S.simResume = S.along;
      demarrerGps();
      return false;
    }
    if (S.watch != null) { navigator.geolocation.clearWatch(S.watch); S.watch = null; }
    S.follow = true; S.overview = null; $('recenterHint').hidden = true;
    const TICK = 300;
    let km = S.simResume != null && S.simResume < S.main.t.totalKm - 0.05 ? S.simResume : S.along, arret = 0;
    S.simKm = km;
    S.sim = setInterval(() => {
      if (!S || S.busy) return;
      const pas = reglage.simVitesse() * TICK / 3600000;
      const D = S.D;
      let p;
      if (D && D.phase === 'stop') { if (++arret > 7) { arret = 0; reprendre(); } return; }
      if (D && D.leg) {
        if (S.simLeg !== D.leg) { S.simLeg = D.leg; S.simLegKm = 0; }
        S.simLegKm = Math.min(D.leg.t.totalKm, S.simLegKm + pas);
        if (D.phase === 'back' && S.simLegKm >= D.leg.t.totalKm) { S.simKm = Math.min(S.main.t.totalKm, (D.rejoinKm || 0) + pas); p = pointA(S.main, S.simKm); }
        else p = pointA(D.leg, S.simLegKm);
      } else {
        if (D && D.offline) { S.simKm = D.rejoinKm || S.simKm; }
        S.simKm += pas;
        if (S.simKm >= S.main.t.totalKm) { clearInterval(S.sim); S.sim = null; S.simResume = 0; surFix(pointA(S.main, S.main.t.totalKm), 0, null, 6); demarrerGps(); if (S.ctx.onSim) S.ctx.onSim(false); return; }
        p = pointA(S.main, S.simKm);
      }
      const j = () => (Math.random() - 0.5) * 8 / 111195;
      surFix([p[0] + j(), p[1] + j() / Math.cos(p[0] * Math.PI / 180)], reglage.simVitesse() / 3.6, null, 6);
    }, TICK);
    return true;
  }
  function vitesseSim() {
    const v = SIM_SPEEDS[(SIM_SPEEDS.indexOf(reglage.simVitesse()) + 1) % SIM_SPEEDS.length];
    ls.set('simVitesse', v);
    return v;
  }

  global.LWB.rouler = {
    demarrer, arreter, recentrer, recadrer, simuler, vitesseSim, simActive: () => !!(S && S.sim), basculerVoix, changerVue, vue, reglage,
    detourVers, rejoindre, annulerDetour, releve, annulerReleve, opacite,
    corrigerSoc: (v) => releve(v, 'manuel'),
    actif: () => !!S, socNow: () => (S ? S.socNow : null), enDetour: () => !!(S && S.D),
    restantes: () => (S ? S.etapes.filter((e) => !e.passee && e.km > S.along + 0.2) : []),
    facteurAppris: () => (S && S.veh ? facteur() : null),
    position: () => (S ? posActuelle() : null),
    // Pour les listes Bornes et Trajet
    etat: () => (S ? { km: S.D ? (S.D.rejoinKm != null ? S.D.rejoinKm : S.D.startKm) : S.along, totalKm: S.main.t.totalKm, etapes: S.etapes, veh: S.veh, enDetour: !!S.D } : null),
    socAuKm, secondesJusque, kmSurTrace: (lat, lng) => (S ? projeter(S.main, [lat, lng]) : null),
    centrerSur: (lat, lng, z) => { if (!S) return; pauseSuivi(false); S.ctx.map.setView([lat, lng], z || 15); },
  };
})(window);
