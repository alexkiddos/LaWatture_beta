/* ============================================================================
   import.js — import d'une trace : JSON GeoRouter / Roadbook / GraphHopper,
   GeoJSON (LineString) ou GPX (trkpt / rtept). Renvoie une réponse au format
   GraphHopper ({ paths: [path] }) pour que tout le reste de l'app la lise
   comme un itinéraire calculé. Sans instructions (GPX, GeoJSON), on fabrique
   « Suivez la trace » + « Arrivée », avec une vitesse moyenne de 80 km/h.
   ========================================================================== */
(function (global) {
  'use strict';
  const V_MOY = 80;

  function synthetique(coords) {
    const n = coords.length;
    let d = 0;
    for (let i = 1; i < n; i++) d += global.LWB.energie.hav([coords[i - 1][1], coords[i - 1][0]], [coords[i][1], coords[i][0]]);
    const time = d / V_MOY * 3600e3;
    let asc = 0;
    for (let i = 1; i < n; i++) if (coords[i][2] != null && coords[i - 1][2] != null && coords[i][2] > coords[i - 1][2]) asc += coords[i][2] - coords[i - 1][2];
    return {
      distance: d * 1000, time, ascend: asc,
      points: { type: 'LineString', coordinates: coords },
      instructions: [
        { text: 'Suivez la trace', sign: 0, interval: [0, n - 1], distance: d * 1000, time },
        { text: 'Arrivée', sign: 4, interval: [n - 1, n - 1], distance: 0, time: 0 },
      ],
      details: {},
    };
  }

  function depuisGpx(txt) {
    const doc = new DOMParser().parseFromString(txt, 'application/xml');
    let pts = [...doc.getElementsByTagName('trkpt')];
    if (!pts.length) pts = [...doc.getElementsByTagName('rtept')];
    const coords = pts.map((p) => {
      const ele = p.getElementsByTagName('ele')[0];
      return [parseFloat(p.getAttribute('lon')), parseFloat(p.getAttribute('lat')), ele ? parseFloat(ele.textContent) : null];
    }).filter((c) => isFinite(c[0]) && isFinite(c[1]));
    const nom = (doc.getElementsByTagName('name')[0] || {}).textContent;
    return { coords, nom };
  }

  function depuisGeojson(j) {
    const feats = j.type === 'FeatureCollection' ? j.features : [j.type === 'Feature' ? j : { geometry: j }];
    for (const f of feats) {
      const g = f && f.geometry;
      if (!g) continue;
      if (g.type === 'LineString') return g.coordinates;
      if (g.type === 'MultiLineString') return g.coordinates.flat();
    }
    return null;
  }

  // -> { gh, waypoints|null, nom, instructions: bool }
  function lire(nomFichier, txt) {
    const base = nomFichier.replace(/\.[^.]+$/, '');
    if (/^\s*</.test(txt)) {
      const { coords, nom } = depuisGpx(txt);
      if (coords.length < 2) throw new Error('Aucun point de trace dans ce GPX.');
      return { gh: { paths: [synthetique(coords)] }, waypoints: null, nom: nom || base, instructions: false };
    }
    let j = JSON.parse(txt);
    if (j && j.type === 'json' && typeof j.content === 'string') j = JSON.parse(j.content);   // enveloppe de transfert de l'app actuelle
    const path = j.paths ? j.paths[0] : (j.points && j.instructions ? j : null);
    if (path && path.points) {
      if (typeof path.points === 'string') throw new Error('Trace encodée non prise en charge (exporter avec points_encoded=false).');
      const wps = j.georouter && Array.isArray(j.georouter.waypoints) ? j.georouter.waypoints : null;
      return { gh: { paths: [path] }, waypoints: wps, nom: base, instructions: (path.instructions || []).length > 1 };
    }
    const coords = depuisGeojson(j);
    if (coords && coords.length > 1) return { gh: { paths: [synthetique(coords.map((c) => [c[0], c[1], c[2] != null ? c[2] : null]))] }, waypoints: null, nom: base, instructions: false };
    throw new Error('Format non reconnu (GPX, GeoJSON ou JSON GeoRouter attendu).');
  }

  global.LWB.importer = { lire };
})(window);
