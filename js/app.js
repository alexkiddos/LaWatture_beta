/* ============================================================================
   app.js — coquille de la beta : carte, feuille, modes, trajet partagé
   Modes (adresse #…) : express (accueil) · tracer · recharge · rouler
   Un seul objet « trajet », gardé dans IndexedDB (base LWB), lu et enrichi
   par chaque mode :
   { dest, depart (null = ma position), departPos, vias[], options, gh,
     socDepart, rc (réglages + bornes imposées / évitées), importe,
     ghBase + arretsRoute (itinéraire recalculé via les bornes, en route), etat, ts }
   ========================================================================== */
(function (global) {
  'use strict';
  const { ls, idb, vehicules: V, energie: E, routage: R, rouler: NAV, bornes: B, plan: P, importer: I, obd: OBD } = global.LWB;
  const LW = global.LW;
  const $ = (id) => document.getElementById(id);
  const esc = global.LWC.escapeHtml;
  const DEBUG = /[?&]debug=1/.test(location.search);
  const MODES = ['express', 'tracer', 'recharge', 'rouler'];

  /* ------------------------------ Utilitaires ------------------------------ */
  let toastT = null;
  function toast(msg, kind) {
    const el = $('toast');
    el.textContent = msg; el.className = 'toast show' + (kind ? ' ' + kind : '');
    clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), Math.min(8000, 2500 + msg.length * 40));
  }
  const fmtMin = (m) => { m = Math.round(m); const h = Math.floor(m / 60); return h ? `${h} h ${String(m % 60).padStart(2, '0')}` : `${m} min`; };
  const fmtDuree = (s) => fmtMin(s / 60);
  const fmtKm = (km) => km >= 100 ? `${Math.round(km)} km` : `${km.toFixed(1).replace('.', ',')} km`;
  const fmtEuro = (v) => v > 0.01 ? `${Math.ceil(v)} €` : '0 €';
  const pct = (v) => `${Math.round(v)} %`;

  /* --------------------------------- Carte -------------------------------- */
  const sheet = $('sheet'), handle = $('sheetHandle'), pinned = $('sheetPinned');
  const landscape = global.matchMedia('(orientation: landscape) and (min-width: 560px)');
  let map = null;
  const sheetCtl = LW.sheet({
    el: sheet, handles: [handle, $('sheetBuffer')], body: $('sheetBody'), landscape, initial: 'mid',
    map: () => map,
    heights: () => {
      const vh = global.innerHeight;
      return { low: handle.offsetHeight + pinned.offsetHeight + 8, mid: Math.round(vh * 0.5), high: Math.max(vh - 4, 0) };
    },
    noDrag: 'input, .stepper, .segmented, .alts',
    onTap: (st) => { const o = ['low', 'mid', 'high']; sheetCtl.set(o[(o.indexOf(st) + 1) % 3]); },
  });
  map = LW.map('map', { minZoom: 2, maxZoom: 19 });
  global.LWB.carte = map;
  sheetCtl.refresh();
  requestAnimationFrame(() => { map.invalidateSize(); map.fitBounds(LW.latLngBounds([41.3, -5.2], [51.1, 9.6]), { padding: [10, 10] }); });

  const altLayer = LW.geojson({ id: 'alts', before: 'top', z: 380, layers: [
    { type: 'line', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#8B8B93', 'line-width': 14, 'line-opacity': 0 } },
    { type: 'line', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#8B8B93', 'line-width': 5, 'line-opacity': 0.75 } }] });
  const routeLine = LW.polyline([], { id: 'route', before: 'top', z: 400, color: '#0B72E7', weight: 6, opacity: ls.get('opacite', 1) });
  const tollLine = LW.polyline([], { id: 'peage', before: 'top', z: 420, color: '#E0218A', weight: 4 });
  const cercles = () => [
    { type: 'circle', paint: { 'circle-radius': ['+', ['get', 'r'], 8], 'circle-opacity': 0, 'circle-stroke-opacity': 0 } },
    { type: 'circle', paint: { 'circle-radius': ['get', 'r'], 'circle-color': ['get', 'c'], 'circle-opacity': 0.95, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1 } }];
  const bornesLayer = LW.geojson({ id: 'bornes', before: 'top', z: 460, layers: cercles() });
  let mStart = null, mEnd = null, viaMarkers = [], stopMarkers = [];
  const FC = (features) => ({ type: 'FeatureCollection', features });

  // Boutons de carte : position / recentrer ; en route : recadrer, orientation, simulation (+ vitesse)
  const btnCarte = {};
  const LIB_VUE = { cap: 'CAP', '3d': '3D', nord: 'N' };
  map.addControl(LW.control('topright', () => {
    const g = LW.el('div', 'maplibregl-ctrl-group nav-ctrl');
    const b = LW.el('a', 'map-btn', g);
    b.title = 'Ma position / reprendre le suivi'; b.setAttribute('aria-label', b.title);
    b.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>';
    b.onclick = (e) => { e.stopPropagation(); if (mode === 'rouler') NAV.recentrer(); else if (derniereFix) map.setView(derniereFix, 14); else maPosition().then((p) => map.setView(p, 14)).catch(() => toast('Position introuvable.', 'error')); };
    const r = LW.el('a', 'map-btn', g);
    r.title = 'Recadrer : itinéraire entier (en route : trajet restant, puis jusqu\'à la prochaine étape)'; r.setAttribute('aria-label', r.title);
    r.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>';
    r.onclick = (e) => { e.stopPropagation(); if (mode === 'rouler') { const l = NAV.recadrer(); if (l) toast('Vue : ' + l + '. Touchez ◎ pour reprendre le suivi.'); } else cadrer(); };
    const v = btnCarte.vue = LW.el('a', 'map-btn small-txt rouler-only', g);
    v.title = 'Orientation : cap en haut, 3D, nord en haut'; v.setAttribute('aria-label', v.title);
    v.onclick = (e) => { e.stopPropagation(); NAV.changerVue(); };
    const s = btnCarte.sim = LW.el('a', 'map-btn rouler-only', g);
    s.title = 'Simuler le trajet sur la trace'; s.setAttribute('aria-label', s.title);
    s.innerHTML = '<svg viewBox="0 0 24 24"><path d="M13 6l6 6-6 6M5 6l6 6-6 6"/></svg>';
    s.onclick = (e) => { e.stopPropagation(); basculerSimulation(); };
    const sv = btnCarte.simV = LW.el('a', 'map-btn small-txt rouler-only', g);
    sv.title = 'Vitesse de simulation (km/h) : appui pour changer'; sv.hidden = true;
    sv.onclick = (e) => { e.stopPropagation(); sv.textContent = NAV.vitesseSim(); majReglagesUI(); };
    majBoutonsCarte();
    return g;
  }));
  function majBoutonsCarte() {
    if (btnCarte.vue) btnCarte.vue.textContent = LIB_VUE[NAV.vue()] || 'CAP';
    const on = NAV.simActive();
    if (btnCarte.sim) btnCarte.sim.classList.toggle('sim-on', on);
    if (btnCarte.simV) { btnCarte.simV.hidden = !on; btnCarte.simV.textContent = NAV.reglage.simVitesse(); }
    if ($('simBtn')) $('simBtn').textContent = on ? '■ Arrêter la simulation' : '▶ Simuler le trajet';
  }
  function basculerSimulation() {
    if (mode !== 'rouler') return;
    const on = NAV.simuler();
    if (on) { sheetCtl.set('low'); toast(`Simulation à ${NAV.reglage.simVitesse()} km/h (touchez la vitesse pour la changer).`); }
    majBoutonsCarte();
  }
  // Transparence de la trace et du détour
  LW.opacityControl(map, 'topright', (v) => { routeLine.setStyle({ opacity: v }); NAV.opacite(v); ls.set('opacite', v); }, ls.get('opacite', 1));

  // Fond de carte : LaWatture (jour / nuit) <-> OpenStreetMap avec points d'intérêt
  map.addControl(LW.control('topright', () => {
    const g = LW.el('div', 'maplibregl-ctrl-group');
    const b = LW.el('a', 'map-btn', g);
    b.title = 'Fond de carte : LaWatture / OpenStreetMap (commerces, services)'; b.setAttribute('aria-label', b.title);
    b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2z"/><path d="M9 4v14M15 6v14"/></svg>';
    const maj = () => { b.style.color = map.getFond() === 'osm' ? 'var(--accent)' : ''; };
    b.onclick = (e) => { e.stopPropagation(); map.setFond(map.getFond() === 'osm' ? 'lawatture' : 'osm'); };
    map.on('fondchange', (e) => { maj(); if (e.fond === 'osm') toast('Fond OpenStreetMap : zoomez sur une ville, touchez un commerce ou un service.'); });
    setTimeout(maj, 0);
    return g;
  }));
  // Point d'intérêt touché (fond OpenStreetMap)
  map.on('poiclick', (e) => {
    const nom = e.name || e.type || "Point d'intérêt";
    const el = document.createElement('div');
    el.className = 'st-pop';
    el.innerHTML = '<b></b><small></small><div class="acts"></div>';
    el.querySelector('b').textContent = nom;
    el.querySelector('small').textContent = e.name && e.type ? e.type : '';
    const btn = (txt, fn) => { const x = document.createElement('button'); x.type = 'button'; x.textContent = txt; x.onclick = () => { map.closePopup(); fn(); }; el.querySelector('.acts').appendChild(x); };
    const p = { nom, lat: e.latlng.lat, lng: e.latlng.lng };
    if (mode === 'rouler') btn('↪ Y aller (détour)', () => NAV.detourVers(p));
    else if (mode === 'tracer' && trajet && trajet.gh && !trajet.importe) { btn('+ Ajouter comme étape', () => ajouterVia(Object.assign({ kind: 'stop' }, p))); btn('〰️ Point de passage', () => ajouterVia(Object.assign({ kind: 'pass' }, p))); }
    else btn('Y aller', () => choisirDestination(p));
    const a = document.createElement('a'); a.className = 'pop-link'; a.textContent = '📍 Ouvrir dans l\'appli GPS'; a.href = urlGps(p.lat, p.lng); a.target = '_blank'; a.rel = 'noopener';
    el.querySelector('.acts').appendChild(a);
    LW.popup({ maxWidth: 240 }).setLatLng(e.latlng).setContent(el).openOn(map);
  });
  const urlGps = (lat, lng) => /android/i.test(navigator.userAgent) ? `geo:${lat},${lng}?q=${lat},${lng}` : /iphone|ipad/i.test(navigator.userAgent) ? `https://maps.apple.com/?daddr=${lat},${lng}` : `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
  const urlRechercheBorne = (st) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([st.op, st.adr, 'borne de recharge électrique'].filter(Boolean).join(' '))}`;

  function cadrer() {
    const path = trajet && trajet.gh && trajet.gh.paths[0];
    if (path) map.fitBounds(LW.latLngBounds(path.points.coordinates.map((c) => [c[1], c[0]])), { padding: [50, 50] });
    else if (derniereFix) map.setView(derniereFix, 13);
  }

  function dessinerTrajet(fit) {
    const path = trajet && trajet.gh && trajet.gh.paths[0];
    [mStart, mEnd, ...viaMarkers].forEach((m) => m && m.remove());
    viaMarkers = [];
    if (!path) { routeLine.remove(); tollLine.remove(); altLayer.remove(); dessinerArrets(); return; }
    const coords = path.points.coordinates.map((c) => [c[1], c[0]]);
    routeLine.setLatLngs(coords); routeLine.addTo(map);
    const p = R.peages(path, tarifs);
    tollLine.setLatLngs(p.segments); if (p.segments.length) tollLine.addTo(map); else tollLine.remove();
    // Itinéraires alternatifs (mode Tracer) : gris, touchables
    const alts = (mode === 'tracer' && trajet.gh.paths.length > 1) ? trajet.gh.paths.slice(1) : [];
    altLayer.setData(FC(alts.map((a, k) => ({ type: 'Feature', properties: { i: k + 1 }, geometry: { type: 'LineString', coordinates: a.points.coordinates.map((c) => [c[0], c[1]]) } }))));
    if (alts.length) altLayer.addTo(map); else altLayer.remove();
    const editable = mode === 'tracer' && !trajet.importe;
    const pDep = trajet.depart || null, pFin = trajet.dest;
    mStart = LW.marker(pDep ? [pDep.lat, pDep.lng] : coords[0], { html: '<div class="pt-pin pt-start">D</div>', zIndex: 3, draggable: editable }).addTo(map);
    mEnd = LW.marker(trajet.importe ? coords[coords.length - 1] : [pFin.lat, pFin.lng], { html: '<div class="pt-pin pt-end">A</div>', zIndex: 3, draggable: editable }).addTo(map);
    let nEtape = 0;
    (trajet.vias || []).forEach((v, k) => {
      const pass = v.kind === 'pass';
      if (!pass) nEtape++;
      const m = LW.marker([v.lat, v.lng], { html: pass ? '<div class="pass-pin"></div>' : `<div class="pt-pin pt-via">${nEtape}</div>`, zIndex: 4, draggable: editable }).addTo(map);
      if (editable) {
        m.on('dragend', () => deplacerPoint('via', m.getLatLng(), k));
        m.on('click', () => menuPoint('via', k, m.getLatLng()));
      }
      viaMarkers.push(m);
    });
    if (editable) {
      mStart.on('dragend', () => deplacerPoint('depart', mStart.getLatLng()));
      mEnd.on('dragend', () => deplacerPoint('dest', mEnd.getLatLng()));
      mStart.on('click', () => menuPoint('depart', 0, mStart.getLatLng()));
      mEnd.on('click', () => menuPoint('dest', 0, mEnd.getLatLng()));
    }
    dessinerArrets();
    // Cadrage après le mouvement de la feuille (la marge basse de la carte change avec elle)
    if (fit) setTimeout(cadrer, 350);
  }
  // Touché près du tracé choisi (les tracés se superposent souvent) : ajout d'une étape plutôt que changement d'itinéraire
  altLayer.on('click', (e) => {
    if (mode === 'tracer' && trajet && trajet.gh && !trajet.importe) {
      const t = E.trace(trajet.gh.paths[0]);
      let d = Infinity; for (let i = 0; i < t.pts.length; i++) d = Math.min(d, E.hav([e.latlng.lat, e.latlng.lng], t.pts[i]));
      const mPerPx = 40075016.686 * Math.cos(e.latlng.lat * Math.PI / 180) / (512 * Math.pow(2, map.getZoom()));
      if (d * 1000 < 14 * mPerPx) { popupAjout(e.latlng); return; }
    }
    const i = e.feature && e.feature.properties.i; if (i) choisirAlternative(+i);
  });

  // Arrêts recharge (plan, ou itinéraire en route) : marqueurs numérotés
  function dessinerArrets() {
    stopMarkers.forEach((m) => m.remove()); stopMarkers = [];
    const arrets = (mode === 'rouler' && trajet && trajet.arretsRoute) ? trajet.arretsRoute
      : (plan && plan.ok && planEtat === 'ok' && V.actif() && trajet && trajet.gh ? plan.arrets : []);
    arrets.forEach((a, k) => stopMarkers.push(LW.marker([a.st.lat, a.st.lon], { html: `<div class="stop-marker">⚡${k + 1}</div>`, zIndex: 6 })
      .on('click', () => popupBorne(a.st, a.pEff)).addTo(map)));
  }

  /* -------------------------------- Trajet --------------------------------- */
  let trajet = null, tarifs = new Map(), plan = null, planEtat = 'aucun';   // planEtat : aucun | chargement | ok | erreur
  const sauver = () => { if (trajet) { trajet.ts = Date.now(); idb.set('trajet', trajet); } };
  const options = () => Object.assign({ eviterPeages: false, eviterAutoroutes: false, vitesseMax: 'none' }, ls.get('options', {}));
  const rcDefaut = () => Object.assign({ arret: 10, dest: 10, pmin: 50, rayon: 3 }, ls.get('rc', {}));
  const rc = () => { if (!trajet.rc) trajet.rc = Object.assign(rcDefaut(), { forces: [], bannis: [] }); return trajet.rc; };

  let derniereFix = null;
  function maPosition(timeout = 8000) {
    return new Promise((resolve, reject) => {
      if (!('geolocation' in navigator)) { reject(new Error('Géolocalisation indisponible')); return; }
      navigator.geolocation.getCurrentPosition(
        (p) => { derniereFix = { lat: p.coords.latitude, lng: p.coords.longitude }; resolve(derniereFix); },
        (e) => (derniereFix ? resolve(derniereFix) : reject(e)),
        { enableHighAccuracy: true, timeout, maximumAge: 60000 });
    });
  }
  const pointDepart = () => trajet.depart || trajet.departPos;
  // km le long de l'itinéraire actuel du point le plus proche de p
  function kmSurTrace(t, p) {
    let best = 0, d = Infinity;
    for (let i = 0; i < t.pts.length; i += 2) { const x = E.hav([p.lat, p.lng], t.pts[i]); if (x < d) { d = x; best = t.km[i]; } }
    return best;
  }

  async function calculer(opts = {}) {
    if (!trajet || !trajet.dest) return;
    if (trajet.importe) { afficherResultats(); return; }
    $('loading').hidden = false; $('resultCard').hidden = true;
    try {
      if (!trajet.depart) {
        try { trajet.departPos = await maPosition(); }
        catch (e) {
          $('startRow').hidden = false; $('loading').hidden = true;
          toast('Position introuvable : indiquez un départ.', 'error');
          if (mode === 'express') $('startInput').focus();
          return;
        }
      }
      const pts = [pointDepart(), ...(trajet.vias || []), trajet.dest];
      const vias = trajet.vias || [];
      const toutPassage = vias.length > 0 && vias.every((v) => v.kind === 'pass');
      trajet.gh = await R.calculer(pts, trajet.options || options(), pts.length === 2, toutPassage);
      marquerPointsDePassage(trajet.gh, vias);
      delete trajet.ghBase; delete trajet.arretsRoute;
      if (trajet.socDepart == null) trajet.socDepart = V.soc();
      sauver();
      plan = null; planEtat = 'aucun';
      dessinerTrajet(!opts.sansCadrage);
      afficherResultats();
      lancerPlan();
    } catch (e) {
      toast('Erreur : ' + e.message, 'error');
    } finally { $('loading').hidden = true; }
  }

  // Les points de passage ne sont pas des arrêts : leur « étape atteinte » (signe 5) devient une simple continuation
  function marquerPointsDePassage(gh, vias) {
    (gh.paths || []).forEach((p) => {
      const via5 = (p.instructions || []).filter((x) => x.sign === 5);
      if (via5.length !== vias.length) return;
      via5.forEach((x, i) => { if (vias[i].kind === 'pass') { x.sign = 0; x.text = 'Point de passage : continuez'; x.pass = true; } });
    });
  }

  function bilan() {
    const path = trajet.gh.paths[0], t = E.trace(path), veh = V.actif();
    const en = veh ? E.energie(t, veh) : null;
    const besoin = veh ? E.besoinRecharge(en.totalKwh, veh, trajet.socDepart, rc().dest) : null;
    return { path, t, veh, en, besoin, peage: R.peages(path, tarifs) };
  }

  /* --------------------------- Plan de recharge ---------------------------- */
  let planSeq = 0;
  async function lancerPlan() {
    if (!trajet || !trajet.gh || !V.actif()) { plan = null; planEtat = 'aucun'; if (trajet && trajet.gh) afficherResultats(); return; }
    const seq = ++planSeq;
    if (!B.pret()) {
      planEtat = 'chargement'; afficherResultats();
      try {
        await B.charger((n) => { if (seq === planSeq) majChargementBornes(n); });
      } catch (e) {
        if (seq !== planSeq) return;
        planEtat = 'erreur'; plan = null; afficherResultats();
        return;
      }
    }
    if (seq !== planSeq || !trajet || !trajet.gh) return;
    const b = bilan(), r = rc();
    // Puissance minimale ramenée à ce que la voiture accepte (une Spring à 30 kW n'exclut pas toutes les bornes)
    const cands = B.couloir(b.t, b.veh, { rayonKm: r.rayon, pMin: Math.min(r.pmin, b.veh.dcMaxKw) });
    // Bornes hors service d'après les disponibilités en direct : écartées (sauf si imposées)
    const horsService = cands.filter((c) => B.horsService(c.st.id) && !r.forces.includes(c.st.id)).map((c) => c.st.id);
    plan = P.planifier(b.t, b.en, b.veh, cands, { socDepart: trajet.socDepart, reserveArret: r.arret, reserveDest: r.dest,
      forces: new Set(r.forces), bannis: new Set(r.bannis.concat(horsService)), depForce: r.dep || {} });
    plan.tous = cands; plan.horsService = horsService.length;
    planEtat = 'ok';
    // Disponibilités en direct des bornes du couloir (au plus toutes les 10 min) : nouveau plan si l'une des bornes retenues est hors service
    if (Date.now() - B.dispoAge() > 10 * 60e3 && cands.length) {
      B.majDispos(cands.map((c) => c.st)).then(() => {
        if (seq !== planSeq || !plan || !plan.ok) return;
        if (plan.arrets.some((a) => B.horsService(a.st.id) && !a.force)) { toast('Une borne prévue est hors service : nouveau plan.'); lancerPlan(); }
        else afficherResultats();
      }).catch(() => {});
    }
    afficherResultats();
    dessinerArrets();
    if (mode === 'recharge') majCoucheBornes();
  }
  function majChargementBornes(n) {
    const t = `Téléchargement de la base des bornes (première fois) : ${Math.round(n / 1000)} 000 points lus…`;
    if (mode === 'recharge') { $('rcNote').hidden = false; $('rcNote').className = 'charge-note'; $('rcNote').textContent = t; }
    else if (!$('chargeNote').hidden) $('chargeNote').textContent = t;
    $('bornesStatus').textContent = t;
  }

  /* ------------------------------ Affichage -------------------------------- */
  function afficherResultats() {
    if (!trajet || !trajet.gh) return;
    const b = bilan();
    const besoinRecharge = b.veh && b.besoin.arrets > 0;
    const planOk = plan && plan.ok && planEtat === 'ok';

    // ---- Express
    $('resDest').textContent = trajet.dest.nom;
    $('resKm').textContent = fmtKm(b.t.totalKm);
    $('resToll').textContent = fmtEuro(b.peage.total);
    $('resSocBlock').hidden = !b.veh;
    const note = $('chargeNote'), mini = $('miniStops');
    mini.hidden = true; note.hidden = !b.veh;
    let dureeMin = b.t.totalS / 60;
    if (b.veh) {
      if (planOk && plan.arrets.length) {
        dureeMin = plan.totalMin;
        $('resSoc').textContent = `⚡ ${plan.arrets.length}`; $('resSocLbl').textContent = plan.arrets.length > 1 ? 'recharges' : 'recharge';
        note.className = 'charge-note';
        note.textContent = `${plan.arrets.length} recharge${plan.arrets.length > 1 ? 's' : ''} prévue${plan.arrets.length > 1 ? 's' : ''} pour votre ${b.veh.nom} (${fmtMin(plan.chargeMin)} de charge, comptées dans la durée). Arrivée à ${pct(plan.arrivee)}.`;
        mini.innerHTML = plan.arrets.map((a) => `<li><b>${esc(a.st.op)}</b> ${esc(a.st.nom || '')} <small>· km ${Math.round(a.km)} · ${pct(a.arr)} → ${pct(a.dep)} · ${Math.round(a.min)} min</small></li>`).join('');
        mini.hidden = false;
      } else if (!besoinRecharge) {
        $('resSoc').textContent = pct(b.besoin.socArrivee); $('resSocLbl').textContent = "à l'arrivée";
        note.className = 'charge-note ok';
        note.textContent = `Pas de recharge nécessaire (départ à ${trajet.socDepart} %).`;
      } else {
        const est = b.besoin;
        dureeMin += est.minutes;
        $('resSoc').textContent = `⚡ ${est.arrets}`; $('resSocLbl').textContent = est.arrets > 1 ? 'recharges' : 'recharge';
        note.className = 'charge-note warn';
        note.textContent = planEtat === 'chargement' ? 'Recherche des bornes compatibles avec votre voiture…'
          : planEtat === 'erreur' ? `Bornes indisponibles (hors ligne ?) : environ ${est.arrets} arrêt${est.arrets > 1 ? 's' : ''}, ≈ ${est.minutes} min.`
          : (plan && !plan.ok) ? `${plan.raison} Essayez une autre batterie de départ ou élargissez l'écart à la route (Options du trajet › Recharge).`
          : `Environ ${est.arrets} arrêt${est.arrets > 1 ? 's' : ''} (≈ ${est.minutes} min).`;
      }
    }
    $('resTime').textContent = fmtMin(dureeMin);
    if (!$('destInput').matches(':focus') && mode === 'express') { $('resultCard').hidden = false; $('suggestions').innerHTML = ''; $('recentsBlock').hidden = true; }

    afficherTracer(b);
    afficherRecharge(b);
  }

  function afficherTracer(b) {
    $('trDepart').textContent = trajet.depart ? trajet.depart.nom : 'Ma position';
    $('trDest').textContent = trajet.dest.nom;
    const ul = $('trVias');
    ul.innerHTML = '';
    (trajet.vias || []).forEach((v, k) => {
      const li = document.createElement('li');
      const pass = v.kind === 'pass';
      li.className = pass ? 'is-pass' : '';
      li.innerHTML = `<span class="num">${pass ? '〰' : numeroEtape(k)}</span><span class="nom"></span>`
        + `<button type="button" data-a="kind" title="${pass ? 'Point de passage : convertir en étape' : 'Étape : convertir en point de passage'}">${pass ? '📍' : '〰️'}</button>`
        + `<button type="button" data-a="up" aria-label="Monter">↑</button><button type="button" data-a="down" aria-label="Descendre">↓</button><button type="button" data-a="del" aria-label="Retirer">✕</button>`;
      li.querySelector('.nom').textContent = (pass ? 'Passage · ' : '') + v.nom;
      const q = (a) => li.querySelector(`[data-a="${a}"]`);
      const n = trajet.vias.length;
      q('up').disabled = k === 0; q('down').disabled = k === n - 1;
      ['up', 'down', 'del', 'kind'].forEach((a) => { q(a).hidden = !!trajet.importe; });
      q('up').onclick = () => { const a = trajet.vias; [a[k - 1], a[k]] = [a[k], a[k - 1]]; calculer({ sansCadrage: true }); };
      q('down').onclick = () => { const a = trajet.vias; [a[k + 1], a[k]] = [a[k], a[k + 1]]; calculer({ sansCadrage: true }); };
      q('del').onclick = () => { trajet.vias.splice(k, 1); calculer({ sansCadrage: true }); };
      q('kind').onclick = () => basculerType(k);
      ul.appendChild(li);
    });
    $('trTime').textContent = fmtDuree(b.t.totalS);
    $('trKm').textContent = fmtKm(b.t.totalKm);
    $('trToll').textContent = fmtEuro(b.peage.total);
    $('trEle').textContent = b.path.ascend ? `${Math.round(b.path.ascend)} m` : '—';
    afficherTroncons(b);
    afficherPeages(b);
    // Alternatives
    const paths = trajet.gh.paths;
    $('altBlock').hidden = paths.length < 2;
    if (paths.length > 1) {
      const base = paths.map((p) => ({ t: p.time / 1000, km: p.distance / 1000, eur: R.peages(p, tarifs).total }));
      const minT = Math.min(...base.map((x) => x.t)), minE = Math.min(...base.map((x) => x.eur)), minK = Math.min(...base.map((x) => x.km));
      $('alts').innerHTML = '';
      base.forEach((x, i) => {
        const tag = x.t === minT ? 'Plus rapide' : x.eur === minE ? 'Moins cher' : x.km === minK ? 'Plus court' : '';
        const el = document.createElement('button');
        el.type = 'button'; el.className = 'alt' + (i === 0 ? ' sel' : '');
        el.innerHTML = `<b>${fmtDuree(x.t)}</b><span class="tag">${tag}</span><small>${fmtKm(x.km)} · péages ${fmtEuro(x.eur)}${i === 0 ? ' · choisi' : ''}</small>`;
        el.onclick = () => choisirAlternative(i);
        $('alts').appendChild(el);
      });
    }
    $('optsCard').hidden = !!trajet.importe; $('importHint').hidden = !trajet.importe;
    $('trRouteActions').hidden = !!trajet.importe; $('trTapHint').hidden = !!trajet.importe;
    document.querySelectorAll('#trDepartLine .edit').forEach((x) => { x.hidden = !!trajet.importe; });
    $('trNext').hidden = !b.veh;
    $('trGo').textContent = b.veh ? 'Démarrer sans plan de recharge' : 'Démarrer →';
    $('trGo').className = b.veh ? 'btn-link' : 'btn btn-primary btn-big';
  }

  const numeroEtape = (k) => (trajet.vias || []).slice(0, k + 1).filter((v) => v.kind !== 'pass').length;
  // Départ, étapes (hors points de passage) et arrivée, avec distance et durée de chaque tronçon
  function afficherTroncons(b) {
    const etapes = (trajet.vias || []).map((v, k) => ({ v, k })).filter((x) => x.v.kind !== 'pass');
    const box = $('trLegs');
    if (!etapes.length || trajet.importe) { box.hidden = true; return; }
    const nodes = [{ titre: 'Départ', nom: trajet.depart ? trajet.depart.nom : 'Ma position', km: 0 }]
      .concat(etapes.map((x, i) => ({ titre: `Étape ${i + 1}`, nom: x.v.nom, km: kmSurTrace(b.t, x.v) })))
      .concat([{ titre: 'Arrivée', nom: trajet.dest.nom, km: b.t.totalKm }]);
    let html = '';
    nodes.forEach((n, i) => {
      if (i > 0) {
        const p = nodes[i - 1];
        html += `<div class="leg">↓ ${fmtKm(Math.max(0, n.km - p.km))} · ${fmtDuree(Math.max(0, E.aKm(b.t, b.t.sec, n.km) - E.aKm(b.t, b.t.sec, p.km)))}</div>`;
      }
      html += `<div class="leg-node"><span class="ico">${i === 0 ? '📍' : i === nodes.length - 1 ? '🏁' : '⚑'}</span><span><b>${n.titre}</b><small>${esc(n.nom)}</small></span><span class="cum">${fmtKm(n.km)} · ${fmtDuree(E.aKm(b.t, b.t.sec, n.km))}</span></div>`;
    });
    $('trLegsList').innerHTML = html;
    box.hidden = false;
  }
  function afficherPeages(b) {
    const box = $('trTolls'), r = (b.peage.routes || []).filter((x) => x.km > 0.05);
    if (!r.length) { box.hidden = true; return; }
    box.hidden = false;
    $('trTollsList').innerHTML = r.map((x) => `<div class="toll-row"><b>${esc(x.route)}</b><span>${esc(x.ouvrage || '')}</span><span>${fmtKm(x.km)}</span><span>${x.connu ? fmtEuro(x.cout) : 'tarif inconnu'}</span></div>`).join('')
      + '<p class="hint small-hint">Estimation classe 1 à partir du tarif kilométrique moyen de chaque autoroute (ou du forfait des ouvrages).</p>';
  }

  function afficherRecharge(b) {
    if (!b.veh) return;
    const r = rc();
    $('rcVeh').textContent = b.veh.nom;
    $('rcSocVal').textContent = `${trajet.socDepart} %`;
    [['rgArret', r.arret], ['rgDest', r.dest], ['rgPmin', r.pmin], ['rgRayon', r.rayon]].forEach(([id, v]) =>
      document.querySelectorAll(`#${id} button`).forEach((x) => x.classList.toggle('active', +x.dataset.v === +v)));
    $('rcCompat').textContent = `Bornes retenues : prise ${V.PRISES[b.veh.prise] || b.veh.prise}, accès libre, charge à la puissance la plus basse entre la borne et la voiture (${b.veh.dcMaxKw} kW max en DC).`
      + (plan && plan.tous ? ` ${plan.tous.length} borne${plan.tous.length > 1 ? 's' : ''} compatible${plan.tous.length > 1 ? 's' : ''} le long du trajet.` : '')
      + (plan && plan.horsService ? ` ${plan.horsService} écartée${plan.horsService > 1 ? 's' : ''} car hors service en ce moment.` : '')
      + (B.dispoAge() ? ` Disponibilités mises à jour à ${new Date(B.dispoAge()).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.` : '');
    const note = $('rcNote'), ul = $('stops');
    ul.innerHTML = ''; note.hidden = true;
    const planOk = plan && plan.ok && planEtat === 'ok';
    if (planEtat === 'chargement') { note.hidden = false; note.className = 'charge-note'; note.textContent = 'Recherche des bornes compatibles…'; }
    if (planEtat === 'erreur') { note.hidden = false; note.className = 'charge-note warn'; note.textContent = `Base des bornes indisponible (hors ligne ?). Estimation : ${b.besoin.arrets} arrêt(s), ≈ ${b.besoin.minutes} min.`; }
    if (plan && !plan.ok && planEtat === 'ok') { note.hidden = false; note.className = 'charge-note warn'; note.textContent = plan.raison; }
    $('plTotal').textContent = planOk ? fmtMin(plan.totalMin) : fmtDuree(b.t.totalS);
    $('plStops').textContent = planOk ? String(plan.arrets.length) : String(b.besoin.arrets);
    $('plCharge').textContent = planOk ? fmtMin(plan.chargeMin) : '—';
    $('plArr').textContent = pct(planOk ? plan.arrivee : b.besoin.socArrivee);
    if (planOk && !plan.arrets.length) { note.hidden = false; note.className = 'charge-note ok'; note.textContent = `La batterie suffit : arrivée à ${pct(plan.arrivee)}${b.en.relief ? ` (relief +${Math.round(b.en.montee)} m compris)` : ''}.`; }
    dessinerProfil(b, planOk ? plan : null);
    if (planOk) {
      plan.arrets.forEach((a, k) => {
        const li = document.createElement('li');
        li.innerHTML = `<div class="head"><span class="n">${k + 1}</span><span class="nom"><span class="t"></span>${a.force ? '<span class="forced">imposée</span>' : ''}<small class="s"></small></span><span class="km">km ${Math.round(a.km)}</span></div>
          <div class="soc">Arrivée <b>${pct(a.arr)}</b> → charge jusqu'à <b>${pct(a.dep)}</b>${a.depImpose ? ' (choisi)' : ''} · <b>${Math.round(a.min)} min</b> à ${Math.round(a.pEff)} kW</div>
          <div class="stepper dep-step"><span>Charger jusqu'à</span><button type="button" data-d="-5">−5</button><b>${pct(a.dep)}</b><button type="button" data-d="5">+5</button>${a.depImpose ? '<button type="button" data-d="auto" class="auto">Auto</button>' : ''}</div>
          <div class="acts"><button type="button" data-a="voir">Voir sur la carte</button><button type="button" data-a="ban">Éviter cette borne</button>${a.force ? '<button type="button" data-a="libre">Ne plus imposer</button>' : ''}</div>`;
        li.querySelector('.t').textContent = a.st.op;
        li.querySelector('.s').textContent = `${a.st.nom || ''}${a.st.nom ? ' · ' : ''}${a.st.n} point${a.st.n > 1 ? 's' : ''} de charge · ${a.dKm < 0.3 ? 'sur la route' : 'à ' + fmtKm(a.dKm) + ' de la route'}`;
        const dsp = B.texteDispo(a.st.id);
        if (dsp) { const x = document.createElement('span'); x.className = 'dispo' + (/hors/.test(dsp) ? ' ko' : ''); x.textContent = ' · ' + dsp; li.querySelector('.s').appendChild(x); }
        li.querySelector('[data-a="voir"]').onclick = () => { map.setView([a.st.lat, a.st.lon], 15); sheetCtl.set('low'); };
        li.querySelectorAll('.dep-step button').forEach((x) => {
          x.onclick = () => {
            r.dep = r.dep || {};
            if (x.dataset.d === 'auto') delete r.dep[a.st.id];
            else r.dep[a.st.id] = Math.max(15, Math.min(100, Math.round(a.dep / 5) * 5 + +x.dataset.d));
            sauver(); lancerPlan();
          };
        });
        li.querySelector('[data-a="ban"]').onclick = () => { r.bannis.push(a.st.id); r.forces = r.forces.filter((x) => x !== a.st.id); if (r.dep) delete r.dep[a.st.id]; sauver(); lancerPlan(); toast('Borne évitée : nouveau plan.'); };
        const lib = li.querySelector('[data-a="libre"]');
        if (lib) lib.onclick = () => { r.forces = r.forces.filter((x) => x !== a.st.id); if (r.dep) delete r.dep[a.st.id]; sauver(); lancerPlan(); };
        ul.appendChild(li);
      });
    }
    if (r.bannis.length) {
      const li = document.createElement('li');
      li.innerHTML = `<div class="soc" style="margin:0">${r.bannis.length} borne${r.bannis.length > 1 ? 's' : ''} évitée${r.bannis.length > 1 ? 's' : ''}.</div><div class="acts" style="margin-left:0"><button type="button">Les réautoriser</button></div>`;
      li.querySelector('button').onclick = () => { r.bannis = []; sauver(); lancerPlan(); };
      ul.appendChild(li);
    }
  }

  function dessinerProfil(b, pl) {
    const svg = $('profil'), W = 320, H = 110, km = b.t.totalKm || 1;
    const X = (k) => (k / km * W).toFixed(1), Y = (s) => (H - Math.max(-5, Math.min(100, s)) / 100 * (H - 6) - 3).toFixed(1);
    let pts;
    if (pl) pts = pl.profil;
    else {
      pts = [];
      for (let i = 0; i <= 60; i++) { const k = km * i / 60; pts.push([k, trajet.socDepart - E.aKm(b.t, b.en.cum, k) / b.veh.battKwh * 100]); }
    }
    const res = rc().arret;
    const ligne = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0])},${Y(p[1])}`).join(' ');
    const aire = `${ligne} L${X(pts[pts.length - 1][0])},${H} L0,${H} Z`;
    svg.innerHTML = `<line x1="0" x2="${W}" y1="${Y(res)}" y2="${Y(res)}" stroke="#B54708" stroke-width="1" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>`
      + `<path d="${aire}" fill="rgba(11,114,231,.12)"/>`
      + `<path d="${ligne}" fill="none" stroke="#0B72E7" stroke-width="2" vector-effect="non-scaling-stroke"/>`
      + (pl ? pl.arrets.map((a) => `<line x1="${X(a.km)}" x2="${X(a.km)}" y1="${Y(a.arr)}" y2="${Y(a.dep)}" stroke="#12965B" stroke-width="3" vector-effect="non-scaling-stroke"/>`).join('') : '');
    $('profilKm').textContent = fmtKm(km);
  }

  /* --------------------------------- Bornes --------------------------------- */
  const bornesAffichees = new Map();   // id -> station (couche actuelle)
  let bornesRoute = [];                // bornes compatibles le long de l'itinéraire suivi (mode Rouler)
  bornesLayer.on('click', (e) => {
    const f = e.feature; if (!f) return;
    const st = bornesAffichees.get(f.properties.id);
    if (st) popupBorne(st, f.properties.p);
  });
  function popupBorne(st, pEff) {
    const veh = V.actif();
    const el = document.createElement('div');
    el.className = 'st-pop';
    const prises = [st.ccs && 'CCS', st.chademo && 'CHAdeMO', st.t2 && 'Type 2'].filter(Boolean).join(', ') || 'prises non renseignées';
    el.innerHTML = '<b></b><small class="a"></small><small class="b"></small><div class="acts"></div>';
    el.querySelector('b').textContent = st.op;
    el.querySelector('.a').textContent = [st.nom, st.adr].filter(Boolean).join(' · ');
    el.querySelector('.b').textContent = `${st.pwr} kW max · ${st.n} point${st.n > 1 ? 's' : ''} · ${prises}`
      + (veh ? ` · pour votre voiture : ${Math.round(pEff || B.puissanceUtile(st, veh))} kW` + (B.compatible(st, veh) ? '' : ' (non compatible)') : '')
      + (B.texteDispo(st.id) ? ` · ${B.texteDispo(st.id)}` : '');
    const acts = el.querySelector('.acts');
    const btn = (txt, fn) => { const x = document.createElement('button'); x.type = 'button'; x.textContent = txt; x.onclick = () => { map.closePopup(); fn(); }; acts.appendChild(x); };
    if (trajet && trajet.gh && mode === 'recharge' && veh) {
      const r = rc();
      if (!r.forces.includes(st.id)) btn('⚡ Imposer cet arrêt', () => { r.forces.push(st.id); r.bannis = r.bannis.filter((x) => x !== st.id); sauver(); lancerPlan(); toast('Arrêt imposé : nouveau plan.'); });
      if (!r.bannis.includes(st.id)) btn('Éviter cette borne', () => { r.bannis.push(st.id); r.forces = r.forces.filter((x) => x !== st.id); sauver(); lancerPlan(); });
    }
    if (mode === 'rouler') btn('↪ Y aller (détour)', () => NAV.detourVers({ lat: st.lat, lng: st.lon, nom: `${st.op}${st.nom ? ' — ' + st.nom : ''}` }));
    [['🔎 Voir sur Google Maps', urlRechercheBorne(st)], ['📍 Ouvrir dans l\'appli GPS', urlGps(st.lat, st.lon)]].forEach(([txt, href]) => {
      const a = document.createElement('a'); a.className = 'pop-link'; a.textContent = txt; a.href = href; a.target = '_blank'; a.rel = 'noopener'; acts.appendChild(a);
    });
    if (trajet && trajet.gh && mode === 'tracer' && !trajet.importe) btn('+ Ajouter comme étape', () => ajouterVia({ nom: `${st.op}${st.nom ? ' — ' + st.nom : ''}`, lat: st.lat, lng: st.lon }));
    LW.popup({ maxWidth: 260 }).setLatLng([st.lat, st.lon]).setContent(el).openOn(map);
  }
  const couleur = (p) => p >= 150 ? '#12965B' : p >= 50 ? '#0B72E7' : '#8B8B93';
  const feature = (st, p) => ({ type: 'Feature', properties: { id: st.id, p, r: p >= 100 ? 6 : 4.5, c: couleur(p) }, geometry: { type: 'Point', coordinates: [st.lon, st.lat] } });
  function majCoucheBornes() {
    let feats = [];
    bornesAffichees.clear();
    if ((mode === 'recharge' && plan && plan.tous && planEtat === 'ok') || (mode === 'rouler' && bornesRoute.length)) {
      const l = mode === 'rouler' ? bornesRoute : plan.tous;
      feats = l.map((c) => { bornesAffichees.set(c.st.id, c.st); return feature(c.st, c.pEff); });
    } else if (mode === 'tracer' && $('optBornes').checked && B.pret()) {
      if (map.getZoom() < 7) $('bornesStatus').textContent = 'Zoomez pour voir les bornes.';
      else {
        const bb = map.getBounds();
        const l = B.dans({ s: bb._s, n: bb._n, w: bb._w, e: bb._e }, 50, 2500);
        feats = l.map((st) => { bornesAffichees.set(st.id, st); return feature(st, st.pwr); });
        $('bornesStatus').textContent = `${l.length} borne${l.length > 1 ? 's' : ''} ≥ 50 kW dans la zone · vert : ≥ 150 kW`;
      }
    }
    bornesLayer.setData(FC(feats));
    if (feats.length) bornesLayer.addTo(map); else bornesLayer.remove();
  }
  map.gl.on('moveend', () => { if (mode === 'tracer' && $('optBornes').checked) majCoucheBornes(); });
  async function basculerCoucheBornes(actif) {
    ls.set('coucheBornes', actif);
    if (actif && !B.pret()) {
      $('bornesStatus').textContent = 'Chargement de la base des bornes…';
      try { await B.charger((n) => { $('bornesStatus').textContent = `Téléchargement (première fois) : ${Math.round(n / 1000)} 000 points lus…`; }); }
      catch (err) { $('bornesStatus').textContent = 'Base des bornes indisponible (hors ligne ?).'; return; }
    }
    if (!actif) $('bornesStatus').textContent = '';
    majCoucheBornes();
  }
  $('optBornes').onchange = (e) => basculerCoucheBornes(e.target.checked);

  /* --------------------------------- Modes --------------------------------- */
  let mode = 'express';
  function allerA(m, remplacer) {
    const h = '#' + m;
    if (location.hash === h) { appliquerMode(); return; }
    if (remplacer) { history.replaceState(null, '', h); appliquerMode(); } else location.hash = h;
  }
  function appliquerMode() {
    let m = (location.hash || '#express').slice(1);
    if (!MODES.includes(m)) m = 'express';
    const aTrajet = !!(trajet && trajet.gh);
    if ((m === 'tracer' || m === 'recharge' || m === 'rouler') && !aTrajet) m = 'express';
    if (m === 'recharge' && !V.actif()) m = 'tracer';
    const avant = mode;
    if (avant === 'rouler' && m !== 'rouler') {
      NAV.arreter(); clearInterval(dispoTimer); bornesRoute = [];
      if (trajet && trajet.ghBase) { trajet.gh = trajet.ghBase; delete trajet.ghBase; delete trajet.arretsRoute; }
    }
    mode = m;
    document.body.dataset.mode = m;
    document.querySelectorAll('.steps a').forEach((a) => {
      a.classList.toggle('current', a.dataset.step === m);
      a.classList.toggle('off', a.dataset.step === 'recharge' && !V.actif());
    });
    map.closePopup();
    fermerEdition();
    if (m === 'rouler') {
      trajet.etat = 'rouler'; sauver();
      dessinerTrajet(false);
      demarrerNav();
      sheetCtl.set('low');
      bornesEnRoute();
    } else {
      if (trajet && trajet.etat === 'rouler') { trajet.etat = 'prepare'; sauver(); }
      if (aTrajet) { dessinerTrajet(avant === 'rouler'); afficherResultats(); }
      if (m === 'express') { $('recentsBlock').hidden = aTrajet; $('resultCard').hidden = !aTrajet; afficherRecents(); }
      sheetCtl.set('mid');
    }
    majCoucheBornes();
    requestAnimationFrame(() => sheetCtl.refresh());
  }
  global.addEventListener('hashchange', appliquerMode);

  /* ------------------------ Départ en route (Y aller) ------------------------ */
  function demarrerNav() {
    const coords = trajet.gh.paths[0].points.coordinates.map((c) => [c[1], c[0]]);
    const ht = NAV.reglage.horsTrace();
    NAV.demarrer({ map, trajet, veh: V.actif(), onSave: sauver, onHorsTrace: horsTrace, etapes: etapesRoute(),
      horsTrace: trajet.importe && ht === 'recalculer' ? 'auto' : undefined,
      calculer: (pts) => R.calculer(pts, trajet.options || options(), false),
      dispo: (e) => (e.id ? B.texteDispo(e.id) : ''),
      traceLine: routeLine, traceCoords: coords,
      onVue: () => { majBoutonsCarte(); majReglagesUI(); },
      onSim: () => majBoutonsCarte(),
      onRendu: () => rafraichirListes(false) });
    majBatterieUI(); majBoutonsCarte(); majReglagesUI();
    listeBornesCache = null;
    rafraichirListes(true);
  }
  // Bornes compatibles le long de l'itinéraire suivi + disponibilités (toutes les 10 min s'il reste des recharges)
  let dispoTimer = null;
  async function bornesEnRoute() {
    bornesRoute = [];
    const veh = V.actif();
    if (!veh || !trajet || !trajet.gh) return;
    try { await B.charger(); } catch (e) { return; }
    if (mode !== 'rouler') return;
    bornesRoute = B.couloir(E.trace(trajet.gh.paths[0]), veh, { rayonKm: 3, pMin: Math.min(50, veh.dcMaxKw), kmMin: 0 });
    majCoucheBornes();
    const rafraichir = () => {
      const ids = new Set((trajet && trajet.arretsRoute || []).map((a) => a.st.id));
      const sts = bornesRoute.map((c) => c.st).filter((st) => ids.has(st.id) || ids.size === 0);
      if (sts.length && mode === 'rouler') B.majDispos(sts).catch(() => {});
    };
    clearInterval(dispoTimer);
    if (trajet.arretsRoute && trajet.arretsRoute.length) { rafraichir(); dispoTimer = setInterval(rafraichir, 10 * 60e3); }
  }
  // Étapes à suivre en route : étapes de l'utilisateur + arrêts recharge (avec l'état de charge prévu)
  function etapesRoute() {
    const vias = (trajet.vias || []).map((v, k) => ({ lat: v.lat, lng: v.lng, nom: v.nom, pass: v.kind === 'pass', etape: v.kind === 'pass' ? 0 : numeroEtape(k) }));
    const arrets = (trajet.arretsRoute || []).map((a) => ({ id: a.st.id, lat: a.st.lat, lng: a.st.lon, nom: `${a.st.op}${a.st.nom ? ' — ' + a.st.nom : ''}`, charge: { arr: a.arr, dep: a.dep, min: a.min, pEff: a.pEff } }));
    return vias.concat(arrets);
  }
  // Avec un plan : itinéraire recalculé en passant par les bornes, pour être guidé jusqu'à elles
  async function demarrer(sansPlan) {
    if ('speechSynthesis' in global) speechSynthesis.speak(new SpeechSynthesisUtterance(''));   // débloque la voix (geste de l'utilisateur)
    const planOk = !sansPlan && V.actif() && plan && plan.ok && planEtat === 'ok' && plan.arrets.length;
    delete trajet.arretsRoute; delete trajet.nav;
    if (planOk) {
      trajet.arretsRoute = plan.arrets.map((a) => ({ st: { id: a.st.id, nom: a.st.nom, op: a.st.op, adr: a.st.adr, lat: a.st.lat, lon: a.st.lon, n: a.st.n, pwr: a.st.pwr, ccs: a.st.ccs, chademo: a.st.chademo, t2: a.st.t2 },
        km: a.km, arr: a.arr, dep: a.dep, min: a.min, pEff: a.pEff }));
      if (!trajet.importe) {
        const t = E.trace(trajet.gh.paths[0]);
        const etapes = (trajet.vias || []).map((v) => ({ p: v, km: kmSurTrace(t, v) }))
          .concat(trajet.arretsRoute.map((a) => ({ p: { lat: a.st.lat, lng: a.st.lon, kind: 'stop' }, km: a.km })))
          .sort((x, y) => x.km - y.km).map((x) => x.p);
        toast('Itinéraire via les bornes…');
        try {
          const gh = await R.calculer([pointDepart(), ...etapes, trajet.dest], trajet.options || options(), false);
          marquerPointsDePassage(gh, etapes);
          trajet.ghBase = trajet.gh; trajet.gh = gh;
        } catch (e) { toast('Itinéraire via les bornes impossible : guidage sur la trace, bornes signalées en route.', 'error'); }
      }
    }
    sauver();
    allerA('rouler');
  }

  async function horsTrace(pos) {
    if (trajet.importe) { toast('Hors de la trace importée : rejoignez-la.'); return; }
    toast('Nouveau calcul depuis votre position…');
    try {
      const restantes = NAV.restantes();
      const pts = restantes.map((e) => ({ lat: e.lat, lng: e.lng, kind: e.pass ? 'pass' : 'stop' }));
      const gh = await R.calculer([{ lat: pos[0], lng: pos[1] }, ...pts, trajet.dest], trajet.options || options(), false);
      marquerPointsDePassage(gh, pts);
      if (!trajet.ghBase) trajet.ghBase = trajet.gh;
      trajet.gh = gh;
      if (NAV.socNow() != null) trajet.socRelevé = { soc: Math.round(NAV.socNow()), km: 0 };
      const reste = (lat, lng, charge) => restantes.some((e) => !!e.charge === charge && Math.abs(e.lat - lat) < 1e-6 && Math.abs(e.lng - lng) < 1e-6);
      trajet.arretsRoute = (trajet.arretsRoute || []).filter((a) => reste(a.st.lat, a.st.lon, true));
      trajet.vias = (trajet.vias || []).filter((v) => reste(v.lat, v.lng, false));
      sauver(); dessinerTrajet(false);
      demarrerNav();
      bornesEnRoute();
    } catch (e) { toast('Recalcul impossible : ' + e.message, 'error'); }
  }

  /* ------------------------------- Express --------------------------------- */
  const recents = () => ls.get('recents', []);
  function ajouterRecent(d) {
    const l = recents().filter((r) => !(Math.abs(r.lat - d.lat) < 1e-4 && Math.abs(r.lng - d.lng) < 1e-4));
    l.unshift({ nom: d.nom, detail: d.detail, lat: d.lat, lng: d.lng });
    ls.set('recents', l.slice(0, 6));
  }
  function liste(ul, items, onPick, ico) {
    ul.innerHTML = '';
    items.forEach((it) => {
      const li = document.createElement('li');
      li.innerHTML = `<span class="ico">${ico}</span><span><b></b><small></small></span>`;
      li.querySelector('b').textContent = it.nom;
      li.querySelector('small').textContent = it.detail || '';
      li.onclick = () => onPick(it);
      ul.appendChild(li);
    });
  }
  function afficherRecents() {
    const r = recents();
    liste($('recents'), r, choisirDestination, '↺');
    $('recentsEmpty').hidden = r.length > 0;
  }
  function autocomplete(input, ul, onPick) {
    let timer = null, seq = 0;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 3) { ul.innerHTML = ''; return; }
      timer = setTimeout(async () => {
        const n = ++seq;
        try {
          const res = await R.chercher(q, derniereFix || map.getCenter());
          if (n === seq) liste(ul, res, onPick, '📍');
        } catch (e) { /* hors ligne : rien */ }
      }, 280);
    });
  }
  autocomplete($('destInput'), $('suggestions'), choisirDestination);
  $('destInput').addEventListener('focus', () => { if (mode === 'express') sheetCtl.set('high'); });
  $('destInput').addEventListener('input', () => {
    const vide = !$('destInput').value.trim(), aT = !!(trajet && trajet.gh);
    if (vide) { $('suggestions').innerHTML = ''; $('resultCard').hidden = !aT; $('recentsBlock').hidden = aT; }
    else { $('resultCard').hidden = true; $('recentsBlock').hidden = true; }
  });
  autocomplete($('startInput'), $('suggestions'), (d) => {
    trajet.depart = d; $('startInput').value = d.nom; $('suggestions').innerHTML = ''; calculer();
  });

  function choisirDestination(d) {
    $('destInput').value = d.nom; $('destInput').blur();
    $('suggestions').innerHTML = '';
    ajouterRecent(d);
    const garderDepart = trajet && trajet.depart && !$('startRow').hidden;
    trajet = { dest: d, depart: garderDepart ? trajet.depart : null, vias: [], options: options(), socDepart: V.actif() ? V.soc() : null, etat: 'prepare' };
    delete trajet.nav;
    rc();
    plan = null; planEtat = 'aucun';
    sheetCtl.set('mid');
    calculer();
  }
  $('goBtn').onclick = () => demarrer(false);
  $('optionsLink').onclick = () => allerA('tracer');

  /* -------------------------------- Tracer --------------------------------- */
  let edition = null;   // { type: 'depart' | 'dest' | 'via' }
  function ouvrirEdition(type) {
    edition = { type };
    $('pointEdit').hidden = false;
    $('pointInput').value = '';
    $('pointInput').placeholder = type === 'depart' ? 'Adresse de départ' : type === 'dest' ? 'Nouvelle destination' : 'Ajouter une étape';
    $('pointMyPos').hidden = type !== 'depart';
    $('pointSugg').innerHTML = '';
    sheetCtl.set('high');
    setTimeout(() => $('pointInput').focus(), 50);
  }
  function fermerEdition() { edition = null; $('pointEdit').hidden = true; $('pointSugg').innerHTML = ''; }
  autocomplete($('pointInput'), $('pointSugg'), (d) => {
    const type = edition && edition.type;
    fermerEdition(); sheetCtl.set('mid');
    if (type === 'depart') trajet.depart = d;
    else if (type === 'dest') { trajet.dest = d; ajouterRecent(d); }
    else if (type === 'via') { ajouterVia(d); return; }
    calculer();
  });
  $('pointMyPos').onclick = () => { fermerEdition(); trajet.depart = null; sheetCtl.set('mid'); calculer(); };
  $('pointCancel').onclick = () => { fermerEdition(); sheetCtl.set('mid'); };
  $('trDepartLine').onclick = () => { if (!trajet.importe) ouvrirEdition('depart'); };
  $('trDestLine').onclick = () => {
    if (!trajet.importe) ouvrirEdition('dest');
    else { allerA('express'); setTimeout(() => { $('destInput').value = ''; $('destInput').focus(); }, 50); }
  };
  $('trAddVia').onclick = () => ouvrirEdition('via');
  $('trReverse').onclick = async () => {
    let dep = trajet.depart;
    if (!dep) { try { const p = await maPosition(); dep = { nom: 'Ma position', lat: p.lat, lng: p.lng }; } catch (e) { toast('Position introuvable.', 'error'); return; } }
    trajet.depart = trajet.dest; trajet.dest = dep; trajet.vias = (trajet.vias || []).reverse();
    calculer();
  };
  // Nouvelle étape placée à l'endroit logique : dans l'ordre de passage le long de l'itinéraire actuel
  function ajouterVia(v) {
    trajet.vias = trajet.vias || [];
    v = Object.assign({ kind: 'stop' }, v);
    if (trajet.gh) {
      const t = E.trace(trajet.gh.paths[0]);
      const k = kmSurTrace(t, v), i = trajet.vias.findIndex((w) => kmSurTrace(t, w) > k);
      if (i < 0) trajet.vias.push(v); else trajet.vias.splice(i, 0, v);
    } else trajet.vias.push(v);
    calculer({ sansCadrage: true });
  }
  map.on('click', (e) => {
    if (mode === 'rouler') {
      const el = document.createElement('div');
      el.className = 'st-pop';
      el.innerHTML = '<div class="acts" style="margin:0"><button type="button">↪ Détour par ici</button></div>';
      el.querySelector('button').onclick = async () => {
        map.closePopup();
        let nom = 'point choisi';
        try { nom = (await global.LWC.reverseCommune(e.latlng.lat, e.latlng.lng)) || nom; } catch (err) {}
        NAV.detourVers({ lat: e.latlng.lat, lng: e.latlng.lng, nom });
      };
      LW.popup({ maxWidth: 220 }).setLatLng(e.latlng).setContent(el).openOn(map);
      return;
    }
    if (mode !== 'tracer' || !trajet || trajet.importe || !trajet.gh) return;
    popupAjout(e.latlng);
  });
  // Popup d'ajout : sur le tracé (point recollé) ou à côté (posé où l'on a touché), avec la distance depuis le point précédent
  function popupAjout(ll, nomConnu) {
    const t = E.trace(trajet.gh.paths[0]);
    let best = { d: Infinity, i: 0 };
    for (let i = 0; i < t.pts.length; i++) { const d = E.hav([ll.lat, ll.lng], t.pts[i]); if (d < best.d) best = { d, i }; }
    const km = t.km[best.i];
    const mPerPx = 40075016.686 * Math.cos(ll.lat * Math.PI / 180) / (512 * Math.pow(2, map.getZoom()));
    const surTrace = best.d * 1000 < 24 * mPerPx;
    const point = surTrace ? { lat: t.pts[best.i][0], lng: t.pts[best.i][1] } : { lat: ll.lat, lng: ll.lng };
    const avant = [{ nom: trajet.depart ? trajet.depart.nom : 'le départ', km: 0 }]
      .concat((trajet.vias || []).map((v) => ({ nom: v.nom, km: kmSurTrace(t, v) }))).filter((x) => x.km <= km).sort((a, b) => b.km - a.km)[0];
    const el = document.createElement('div');
    el.className = 'st-pop';
    el.innerHTML = `<b>≈ ${fmtKm(km - avant.km)}</b><small>après ${esc(avant.nom)}${surTrace ? '' : ' · projeté sur le tracé'}</small><div class="acts"></div>`;
    const ajouter = (kind) => async () => {
      map.closePopup();
      let nom = nomConnu || (kind === 'pass' ? 'Point de passage' : 'Étape');
      if (!nomConnu) { try { nom = (await global.LWC.reverseCommune(point.lat, point.lng)) || nom; } catch (err) {} }
      ajouterVia({ nom, lat: point.lat, lng: point.lng, kind });
    };
    [['+ Ajouter une étape ici', 'stop'], ['〰️ Point de passage ici', 'pass']].forEach(([txt, kind]) => {
      const x = document.createElement('button'); x.type = 'button'; x.textContent = txt; x.onclick = ajouter(kind); el.querySelector('.acts').appendChild(x);
    });
    LW.popup({ maxWidth: 240 }).setLatLng(surTrace ? point : ll).setContent(el).openOn(map);
  }
  // Menu d'un point du tracé (marqueur touché)
  function menuPoint(type, k, ll) {
    const el = document.createElement('div');
    el.className = 'st-pop';
    const v = type === 'via' ? trajet.vias[k] : null;
    const titre = type === 'depart' ? 'Départ' : type === 'dest' ? 'Arrivée' : (v.kind === 'pass' ? 'Point de passage' : `Étape ${numeroEtape(k)}`);
    el.innerHTML = `<b>${titre}</b><small></small><div class="acts"></div>`;
    el.querySelector('small').textContent = type === 'depart' ? (trajet.depart ? trajet.depart.nom : 'Ma position') : type === 'dest' ? trajet.dest.nom : v.nom;
    const btn = (txt, fn) => { const x = document.createElement('button'); x.type = 'button'; x.textContent = txt; x.onclick = () => { map.closePopup(); fn(); }; el.querySelector('.acts').appendChild(x); };
    if (type === 'via') {
      btn(v.kind === 'pass' ? '📍 Convertir en étape' : '〰️ Convertir en point de passage', () => basculerType(k));
      btn('🗑️ Supprimer ce point', () => { trajet.vias.splice(k, 1); calculer({ sansCadrage: true }); });
    } else if (type === 'depart' && trajet.depart) btn('📍 Partir de ma position', () => { trajet.depart = null; calculer({ sansCadrage: true }); });
    btn('Glissez le marqueur pour le déplacer', () => {});
    el.querySelector('.acts').lastChild.disabled = true;
    LW.popup({ maxWidth: 240 }).setLatLng(ll).setContent(el).openOn(map);
  }
  function basculerType(k) {
    const v = trajet.vias[k];
    v.kind = v.kind === 'pass' ? 'stop' : 'pass';
    calculer({ sansCadrage: true });
  }
  async function deplacerPoint(type, ll, k) {
    let nom = 'Point déplacé';
    try { nom = (await global.LWC.reverseCommune(ll.lat, ll.lng)) || nom; } catch (err) {}
    const p = { nom, lat: ll.lat, lng: ll.lng };
    if (type === 'depart') trajet.depart = p;
    else if (type === 'dest') trajet.dest = p;
    else trajet.vias[k] = Object.assign({}, trajet.vias[k], p);
    calculer({ sansCadrage: true });
  }

  /* ------------------------------ Export ------------------------------ */
  function telecharger(nom, texte, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([texte], { type }));
    a.download = nom; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  const nomFichier = () => (trajet.dest.nom || 'trajet').replace(/[^\w\u00C0-\u017F-]+/g, '_').slice(0, 40);
  // Points du trajet au format GeoRouter (relu par l'import de la beta, de GeoRouter et de Roadbook)
  function waypointsGeoRouter() {
    const dep = pointDepart() || {};
    return [{ kind: 'start', lat: dep.lat, lon: dep.lng, name: trajet.depart ? trajet.depart.nom : 'Ma position' }]
      .concat((trajet.vias || []).map((v) => ({ kind: v.kind === 'pass' ? 'pass' : 'stop', lat: v.lat, lon: v.lng, name: v.nom })))
      .concat([{ kind: 'end', lat: trajet.dest.lat, lon: trajet.dest.lng, name: trajet.dest.nom }]);
  }
  function exporterJson() {
    const data = { paths: [trajet.gh.paths[0]], georouter: { version: 2, waypoints: waypointsGeoRouter(), options: trajet.options || options() } };
    telecharger(nomFichier() + '.json', JSON.stringify(data), 'application/json');
  }
  function exporterGpx() {
    const p = trajet.gh.paths[0], x = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const wpt = waypointsGeoRouter().filter((w) => w.lat != null).map((w) => `<wpt lat="${w.lat}" lon="${w.lon}"><name>${x(w.name || '')}</name><type>${w.kind}</type></wpt>`).join('\n');
    const trk = p.points.coordinates.map((c) => `<trkpt lat="${c[1]}" lon="${c[0]}">${c[2] != null ? `<ele>${c[2]}</ele>` : ''}</trkpt>`).join('\n');
    telecharger(nomFichier() + '.gpx', `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="LaWatture beta" xmlns="http://www.topografix.com/GPX/1/1">\n${wpt}\n<trk><name>${x(trajet.dest.nom)}</name><trkseg>\n${trk}\n</trkseg></trk>\n</gpx>\n`, 'application/gpx+xml');
  }
  $('trExportGpx').onclick = exporterGpx;
  $('trExportJson').onclick = exporterJson;

  function choisirAlternative(i) {
    const p = trajet.gh.paths;
    if (i <= 0 || i >= p.length) return;
    const [x] = p.splice(i, 1); p.unshift(x);
    sauver(); plan = null; planEtat = 'aucun';
    dessinerTrajet(false); afficherResultats(); lancerPlan();
  }

  function majOptionsUI() {
    const o = (trajet && trajet.options) || options();
    $('optToll').checked = !!o.eviterPeages;
    $('optMotorway').checked = !!o.eviterAutoroutes;
    document.querySelectorAll('#optSpeed button').forEach((b) => b.classList.toggle('active', b.dataset.v === String(o.vitesseMax || 'none')));
  }
  function changerOption(k, v) {
    const o = Object.assign(options(), (trajet && trajet.options) || {}, { [k]: v });
    ls.set('options', o);
    if (trajet) { trajet.options = o; calculer({ sansCadrage: true }); }
    majOptionsUI();
  }
  $('optToll').onchange = (e) => changerOption('eviterPeages', e.target.checked);
  $('optMotorway').onchange = (e) => changerOption('eviterAutoroutes', e.target.checked);
  document.querySelectorAll('#optSpeed button').forEach((b) => { b.onclick = () => changerOption('vitesseMax', b.dataset.v); });
  $('trNext').onclick = () => allerA('recharge');
  $('trGo').onclick = () => demarrer(true);

  /* -------------------------------- Import --------------------------------- */
  $('trImport').onclick = $('exImport').onclick = () => $('fileInput').click();
  $('fileInput').onchange = (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const r = I.lire(f.name, String(rd.result));
        const c = r.gh.paths[0].points.coordinates, first = c[0], last = c[c.length - 1];
        const wp = (k) => (r.waypoints || []).filter((w) => w.kind === k);
        const start = wp('start')[0], end = wp('end')[0];
        trajet = {
          dest: end ? { nom: end.name || 'Arrivée', lat: end.lat, lng: end.lon } : { nom: r.nom, lat: last[1], lng: last[0] },
          depart: start ? { nom: start.name || 'Départ', lat: start.lat, lng: start.lon } : { nom: 'Début de la trace', lat: first[1], lng: first[0] },
          vias: (r.waypoints || []).filter((w) => w.kind === 'stop' || w.kind === 'pass').map((w) => ({ nom: w.name || (w.kind === 'pass' ? 'Point de passage' : 'Étape'), lat: w.lat, lng: w.lon, kind: w.kind })),
          options: options(), gh: r.gh, socDepart: V.actif() ? V.soc() : null, etat: 'prepare',
          importe: !r.waypoints,   // sans points de passage : trace suivie telle quelle
        };
        rc(); sauver();
        $('destInput').value = trajet.dest.nom;
        plan = null; planEtat = 'aucun';
        toast(`Trace « ${r.nom} » importée${r.instructions ? '' : ' (sans instructions de guidage)'}.`);
        allerA('tracer');
        dessinerTrajet(true); afficherResultats(); lancerPlan();
      } catch (err) { toast('Import impossible : ' + err.message, 'error'); }
    };
    rd.readAsText(f);
  };

  /* ------------------------------- Recharge -------------------------------- */
  document.querySelectorAll('#rcSoc button').forEach((b) => {
    b.onclick = () => {
      trajet.socDepart = Math.max(5, Math.min(100, (trajet.socDepart || 80) + +b.dataset.d));
      V.setSoc(trajet.socDepart); sauver(); lancerPlan();
    };
  });
  [['rgArret', 'arret'], ['rgDest', 'dest'], ['rgPmin', 'pmin'], ['rgRayon', 'rayon']].forEach(([id, k]) => {
    document.querySelectorAll(`#${id} button`).forEach((b) => {
      b.onclick = () => {
        rc()[k] = +b.dataset.v;
        const d = rcDefaut(); d[k] = +b.dataset.v; ls.set('rc', { arret: d.arret, dest: d.dest, pmin: d.pmin, rayon: d.rayon });
        sauver(); lancerPlan();
      };
    });
  });
  $('rcVehEdit').onclick = () => ouvrirVehicule();
  $('rcGo').onclick = () => demarrer(false);

  /* -------------------------------- Rouler --------------------------------- */
  $('endBtn').onclick = () => {
    const fa = NAV.facteurAppris(), veh = V.actif();
    if (fa && fa.mesure && fa.km >= 30 && veh) {
      veh.facteur = Math.round(fa.ratio * 100) / 100; V.maj(veh);
      toast(`Facteur de consommation appris : ×${veh.facteur.toFixed(2)} (gardé pour ${veh.nom}).`);
    }
    NAV.arreter(); clearInterval(dispoTimer); bornesRoute = [];
    trajet = null; plan = null; planEtat = 'aucun'; idb.remove('trajet');
    dessinerTrajet(false);
    $('destInput').value = ''; $('resultCard').hidden = true;
    allerA('express');
  };
  $('voiceBtn').onclick = () => NAV.basculerVoix();
  autocomplete($('detourInput'), $('detourSugg'), (d) => {
    $('detourInput').value = ''; $('detourSugg').innerHTML = ''; $('detourInput').blur();
    sheetCtl.set('low');
    NAV.detourVers({ lat: d.lat, lng: d.lng, nom: d.nom });
  });
  $('detourAct').onclick = () => NAV.annulerDetour();
  $('recenterHint').onclick = () => NAV.recentrer();
  $('rejoinBtn').onclick = () => { sheetCtl.set('low'); NAV.rejoindre('demandé'); };
  /* ------------------------- Réglages du guidage ------------------------- */
  const segActif = (id, v) => document.querySelectorAll(`#${id} button`).forEach((b) => b.classList.toggle('active', b.dataset.v === String(v)));
  function majReglagesUI() {
    const r = NAV.reglage;
    segActif('rgVoix', r.voix() ? 1 : 0); segActif('rgVue', r.vue()); segActif('rgZoom', r.zoomAuto() ? 1 : 0);
    segActif('rgEffacer', r.effacer() ? 1 : 0); segActif('optHorsTrace', r.horsTrace()); segActif('rgSim', r.simVitesse());
  }
  const surSeg = (id, fn) => document.querySelectorAll(`#${id} button`).forEach((b) => { b.onclick = () => { fn(b.dataset.v); majReglagesUI(); majBoutonsCarte(); }; });
  surSeg('rgVoix', (v) => NAV.basculerVoix(v === '1'));
  surSeg('rgVue', (v) => NAV.changerVue(v));
  surSeg('rgZoom', (v) => { ls.set('zoomAuto', v === '1'); if (NAV.actif()) NAV.recentrer(); });
  surSeg('rgEffacer', (v) => ls.set('effacer', v === '1'));
  surSeg('optHorsTrace', (v) => ls.set('horsTrace', v));
  surSeg('rgSim', (v) => ls.set('simVitesse', +v));
  $('simBtn').onclick = basculerSimulation;
  majReglagesUI();

  /* ------------------------ Onglets Guidage / Bornes / Trajet ------------------------ */
  let ongletNav = ls.get('ongletNav', 'guidage');
  function choisirOnglet(o) {
    ongletNav = o; ls.set('ongletNav', o);
    segActif('navTabs', o);
    document.querySelectorAll('.nav-tab').forEach((x) => { x.hidden = x.dataset.tab !== o; });
    rafraichirListes(true);
  }
  surSeg('navTabs', (v) => choisirOnglet(v));
  choisirOnglet(ongletNav);
  let listesT = 0;
  function rafraichirListes(force) {
    if (mode !== 'rouler' || !NAV.actif()) return;
    if (!force && (Date.now() - listesT < 2000 || sheetCtl.get() === 'low')) return;
    listesT = Date.now();
    if (ongletNav === 'bornes') afficherBornesListe();
    else if (ongletNav === 'trajet') afficherTrajetListe();
  }

  // Liste des prochaines bornes le long de l'itinéraire suivi
  const filtresBornes = () => Object.assign({ pmin: 50, rayon: 3, etapes: 0, ops: [] }, ls.get('filtresBornes', {}));
  let listeBornesCache = null;
  function bornesListe() {
    const f = filtresBornes(), veh = V.actif();
    const cle = [trajet && trajet.gh && trajet.gh.paths[0].distance, f.rayon, f.pmin, veh && veh.id].join('|');
    if (listeBornesCache && listeBornesCache.cle === cle) return listeBornesCache.l;
    if (!B.pret() || !trajet || !trajet.gh) return null;
    const l = B.couloir(E.trace(trajet.gh.paths[0]), veh, { rayonKm: f.rayon, pMin: veh ? Math.min(f.pmin, veh.dcMaxKw) : f.pmin, kmMin: 0 });
    listeBornesCache = { cle, l };
    return l;
  }
  const pdcOuvert = new Set();
  function afficherBornesListe() {
    const box = $('stationList'), f = filtresBornes(), etat = NAV.etat();
    const l = bornesListe();
    if (!l) { box.innerHTML = '<p class="hint">Chargement de la base des bornes…</p>'; B.charger().then(() => rafraichirListes(true)).catch(() => { box.innerHTML = '<p class="hint">Base des bornes indisponible (hors ligne ?).</p>'; }); return; }
    const prevus = new Map((trajet.arretsRoute || []).map((a, i) => [a.st.id, i + 1]));
    // Opérateurs présents (les plus fréquents en premier)
    const nb = new Map(); l.forEach((c) => nb.set(c.st.op, (nb.get(c.st.op) || 0) + 1));
    const ops = [...nb.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map((x) => x[0]);
    $('stOps').innerHTML = '';
    ops.forEach((op) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = op; b.className = f.ops.includes(op) ? 'on' : '';
      b.onclick = () => { const g = filtresBornes(); g.ops = g.ops.includes(op) ? g.ops.filter((x) => x !== op) : g.ops.concat(op); ls.set('filtresBornes', g); rafraichirListes(true); };
      $('stOps').appendChild(b);
    });
    segActif('stPmin', f.pmin); segActif('stRayon', f.rayon); segActif('stEtapes', f.etapes);
    $('stFiltersSum').textContent = `Filtres · ≥ ${f.pmin || 0} kW · ${f.rayon} km${f.etapes ? ' · arrêts prévus' : ''}${f.ops.length ? ' · ' + f.ops.length + ' opérateur(s)' : ''}`;
    const age = B.dispoAge();
    $('liveFresh').textContent = age ? `Disponibilités mises à jour il y a ${Math.max(0, Math.round((Date.now() - age) / 60000))} min · toucher pour actualiser` : 'Disponibilités en direct : toucher pour les charger';
    const km0 = etat.km;
    const rows = l.filter((c) => c.km >= km0 - 0.05 && (!f.etapes || prevus.has(c.st.id)) && (!f.ops.length || f.ops.includes(c.st.op) || prevus.has(c.st.id))).slice(0, 60);
    if (!rows.length) { box.innerHTML = `<p class="hint">${f.etapes ? 'Aucun arrêt prévu devant vous.' : 'Aucune borne devant vous avec ces filtres.'}</p>`; return; }
    box.innerHTML = '';
    rows.forEach((c) => {
      const st = c.st, d = B.dispoDe(st.id), n = prevus.get(st.id);
      const soc = NAV.socAuKm(c.km, c.dKm);
      const el = document.createElement('div');
      el.className = 'st-card' + (n ? ' is-stage' : '');
      const cls = !d || !d.connus ? 'dispo-na' : d.libres === 0 ? 'dispo-alert' : d.libres <= d.connus / 3 ? 'dispo-warn' : 'dispo-ok';
      el.innerHTML = `<div class="nav-col"><span class="dist">${fmtKm(Math.max(0, c.km - km0))}</span><span class="det">↳ ${c.dKm.toFixed(1).replace('.', ',')} km</span>`
        + (soc != null ? `<span class="soc-mini${soc < 5 ? ' low' : soc < 15 ? ' mid' : ''}">${Math.round(soc)} %</span>` : '')
        + (n ? `<span class="stage-badge">Arrêt ${n}</span>` : '') + `</div>`
        + `<div class="info"><b></b><small class="nm"></small><small class="ad"></small></div>`
        + `<div class="tech">${Math.round(c.pEff || st.pwr)} kW<small class="${cls}">${d && d.connus ? `${d.libres}/${d.connus} libres` : `${st.n} PDC`}</small></div>`;
      el.querySelector('b').textContent = st.op;
      el.querySelector('.nm').textContent = st.nom || '';
      el.querySelector('.ad').textContent = st.adr || '';
      el.onclick = () => { NAV.centrerSur(st.lat, st.lon, 15); popupBorne(st, c.pEff); };
      el.querySelector('.tech').onclick = (ev) => { ev.stopPropagation(); if (pdcOuvert.has(st.id)) pdcOuvert.delete(st.id); else pdcOuvert.add(st.id); rafraichirListes(true); };
      if (pdcOuvert.has(st.id)) {
        const tb = document.createElement('table'); tb.className = 'pdc-table';
        tb.innerHTML = '<thead><tr><th>Point de charge</th><th>État</th><th>Occupation</th><th>Heure</th></tr></thead><tbody></tbody>';
        const lignes = d && d.pdcs && d.pdcs.length ? d.pdcs : (st.pdcs || []).map((id) => ({ id, etat: '?', occ: '?', h: '' }));
        lignes.forEach((x) => { const tr = document.createElement('tr'); [x.id, x.etat, x.occ, x.h].forEach((v) => { const td = document.createElement('td'); td.textContent = v; tr.appendChild(td); }); tb.tBodies[0].appendChild(tr); });
        el.appendChild(tb);
      }
      box.appendChild(el);
    });
  }
  surSeg('stPmin', (v) => { const g = filtresBornes(); g.pmin = +v; ls.set('filtresBornes', g); listeBornesCache = null; rafraichirListes(true); });
  surSeg('stRayon', (v) => { const g = filtresBornes(); g.rayon = +v; ls.set('filtresBornes', g); listeBornesCache = null; rafraichirListes(true); });
  surSeg('stEtapes', (v) => { const g = filtresBornes(); g.etapes = +v; ls.set('filtresBornes', g); rafraichirListes(true); });
  $('liveFresh').onclick = () => {
    const l = bornesListe(); if (!l) return;
    const km0 = NAV.etat() ? NAV.etat().km : 0;
    $('liveFresh').textContent = 'Mise à jour des disponibilités…';
    B.majDispos(l.filter((c) => c.km >= km0 - 0.05).slice(0, 300).map((c) => c.st)).then(() => rafraichirListes(true)).catch(() => toast('Disponibilités indisponibles (hors ligne ?).', 'error'));
  };

  // Vue Trajet : étapes et recharges restantes, puis l'arrivée
  function afficherTrajetListe() {
    const box = $('tripList'), etat = NAV.etat();
    const km0 = etat.km, maintenant = Date.now();
    const nodes = etat.etapes.filter((e) => !e.passee && !e.pass && e.km >= km0 - 0.05).map((e) => ({ type: e.charge ? 'charge' : 'etape', e, km: e.km }))
      .concat([{ type: 'fin', km: etat.totalKm }]);
    let html = '', prev = null;
    nodes.forEach((n, i) => {
      if (i > 0) html += `<div class="trip-leg">↓ ${fmtKm(Math.max(0, n.km - prev.km))} · ${fmtDuree(Math.max(0, NAV.secondesJusque(n.km) - NAV.secondesJusque(prev.km) - (prev.type === 'charge' ? (prev.e.charge.min + 4) * 60 : 0)))}</div>`;
      const s = NAV.secondesJusque(n.km), soc = NAV.socAuKm(n.km);
      const heure = new Date(maintenant + s * 1000).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
      const titre = n.type === 'fin' ? 'Arrivée' : n.type === 'charge' ? `Recharge · ${esc(n.e.nom.split(' — ')[0])}` : `Étape ${n.e.etape || ''}`;
      const sous = n.type === 'fin' ? esc(trajet.dest.nom) : n.type === 'charge' ? esc(n.e.nom.split(' — ')[1] || '') : esc(n.e.nom);
      const charge = n.type === 'charge' ? `<div class="tn-sub">${Math.round(soc != null ? soc : n.e.charge.arr)} → ${Math.round(n.e.charge.dep)} % · ⚡ ${Math.round(n.e.charge.min)} min${n.e.id && B.texteDispo(n.e.id) ? ' · ' + esc(B.texteDispo(n.e.id)) : ''}</div>` : '';
      html += `<div class="trip-node${i === 0 ? ' is-next' : ''}${n.type === 'charge' ? ' is-stage' : ''}" data-i="${i}"><span class="tn-ico">${n.type === 'fin' ? '🏁' : n.type === 'charge' ? '⚡' : '⚑'}</span>`
        + `<div class="tn-main"><div class="tn-title">${titre}</div><div class="tn-sub">${sous}</div>${charge}</div>`
        + `<div class="tn-right"><b>${fmtKm(Math.max(0, n.km - km0))}</b>${heure} · ${fmtDuree(s)}${soc != null ? `<br><span class="soc-mini${soc < 5 ? ' low' : soc < 15 ? ' mid' : ''}">${Math.round(soc)} %</span>` : ''}</div></div>`;
      prev = n;
    });
    box.innerHTML = html;
    box.querySelectorAll('.trip-node').forEach((el) => {
      const n = nodes[+el.dataset.i];
      el.onclick = () => { if (n.type === 'fin') NAV.centrerSur(trajet.dest.lat, trajet.dest.lng, 14); else NAV.centrerSur(n.e.lat, n.e.lng, 15); };
    });
  }

  // OBD : chaque lecture devient un relevé de SoC (le module rouler décide s'il compte pour le facteur)
  function majBatterieUI() {
    const veh = V.actif();
    $('battLabel').hidden = $('battCard').hidden = !veh;
    $('obdBtn').textContent = OBD.connecte() ? 'Déconnecter OBD' : 'Connecter le dongle OBD';
    $('obdCalInfo').textContent = OBD.infoCalage();
    const c = OBD.infoCapacite();
    $('obdCapInfo').textContent = c ? `SoH ${c.soh.toFixed(1).replace('.', ',')} % · capacité brute ≈ ${c.brut.toFixed(1).replace('.', ',')} kWh` + (c.net ? ` · nette ≈ ${c.net.toFixed(1).replace('.', ',')} kWh` : ' · nette : 2 calages écartés de 20 points nécessaires') : '';
    $('obdCapUse').hidden = !(c && c.net && veh);
  }
  $('obdBtn').onclick = () => {
    if (OBD.connecte()) { OBD.deconnecter(); return; }
    OBD.connecter((soc) => { NAV.releve(soc, 'obd'); $('obdCal').hidden = false; majBatterieUI(); },
      (txt) => { $('obdStatus').textContent = txt || ''; majBatterieUI(); });
  };
  $('obdCalBtn').onclick = () => {
    const err = OBD.caler(parseFloat($('obdCalInput').value));
    if (err) toast(err, 'error'); else { $('obdCalInput').value = ''; toast('Calage enregistré.'); }
    majBatterieUI();
  };
  $('obdCalReset').onclick = () => { OBD.reinitCalage(); majBatterieUI(); };
  $('obdCapUse').onclick = () => {
    const c = OBD.infoCapacite(), veh = V.actif();
    if (!c || !c.net || !veh) return;
    veh.battKwh = c.net; V.maj(veh); majChip(); toast(`Capacité utile réglée à ${String(c.net).replace('.', ',')} kWh.`);
  };
  let socEdit = 80;
  $('socPill').onclick = () => {
    socEdit = Math.round(NAV.socNow() || 50);
    $('socStepVal').textContent = socEdit + ' %';
    $('socUndo').hidden = !(trajet && trajet.nav && trajet.nav.annul);
    $('socDialog').hidden = false;
  };
  document.querySelectorAll('#socStep button').forEach((b) => {
    b.onclick = () => { socEdit = Math.max(0, Math.min(100, socEdit + +b.dataset.d)); $('socStepVal').textContent = socEdit + ' %'; };
  });
  $('socCancel').onclick = () => { $('socDialog').hidden = true; };
  $('socSave').onclick = () => { $('socDialog').hidden = true; NAV.corrigerSoc(socEdit); V.setSoc(socEdit); toast(`Relevé ${socEdit} % enregistré.`); };
  $('socUndo').onclick = () => { $('socDialog').hidden = true; if (NAV.annulerReleve()) toast('Dernier relevé annulé.'); };

  /* ---------------------------- Profil véhicule ----------------------------- */
  let vehEdit = null, vehSoc = 80;
  function majChip() {
    const v = V.actif();
    $('vehChip').innerHTML = v ? `${esc(v.nom.split(' ').slice(0, 2).join(' '))}<small>${esc(String(v.battKwh).replace('.', ','))} kWh</small>` : 'Pas de VE<small>choisir</small>';
  }
  function remplirChampsVeh(v) {
    $('vNom').value = v.nom; $('vBatt').value = v.battKwh; $('vWltp').value = v.wltp; $('vC90').value = v.conso90;
    $('vMasse').value = v.masseKg; $('vDc').value = v.dcMaxKw; $('vPrise').value = v.prise;
  }
  function ouvrirVehicule() {
    const sel = $('vehModel');
    sel.innerHTML = '<option value="">— Choisir un modèle —</option>' + V.MODELES.map((m) => `<option value="${m.id}">${esc(m.nom)}</option>`).join('') + '<option value="autre">Autre (réglages détaillés)</option>';
    $('vPrise').innerHTML = Object.entries(V.PRISES).map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('');
    const actif = V.actif();
    vehEdit = actif ? Object.assign({}, actif) : null;
    sel.value = actif ? (actif.modele || 'autre') : '';
    if (vehEdit) remplirChampsVeh(vehEdit);
    $('vehDetails').open = !!(actif && !actif.modele);
    vehSoc = trajet && trajet.socDepart != null ? trajet.socDepart : V.soc(); $('vSocVal').textContent = vehSoc + ' %';
    $('vehDialog').hidden = false;
  }
  $('vehModel').onchange = (e) => {
    const m = V.MODELES.find((x) => x.id === e.target.value);
    const keepId = vehEdit && vehEdit.id;
    vehEdit = m ? V.depuisModele(m) : V.vide();
    if (keepId) vehEdit.id = keepId;
    remplirChampsVeh(vehEdit);
    if (e.target.value === 'autre') $('vehDetails').open = true;
  };
  $('vWltp').oninput = () => { const w = parseFloat($('vWltp').value); if (w > 0) $('vC90').value = V.conso90DepuisWltp(w); };
  document.querySelectorAll('#vSoc button').forEach((b) => {
    b.onclick = () => { vehSoc = Math.max(5, Math.min(100, vehSoc + +b.dataset.d)); $('vSocVal').textContent = vehSoc + ' %'; };
  });
  function apresChangementVehicule() {
    $('vehDialog').hidden = true;
    majChip();
    plan = null; planEtat = 'aucun';
    appliquerMode();
    if (trajet && trajet.gh) lancerPlan();
  }
  $('vehSave').onclick = () => {
    if (!vehEdit) { toast('Choisissez un modèle (ou « Autre »).', 'error'); return; }
    const num = (id, d) => { const x = parseFloat($(id).value); return x > 0 ? x : d; };
    const ancienneConso = vehEdit.conso90;
    Object.assign(vehEdit, { nom: $('vNom').value.trim() || vehEdit.nom, battKwh: num('vBatt', vehEdit.battKwh), wltp: num('vWltp', vehEdit.wltp),
      conso90: num('vC90', vehEdit.conso90), masseKg: num('vMasse', vehEdit.masseKg), dcMaxKw: num('vDc', vehEdit.dcMaxKw), prise: $('vPrise').value || vehEdit.prise });
    if (vehEdit.conso90 !== ancienneConso) vehEdit.facteur = 1;   // conso de référence changée à la main : le facteur appris n'a plus de sens
    if (!vehEdit.acMaxKw) vehEdit.acMaxKw = 11;
    const existe = V.etat().liste.some((v) => v.id === vehEdit.id);
    if (existe) { V.maj(vehEdit); V.choisir(vehEdit.id); } else V.ajouter(vehEdit);
    V.setSoc(vehSoc);
    if (trajet) { trajet.socDepart = vehSoc; sauver(); }
    apresChangementVehicule();
  };
  $('vehNone').onclick = () => { V.sansVE(); apresChangementVehicule(); };
  $('vehChip').onclick = ouvrirVehicule;

  /* -------------------------------- Démarrage ------------------------------- */
  (async function init() {
    majChip(); majOptionsUI(); afficherRecents();
    $('optBornes').checked = !!ls.get('coucheBornes', false);
    tarifs = await R.chargerTarifs();
    const t = await idb.get('trajet');
    if (t && t.gh && Date.now() - (t.ts || 0) < 12 * 3600e3) {
      trajet = t;
      if (!trajet.vias) trajet.vias = [];
      $('destInput').value = t.dest.nom;
      if (t.etat === 'rouler') { allerA('rouler', true); toast('Trajet en cours repris.'); }
      else { appliquerMode(); dessinerTrajet(true); afficherResultats(); lancerPlan(); }
    } else {
      if (t) idb.remove('trajet');
      if (location.hash && location.hash !== '#express') history.replaceState(null, '', '#express');
      appliquerMode();
    }
    if ($('optBornes').checked) basculerCoucheBornes(true);
    if (!V.configure()) ouvrirVehicule();
    maPosition(6000).then((p) => { if (!trajet) map.setView(p, 12); }).catch(() => {});
  })();

  if ('serviceWorker' in navigator) global.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
})(window);
