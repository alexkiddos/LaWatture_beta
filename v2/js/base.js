/* ============================================================================
   base.js — outils communs du prototype v2 : stockage isolé (préfixe « lw2_ »),
   formats (durées, distances, euros, heures), échappement HTML, distance.
   ========================================================================== */
(function (global) {
  'use strict';
  const PREFIX = 'lw2_';
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(PREFIX + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(PREFIX + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(PREFIX + k); } catch (e) {} },
  };

  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Distance en km entre [lat, lng] et [lat, lng]
  function hav(a, b) {
    const R = 6371, r = Math.PI / 180;
    const dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  }

  const nf1 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
  const nf2 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function km(v) { return v < 10 ? nf1.format(v) + ' km' : Math.round(v).toLocaleString('fr-FR') + ' km'; }
  function euros(v, court) { if (!v || v < 0.005) return '0 €'; return court && v >= 10 ? Math.round(v) + ' €' : nf2.format(v) + ' €'; }
  function duree(sec) {
    const m = Math.round(sec / 60);
    if (m < 60) return m + ' min';
    const h = Math.floor(m / 60), r = m % 60;
    return h + ' h ' + String(r).padStart(2, '0');
  }
  function heure(ts) { const d = new Date(ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
  function ecart(sec) { const s = sec >= 0 ? '+' : '−'; return s + duree(Math.abs(sec)); }

  function uid() { return Math.random().toString(36).slice(2, 9); }

  global.LW2 = { ls, esc, hav, fmt: { km, euros, duree, heure, ecart }, uid };
})(window);
