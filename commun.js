/* ============================================================================
   commun.js — fonctions partagées par GeoRouter et Roadbook VE

   Avant, chaque page en avait sa propre copie (échappement HTML, commune au
   point donné, nettoyage des lignes IRVE, distance haversine) : deux copies à
   tenir à jour, qui finissaient par diverger. Pas de dépendance, pas de build :
   chargé par un simple <script src="./commun.js"> avant le script de la page.
   ========================================================================== */
(function (global) {
  'use strict';

  // Échappe une valeur avant de l'insérer dans du HTML (noms de stations, instructions
  // de guidage, données Qualicharge, résultats de géocodage…).
  function escapeHtml(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // Distance en km entre deux points (haversine)
  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371, r = Math.PI / 180;
    const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  /* --- Commune au point donné : API officielle geo.api.gouv.fr, résultat mis en cache
     (≈ 100 m de précision, 60 lieux) dans localStorage pour fonctionner ensuite hors-ligne.
     Même clé pour les deux pages : une commune trouvée par l'une sert à l'autre. --- */
  const PLACES_KEY = 'lwb_roadbook_places';
  const PLACES_MAX = 60;
  const placeKey = (lat, lon) => (+lat).toFixed(3) + ',' + (+lon).toFixed(3);

  function readPlaces() {
    try { return JSON.parse(localStorage.getItem(PLACES_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function placeCached(lat, lon) { return readPlaces()[placeKey(lat, lon)] || ''; }

  // onError(message) : optionnel, pour journaliser l'échec dans la page appelante
  async function reverseCommune(lat, lon, onError) {
    const hit = placeCached(lat, lon);
    if (hit) return hit;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7000);
      const r = await fetch(`https://geo.api.gouv.fr/communes?lat=${lat}&lon=${lon}&fields=nom&limit=1`, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      const nom = (j && j[0] && j[0].nom) || '';
      if (nom) {
        const cache = readPlaces();
        delete cache[placeKey(lat, lon)];
        cache[placeKey(lat, lon)] = nom;
        const keys = Object.keys(cache);
        while (keys.length > PLACES_MAX) delete cache[keys.shift()];
        try { localStorage.setItem(PLACES_KEY, JSON.stringify(cache)); } catch (e) {}
      }
      return nom;
    } catch (err) {
      if (onError) onError('Commune introuvable (hors-ligne ?) : ' + err.message);
      return '';
    }
  }

  /* --- Ligne du fichier IRVE statique réduite aux champs utiles : format stocké dans
     IndexedDB (IRVEDatabase / stations / cached_raw_data), lu par les deux pages. --- */
  function irveCleanRow(row) {
    return {
      puissance_nominale: row.puissance_nominale || row.puissance_max_kw,
      coordonneesXY: row.coordonneesXY || row.xy_coords || row.coordonnees,
      nom_amenageur: row.nom_amenageur,
      nom_station: row.nom_station,
      adresse_station: row.adresse_station || row.adresse || '',
      code_insee_commune: row.code_insee_commune || row.code_insee || '',
      id_station_itinerance: row.id_station_itinerance,
      id_pdc_itinerance: row.id_pdc_itinerance
    };
  }

  global.LWC = { escapeHtml, haversineKm, placeCached, reverseCommune, irveCleanRow };
})(window);
