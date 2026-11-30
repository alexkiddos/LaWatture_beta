# ⚡ LaWatture β — refonte en une seule app

Beta isolée de la refonte : **une carte, une feuille, trois modes, un profil véhicule**.
Dépôt séparé de l'app actuelle ([alexkiddos/LaWatture](https://github.com/alexkiddos/LaWatture)), qui n'est pas touchée.

**Adresse de test** : https://alexkiddos.github.io/LaWatture_beta/
(ajouter `?debug=1` pour le bouton **SIM** qui simule le trajet sans rouler)

## Deux parcours

- **Express** (par défaut) : un champ « Où allez-vous ? », l'itinéraire part de votre position, résumé durée · km · péages · batterie à l'arrivée, un bouton **Y aller**.
- **Complet** : « Options du trajet » ouvre **1 · Tracer** (péages, autoroutes, vitesse max), puis **2 · Recharge** (si VE), puis **3 · Rouler**.

Règle : l'express n'affiche aucun réglage ; tout ce qui est avancé a une valeur par défaut et reste à un appui.

## Ce qui marche (phases 1, 2 et 3)

**Socle (phase 1)**
- Coquille d'une page, modes par adresse (`#express`, `#tracer`, `#recharge`, `#rouler`), retour Android = mode précédent
- Trajet partagé gardé dans IndexedDB ; un trajet en cours (< 12 h) est repris à la réouverture
- Profil véhicule au premier lancement : liste de modèles (valeurs indicatives) ou réglages détaillés (capacité utile, WLTP, conso à 90 km/h, masse, puissance DC max, prise) ; « Je n'ai pas de voiture électrique » masque tout ce qui concerne la batterie

**Tracer (phase 2)**
- Départ modifiable (adresse ou « ma position »), destination modifiable, inversion du trajet
- Étapes intermédiaires : ajout par recherche, par appui sur la carte ou depuis une borne ; placées automatiquement dans l'ordre de passage, réordonnables, supprimables
- 2–3 itinéraires au choix (GraphHopper `alternative_route`, sans étape intermédiaire) : cartes « Plus rapide / Moins cher / Plus court », tracés gris touchables sur la carte
- Options : éviter péages / autoroutes, vitesse maximale ; coût des péages et portions payantes en magenta
- Couche bornes ≥ 50 kW (base IRVE de data.gouv.fr, téléchargée une fois puis gardée 7 jours)
- Import GPX, GeoJSON ou JSON GeoRouter / Roadbook (un JSON GeoRouter garde ses étapes et reste modifiable ; un GPX est suivi tel quel)

**Recharge (phase 3)**
- Bornes du couloir **compatibles avec la voiture** : prise (CCS / CHAdeMO / Type 2), accès libre, écart maximal à la route réglable
- Puissance utile = la plus basse entre la borne et la voiture (DC max du profil, 11 kW en AC) ; courbe de charge DC (pleine jusqu'à 50 %, ½ à 80 %, ~15 % à 100 %)
- **Plan d'arrêts automatique** (programmation dynamique) : minimise route + détours + charge + temps fixe par arrêt (+ pénalité des sites de 1–2 points), en respectant l'arrivée minimale aux arrêts et à destination
- Profil de batterie le long du trajet, détail de chaque arrêt (arrivée %, charge jusqu'à %, minutes, kW)
- Imposer une borne (appui sur la carte) ou en éviter une, puis nouveau plan
- **Aussi en express** : si la batterie ne suffit pas, les arrêts sont choisis automatiquement et comptés dans la durée
- Au départ, l'itinéraire est recalculé **via les bornes** pour être guidé jusqu'à elles

**Rouler**
- Recollage GPS, prochaine manœuvre, heure d'arrivée (recharges comprises), km restants
- Pastille SoC (un appui pour corriger) avec le % prévu à la prochaine borne, bandeau « Recharge dans … km », recharges dans la chronologie
- Annonces vocales, écran maintenu allumé, nouveau calcul après 25 s hors trace (en gardant les étapes et bornes restantes)

## À venir

- **Phase 4** : reprise complète de Roadbook (boussole 2D/3D, détours avec retour à la trace, disponibilités Qualicharge en direct, OBD, facteur appris en roulant)

## Isolation

- Clés `localStorage` préfixées `lwb_`, base IndexedDB `LWB`, cache du Service Worker `lwb-…`, manifeste propre (portée `./`)
- `carte.js`, `commun.js`, `styles/`, `icons/` et `synthese_par_route.csv` sont **copiés** depuis l'app actuelle : la beta peut les faire évoluer sans la casser
- Même domaine `alexkiddos.github.io` que l'app actuelle, mais chemin différent (`/LaWatture_beta/`) : le Service Worker de l'app actuelle (portée `/LaWatture/`) ne la contrôle pas, et les préfixes ci-dessus évitent tout mélange de stockage

## Fichiers

```
index.html        coquille (carte, feuille, modes, boîtes de dialogue)
app.css           styles
js/stockage.js    localStorage préfixé + IndexedDB « LWB »
js/vehicules.js   profils véhicule, liste de modèles
js/energie.js     trace (km, temps) et modèle d'énergie
js/routage.js     recherche d'adresses, GraphHopper (alternatives), péages
js/bornes.js      base IRVE (téléchargement, cache 7 jours), bornes compatibles du couloir
js/plan.js        plan de recharge (courbe de charge, programmation dynamique)
js/import.js      import GPX / GeoJSON / JSON
js/rouler.js      guidage
js/app.js         modes, trajet partagé, interface
sw.js             Service Worker (incrémenter CACHE_NAME à chaque modification)
```
