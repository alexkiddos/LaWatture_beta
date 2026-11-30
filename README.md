# ⚡ LaWatture β — refonte en une seule app

Beta isolée de la refonte : **une carte, une feuille, trois modes, un profil véhicule**.
Dépôt séparé de l'app actuelle ([alexkiddos/LaWatture](https://github.com/alexkiddos/LaWatture)), qui n'est pas touchée.

**Adresse de test** : https://alexkiddos.github.io/LaWatture_beta/
(ajouter `?debug=1` pour le bouton **SIM** qui simule le trajet sans rouler)

## Deux parcours

- **Express** (par défaut) : un champ « Où allez-vous ? », l'itinéraire part de votre position, résumé durée · km · péages · batterie à l'arrivée, un bouton **Y aller**.
- **Complet** : « Options du trajet » ouvre **1 · Tracer** (péages, autoroutes, vitesse max), puis **2 · Recharge** (si VE), puis **3 · Rouler**.

Règle : l'express n'affiche aucun réglage ; tout ce qui est avancé a une valeur par défaut et reste à un appui.

## Ce qui marche (phases 1 à 4)

**Socle (phase 1)**
- Coquille d'une page, modes par adresse (`#express`, `#tracer`, `#recharge`, `#rouler`), retour Android = mode précédent
- Trajet partagé gardé dans IndexedDB ; un trajet en cours (< 12 h) est repris à la réouverture
- Profil véhicule au premier lancement : liste de modèles (valeurs indicatives) ou réglages détaillés (capacité utile, WLTP, conso à 90 km/h, masse, puissance DC max, prise) ; « Je n'ai pas de voiture électrique » masque tout ce qui concerne la batterie

**Tracer (phase 2, parité GeoRouter)**
- Départ modifiable (adresse ou « ma position »), destination modifiable, inversion du trajet
- **Étapes et points de passage** : ajout par recherche, en touchant le tracé ou la carte (« ≈ x km après … »), depuis une borne ou un commerce (fond OpenStreetMap) ; bascule étape ↔ point de passage (pass_through quand tous sont des points de passage) ; ↑ ↓ ✕
- Marqueurs D / étapes / A **déplaçables** à la main, avec menu (convertir, supprimer, partir de ma position)
- **Détail par tronçon** (départ → étapes → arrivée, distance et durée) et **détail des péages** par autoroute
- **Export GPX et JSON** (format GeoRouter, relu par la beta, GeoRouter et Roadbook)
- 2–3 itinéraires au choix (GraphHopper `alternative_route`, sans étape intermédiaire) : cartes « Plus rapide / Moins cher / Plus court », tracés gris touchables sur la carte
- Options : éviter péages / autoroutes, vitesse maximale ; coût des péages et portions payantes en magenta
- Couche bornes ≥ 50 kW (base IRVE de data.gouv.fr, téléchargée une fois puis gardée 7 jours)
- Import GPX, GeoJSON ou JSON GeoRouter / Roadbook (un JSON GeoRouter garde ses étapes et reste modifiable ; un GPX est suivi tel quel)

