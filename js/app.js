/* ============================================================================
   app.js — prototype v2 de LaWatture : accueil et itinéraire.
   Vues du tiroir : accueil, recherche, éditeur, options, itinéraire,
   feuille de route, aperçu de la trace, détail. Le guidage viendra ensuite.
   ========================================================================== */
(function (global) {
  'use strict';
  const { ls, esc, hav, fmt, uid } = global.LW2;
  const RT = global.LW2.routage, TR = global.LW2.trace;
  const LW = global.LW, LWC = global.LWC;
  const $ = (id) => document.getElementById(id);
  const body = document.body;

  /* --------------------------------- État --------------------------------- */
  const OPTS0 = { optim: 'temps', limite: 0, eviterPeages: false, eviterAutoroutes: false, eviterFerries: false };
  const S = {
    points: ls.get('points', []),
    options: (({ vitesse, ...o }) => Object.assign({}, OPTS0, o))(ls.get('options', {})),
    depart: null,
    alts: [], sel: 0, importe: null,
    view: 'accueil', back: [], selPt: -1, search: null, calc: 0, fix: null, calcSig: '',
  };
  const alt = () => S.alts[S.sel] || null;
  const sauverPoints = () => ls.set('points', S.points.map(({ id, nom, detail, lat, lng, kind, arret, maPos }) => ({ id, nom, detail, lat, lng, kind, arret, maPos })));
  const sauverOptions = () => ls.set('options', S.options);
  const ROUTE_VIEWS = ['itineraire', 'feuille', 'apercu', 'detail'];
  // Ce qui change l'itinéraire lui-même (pas l'heure de départ, ni la durée des arrêts, ni le critère « optimiser »)
  const signature = () => JSON.stringify([S.points.map((p) => [p.maPos ? 'me' : p.lat, p.maPos ? 0 : p.lng, p.kind === 'end' || p.kind === 'start' ? p.kind : (p.kind === 'pass' ? 'p' : 's')]),
    [S.options.limite, S.options.eviterPeages, S.options.eviterAutoroutes, S.options.eviterFerries]]);
  const aJour = () => !!alt() && S.calcSig === signature();

  /* -------------------------------- Message ------------------------------- */
  let toastT = null;
  function toast(msg, type) {
    const t = $('toast'); t.textContent = msg; t.className = 'toast show' + (type ? ' ' + type : '');
    clearTimeout(toastT); toastT = setTimeout(() => { t.className = 'toast'; }, type === 'error' ? 4500 : 2800);
  }

  /* ------------------------------- Carte ---------------------------------- */
  const sheet = $('sheet'), handle = $('sheetHandle'), pinned = $('sheetPinned');
  const landscape = global.matchMedia('(orientation: landscape) and (min-width: 560px)');
  let map = null;
  const HIGH = { recherche: 1, editeur: 1, options: 1, feuille: 1, detail: 1 };
  const sheetCtl = LW.sheet({
    el: sheet, handles: [handle, $('sheetBuffer')], body: $('sheetBody'), landscape, initial: 'mid',
    map: () => map,
    heights: () => {
      const vh = global.innerHeight, top = 56, foot = $('sheetFoot').offsetHeight;
      const low = handle.offsetHeight + pinned.offsetHeight + (foot || 6);
      // Accueil : le tiroir ne montre que la recherche et les raccourcis (le reste est dans des panneaux)
      if (S.view === 'accueil') return { low, mid: low, high: low };
      return { low, mid: Math.round(vh * 0.5), high: Math.max(vh - top, 200) };
    },
    noDrag: 'input, .seg, .tiles, .stepper, .grip',
    onTap: (st) => sheetCtl.set(st === 'low' ? 'mid' : st === 'mid' ? 'high' : 'low'),
  });
  map = LW.map('map', { minZoom: 2, maxZoom: 19, zoomControl: false });
  sheetCtl.refresh();
  // Ouverture : dernière position connue, sinon la France ; le GPS recadre dès qu'il répond (cf. Démarrage)
  const posConnue = ls.get('dernierePos', null);
  requestAnimationFrame(() => {
    map.invalidateSize();
    if (posConnue) map.setView(posConnue, 14);
    else map.fitBounds(LW.latLngBounds([42.3, -4.8], [51.1, 8.2]), { padding: [10, 10] });
  });

  const opa = () => ls.get('opacite', 100) / 100;
  const COL = () => getComputedStyle(document.documentElement);
  // Rendu fin façon ABRP : trace bleu vif à liseré bleu clair, alternatives bleu nuit à liseré bleu
  const GH = { route: '#0A6CF5', bord: '#96CBFF', alt: '#0C2D5A', altBord: '#5B96D8',
    // Mode « péages » (comme GraphHopper Maps) : gratuit vert, payant rouge, liseré bleu et halo blanc
    gratuit: '#4CAF50', payant: '#E53935', bordPeage: '#6F93BE', halo: '#FFFFFF' };
  const altLayer = LW.geojson({ id: 'alts', before: 'top', z: 380, layers: [
    { type: 'line', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': GH.altBord, 'line-width': 18, 'line-opacity': 0 } },
    { type: 'line', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': GH.altBord, 'line-width': 6.5, 'line-opacity': 1 } },
    { type: 'line', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': GH.alt, 'line-width': 4.5, 'line-opacity': 1 } }] });
  const routeHalo = LW.polyline([], { id: 'route-halo', before: 'top', z: 396, color: GH.halo, weight: 9, opacity: opa() });
  const routeCase = LW.polyline([], { id: 'route-bord', before: 'top', z: 398, color: GH.bord, weight: 7, opacity: opa() });
  const routeLine = LW.polyline([], { id: 'route', before: 'top', z: 400, color: GH.route, weight: 4.5, opacity: opa() });
  const tollLine = LW.polyline([], { id: 'peage', before: 'top', z: 420, color: GH.payant, weight: 4.5, opacity: opa() });
  const routeHit = LW.polyline([], { id: 'route-hit', before: 'top', z: 430, color: '#000', weight: 22, opacity: 0 });
  map.addLayer(altLayer); map.addLayer(routeHalo); map.addLayer(routeCase); map.addLayer(routeLine); map.addLayer(tollLine); map.addLayer(routeHit);
  // Couleurs des tracés selon le thème (relevées sur ABRP) : de jour, trace bleu vif bordée de bleu marine,
  // alternatives bleu ciel ; de nuit, trace bleu vif bordée de bleu clair, alternatives bleu nuit
  const sombre = global.matchMedia('(prefers-color-scheme: dark)');
  function couleurs() {
    Object.assign(GH, sombre.matches ? { bord: '#96CBFF', alt: '#0C2D5A', altBord: '#5B96D8' } : { bord: '#0A3570', alt: '#9DB8E3', altBord: '#7F9CC4' });
    const L = altLayer._layers;
    L[1].paint['line-color'] = GH.altBord; L[2].paint['line-color'] = GH.alt;
    try { if (map.gl.getLayer('alts-1')) { map.gl.setPaintProperty('alts-1', 'line-color', GH.altBord); map.gl.setPaintProperty('alts-2', 'line-color', GH.alt); } } catch (e) {}
    routeCase.setStyle({ color: GH.bord });
  }
  couleurs();
  sombre.addEventListener('change', () => { couleurs(); dessiner(); });

  let ptMarkers = [], gateMarkers = [], meMarker = null;
  const FC = (features) => ({ type: 'FeatureCollection', features });

  /* ----------------------------- Position GPS ----------------------------- */
  function maPosition(timeout = 9000) {
    return new Promise((res, rej) => {
      if (!navigator.geolocation) { rej(new Error('Géolocalisation indisponible')); return; }
      navigator.geolocation.getCurrentPosition((p) => {
        S.fix = { lat: p.coords.latitude, lng: p.coords.longitude, ts: Date.now() };
        ls.set('dernierePos', { lat: +S.fix.lat.toFixed(5), lng: +S.fix.lng.toFixed(5) });
        montrerMoi(); res(S.fix);
      }, (e) => rej(e), { enableHighAccuracy: true, timeout, maximumAge: 60000 });
    });
  }
  function montrerMoi() {
    if (!S.fix) return;
    if (!meMarker) meMarker = LW.marker(S.fix, { html: '<div class="dot"></div>', className: 'mk me', anchor: 'center', interactive: false }).addTo(map);
    else meMarker.setLatLng(S.fix);
  }
  $('btnPos').onclick = () => maPosition().then((p) => map.setView(p, 14)).catch(() => toast('Position introuvable.', 'error'));
  $('btnCadrer').onclick = () => cadrer();

  /* -------------------------------- Vues --------------------------------- */
  function setView(v, state, opt = {}) {
    if (!opt.noHistory && S.view !== v && v !== 'accueil') S.back.push(S.view);
    if (v === 'accueil') S.back = [];
    S.view = v;
    sheet.dataset.view = v;
    $('legend').hidden = !(['apercu', 'detail'].includes(v) && alt());
    $('btnCadrer').hidden = !(ROUTE_VIEWS.includes(v) && alt());
    fermerPop();
    rendre();
    dessiner();
    sheetCtl.set(state || (HIGH[v] ? 'high' : 'mid'));
    $('sheetBody').scrollTop = 0;
  }
  function retour() {
    const v = S.back.pop() || 'accueil';
    setView(v, null, { noHistory: true });
  }
  function rendre() {
    ({ accueil: rAccueil, recherche: rRecherche, editeur: rEditeur, options: rOptions, itineraire: rItin, apercu: rApercu }[S.view] || (() => {}))();
  }

  /* ------------------------------ Lieux ----------------------------------- */
  const favoris = () => Object.assign({ maison: null, travail: null, lieux: [] }, ls.get('favoris', {}));
  const recents = () => ls.get('recents', []);
  function ajouterRecent(p) {
    if (!p || p.maPos) return;
    const r = recents().filter((x) => Math.abs(x.lat - p.lat) + Math.abs(x.lng - p.lng) > 1e-4);
    r.unshift({ nom: p.nom, detail: p.detail || '', lat: p.lat, lng: p.lng, ts: Date.now() });
    ls.set('recents', r.slice(0, 8));
  }
  const nomCourt = (p) => (p ? (p.maPos ? 'Ma position' : (p.nom || 'Point sur la carte')) : '—');
  const lieu = (o, kind) => ({ id: uid(), nom: o.nom || 'Point sur la carte', detail: o.detail || '', lat: o.lat, lng: o.lng, kind, arret: kind === 'stop' ? (o.arret || 0) : 0, maPos: !!o.maPos });
  const maPos = () => ({ id: uid(), nom: 'Ma position', detail: '', lat: S.fix ? S.fix.lat : null, lng: S.fix ? S.fix.lng : null, kind: 'start', arret: 0, maPos: true });
  function normaliser() {
    const n = S.points.length;
    S.points.forEach((p, i) => {
      if (i === 0) p.kind = 'start';
      else if (i === n - 1) p.kind = 'end';
      else if (p.kind !== 'pass') { p.kind = 'stop'; p.arret = p.arret || 0; }
    });
  }
  // Emplacement d'un nouvel arrêt qui allonge le moins le trajet
  function meilleurRang(p) {
    const pts = S.points;
    if (pts.length < 2) return pts.length;
    let best = pts.length - 1, bc = Infinity;
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1], b = pts[k];
      if (a.lat == null || b.lat == null) continue;
      const c = hav([a.lat, a.lng], [p.lat, p.lng]) + hav([p.lat, p.lng], [b.lat, b.lng]) - hav([a.lat, a.lng], [b.lat, b.lng]);
      if (c < bc) { bc = c; best = k; }
    }
    return best;
  }

  /* ------------------------------ Accueil --------------------------------- */
  function itemLieu(icon, titre, sous, attrs, x) {
    return `<button class="item" ${attrs}>${icon}<span><b>${esc(titre)}</b><small>${esc(sous)}</small></span>${x ? `<span class="x" role="button" aria-label="Retirer" data-x="${x}">✕</span>` : '<span class="muted">›</span>'}</button>`;
  }
  const IC = {
    home: '<svg viewBox="0 0 24 24" class="c-green"><path d="M3 11 12 3l9 8v10H3V11Z"/></svg>',
    work: '<svg viewBox="0 0 24 24" class="c-blue"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V4h6v3"/></svg>',
    star: '<svg viewBox="0 0 24 24" class="c-amber"><path d="m12 3 2.8 5.8 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.3l1-6.2L3 9.7l6.2-.9L12 3Z"/></svg>',
    clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    book: '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4V3Z"/></svg>',
    pin: '<svg viewBox="0 0 24 24"><path d="M12 21s-7-6.5-7-12a7 7 0 0 1 14 0c0 5.5-7 12-7 12Z"/><circle cx="12" cy="9" r="2.5"/></svg>',
    me: '<svg viewBox="0 0 24 24" class="c-blue"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>',
    resume: '<svg viewBox="0 0 24 24" class="c-green"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  };
  function rAccueil() {
    const f = favoris();
    $('qTravailTxt').textContent = f.travail ? 'Travail' : 'Définir travail';
    $('qMaisonTxt').textContent = f.maison ? 'Maison' : 'Définir maison';
    dessinerFavoris();
  }
  $('homeSearch').onclick = () => ouvrirRecherche({ mode: 'dest' });
  $('homeOpts').onclick = () => setView('options', 'high');
  document.querySelectorAll('[data-fav]').forEach((b) => { b.onclick = () => allerFavori(b.dataset.fav); });
  $('qTrips').onclick = () => { rTrajets(); ouvrirPanneau('panelTrajets'); };
  $('qEdit').onclick = () => { rFavoris(); ouvrirPanneau('panelFavoris'); };

  /* ---- Mes trajets : enregistrés et récents ---- */
  let trTab = 'enr';
  const ICM = {
    clock: '<svg viewBox="0 0 24 24"><circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M6 16V10a4 4 0 0 1 4-4h6"/></svg>',
    stops: '<svg viewBox="0 0 24 24"><path d="M12 21s-7-6.5-7-12a7 7 0 0 1 14 0c0 5.5-7 12-7 12Z"/><circle cx="12" cy="9" r="2.5"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  };
  const dateCourte = (ts) => new Date(ts).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
  function carteTrajet(titre, lignes, pied, attrs, x) {
    return `<div class="tc"><button class="tc-txt" ${attrs}><b>${esc(titre)}</b>${lignes.map(([ic, t]) => `<span>${ic}${esc(t)}</span>`).join('')}${pied ? `<small>${esc(pied)}</small>` : ''}</button>`
      + (x ? `<button class="x" data-x="${x}" aria-label="Retirer">${ICM.x}</button>` : '') + '</div>';
  }
  function rTrajets() {
    $('trTabs').querySelectorAll('button').forEach((b) => { const on = b.dataset.t === trTab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    let h = '';
    if (trTab === 'enr') {
      h = ls.get('trajets', []).map((t, i) => carteTrajet(t.nom,
        [t.km ? [ICM.clock, fmt.km(t.km)] : null, t.pts && t.pts.length > 2 ? [ICM.stops, (t.pts.length - 2) + ' arrêt(s)'] : null].filter(Boolean),
        t.ts ? 'Enregistré le ' + dateCourte(t.ts) : '', `data-trip="${i}"`, 'trip:' + i)).join('');
      if (!h) h = '<div class="bn-state">Aucun trajet enregistré.<br>Sur un itinéraire, touchez « Partager » puis « Enregistrer le trajet ».</div>';
    } else {
      const last = ls.get('dernier', null);
      if (last && last.points && last.points.length > 1) h += carteTrajet('Reprendre : ' + last.titre, [], 'Dernier itinéraire calculé', 'data-resume="1"', '');
      h += recents().map((p, i) => carteTrajet(p.nom, p.detail ? [[ICM.stops, p.detail]] : [], p.ts ? dateCourte(p.ts) : '', `data-rec="${i}"`, 'rec:' + i)).join('');
      if (!h) h = '<div class="bn-state">Aucune destination récente.</div>';
    }
    $('trList').innerHTML = h;
  }
  $('trTabs').onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) { trTab = b.dataset.t; rTrajets(); } };

  /* ---- Favoris ---- */
  function rFavoris() {
    const f = favoris();
    let h = itemLieu(IC.home, 'Maison', f.maison ? (f.maison.detail || f.maison.nom) : 'Définir une adresse', f.maison ? 'data-go="maison"' : 'data-def="maison"', f.maison ? 'maison' : '');
    h += itemLieu(IC.work, 'Travail', f.travail ? (f.travail.detail || f.travail.nom) : 'Définir une adresse', f.travail ? 'data-go="travail"' : 'data-def="travail"', f.travail ? 'travail' : '');
    f.lieux.forEach((l, i) => { h += itemLieu(IC.star, l.nom, l.detail || '', `data-go="fav:${i}"`, 'fav:' + i); });
    $('fvList').innerHTML = h;
    $('fvCarte').checked = ls.get('favorisCarte', false);
  }
  $('fvAdd').onclick = () => { fermerPanneaux(); ouvrirRecherche({ mode: 'fav-lieu' }); };
  $('fvCarte').onchange = () => { ls.set('favorisCarte', $('fvCarte').checked); dessinerFavoris(); };

  // Listes des panneaux Mes trajets et Favoris : aller, reprendre, retirer, définir
  function clicListe(e) {
    const x = e.target.closest('[data-x]');
    if (x) {
      e.stopPropagation();
      const k = x.dataset.x, f = favoris();
      if (k === 'maison' || k === 'travail') { f[k] = null; ls.set('favoris', f); }
      else if (k.startsWith('fav:')) { f.lieux.splice(+k.slice(4), 1); ls.set('favoris', f); }
      else if (k.startsWith('rec:')) { const r = recents(); r.splice(+k.slice(4), 1); ls.set('recents', r); }
      else if (k.startsWith('trip:')) { const t = ls.get('trajets', []); t.splice(+k.slice(5), 1); ls.set('trajets', t); }
      rTrajets(); rFavoris(); rAccueil(); return;
    }
    const def = e.target.closest('[data-def]'); if (def) { fermerPanneaux(); ouvrirRecherche({ mode: 'fav-' + def.dataset.def }); return; }
    const go = e.target.closest('[data-go]'); if (go) { fermerPanneaux(); allerFavori(go.dataset.go); return; }
    const rec = e.target.closest('[data-rec]'); if (rec) { fermerPanneaux(); allerA(recents()[+rec.dataset.rec]); return; }
    const tr = e.target.closest('[data-trip]');
    if (tr) { fermerPanneaux(); const t = ls.get('trajets', [])[+tr.dataset.trip]; if (t) { S.points = t.pts.map((p) => ({ ...p, id: uid() })); if (t.options) S.options = Object.assign({}, OPTS0, t.options); planifier(); } return; }
    if (e.target.closest('[data-resume]')) { fermerPanneaux(); const l = ls.get('dernier', null); if (l) { S.points = l.points.map((p) => ({ ...p, id: uid() })); planifier(); } }
  }
  $('panelTrajets').addEventListener('click', clicListe);
  $('panelFavoris').addEventListener('click', clicListe);
  function allerFavori(k) {
    const f = favoris();
    const p = k.startsWith('fav:') ? f.lieux[+k.slice(4)] : f[k];
    if (!p) { ouvrirRecherche({ mode: 'fav-' + k }); return; }
    allerA(p);
  }
  function allerA(p) {
    S.points = [maPos(), lieu(p, 'end')];
    S.importe = null;
    ajouterRecent(p);
    planifier();
  }

  /* ------------------------------ Recherche -------------------------------- */
  const CTX = {
    dest: 'Destination', depart: 'Point de départ', ajout: 'Ajouter un arrêt', remplacer: 'Changer ce point',
    'fav-maison': 'Définir l\'adresse de la maison', 'fav-travail': 'Définir l\'adresse du travail', 'fav-lieu': 'Ajouter un favori',
  };
  let srT = null, srRes = [];
  function ouvrirRecherche(ctx) {
    S.search = ctx;
    $('srInput').value = '';
    srRes = [];
    setView('recherche', 'high');
    setTimeout(() => $('srInput').focus(), 80);
  }
  function rRecherche() {
    const c = S.search || { mode: 'dest' };
    $('srCtx').textContent = CTX[c.mode] || '';
    const q = $('srInput').value.trim();
    let h = '';
    if (!q) {
      if (c.mode === 'depart' || (c.mode === 'remplacer' && c.idx === 0)) h += itemLieu(IC.me, 'Ma position', 'Position GPS au moment du calcul', 'data-pick="me"', '');
      const f = favoris();
      if (f.maison) h += itemLieu(IC.home, 'Maison', f.maison.detail || f.maison.nom, 'data-pick="f:maison"', '');
      if (f.travail) h += itemLieu(IC.work, 'Travail', f.travail.detail || f.travail.nom, 'data-pick="f:travail"', '');
      f.lieux.forEach((l, i) => { h += itemLieu(IC.star, l.nom, l.detail || '', `data-pick="f:${i}"`, ''); });
      recents().forEach((p, i) => { h += itemLieu(IC.clock, p.nom, p.detail || '', `data-pick="r:${i}"`, ''); });
      $('srList').innerHTML = h || '<div class="empty">Tapez une ville, une adresse ou un lieu.</div>';
      return;
    }
    $('srList').innerHTML = srRes.length ? srRes.map((p, i) => `<div class="item"><button class="item" style="padding:0;border:none" data-pick="s:${i}">${IC.pin}<span><b>${esc(p.nom)}</b><small>${esc(p.detail)}</small></span></button><button class="x" aria-label="Ajouter aux favoris" data-star="${i}">☆</button></div>`).join('')
      : '<div class="empty">Recherche…</div>';
  }
  $('srInput').addEventListener('input', () => {
    clearTimeout(srT);
    const q = $('srInput').value.trim();
    if (q.length < 2) { srRes = []; rRecherche(); return; }
    rRecherche();
    srT = setTimeout(async () => {
      try { srRes = await RT.chercher(q, S.fix || map.getCenter()); } catch (e) { srRes = []; toast('Recherche impossible (réseau ?)', 'error'); }
      if (S.view === 'recherche' && $('srInput').value.trim() === q) {
        rRecherche();
        if (!srRes.length) $('srList').innerHTML = '<div class="empty">Aucun résultat.</div>';
      }
    }, 300);
  });
  $('srInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && srRes[0]) choisir(srRes[0]); });
  $('srBack').onclick = () => retour();
  $('srList').addEventListener('click', (e) => {
    const st = e.target.closest('[data-star]');
    if (st) { const p = srRes[+st.dataset.star]; ajouterFavori(p); st.textContent = '★'; return; }
    const b = e.target.closest('[data-pick]'); if (!b) return;
    const k = b.dataset.pick, f = favoris();
    let p = null;
    if (k === 'me') p = { maPos: true, nom: 'Ma position' };
    else if (k.startsWith('f:')) { const x = k.slice(2); p = x === 'maison' || x === 'travail' ? f[x] : f.lieux[+x]; }
    else if (k.startsWith('r:')) p = recents()[+k.slice(2)];
    else if (k.startsWith('s:')) p = srRes[+k.slice(2)];
    if (p) choisir(p);
  });
  function choisir(p) {
    const c = S.search || { mode: 'dest' };
    $('srInput').blur();
    if (!p.maPos) ajouterRecent(p);
    if (c.mode === 'dest') { S.back = []; allerA(p); return; }
    if (c.mode === 'fav-maison' || c.mode === 'fav-travail') {
      const f = favoris(); f[c.mode.slice(4)] = { nom: p.nom, detail: p.detail, lat: p.lat, lng: p.lng }; ls.set('favoris', f);
      toast((c.mode === 'fav-maison' ? 'Maison' : 'Travail') + ' enregistré.');
      S.back = []; setView('accueil'); return;
    }
    if (c.mode === 'fav-lieu') { ajouterFavori(p); S.back = []; setView('accueil'); rFavoris(); ouvrirPanneau('panelFavoris'); return; }
    if (c.mode === 'depart') { if (!S.points.length) S.points.push(maPos()); S.points[0] = p.maPos ? maPos() : lieu(p, 'start'); }
    else if (c.mode === 'ajout') { const np = lieu(p, c.kind || 'stop'); S.points.splice(meilleurRang(np), 0, np); S.selPt = S.points.indexOf(np); }
    else if (c.mode === 'remplacer') { const old = S.points[c.idx]; S.points[c.idx] = p.maPos ? maPos() : Object.assign(lieu(p, old.kind), { arret: old.arret }); }
    normaliser(); sauverPoints();
    S.back.pop();
    if (c.puis === 'calcul') { planifier(); return; }
    setView('editeur', 'high', { noHistory: true });
  }
  function ajouterFavori(p, nom) {
    const f = favoris();
    f.lieux.push({ nom: nom || p.nom, detail: p.detail || '', lat: p.lat, lng: p.lng });
    ls.set('favoris', f); toast('Ajouté aux favoris.');
  }

  /* ------------------------------- Éditeur -------------------------------- */
  const KIND_TXT = { start: 'Départ', stop: 'Étape', pass: 'Point de passage', end: 'Arrivée' };
  function sousTitre(p, i) {
    if (p.kind === 'start') return 'Départ ' + (S.depart ? 'à ' + fmt.heure(S.depart) : 'maintenant');
    if (p.kind === 'stop') return 'Étape' + (p.arret ? ' · arrêt ' + fmt.duree(p.arret * 60) : ' · sans arrêt prévu');
    if (p.kind === 'pass') return 'Point de passage · sans arrêt';
    return 'Arrivée';
  }
  function rEditeur() {
    if (S.points.length < 2) { if (!S.points.length) S.points.push(maPos()); if (S.points.length < 2) S.points.push({ id: uid(), nom: '', kind: 'end', lat: null, lng: null }); }
    normaliser();
    $('ptList').innerHTML = S.points.map((p, i) => `<div class="pt${i === S.selPt ? ' sel' : ''}" data-i="${i}"><span class="sym ${p.kind}"></span>
      <button class="txt" data-sel="${i}"><b>${p.lat == null && !p.maPos ? '<span class="muted">Choisir une destination</span>' : esc(nomCourt(p))}</b><small>${esc(sousTitre(p, i))}</small></button>
      <button class="grip" aria-label="Déplacer ${esc(nomCourt(p))}">≡</button></div>`).join('');
    $('edPlan').textContent = !alt() ? 'Planifier' : aJour() ? "Voir l'itinéraire" : "Recalculer l'itinéraire";
    $('edNow').hidden = !S.depart;
    $('edDepartVal').textContent = S.depart ? new Date(S.depart).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Maintenant';
    rPtEdit();
  }
  function rPtEdit() {
    const box = $('ptEdit'), i = S.selPt, p = S.points[i];
    if (!p) { box.hidden = true; return; }
    box.hidden = false;
    const mid = i > 0 && i < S.points.length - 1;
    box.innerHTML = `<div class="head-row"><h2 style="font-size:15px">${esc(nomCourt(p))}</h2><span class="muted small">${KIND_TXT[p.kind]}</span></div>
      ${mid ? `<div class="seg" style="margin-top:10px" id="peKind"><button data-k="stop" class="${p.kind === 'stop' ? 'on' : ''}">Étape</button><button data-k="pass" class="${p.kind === 'pass' ? 'on' : ''}">Point de passage</button></div>` : ''}
      ${p.kind === 'stop' ? `<div class="kv"><span>Durée d'arrêt</span><div class="stepper"><button data-d="-15" aria-label="Moins">−</button><b>${fmt.duree((p.arret || 0) * 60)}</b><button data-d="15" aria-label="Plus">+</button></div></div>` : ''}
      <div class="row2"><button class="ghost grow" id="peChange">Changer le lieu</button>${mid ? '<button class="ghost grow danger" id="peDel">Retirer</button>' : ''}</div>`;
    box.querySelectorAll('#peKind button').forEach((b) => { b.onclick = () => { p.kind = b.dataset.k; sauverPoints(); rEditeur(); }; });
    box.querySelectorAll('[data-d]').forEach((b) => { b.onclick = () => { p.arret = Math.max(0, (p.arret || 0) + +b.dataset.d); sauverPoints(); rEditeur(); }; });
    $('peChange').onclick = () => ouvrirRecherche({ mode: i === 0 ? 'depart' : 'remplacer', idx: i });
    if ($('peDel')) $('peDel').onclick = () => { S.points.splice(i, 1); S.selPt = -1; normaliser(); sauverPoints(); rEditeur(); };
  }
  $('ptList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sel]'); if (!b) return;
    const i = +b.dataset.sel, p = S.points[i];
    if (p.lat == null && !p.maPos) { ouvrirRecherche({ mode: i === 0 ? 'depart' : (i === S.points.length - 1 && S.points.length === 2 ? 'remplacer' : 'remplacer'), idx: i }); return; }
    S.selPt = S.selPt === i ? -1 : i; rEditeur();
  });
  // Réordonner en glissant la poignée ≡
  $('ptList').addEventListener('pointerdown', (e) => {
    const g = e.target.closest('.grip'); if (!g) return;
    const row = g.closest('.pt'), list = $('ptList'), rows = [...list.children], from = rows.indexOf(row);
    const h = row.offsetHeight, y0 = e.clientY;
    let to = from;
    e.preventDefault();
    try { g.setPointerCapture(e.pointerId); } catch (err) {}
    row.classList.add('dragging');
    const mv = (ev) => {
      const dy = ev.clientY - y0;
      row.style.transform = `translateY(${dy}px)`;
      to = Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / h)));
      rows.forEach((r, k) => { if (r === row) return; let s = 0; if (from < to && k > from && k <= to) s = -h; if (from > to && k < from && k >= to) s = h; r.style.transform = s ? `translateY(${s}px)` : ''; });
    };
    const up = () => {
      g.removeEventListener('pointermove', mv); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up);
      rows.forEach((r) => { r.style.transform = ''; }); row.classList.remove('dragging');
      if (to !== from) { const [p] = S.points.splice(from, 1); S.points.splice(to, 0, p); if (p.kind === 'start' || p.kind === 'end') p.kind = 'stop'; S.selPt = -1; normaliser(); sauverPoints(); }
      rEditeur();
    };
    g.addEventListener('pointermove', mv); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
  });
  $('edAdd').onclick = () => ouvrirRecherche({ mode: 'ajout' });
  $('edSwap').onclick = () => { S.points.reverse(); S.points.forEach((p) => { if (p.kind === 'start' || p.kind === 'end') p.kind = 'stop'; }); normaliser(); sauverPoints(); rEditeur(); };
  // Retour : sans modification on retrouve l'itinéraire ; après modification, il est recalculé (jamais d'itinéraire périmé)
  $('edBack').onclick = () => (!alt() ? retour() : aJour() ? setView('itineraire', null, { noHistory: true }) : planifier());
  $('edOpts').onclick = () => setView('options', 'high');
  $('edPlan').onclick = () => (aJour() ? setView('itineraire', null, { noHistory: true }) : planifier());
  $('edDepart').onclick = () => {
    const inp = $('departInput');
    const d = new Date(S.depart || Date.now() + 10 * 60e3);
    inp.value = new Date(d.getTime() - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
    try { inp.showPicker(); } catch (e) { inp.focus(); inp.click(); }
  };
  $('edNow').onclick = () => { S.depart = null; rEditeur(); };
  $('departInput').addEventListener('change', () => { const v = $('departInput').value; S.depart = v ? new Date(v).getTime() : null; rEditeur(); });

  /* ------------------------------- Options -------------------------------- */
  let optsAvant = '';
  function rOptions() {
    const o = S.options;
    if (!optsAvant) optsAvant = JSON.stringify(o);
    $('opOptim').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === o.optim));
    $('opLimite').querySelectorAll('button').forEach((b) => b.classList.toggle('on', +b.dataset.v === (o.limite || 0)));
    $('opPeages').checked = !!o.eviterPeages; $('opAutoroutes').checked = !!o.eviterAutoroutes; $('opFerries').checked = !!o.eviterFerries;
  }
  $('opOptim').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; S.options.optim = b.dataset.v; sauverOptions(); rOptions(); };
  $('opLimite').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; S.options.limite = +b.dataset.v; sauverOptions(); rOptions(); };
  [['opPeages', 'eviterPeages'], ['opAutoroutes', 'eviterAutoroutes'], ['opFerries', 'eviterFerries']].forEach(([id, k]) => { $(id).onchange = () => { S.options[k] = $(id).checked; sauverOptions(); }; });
  $('opDone').onclick = () => {
    optsAvant = '';
    if (alt() && !S.importe && !aJour()) { S.back = S.back.filter((v) => !ROUTE_VIEWS.includes(v)); planifier(); return; }
    if (alt()) choisirParDefaut();
    retour();
  };

  /* --------------------------- Calcul d'itinéraire ------------------------- */
  async function planifier() {
    normaliser();
    if (S.points.length < 2 || S.points.some((p) => p.lat == null && !p.maPos)) { setView('editeur', 'high'); toast('Choisissez une destination.'); return; }
    const id = ++S.calc;
    S.importe = null;
    for (const p of S.points) {
      if (!p.maPos) continue;
      try { const f = await maPosition(); p.lat = f.lat; p.lng = f.lng; }
      catch (e) { if (id !== S.calc) return; toast('Position introuvable : choisissez un point de départ.', 'error'); S.selPt = 0; setView('editeur', 'high'); return; }
    }
    if (id !== S.calc) return;
    const vue = ROUTE_VIEWS.includes(S.view) && alt() && S.view !== 'itineraire' ? S.view : 'itineraire';
    if (vue === 'itineraire') { S.alts = []; S.sel = 0; setView('itineraire', 'mid', { noHistory: S.view === 'itineraire' }); chargement(true); }
    else toast('Recalcul de l\'itinéraire…');
    try {
      await RT.chargerTarifs();
      const res = await RT.variantes(S.points, S.options);
      if (id !== S.calc) return;
      S.alts = etiqueter(res.map((r) => ({ id: r.id, path: r.path, a: TR.analyser(r.path, S.points) })));
      S.calcSig = signature();
      choisirParDefaut();
      sauverPoints();
      ls.set('dernier', { titre: titre(), points: S.points.map(({ nom, detail, lat, lng, kind, arret, maPos: m }) => ({ nom, detail, lat, lng, kind, arret, maPos: m })) });
    } catch (e) {
      if (id !== S.calc) return;
      chargement(false);
      toast(e.message || "Impossible de calculer l'itinéraire.", 'error');
      setView('editeur', 'high', { noHistory: true });
      return;
    }
    chargement(false);
    if (vue !== 'itineraire') { sigPts = ''; rendre(); dessiner(); return; }
    setView('itineraire', 'mid', { noHistory: true });
    setTimeout(cadrer, 380);   // après le placement du tiroir (sa marge interrompt une animation de carte)
  }
  function chargement(on) {
    if (!on) return;
    const d = S.points[S.points.length - 1];
    $('itDest').textContent = nomCourt(d); $('itVia').textContent = 'Calcul de l\'itinéraire…';
    $('itTiles').innerHTML = '<div class="tile"><div class="skel" style="width:40%;height:22px"></div><div class="skel" style="width:80%"></div></div>';
    $('itDots').innerHTML = ''; $('frBody').innerHTML = ''; $('itNote').textContent = '';
  }

  // Doublons écartés ; étiquettes Plus rapide / Moins cher / Plus court
  function etiqueter(list) {
    const u = [];
    list.forEach((x) => {
      const dup = u.find((y) => Math.abs(y.a.km - x.a.km) < Math.max(0.5, y.a.km * 0.004) && Math.abs(y.a.sec - x.a.sec) < y.a.sec * 0.01 && Math.abs(y.a.peage - x.a.peage) < 0.5);
      if (!dup) u.push(x);
    });
    const by = (f) => u.reduce((p, q) => (f(q) < f(p) ? q : p));
    const fast = by((x) => x.a.sec), cheap = by((x) => x.a.peage), short = by((x) => x.a.km);
    u.forEach((x) => { x.tags = []; });
    fast.tags.push('rapide');
    if (cheap !== fast && cheap.a.peage < fast.a.peage - 0.5) cheap.tags.push('eco');
    if (short.a.km < fast.a.km - 1) short.tags.push('court');
    u.forEach((x) => { if (!x.tags.length) x.tags.push(x.id === 'autre' ? 'autre' : 'alt'); });
    // Ordre : plus rapide, moins cher, plus court, autres routes, simples variantes ; 3 itinéraires au plus
    const rang = (x) => ['rapide', 'eco', 'court', 'autre', 'alt'].indexOf(x.tags[0]);
    return [fast, ...u.filter((x) => x !== fast).sort((p, q) => rang(p) - rang(q) || p.a.sec - q.a.sec)].slice(0, 3);
  }
  const TAG = { rapide: 'Plus rapide', eco: 'Moins cher', court: 'Plus court', autre: 'Autre route', alt: 'Alternative', import: 'Trace importée' };
  function choisirParDefaut() {
    const want = { temps: 'rapide', cout: 'eco', distance: 'court' }[S.options.optim];
    const k = S.alts.findIndex((x) => x.tags.includes(want));
    S.sel = k >= 0 ? k : 0;
  }
  const titre = () => { const a = S.points[0], b = S.points[S.points.length - 1]; return nomCourt(a) + ' → ' + nomCourt(b); };
  const departTs = () => S.depart || Date.now();
  const H = () => { const x = alt(); return x ? TR.horaires(x.a, S.points, departTs()) : null; };

  /* ------------------------------ Itinéraire ------------------------------ */
  const ICT = {
    km: '<svg viewBox="0 0 24 24"><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M12 19h4.5a3.5 3.5 0 0 0 0-7h-8a3.5 3.5 0 0 1 0-7H12"/></svg>',
    euro: '<svg viewBox="0 0 24 24"><path d="M17.2 7a6 7 0 1 0 0 10"/><path d="M13 10h-8m0 4h8"/></svg>',
    flag: '<svg viewBox="0 0 24 24"><path d="M5 21V4h11l-2 4 2 4H5"/></svg>',
    pin: '<svg viewBox="0 0 24 24"><path d="M12 21s-7-6.5-7-12a7 7 0 0 1 14 0c0 5.5-7 12-7 12Z"/><circle cx="12" cy="9" r="2.5"/></svg>',
    clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  };
  // Une tuile par itinéraire ; on glisse d'une tuile à l'autre (ou on touche un tracé sur la carte)
  function tuile(y, i) {
    const hy = TR.horaires(y.a, S.points, departTs());
    const nStop = S.points.filter((p) => p.kind === 'stop').length;
    return `<div class="tile" data-i="${i}"><div class="tile-top"><b>${fmt.duree(hy.total)}</b><span class="tagp t-${y.tags[0]}">${TAG[y.tags[0]]}</span></div>
      <div class="tile-st"><span>${ICT.km}${fmt.km(y.a.km)}</span><span>${ICT.euro}${fmt.euros(y.a.peage, true)}</span><span>${ICT.flag}${fmt.heure(hy.arrivee)}</span>${nStop ? `<span>${ICT.pin}${nStop} étape${nStop > 1 ? 's' : ''}${hy.arrets ? ' · ' + fmt.duree(hy.arrets) : ''}</span>` : ''}</div></div>`;
  }
  function rItin() {
    const x = alt(); if (!x) return;
    const d = S.points[S.points.length - 1], vias = S.points.slice(1, -1).filter((p) => p.kind === 'stop').map(nomCourt);
    $('itDest').textContent = S.importe ? S.importe.nom : nomCourt(d);
    $('itVia').textContent = [vias.length ? 'via ' + vias.join(' · ') : '', 'départ ' + fmt.heure(departTs())].filter(Boolean).join(' · ');
    const tiles = $('itTiles');
    const sig = S.alts.map((y) => y.a.km.toFixed(2)).join('|') + departTs() + JSON.stringify(S.points.map((p) => p.arret));
    if (tiles.dataset.sig !== sig) { tiles.dataset.sig = sig; tiles.innerHTML = S.alts.map(tuile).join(''); }
    rDots();
    requestAnimationFrame(() => { const t = tiles.children[S.sel]; if (t && Math.abs(tiles.scrollLeft - t.offsetLeft) > 4) tiles.scrollTo({ left: t.offsetLeft, behavior: 'auto' }); });
    rFeuille();
    $('itNote').textContent = S.importe ? 'Trace importée : vitesse moyenne estimée si le fichier n\'a pas de temps.' : x.a.inconnu ? 'Certains tronçons payants n\'ont pas de tarif connu : total des péages sous-estimé.' : '';
  }
  function rDots() { $('itDots').innerHTML = S.alts.length > 1 ? S.alts.map((_, i) => `<i class="${i === S.sel ? 'on' : ''}"></i>`).join('') : ''; }
  // Fin de glissement des tuiles : la tuile visible devient l'itinéraire choisi
  let tileT = null;
  $('itTiles').addEventListener('scroll', () => {
    clearTimeout(tileT);
    tileT = setTimeout(() => {
      const t = $('itTiles'), i = Math.round(t.scrollLeft / Math.max(1, t.clientWidth));
      if (i !== S.sel && S.alts[i]) { S.sel = i; rDots(); rFeuille(); rItinNote(); dessiner(); }
    }, 120);
  }, { passive: true });
  const rItinNote = () => { const x = alt(); if (x) $('itNote').textContent = x.a.inconnu ? 'Certains tronçons payants n\'ont pas de tarif connu : total des péages sous-estimé.' : ''; };
  function selectionner(i) { if (i === S.sel || !S.alts[i]) return; S.sel = i; rendre(); dessiner(); }
  $('itClose').onclick = () => fermerItineraire();
  function fermerItineraire() { S.calc++; S.alts = []; S.sel = 0; S.importe = null; S.calcSig = ''; $('itTiles').dataset.sig = ''; setView('accueil', 'mid'); }
  $('itTitle').onclick = () => { S.selPt = -1; setView('editeur', 'high'); };
  $('itOpts').onclick = () => setView('options', 'high');
  $('itGo').onclick = () => setView('apercu', 'mid');
  $('itShare').onclick = () => ouvrirPanneau('panelShare');
  $('shSave').onclick = () => { fermerPanneaux(); enregistrer(); };
  $('shLink').onclick = () => { fermerPanneaux(); partager(); };
  $('shGpx').onclick = () => { fermerPanneaux(); exporterGpx(); };

  /* --------------------------- Feuille de route --------------------------- */
  // Tronçons entre départ, étapes et arrivée : les points de passage n'y apparaissent pas (leurs tronçons sont fusionnés)
  function troncons(a) {
    const out = [];
    let cur = null;
    a.legs.forEach((leg, k) => {
      if (!cur) cur = { k, k2: k + 1, km: 0, sec: 0, cout: 0, runs: [] };
      cur.km += leg.km; cur.sec += leg.sec; cur.cout += leg.cout; cur.k2 = k + 1;
      leg.runs.forEach((r) => {
        const last = cur.runs[cur.runs.length - 1];
        if (last && last.payant === r.payant) { last.e = r.e; last.km += r.km; last.sec += r.sec; last.cout += r.cout; r.refs.forEach((x) => last.refs.add(x)); }
        else cur.runs.push({ ...r, refs: new Set(r.refs) });
      });
      const suivant = S.points[k + 1];
      if (!(suivant && suivant.kind === 'pass' && k + 1 < a.legs.length)) { out.push(cur); cur = null; }
    });
    return out;
  }
  const SYM = (k) => `<span class="sym ${k}"></span>`;
  function runHtml(r, a) {
    const refs = [...r.refs].slice(0, 3).join(' · ') || (r.payant ? 'Autoroute' : 'Route');
    const sous = r.payant && a ? `${commune(a.ll[r.s])} → ${commune(a.ll[r.e])} · ${fmt.km(r.km)}` : `${fmt.km(r.km)} · ${fmt.duree(r.sec)}`;
    return `<div class="run"><span class="c${r.payant ? ' pay' : ''}"></span><span class="l"><b>${esc(refs)}</b><span>${sous}</span></span>
      <span class="r"><b>${r.payant ? (r.cout ? fmt.euros(r.cout) : 'tarif ?') : ''}</b></span></div>`;
  }
  function rFeuille() {
    const x = alt(); if (!x) { $('frBody').innerHTML = ''; return; }
    const h = H(), a = x.a;
    const MENU = '<svg viewBox="0 0 24 24"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg>';
    const carte = (k) => {
      const p = S.points[k] || { kind: k ? 'end' : 'start', nom: k ? 'Arrivée' : 'Départ' }, t = h.pts[k];
      const heure = p.kind === 'stop' && t.stop ? fmt.heure(t.arr) + ' → ' + fmt.heure(t.dep) : fmt.heure(k === 0 ? t.dep : t.arr);
      const sous = p.kind === 'start' ? 'Départ' : p.kind === 'end' ? 'Arrivée' : 'Étape' + (t.stop ? ' · arrêt ' + fmt.duree(t.stop) : '');
      return `<div class="pc" data-pi="${k}"><div class="pc-h">${SYM(p.kind)}<b>${esc(nomCourt(p))}</b><span class="pc-t">${heure}</span>${p.kind === 'stop' ? `<button class="pc-m" data-a="menu" aria-label="Actions sur l'étape">${MENU}</button>` : ''}</div>
        <div class="pc-s">${sous}</div>${p.kind === 'stop' ? `<div class="stop-acts" hidden><button data-a="moins">− 15 min</button><button data-a="plus">+ 15 min</button><button data-a="pass">En passage</button><button data-a="del" class="warn">Retirer</button></div>` : ''}</div>`;
    };
    const payants = [];
    let o = '';
    troncons(a).forEach((tr) => {
      o += carte(tr.k);
      tr.runs.forEach((r) => { if (r.payant) payants.push(r); });
      o += `<details class="leg"><summary><span>${fmt.duree(tr.sec)} · ${fmt.km(tr.km)}${tr.cout ? ' · ' + fmt.euros(tr.cout) : ''}</span><i>Détail</i></summary>${tr.runs.map((r) => runHtml(r, a)).join('')}</details>`;
    });
    o += carte(a.etapes.length - 1);
    o += `<div class="card total"><div class="tt"><span>Péages</span><b>${fmt.euros(a.peage)}</b></div>
      ${payants.map((r) => `<div class="ln"><span>${esc([...r.refs].join(', ') || 'Autoroute')} · ${commune(a.ll[r.s])} → ${commune(a.ll[r.e])}</span>${r.cout ? fmt.euros(r.cout) : '?'}</div>`).join('') || '<div class="ln"><span>Aucun tronçon payant</span></div>'}
      <div class="ln"><span>Classe 1 · véhicule léger · tarifs indicatifs${a.inconnu ? ' · certains tarifs inconnus' : ''}</span></div></div>`;
    o += melange(x.path, a);
    $('frBody').innerHTML = o;
  }
  // Répartition par type de route (road_class)
  function melange(path, a) {
    const rc = (path.details || {}).road_class || [];
    if (!rc.length) return '';
    const g = { auto: 0, rapide: 0, principale: 0, secondaire: 0, ville: 0 };
    const CL = { motorway: 'auto', trunk: 'rapide', primary: 'principale', secondary: 'secondaire', tertiary: 'secondaire' };
    rc.forEach(([s, e, v]) => { const km = a.cumKm[Math.min(e, a.cumKm.length - 1)] - a.cumKm[s]; g[CL[String(v).toLowerCase()] || 'ville'] += km; });
    const t = Object.values(g).reduce((x, y) => x + y, 0) || 1;
    // Couleurs des routes du fond de carte LaWatture : on retrouve sur la carte chaque type du graphe
    const C = { auto: ['Autoroute', '#E5657D'], rapide: ['Voie rapide', '#FD7E57'], principale: ['Route principale', '#FFB85A'],
      secondaire: ['Route secondaire', '#E6DC3A'], ville: ['Ville et autres', '#A3A3A3'] };
    return `<div class="card roadmix"><div class="kv" style="margin:0"><span>Type de route</span><b>${Math.round(g.auto / t * 100)} % autoroute</b></div>
      <div class="paybar">${Object.keys(g).filter((k) => g[k] > 0).map((k) => `<i style="width:${(g[k] / t * 100).toFixed(1)}%;background:${C[k][1]}"></i>`).join('')}</div>
      <div class="paylab" style="justify-content:flex-start;gap:12px;flex-wrap:wrap">${Object.keys(g).filter((k) => g[k] > 0).map((k) => `<span><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${C[k][1]};margin-right:4px"></i>${C[k][0]} ${fmt.km(g[k])}</span>`).join('')}</div></div>`;
  }
  $('frBody').addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    const k = +b.closest('[data-pi]').dataset.pi, p = S.points[k], act = b.dataset.a;
    if (act === 'menu') { const m = b.closest('.pc').querySelector('.stop-acts'); m.hidden = !m.hidden; return; }
    if (act === 'moins') p.arret = Math.max(0, (p.arret || 0) - 15);
    else if (act === 'plus') p.arret = (p.arret || 0) + 15;
    else if (act === 'pass' || act === 'stop') { p.kind = act; sauverPoints(); planifier(); return; }
    else if (act === 'del') { S.points.splice(k, 1); normaliser(); sauverPoints(); planifier(); return; }
    sauverPoints(); rendre();
  });

  /* ------------------------------ Aperçu ---------------------------------- */
  function rApercu() {
    const x = alt(); if (!x) return;
    const a = x.a, kmP = a.kmPayant, kmG = Math.max(0, a.km - kmP);
    $('apBar').innerHTML = a.km ? `<div class="paybar">${a.runs.map((r) => `<i class="${r.payant ? 'pay' : 'free'}" style="width:${(r.km / a.km * 100).toFixed(2)}%"></i>`).join('')}</div>
      <div class="paylab"><span><b>${fmt.km(kmP)} payants · ${fmt.euros(a.peage)}</b></span><span>${fmt.km(kmG)} gratuits</span></div>` : '';
    $('apNote').textContent = a.inconnu ? 'Tarif inconnu pour certains tronçons payants.' : 'Tarifs indicatifs, classe 1 (véhicule léger).';
  }
  $('apBack').onclick = () => setView('itineraire', null, { noHistory: true });
  $('apDetail').onclick = () => setView('itineraire', 'high');
  $('apGo').onclick = () => { const n = S.points.length - 2; $('goGoogleSub').textContent = n > 9 ? 'Avec les 9 premiers arrêts (limite de Google Maps)' : n ? 'Avec les étapes et points de passage' : 'Itinéraire jusqu\'à la destination'; ouvrirPanneau('panelGo'); };
  const ll = (p) => p.lat.toFixed(6) + ',' + p.lng.toFixed(6);
  $('goGoogle').onclick = () => {
    const pts = S.points, a = pts[0], b = pts[pts.length - 1], via = pts.slice(1, -1).slice(0, 9);
    let u = 'https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=' + ll(b);
    if (!a.maPos) u += '&origin=' + ll(a);
    if (via.length) u += '&waypoints=' + encodeURIComponent(via.map(ll).join('|'));
    if (S.options.eviterPeages) u += '&avoid=tolls';
    fermerPanneaux(); global.open(u, '_blank');
  };
  $('goWaze').onclick = () => { const b = S.points[S.points.length - 1]; fermerPanneaux(); global.open('https://waze.com/ul?ll=' + ll(b) + '&navigate=yes', '_blank'); };
  $('goGpx').onclick = () => { fermerPanneaux(); exporterGpx(); };

  /* ------------------------------ Détail ---------------------------------- */
  const communes = {};
  function commune(ll) {
    const k = ll[0].toFixed(3) + ',' + ll[1].toFixed(3);
    if (communes[k] !== undefined) return `<span data-com="${k}">${esc(communes[k] || 'lieu inconnu')}</span>`;
    communes[k] = null;
    LWC.reverseCommune(ll[0], ll[1]).then((n) => { communes[k] = n || ''; document.querySelectorAll(`[data-com="${k}"]`).forEach((s) => { s.textContent = n || 'lieu inconnu'; }); }).catch(() => {});
    return `<span data-com="${k}">…</span>`;
  }

  /* ------------------------------ Dessin ---------------------------------- */
  const PIN = (txt) => `<svg class="epingle" viewBox="0 0 30 42" aria-hidden="true"><path d="M15 41C15 41 2 24.5 2 15a13 13 0 0 1 26 0c0 9.5-13 26-13 26Z"/>${txt ? `<text x="15" y="19.5" text-anchor="middle">${txt}</text>` : '<circle cx="15" cy="15" r="5"/>'}</svg>`;
  const MK_HTML = { start: PIN(''), end: PIN(''), pass: '<div class="dot"></div>' };
  let sigPts = '';
  function dessiner() {
    const x = alt(), routeView = ROUTE_VIEWS.includes(S.view) || S.view === 'editeur' || S.view === 'options';
    const show = x && routeView;
    routeLine.setLatLngs(show ? x.a.ll : []);
    routeCase.setLatLngs(show ? x.a.ll : []);
    routeHit.setLatLngs(show && ['itineraire', 'feuille'].includes(S.view) ? x.a.ll : []);
    const peages = show && (['apercu', 'detail'].includes(S.view) || ls.get('peagesCouleur', false));
    // Péages affichés : trace verte (gratuit) et rouge (payant) bordée de bleu et de blanc ; sinon trace bleue
    routeLine.setStyle(peages ? { color: GH.gratuit, weight: 4.5 } : { color: GH.route, weight: 4.5 });
    routeCase.setStyle(peages ? { color: GH.bordPeage, weight: 7 } : { color: GH.bord, weight: 7 });
    routeHalo.setLatLngs(peages ? x.a.ll : []);
    tollLine.setLatLngs(peages ? x.a.runs.filter((r) => r.payant).map((r) => x.a.ll.slice(r.s, r.e + 1)) : []);
    tollLine.setStyle({ weight: 4.5 });
    const alts = show && ls.get('altsVisibles', true) && ['itineraire', 'feuille'].includes(S.view);
    altLayer.setData(FC(alts ? S.alts.map((y, i) => (i === S.sel ? null : { type: 'Feature', properties: { i }, geometry: { type: 'LineString', coordinates: y.a.ll.map(([la, ln]) => [ln, la]) } })).filter(Boolean) : []));
    // Points du trajet
    const sig = JSON.stringify(S.points.map((p) => [p.lat, p.lng, p.kind])) + S.view + (x ? ':' + x.a.km : '');
    if (sig !== sigPts) {
      sigPts = sig;
      ptMarkers.forEach((m) => m.remove()); ptMarkers = [];
      const vis = routeView && (x || S.view === 'editeur');
      if (vis) {
        let n = 0;
        S.points.forEach((p, i) => {
          if (p.lat == null) return;
          const html = p.kind === 'stop' ? PIN(String(++n)) : MK_HTML[p.kind];
          const drag = ['itineraire', 'feuille', 'editeur'].includes(S.view);
          const m = LW.marker([p.lat, p.lng], { html, className: 'mk ' + p.kind, anchor: p.kind === 'pass' ? 'center' : 'bottom', zIndex: 5 }).addTo(map);
          if (drag) deplacable(m, i);
          m.on('click', () => { if (m._tenu) return; if (S.view !== 'editeur') { S.selPt = i; setView('editeur', 'high'); } else { S.selPt = i; rEditeur(); } });
          ptMarkers.push(m);
        });
      }
    }
    // Coût de chaque tronçon payant, au milieu du tronçon (aperçu, détail)
    gateMarkers.forEach((m) => m.remove()); gateMarkers = [];
    if (show && ['apercu', 'detail'].includes(S.view)) {
      x.a.runs.filter((r) => r.payant).forEach((r) => {
        const mi = TR.indiceKm(x.a, (x.a.cumKm[r.s] + x.a.cumKm[r.e]) / 2);
        const txt = r.cout > 0 ? fmt.euros(r.cout) : '€ ?';
        gateMarkers.push(LW.marker(x.a.ll[mi], { html: `<div class="bub mid">${txt}</div>`, className: 'bubwrap', anchor: 'center', interactive: false, zIndex: 8 }).addTo(map));   // au-dessus des épingles
      });
    }
  }
  /* Déplacer un point : il faut d'abord MAINTENIR le marqueur (0,5 s, vibration), puis glisser.
     Un glissement direct déplace la carte, jamais le point ; on peut annuler juste après. */
  const MAINTIEN = 500;
  function deplacable(m, i) {
    const el = m.getElement(), cv = map.getContainer();
    let t = null, p0 = null, arme = false, depart = null;
    const fin = (valider) => {
      clearTimeout(t); t = null;
      if (!arme) return;
      arme = false;
      el.classList.remove('lift'); body.classList.remove('deplace');
      map.gl.dragPan.enable();
      const ll = m.getLatLng();
      setTimeout(() => { m._tenu = false; }, 60);
      if (!valider || (Math.abs(ll.lat - depart.lat) < 1e-6 && Math.abs(ll.lng - depart.lng) < 1e-6)) { m.setLatLng(depart); return; }
      const ancien = { ...S.points[i] };
      deplacerPoint(i, ll);
      annulable('Point déplacé.', () => { S.points[i] = ancien; sigPts = ''; sauverPoints(); if (S.view === 'editeur') { rEditeur(); dessiner(); } else planifier(); });
    };
    // Les mouvements sont suivis sur la fenêtre : le doigt peut quitter le marqueur sans fausser le geste
    const mv = (e) => {
      if (!arme) { if (t && p0 && Math.hypot(e.clientX - p0.x, e.clientY - p0.y) > 8) annulerAttente(); return; }
      e.preventDefault();
      const r = cv.getBoundingClientRect(), ll = map.gl.unproject([e.clientX - r.left, e.clientY - r.top]);
      m.setLatLng({ lat: ll.lat, lng: ll.lng });
    };
    const up = () => { detacher(); fin(true); };
    const cancel = () => { detacher(); fin(false); };
    const detacher = () => { global.removeEventListener('pointermove', mv); global.removeEventListener('pointerup', up); global.removeEventListener('pointercancel', cancel); };
    const annulerAttente = () => { clearTimeout(t); t = null; if (!arme) detacher(); };
    el.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      p0 = { x: e.clientX, y: e.clientY };
      depart = m.getLatLng();
      clearTimeout(t);
      global.addEventListener('pointermove', mv, { passive: false }); global.addEventListener('pointerup', up); global.addEventListener('pointercancel', cancel);
      t = setTimeout(() => {
        t = null; arme = true; m._tenu = true;
        map.gl.dragPan.disable(); map.gl.stop();
        el.classList.add('lift'); body.classList.add('deplace');
        if (navigator.vibrate) navigator.vibrate(20);
        toast('Glissez pour déplacer le point, relâchez pour valider.');
      }, MAINTIEN);
    });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  // Message avec bouton « Annuler » (6 s)
  let annulerFn = null;
  function annulable(msg, fn) {
    const tt = $('toast');
    tt.innerHTML = esc(msg) + ' <button class="toast-btn" id="toastUndo">Annuler</button>';
    tt.className = 'toast show action';
    annulerFn = fn;
    $('toastUndo').onclick = () => { const f = annulerFn; annulerFn = null; tt.className = 'toast'; if (f) f(); };
    clearTimeout(toastT); toastT = setTimeout(() => { tt.className = 'toast'; annulerFn = null; }, 6000);
  }

  function cadrer() {
    const x = alt(); if (!x) return;
    const b = LW.latLngBounds(x.a.ll.filter((_, i) => i % 5 === 0).concat([x.a.ll[x.a.ll.length - 1]]));
    S.points.forEach((p) => { if (p.lat != null) b.extend([p.lat, p.lng]); });
    map.fitBounds(b, { paddingTopLeft: [30, 80], paddingBottomRight: [64, 24] });   // +40 : hauteur des épingles
  }
  async function deplacerPoint(i, ll) {
    const p = S.points[i]; if (!p) return;
    Object.assign(p, { lat: ll.lat, lng: ll.lng, maPos: false, nom: 'Point déplacé', detail: '' });
    sigPts = '';
    LWC.reverseCommune(ll.lat, ll.lng).then((n) => { if (n) { p.nom = n; sauverPoints(); rendre(); } }).catch(() => {});
    sauverPoints();
    if (S.view === 'editeur') { rEditeur(); dessiner(); } else planifier();
  }

  /* --------------------------- Gestes sur la carte ------------------------- */
  const pop = $('pop');
  function fermerPop() { pop.hidden = true; pop.innerHTML = ''; }
  function ouvrirPop(pt, html) {
    pop.innerHTML = html; pop.hidden = false;
    const W = global.innerWidth, Hh = global.innerHeight, w = pop.offsetWidth, h = pop.offsetHeight;
    let x = pt.x - w / 2, y = pt.y + 16;
    if (y + h > Hh - 12) y = pt.y - h - 16;
    pop.style.left = Math.max(12, Math.min(W - w - 12, x)) + 'px';
    pop.style.top = Math.max(12, y) + 'px';
  }
  const ACT = (a, t, ic, cls = '') => `<button class="act ${cls}" data-act="${a}">${ic}${t}</button>`;
  const ICS = {
    go: '<svg viewBox="0 0 24 24"><path d="M5 21V4h11l-2 4 2 4H5"/></svg>', stop: '<svg viewBox="0 0 24 24"><path d="M9 11a3 3 0 1 0 6 0a3 3 0 0 0 -6 0"/><path d="M17.657 16.657l-4.243 4.243a2 2 0 0 1 -2.827 0l-4.244 -4.243a8 8 0 1 1 11.314 0"/></svg>',
    pass: '<svg viewBox="0 0 24 24"><path d="M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"/></svg>', home: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/></svg>',
    star: '<svg viewBox="0 0 24 24"><path d="m12 3 2.8 5.8 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.3l1-6.2L3 9.7l6.2-.9L12 3Z"/></svg>', copy: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5H4v11h4"/></svg>',
  };
  let popLieu = null;
  // connu : { nom, detail } d'un lieu déjà nommé (borne, favori) ; sinon le nom vient de la commune
  function menuLieu(ll, pt, connu) {
    popLieu = { lat: ll.lat, lng: ll.lng, nom: connu ? connu.nom : 'Point sur la carte', detail: connu ? connu.detail : '' };
    const route = !!alt() && !S.importe;
    const sous = connu && connu.detail ? esc(connu.detail) : `${ll.lat.toFixed(5).replace('.', ',')} · ${ll.lng.toFixed(5).replace('.', ',')}`;
    ouvrirPop(pt, `<div class="ph"><span class="grow"><b id="popNom">${esc(popLieu.nom)}</b><small>${sous}</small></span></div>
      ${ACT('go', 'Y aller', ICS.go, 'go')}${route ? ACT('stop', 'Ajouter comme étape', ICS.stop) + ACT('pass', 'Ajouter comme point de passage', ICS.pass) : ''}
      ${ACT('from', 'Partir d\'ici', ICS.home)}${ACT('fav', 'Ajouter aux favoris', ICS.star)}${ACT('copy', 'Copier les coordonnées', ICS.copy)}`);
    if (!connu) LWC.reverseCommune(ll.lat, ll.lng).then((n) => { if (n && popLieu && popLieu.lat === ll.lat) { popLieu.nom = n; const e = $('popNom'); if (e) e.textContent = n; } }).catch(() => {});
  }
  pop.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const a = b.dataset.act, p = popLieu;
    fermerPop();
    if (a === 'go') allerA(p);
    else if (a === 'stop' || a === 'pass') { const np = lieu(p, a); S.points.splice(meilleurRang(np), 0, np); normaliser(); sauverPoints(); planifier(); }
    else if (a === 'from') {
      if (S.points.length >= 2) { S.points[0] = lieu(p, 'start'); sauverPoints(); planifier(); }
      else { S.points = [lieu(p, 'start'), { id: uid(), nom: '', kind: 'end', lat: null, lng: null }]; S.selPt = -1; ouvrirRecherche({ mode: 'remplacer', idx: 1, puis: 'calcul' }); }
    }
    else if (a === 'fav') demander('Nom du favori', p.nom, (n) => { ajouterFavori(p, n); if (S.view === 'accueil') rAccueil(); });
    else if (a === 'copy') { const t = p.lat.toFixed(6) + ', ' + p.lng.toFixed(6); (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast('Coordonnées copiées.')).catch(() => toast(t)); }
    else if (a === 'altgo') selectionner(+b.dataset.i);
    else if (a === 'here-stop' || a === 'here-pass') inserIci(a === 'here-stop' ? 'stop' : 'pass');
  });
  // Appui long (tactile) et clic droit (souris)
  (function () {
    const cv = map.getContainer();
    let t = null, p0 = null;
    const stop = () => { clearTimeout(t); t = null; };
    cv.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || e.target.closest('.mk')) { stop(); return; }   // pas de menu du lieu sur un marqueur
      const r = cv.getBoundingClientRect(), x = e.touches[0].clientX, y = e.touches[0].clientY;
      p0 = { x, y };
      stop();
      t = setTimeout(() => { t = null; const ll = map.gl.unproject([x - r.left, y - r.top]); if (navigator.vibrate) navigator.vibrate(15); menuLieu({ lat: ll.lat, lng: ll.lng }, { x, y }); }, 550);
    }, { passive: true });
    cv.addEventListener('touchmove', (e) => { if (t && p0 && Math.hypot(e.touches[0].clientX - p0.x, e.touches[0].clientY - p0.y) > 10) stop(); }, { passive: true });
    cv.addEventListener('touchend', stop); cv.addEventListener('touchcancel', stop);
    map.on('contextmenu', (e) => { const r = cv.getBoundingClientRect(); menuLieu(e.latlng, { x: e.point.x + r.left, y: e.point.y + r.top }); });
    map.on('click', () => fermerPop());
    map.gl.on('movestart', (e) => { if (e.originalEvent) fermerPop(); });
  })();
  // Toucher un itinéraire gris : bulle de comparaison
  altLayer.on('click', (e) => {
    const i = e.feature && e.feature.properties && +e.feature.properties.i;
    const y = S.alts[i], x = alt(); if (!y || !x) return;
    const r = map.getContainer().getBoundingClientRect();
    const hy = TR.horaires(y.a, S.points, departTs()), hx = H();
    const dt = hy.total - hx.total, dp = y.a.peage - x.a.peage;
    ouvrirPop({ x: e.point.x + r.left, y: e.point.y + r.top }, `<div class="alt-pop"><i class="t-${y.tags[0]}" style="font-style:normal;font-size:11px;font-weight:700">${TAG[y.tags[0]].toUpperCase()}</i>
      <span><b style="font-size:17px">${fmt.duree(hy.total)}</b> · ${fmt.ecart(dt)} · <b class="${dp < 0 ? 'c-green' : ''}">${dp >= 0 ? '+' : '−'}${fmt.euros(Math.abs(dp))}</b></span>
      <small class="muted">${fmt.km(y.a.km)} · ${fmt.euros(y.a.peage)} de péages</small></div>${ACT('altgo', 'Choisir cet itinéraire', ICS.go, 'go').replace('data-act', `data-i="${i}" data-act`)}`);
  });
  // Toucher le tracé actif : ajouter un arrêt à cet endroit
  let ici = null;
  routeHit.on('click', (e) => {
    const x = alt(); if (!x || S.importe) return;
    const { i } = TR.plusProche(x.a, e.latlng.lat, e.latlng.lng);
    const det = x.path.details || {}, ref = (det.street_ref || []).find(([s, f]) => i >= s && i < f), toll = (det.toll || []).find(([s, f]) => i >= s && i < f);
    const pay = toll && ['all', 'yes', 'true'].includes(String(toll[2]).toLowerCase());
    ici = { i, lat: x.a.ll[i][0], lng: x.a.ll[i][1] };
    const h = H(), k = x.a.legs.findIndex((l) => i >= l.s && i < l.e);
    let extra = 0; for (let j = 1; j <= Math.max(0, k); j++) extra += h.pts[j].stop;
    const at = departTs() + (x.a.cumSec[i] + extra) * 1000;
    const r = map.getContainer().getBoundingClientRect();
    ouvrirPop({ x: e.point.x + r.left, y: e.point.y + r.top }, `<div class="ph"><span class="grow"><b>${esc(ref ? ref[2] : 'Itinéraire')} · km ${Math.round(x.a.cumKm[i])}</b>
      <small>${pay ? 'Tronçon payant' : 'Tronçon gratuit'} · passage prévu à ${fmt.heure(at)}</small></span></div>
      ${ACT('here-stop', 'Ajouter une étape ici', ICS.stop)}${ACT('here-pass', 'Ajouter un point de passage ici', ICS.pass)}`);
  });
  function inserIci(kind) {
    const x = alt(); if (!x || !ici) return;
    const k = x.a.legs.findIndex((l) => ici.i >= l.s && ici.i < l.e);
    const np = lieu({ lat: ici.lat, lng: ici.lng, nom: 'km ' + Math.round(x.a.cumKm[ici.i]) }, kind);
    S.points.splice((k < 0 ? S.points.length - 2 : k) + 1, 0, np);
    normaliser(); sauverPoints();
    LWC.reverseCommune(np.lat, np.lng).then((n) => { if (n) { np.nom = n; sauverPoints(); rendre(); } }).catch(() => {});
    planifier();
  }

  /* --------------------------- Panneaux et menu --------------------------- */
  const PANNEAUX = ['panelMenu', 'panelGo', 'panelShare', 'panelTrajets', 'panelFavoris', 'panelBornes', 'panelFiltres'];
  function ouvrirPanneau(id) { fermerPanneaux(); $(id).hidden = false; $('scrim').hidden = false; }
  function fermerPanneaux() { PANNEAUX.forEach((p) => { $(p).hidden = true; }); $('scrim').hidden = true; }
  $('scrim').onclick = fermerPanneaux;
  document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = fermerPanneaux; });
  // Burger : options d'affichage de la carte
  $('btnMenu').onclick = () => { rFond(); ouvrirPanneau('panelMenu'); };
  $('mnImport').onclick = () => { fermerPanneaux(); $('fileInput').click(); };
  function rFond() {
    const f = map.getFond();
    document.querySelectorAll('.fond').forEach((b) => b.classList.toggle('on', b.dataset.fond === f));
    $('pfPerso').checked = map.getPerso();
    $('pfPerso').disabled = f === 'osm';
    $('pfPersoRow').style.opacity = f === 'osm' ? '.5' : '';
    $('pfPersoSub').textContent = f === 'osm' ? 'S\'applique au fond LaWatture' : (map.getPerso() ? 'Mes retouches des fonds clair et foncé' : 'Styles OpenFreeMap d\'origine (Positron / Dark)');
    $('pfPeages').checked = ls.get('peagesCouleur', false); $('pfAlts').checked = ls.get('altsVisibles', true);
    $('pfOpa').value = ls.get('opacite', 100); $('pfOpaVal').textContent = $('pfOpa').value + ' %';
    $('pfBornes').checked = ls.get('bornesCarte', false); $('pfFavoris').checked = ls.get('favorisCarte', false);
  }
  document.querySelectorAll('.fond').forEach((b) => { b.onclick = () => { map.setFond(b.dataset.fond); rFond(); }; });
  $('pfPerso').onchange = () => { map.setPerso($('pfPerso').checked); rFond(); };
  $('pfPeages').onchange = () => { ls.set('peagesCouleur', $('pfPeages').checked); dessiner(); };
  $('pfAlts').onchange = () => { ls.set('altsVisibles', $('pfAlts').checked); dessiner(); };
  $('pfOpa').oninput = () => { ls.set('opacite', +$('pfOpa').value); $('pfOpaVal').textContent = $('pfOpa').value + ' %'; routeLine.setStyle({ opacity: opa() }); routeCase.setStyle({ opacity: opa() }); routeHalo.setStyle({ opacity: opa() }); tollLine.setStyle({ opacity: opa() }); };
  $('pfBornes').onchange = () => { ls.set('bornesCarte', $('pfBornes').checked); couchesBornes(); };
  $('pfFavoris').onchange = () => { ls.set('favorisCarte', $('pfFavoris').checked); dessinerFavoris(); };

  /* ---------------------- Favoris sur la carte ---------------------- */
  let favMarkers = [];
  const STAR = '<svg viewBox="0 0 24 24"><path d="m12 3 2.8 5.8 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.3l1-6.2L3 9.7l6.2-.9L12 3Z"/></svg>';
  const HOME = '<svg viewBox="0 0 24 24"><path d="M3 11 12 3l9 8v10H3V11Z"/></svg>';
  function dessinerFavoris() {
    favMarkers.forEach((m) => m.remove()); favMarkers = [];
    if (!ls.get('favorisCarte', false)) return;
    const f = favoris();
    const liste = [f.maison && { ...f.maison, nom: 'Maison', ic: HOME }, f.travail && { ...f.travail, nom: 'Travail', ic: IC.work }, ...f.lieux.map((l) => ({ ...l, ic: STAR }))].filter((p) => p && p.lat != null);
    liste.forEach((p) => {
      const m = LW.marker({ lat: p.lat, lng: p.lng }, { html: `<div class="fav-mk" title="${esc(p.nom)}">${p.ic}</div>`, className: 'mk-fav', anchor: 'center' }).addTo(map);
      m.on('click', () => menuLieu({ lat: p.lat, lng: p.lng }, map.latLngToLayerPoint({ lat: p.lat, lng: p.lng }), { nom: p.nom, detail: p.detail || '' }));
      favMarkers.push(m);
    });
  }

  /* --------------------- Bouton ⚡ : bornes de recharge --------------------- */
  const BR = global.LW2.bornes;
  const BF = () => Object.assign({}, BR.FILTRE0, ls.get('filtreBornes', {}));
  const sauverBF = (f) => { ls.set('filtreBornes', f); };
  let bnTri = ls.get('triBornes', 'distance'), bnCentre = null, bnRes = [];
  const VIT = { tout: 'Toutes puissances', ac: 'Recharge lente (moins de 50 kW)', 50: '50 kW et plus', 150: '150 kW et plus', 250: '250 kW et plus' };
  const PLUG = '<svg viewBox="0 0 24 24"><path d="M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0V7ZM12 17v5"/></svg>';
  const BOLT = '<svg viewBox="0 0 24 24" class="fill"><path d="M13 2 5 14h6l-1 8 8-12h-6l1-8Z"/></svg>';
  const NAV = '<svg viewBox="0 0 24 24" class="fill"><path d="M12 2 4 21l8-4 8 4-8-19Z"/></svg>';
  const CHEV = '<svg viewBox="0 0 24 24" class="chev"><path d="m6 9 6 6 6-6"/></svg>';
  const distTxt = (d) => (d < 0.95 ? Math.max(100, Math.round(d * 10) * 100) + ' m' : fmt.km(d));
  const filtreActif = (f) => f.vitesse !== 'tout' || f.nMin > 0 || f.ops.length > 0 || f.libre;

  $('btnBornes').onclick = () => {
    // Autour de vous si le GPS a répondu, sinon autour du centre de la carte
    bnCentre = S.fix ? { lat: S.fix.lat, lng: S.fix.lng } : map.getCenter();
    rBornes(); ouvrirPanneau('panelBornes');
  };
  function rBornesChips() {
    const f = BF();
    $('bnFiltresDot').hidden = !filtreActif(f);
    $('bnChips').innerHTML = `<button class="chip on" data-c="tri">${bnTri === 'distance' ? 'Plus proches' : 'Plus puissantes'}${CHEV}</button>`
      + `<button class="chip${f.vitesse !== 'tout' ? ' on' : ''}" data-c="filtres">${f.vitesse === 'tout' ? 'Puissance' : f.vitesse === 'ac' ? '< 50 kW' : f.vitesse + '+ kW'}${CHEV}</button>`
      + `<button class="chip${f.nMin ? ' on' : ''}" data-c="filtres">${f.nMin ? f.nMin + '+ points' : 'Points de charge'}${CHEV}</button>`
      + `<button class="chip${f.ops.length ? ' on' : ''}" data-c="filtres">${f.ops.length ? f.ops.length + ' opérateur(s)' : 'Opérateurs'}${CHEV}</button>`;
  }
  function rBornes() {
    rBornesChips();
    const L = $('bnList');
    if (!BR.pret()) {
      L.innerHTML = '<div class="bn-state"><div class="skel" style="width:60%"></div>Chargement des bornes (data.gouv.fr)…<br><small id="bnProg">Premier chargement : environ 30 s, ensuite c\'est immédiat.</small></div>';
      BR.charger((n) => { const p = $('bnProg'); if (p) p.textContent = n.toLocaleString('fr-FR') + ' lignes lues…'; })
        .then(() => { if (!$('panelBornes').hidden) rBornes(); couchesBornes(); })
        .catch((e) => { L.innerHTML = `<div class="bn-state">Bornes indisponibles : ${esc(e.message || 'erreur réseau')}.<button class="pill" id="bnRetry">Réessayer</button></div>`; $('bnRetry').onclick = rBornes; });
      return;
    }
    if (!S.fix && map.getZoom() < 9) { L.innerHTML = '<div class="bn-state">Position inconnue : zoomez la carte sur une ville, ou touchez le bouton position, puis rouvrez ⚡.</div>'; return; }
    bnRes = BR.autour(bnCentre, BF(), { tri: bnTri });
    if (!bnRes.length) { L.innerHTML = `<div class="bn-state">Aucune borne à moins de 30 km${filtreActif(BF()) ? ' avec ces filtres' : ''}.${filtreActif(BF()) ? '<button class="pill" id="bnReset">Effacer les filtres</button>' : ''}</div>`; const r = $('bnReset'); if (r) r.onclick = () => { sauverBF({ ...BR.FILTRE0 }); rBornes(); couchesBornes(); }; return; }
    L.innerHTML = bnRes.map(({ st, d }, i) => {
      const lv = BR.niveau(st.pwr), titre = st.nom || st.op, sous = [st.nom && st.op !== st.nom ? st.op : '', st.adr].filter(Boolean).join(' · ');
      return `<div class="bn"><button class="bn-txt" data-bn="${i}"><b>${esc(titre)}</b><small>${esc(sous || 'Adresse non renseignée')}</small></button>
        <div class="bn-go"><button data-bngo="${i}" aria-label="Y aller">${NAV}</button>${distTxt(d)}</div>
        <div class="bn-meta"><span class="kw"><span class="lv${lv}">${lv ? BOLT : PLUG}</span>${st.pwr ? st.pwr + ' kW' : '? kW'}</span><span><i></i>${st.n} point${st.n > 1 ? 's' : ''}</span>${st.libre ? '' : '<span>Accès réservé</span>'}</div></div>`;
    }).join('');
  }
  const lieuBorne = (st) => ({ nom: st.nom || st.op, detail: st.adr || st.op, lat: st.lat, lng: st.lon });
  $('bnList').addEventListener('click', (e) => {
    const g = e.target.closest('[data-bngo]');
    if (g) { const st = bnRes[+g.dataset.bngo].st; fermerPanneaux(); allerA(lieuBorne(st)); return; }
    const c = e.target.closest('[data-bn]');
    if (c) {   // montrer la borne sur la carte
      const st = bnRes[+c.dataset.bn].st; fermerPanneaux();
      map.setView({ lat: st.lat, lng: st.lon }, 16, { animate: true });
      setTimeout(() => menuLieu({ lat: st.lat, lng: st.lon }, map.latLngToLayerPoint({ lat: st.lat, lng: st.lon }), lieuBorne(st)), 450);
    }
  });
  $('bnChips').onclick = (e) => {
    const c = e.target.closest('[data-c]'); if (!c) return;
    if (c.dataset.c === 'tri') { bnTri = bnTri === 'distance' ? 'puissance' : 'distance'; ls.set('triBornes', bnTri); rBornes(); return; }
    ouvrirFiltres();
  };
  $('bnFiltres').onclick = () => ouvrirFiltres();

  // Filtres
  let flOps = [];
  function ouvrirFiltres() {
    flOps = BR.pret() ? BR.operateurs(bnCentre || map.getCenter()) : [];
    const f = BF(); f.ops.forEach((o) => { if (!flOps.includes(o)) flOps.push(o); });
    rFiltres(); ouvrirPanneau('panelFiltres');
  }
  function rFiltres() {
    const f = BF();
    $('flVitesse').querySelectorAll('button').forEach((b) => b.classList.toggle('on', String(f.vitesse) === b.dataset.v));
    $('flVitTxt').textContent = VIT[f.vitesse];
    $('flPoints').querySelectorAll('button').forEach((b) => b.classList.toggle('on', +b.dataset.v === (f.nMin || 0)));
    $('flOps').innerHTML = flOps.length ? flOps.map((o, i) => `<button class="tag${f.ops.includes(o) ? ' on' : ''}" data-op="${i}">${esc(o)}</button>`).join('') : '<span class="muted small">Disponible une fois les bornes chargées.</span>';
    $('flLibre').checked = !!f.libre;
    $('flClear').disabled = !filtreActif(f);
  }
  const majFiltre = (fn) => { const f = BF(); fn(f); sauverBF(f); rFiltres(); couchesBornes(); };
  $('flVitesse').onclick = (e) => { const b = e.target.closest('button'); if (b) majFiltre((f) => { f.vitesse = b.dataset.v === 'tout' || b.dataset.v === 'ac' ? b.dataset.v : +b.dataset.v; }); };
  $('flPoints').onclick = (e) => { const b = e.target.closest('button'); if (b) majFiltre((f) => { f.nMin = +b.dataset.v; }); };
  $('flOps').onclick = (e) => { const b = e.target.closest('[data-op]'); if (!b) return; const o = flOps[+b.dataset.op]; majFiltre((f) => { f.ops = f.ops.includes(o) ? f.ops.filter((x) => x !== o) : f.ops.concat(o); }); };
  $('flLibre').onchange = () => majFiltre((f) => { f.libre = $('flLibre').checked; });
  $('flClear').onclick = () => majFiltre((f) => Object.assign(f, BR.FILTRE0, { ops: [] }));
  $('flClose').onclick = () => { rBornes(); ouvrirPanneau('panelBornes'); };

  // Couche des bornes sur la carte (selon les mêmes filtres), à partir du zoom 10
  const COUL = ['#16A34A', '#2563EB', '#7C3AED', '#DB2777'];
  const bornesLayer = LW.geojson({ id: 'bornes', z: 300, layers: [
    { type: 'circle', minzoom: 9, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 3.5, 14, 7], 'circle-color': ['match', ['get', 'lv'], 1, COUL[1], 2, COUL[2], 3, COUL[3], COUL[0]],
      'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 1.5 } }] });
  map.addLayer(bornesLayer);
  bornesLayer.on('click', (e) => {
    const p = e.feature && e.feature.properties; if (!p) return;
    menuLieu(e.latlng, e.point, { nom: p.nom, detail: `${p.kw ? p.kw + ' kW' : '? kW'} · ${p.n} point${p.n > 1 ? 's' : ''}${p.adr ? ' · ' + p.adr : ''}` });
  });
  function couchesBornes() {
    if (!ls.get('bornesCarte', false) || map.getZoom() < 9) { bornesLayer.setData(FC([])); if (ls.get('bornesCarte', false) && !BR.pret()) BR.charger().then(couchesBornes).catch(() => {}); return; }
    if (!BR.pret()) { BR.charger().then(couchesBornes).catch(() => toast('Bornes indisponibles (réseau ?)', 'error')); return; }
    const b = map.getBounds().pad(0.2), sw = b.getSouthWest(), ne = b.getNorthEast();
    bornesLayer.setData(FC(BR.dans({ s: sw.lat, w: sw.lng, n: ne.lat, e: ne.lng }, BF()).map((st) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [st.lon, st.lat] },
      properties: { nom: st.nom || st.op, adr: st.adr, kw: st.pwr, n: st.n, lv: BR.niveau(st.pwr) } }))));
  }
  let bornesT = null;
  map.on('moveend', () => { clearTimeout(bornesT); bornesT = setTimeout(couchesBornes, 150); });
  map.on('fondchange', () => setTimeout(couleurs, 50));

  /* --------------------------- Dialogue de saisie -------------------------- */
  let dlgCb = null;
  function demander(t, val, cb) {
    $('dlgTitle').textContent = t; $('dlgInput').value = val || ''; dlgCb = cb;
    $('dlg').hidden = false; $('scrim').hidden = false; setTimeout(() => { $('dlgInput').focus(); $('dlgInput').select(); }, 50);
  }
  const fermerDlg = () => { $('dlg').hidden = true; $('scrim').hidden = true; dlgCb = null; };
  $('dlgCancel').onclick = fermerDlg;
  $('dlgOk').onclick = () => { const v = $('dlgInput').value.trim(), cb = dlgCb; fermerDlg(); if (v && cb) cb(v); };
  $('dlgInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('dlgOk').click(); });

  /* ------------------------ Enregistrer, partager, GPX ---------------------- */
  function enregistrer() {
    const x = alt(); if (!x) return;
    demander('Nom du trajet', S.importe ? S.importe.nom : titre(), (nom) => {
      const t = ls.get('trajets', []);
      t.unshift({ nom, pts: S.points.map(({ nom: n, detail, lat, lng, kind, arret, maPos: m }) => ({ nom: n, detail, lat, lng, kind, arret, maPos: m })), options: S.options, km: x.a.km, ts: Date.now() });
      ls.set('trajets', t.slice(0, 30));
      toast('Trajet enregistré.');
    });
  }
  function lienPartage() {
    const d = { p: S.points.map((p) => [+(p.maPos ? 0 : p.lat).toFixed(5), +(p.maPos ? 0 : p.lng).toFixed(5), p.kind[0], p.arret || 0, p.maPos ? '' : p.nom, p.maPos ? 1 : 0]), o: S.options };
    return location.origin + location.pathname + '#t=' + encodeURIComponent(btoa(unescape(encodeURIComponent(JSON.stringify(d)))));
  }
  function partager() {
    const x = alt(); if (!x) return;
    const h = H(), url = lienPartage();
    const txt = `${titre()} : ${fmt.duree(h.total)}, ${fmt.km(x.a.km)}, ${fmt.euros(x.a.peage)} de péages.`;
    if (navigator.share) navigator.share({ title: 'Itinéraire LaWatture', text: txt, url }).catch(() => {});
    else (navigator.clipboard ? navigator.clipboard.writeText(txt + ' ' + url) : Promise.reject()).then(() => toast('Lien copié.')).catch(() => toast('Copie impossible.', 'error'));
  }
  function lireLien() {
    const m = /#t=([^&]+)/.exec(location.hash); if (!m) return false;
    try {
      const d = JSON.parse(decodeURIComponent(escape(atob(decodeURIComponent(m[1])))));
      const K = { s: 'start', t: 'stop', p: 'pass', e: 'end' };
      S.points = d.p.map(([lat, lng, k, arret, nom, me]) => ({ id: uid(), lat: me ? null : lat, lng: me ? null : lng, kind: K[k] || 'stop', arret, nom: me ? 'Ma position' : nom, detail: '', maPos: !!me }));
      if (d.o) S.options = Object.assign({}, OPTS0, d.o);
      history.replaceState(null, '', location.pathname);
      return true;
    } catch (e) { return false; }
  }
  function exporterGpx() {
    const x = alt(); if (!x) return;
    const e = (s) => esc(s);
    const wpt = S.points.map((p) => `<wpt lat="${p.lat}" lon="${p.lng}"><name>${e(nomCourt(p))}</name><type>${p.kind}</type></wpt>`).join('\n');
    const trk = x.a.ll.map(([la, ln]) => `<trkpt lat="${la.toFixed(6)}" lon="${ln.toFixed(6)}"/>`).join('');
    const nom = S.importe ? S.importe.nom : titre();
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="LaWatture" xmlns="http://www.topografix.com/GPX/1/1">\n<metadata><name>${e(nom)}</name></metadata>\n${wpt}\n<trk><name>${e(nom)}</name><trkseg>${trk}</trkseg></trk>\n</gpx>`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([gpx], { type: 'application/gpx+xml' }));
    a.download = nom.replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_|_$/g, '') + '.gpx';
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  /* -------------------------------- Import -------------------------------- */
  $('fileInput').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      const r = global.LW2.importer.lire(f.name, await f.text());
      await RT.chargerTarifs();
      const path = r.gh.paths[0], c = path.points.coordinates;
      const K = { start: 'start', stop: 'stop', pass: 'pass', end: 'end' };
      S.points = r.waypoints && r.waypoints.length > 1
        ? r.waypoints.map((w, i, arr) => ({ id: uid(), nom: w.name || w.nom || (i ? (i === arr.length - 1 ? 'Arrivée' : 'Étape ' + i) : 'Départ'), detail: '', lat: w.lat, lng: w.lng != null ? w.lng : w.lon, kind: K[w.kind] || 'stop', arret: 0 }))
        : [{ id: uid(), nom: 'Début de la trace', lat: c[0][1], lng: c[0][0], kind: 'start' }, { id: uid(), nom: 'Fin de la trace', lat: c[c.length - 1][1], lng: c[c.length - 1][0], kind: 'end' }];
      normaliser();
      S.importe = { nom: r.nom };
        S.alts = [{ id: 'import', path, a: TR.analyser(path, S.points), tags: ['import'] }]; S.sel = 0;
      S.calcSig = signature();
      setView('itineraire', 'mid');
      setTimeout(cadrer, 380);
      toast('Trace importée : ' + r.nom);
    } catch (err) { toast(err.message || 'Fichier illisible.', 'error'); }
  });

  /* ------------------------------- Démarrage ------------------------------- */
  global.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (!pop.hidden) fermerPop(); else if (!$('scrim').hidden) fermerPanneaux(); } });
  if (lireLien()) planifier();
  else setView('accueil', 'mid');
  maPosition(8000).then((p) => { if (S.view === 'accueil') map.setView(p, 14, { animate: !!posConnue }); }).catch(() => {});
  global.LW2.app = { S, setView, planifier, map };
})(window);
