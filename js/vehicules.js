/* ============================================================================
   vehicules.js — profils véhicule et liste de modèles
   Un profil = tout ce qu'il faut pour prévoir l'énergie et la recharge :
     battKwh   capacité UTILE (kWh)
     wltp      conso WLTP mixte (kWh/100 km), sert à estimer conso90 si absente
     conso90   conso à 90 km/h sur le plat (kWh/100 km)
     masseKg   masse en ordre de marche, occupants compris
     dcMaxKw   puissance de recharge DC maximale acceptée par la voiture
     acMaxKw   puissance de recharge AC maximale (11 kW par défaut)
     prise     'ccs' | 'chademo' | 'type2' (prise de recharge rapide)
     facteur   facteur appris en roulant (réel / modèle), 1 au départ
   Les valeurs des modèles sont indicatives et modifiables dans le profil.
   ========================================================================== */
(function (global) {
  'use strict';
  const { ls } = global.LWB;

  // masse = masse à vide constructeur + 80 kg (conducteur et un peu de bagages)
  const MODELES = [
    { id: 'fiat500e42', nom: 'Fiat 500e 42 kWh', battKwh: 37.3, wltp: 14.9, dcMaxKw: 85, prise: 'ccs', masseKg: 1445 },
    { id: 'zoe52', nom: 'Renault Zoe R135 52 kWh', battKwh: 52, wltp: 17.7, dcMaxKw: 50, acMaxKw: 22, prise: 'ccs', masseKg: 1660 },
    { id: 'r5_52', nom: 'Renault 5 E-Tech 52 kWh', battKwh: 52, wltp: 15.0, dcMaxKw: 100, prise: 'ccs', masseKg: 1530 },
    { id: 'megane60', nom: 'Renault Mégane E-Tech EV60', battKwh: 60, wltp: 16.1, dcMaxKw: 130, prise: 'ccs', masseKg: 1715 },
    { id: 'e208_51', nom: 'Peugeot e-208 51 kWh', battKwh: 48.1, wltp: 15.1, dcMaxKw: 100, prise: 'ccs', masseKg: 1610 },
    { id: 'spring', nom: 'Dacia Spring', battKwh: 26.8, wltp: 14.6, dcMaxKw: 30, prise: 'ccs', masseKg: 1065 },
    { id: 'mg4_51', nom: 'MG4 51 kWh', battKwh: 50.8, wltp: 16.0, dcMaxKw: 117, prise: 'ccs', masseKg: 1735 },
    { id: 'id3_58', nom: 'Volkswagen ID.3 58 kWh', battKwh: 58, wltp: 15.5, dcMaxKw: 120, prise: 'ccs', masseKg: 1875 },
    { id: 'enyaq85', nom: 'Škoda Enyaq 85', battKwh: 77, wltp: 16.4, dcMaxKw: 135, prise: 'ccs', masseKg: 2225 },
    { id: 'kona65', nom: 'Hyundai Kona Electric 65 kWh', battKwh: 64.8, wltp: 14.7, dcMaxKw: 100, prise: 'ccs', masseKg: 1770 },
    { id: 'niro65', nom: 'Kia Niro EV 64,8 kWh', battKwh: 64.8, wltp: 16.2, dcMaxKw: 80, prise: 'ccs', masseKg: 1815 },
    { id: 'model3rwd', nom: 'Tesla Model 3 Propulsion', battKwh: 57.5, wltp: 13.2, dcMaxKw: 170, prise: 'ccs', masseKg: 1845 },
    { id: 'modelyrwd', nom: 'Tesla Model Y Propulsion', battKwh: 57.5, wltp: 15.5, dcMaxKw: 170, prise: 'ccs', masseKg: 1990 },
    { id: 'leaf40', nom: 'Nissan Leaf 40 kWh', battKwh: 39, wltp: 17.1, dcMaxKw: 50, prise: 'chademo', masseKg: 1660 },
  ];
  const PRISES = { ccs: 'CCS Combo', chademo: 'CHAdeMO', type2: 'Type 2 (AC seulement)' };

  const conso90DepuisWltp = (wltp) => Math.round(wltp * 1.1 * 10) / 10;

  function depuisModele(m) {
    return {
      id: 'v' + Date.now().toString(36),
      modele: m.id, nom: m.nom, battKwh: m.battKwh, wltp: m.wltp, conso90: conso90DepuisWltp(m.wltp),
      masseKg: m.masseKg, dcMaxKw: m.dcMaxKw, acMaxKw: m.acMaxKw || 11, prise: m.prise, facteur: 1,
    };
  }
  function vide() {
    return { id: 'v' + Date.now().toString(36), modele: null, nom: 'Mon véhicule', battKwh: 50, wltp: 16, conso90: conso90DepuisWltp(16),
      masseKg: 1700, dcMaxKw: 100, acMaxKw: 11, prise: 'ccs', facteur: 1 };
  }

  // État : { liste: [profil], actif: id | null, aucunVE: bool, configure: bool }
  function lire() { return ls.get('vehicules', { liste: [], actif: null, aucunVE: false, configure: false }); }
  function ecrire(etat) { ls.set('vehicules', etat); }

  const api = {
    MODELES, PRISES, conso90DepuisWltp, depuisModele, vide,
    etat: lire,
    configure: () => lire().configure,
    // Le véhicule actif, ou null si l'utilisateur roule sans VE (ou n'a rien choisi)
    actif() {
      const e = lire();
      if (e.aucunVE) return null;
      return e.liste.find((v) => v.id === e.actif) || null;
    },
    ajouter(profil) {
      const e = lire();
      e.liste.push(profil); e.actif = profil.id; e.aucunVE = false; e.configure = true;
      ecrire(e); return profil;
    },
    maj(profil) {
      const e = lire();
      const i = e.liste.findIndex((v) => v.id === profil.id);
      if (i >= 0) e.liste[i] = profil; else e.liste.push(profil);
      ecrire(e);
    },
    choisir(id) { const e = lire(); e.actif = id; e.aucunVE = false; e.configure = true; ecrire(e); },
    sansVE() { const e = lire(); e.aucunVE = true; e.configure = true; ecrire(e); },
    supprimer(id) {
      const e = lire();
      e.liste = e.liste.filter((v) => v.id !== id);
      if (e.actif === id) e.actif = e.liste.length ? e.liste[0].id : null;
      ecrire(e);
    },
    // SoC actuel déclaré (%), mémorisé pour le prochain trajet
    soc: () => ls.get('soc', 80),
    setSoc: (v) => ls.set('soc', Math.max(0, Math.min(100, Math.round(v)))),
  };

  global.LWB.vehicules = api;
})(window);