**Recharge (phase 3)**
- Bornes du couloir **compatibles avec la voiture** : prise (CCS / CHAdeMO / Type 2), accès libre, écart maximal à la route réglable
- Puissance utile = la plus basse entre la borne et la voiture (DC max du profil, 11 kW en AC) ; courbe de charge DC (pleine jusqu'à 50 %, ½ à 80 %, ~15 % à 100 %)
- **Plan d'arrêts automatique** (programmation dynamique) : minimise route + détours + charge + temps fixe par arrêt (+ pénalité des sites de 1–2 points), en respectant l'arrivée minimale aux arrêts et à destination
- Profil de batterie le long du trajet, détail de chaque arrêt (arrivée %, charge jusqu'à %, minutes, kW)
- Imposer une borne (appui sur la carte) ou en éviter une, **choisir la charge cible d'un arrêt** (« charger jusqu'à », retour en Auto), puis nouveau plan
- **Aussi en express** : si la batterie ne suffit pas, les arrêts sont choisis automatiquement et comptés dans la durée
- Au départ, l'itinéraire est recalculé **via les bornes** pour être guidé jusqu'à elles

**Rouler (phase 4 et parité Roadbook VE)**
- **Curseur Roadbook** : disque bleu et flèche blanche couchés sur la carte (orange hors tracé, gris si GPS imprécis), cercle de précision, taille selon le zoom
- **Suivi fluide** : le curseur avance le long du tracé entre deux positions GPS, la caméra suit image par image (regard devant, zoom selon la vitesse, +1 avant une manœuvre) ; un geste sur la carte met le suivi en pause (reprise après 8 s ou ◎), le pincement garde un écart de zoom
- **Recadrer** : trajet restant, puis jusqu'à la prochaine étape ; **trace parcourue effacée** (réglage) ; transparence de la trace ; fond OpenStreetMap
- **Onglets** : *Guidage* (instructions restantes, distance depuis la position), *Bornes* (prochaines bornes compatibles : distance, détour, SoC estimé à l'arrivée, puissance, points libres et détail par point de charge, filtres puissance / rayon / arrêts prévus / opérateurs), *Trajet* (étapes et recharges restantes, tronçons, heure d'arrivée, SoC, charge)
- **Réglages du guidage** : voix, orientation, zoom selon la vitesse, trace parcourue, écart à la trace (retour auto / proposer / recalculer / rien), vitesse de simulation
- **Simulation pour tous** (bouton ⏩ sur la carte) : 30 à 550 km/h, reprise où elle s'est arrêtée, léger bruit GPS
- SoC : ±1 / 5 / 10, annulation du dernier relevé
- Recollage GPS, prochaine manœuvre, heure d'arrivée (recharges et détour compris), km restants, annonces vocales, écran maintenu allumé
- **Vue** : cap en haut (par défaut), 3D (carte inclinée) ou nord en haut — bouton CAP / 3D / N sur la carte
- **Détours** : vers une borne (« ↪ Y aller »), un lieu cherché ou un point touché sur la carte ; trajet violet, arrêt, puis **retour vers la trace en avant** (3 points candidats à +2, +5 et +10 km, meilleure heure d'arrivée). La trace n'est jamais modifiée ; le détour s'efface une fois la trace rejointe (150 m collé à la trace)
- **Hors itinéraire** depuis 25 s : retour vers la trace (par défaut) ou nouveau calcul jusqu'à l'arrivée (réglage) ; une trace importée est toujours rejointe
- **Batterie** : compteur d'énergie de ce qui a été réellement roulé (détours compris) ; pastille SoC « maintenant → à la prochaine borne / à l'arrivée » ; bandeau « Recharge dans … km » avec disponibilité
- **Facteur appris en roulant** : pente du SoC selon l'énergie prévue (moindres carrés sur les 50 derniers km, à partir de 15 km), mélangé au facteur connu ; gardé dans le profil du véhicule à la fin d'un trajet d'au moins 30 km mesurés
- **Relevés** : correction manuelle (appui sur la pastille) ou **dongle OBD** ELM327 Bluetooth LE (requêtes Fiat 500e 2020+) : lecture toutes les 30 s, calage sur le tableau de bord, capacité et SoH, « utiliser comme capacité utile »
- **Disponibilités en direct** (fichier dynamique Qualicharge, data.gouv.fr) : points libres / hors service affichés pour les arrêts, les bornes et en route (mise à jour toutes les 10 min) ; une borne prévue hors service déclenche un nouveau plan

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
js/bornes.js      base IRVE (téléchargement, cache 7 jours), bornes compatibles du couloir, disponibilités en direct
js/plan.js        plan de recharge (courbe de charge, programmation dynamique)
js/import.js      import GPX / GeoJSON / JSON
js/rouler.js      guidage, vue, détours, batterie et facteur appris
js/obd.js         dongle OBD ELM327 BLE (SoC, calage, capacité)
js/app.js         modes, trajet partagé, interface
sw.js             Service Worker (incrémenter CACHE_NAME à chaque modification)
```
