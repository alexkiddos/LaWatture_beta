# LaWatture β — nouvelle interface (accueil et itinéraire)

Nouvelle interface de LaWatture, inspirée du parcours de l'app Android d'ABRP, sans les fonctions
propres à la voiture électrique (elles reviendront plus tard). Elle remplace la beta précédente
(recharge, guidage Roadbook), toujours disponible dans l'historique Git avant le commit de remplacement.

En ligne : https://alexkiddos.github.io/LaWatture_beta/

## Ce qui est en place

- **Accueil** : carte plein écran, tiroir à trois positions (réduit, mi-hauteur, plein écran),
  « Où allez-vous ? », raccourcis Maison / Travail / Favoris, favoris, trajets enregistrés,
  récents, « Reprendre le dernier trajet », import d'un tracé (GPX, GeoJSON, GeoRouter).
- **Gestes sur la carte** : appui long (ou clic droit) → Y aller, ajouter une étape ou un point de
  passage, partir d'ici, favori, copier les coordonnées ; maintenir un marqueur (0,5 s) puis le glisser pour déplacer un
  point ; toucher un tracé bleu pâle pour comparer et choisir ; toucher le tracé actif pour ajouter
  un arrêt à cet endroit.
- **Éditeur de trajet** : départ (ma position ou un lieu), étapes avec durée d'arrêt, points de
  passage, réordonner en glissant ≡, inverser, heure de départ.
- **Options** : optimiser pour le temps, le coût ou la distance ; limite de vitesse (aucune, 130,
  110 ou 90 km/h) ; éviter péages, autoroutes, ferries.
- **Itinéraire** : variantes calculées en parallèle (Plus rapide, Moins cher, Plus court, et sans
  étape intermédiaire « Autre route » par d'autres couloirs, comme GraphHopper Maps ; doublons
  écartés, 3 itinéraires au plus), durée arrêts compris, distance, péages, heure d'arrivée ; enregistrer,
  partager (lien qui recrée le trajet), exporter en GPX.
- **Feuille de route** : heure à chaque point, type de route, chaque tronçon découpé en parties
  gratuites et payantes avec km, durée et coût ; actions sur les étapes.
- **Fond de carte** : LaWatture ou OpenStreetMap ; interrupteur « Fond LaWatture personnalisé » (désactivé : styles OpenFreeMap Positron et Dark d'origine) ; péages en couleur, alternatives, opacité du tracé.
- **Aperçu de la trace** (avant le guidage) : tronçons payants en orange, gratuits en vert, gares
  de péage et montants sur la carte, répartition payant / gratuit, coût par tronçon.
- **Détail** : entrées et sorties de péage (commune), total et détail des péages.

Le bouton « Lancer le guidage » est un emplacement : le guidage est la prochaine étape.

## Technique

Sans build. MapLibre GL via `carte.js` (copie de la beta, clé de fond `lw2_fond`), GraphHopper
`api.lawatture.fr` (variantes par `custom_model` : péages pénalisés, `distance_influence`),
Photon puis BAN pour la recherche, geo.api.gouv.fr pour les communes, tarifs des péages dans
`synthese_par_route.csv`. Stockage isolé : localStorage préfixé `lw2_`, cache du service worker
`lw2-…` (il supprime les anciens caches `lwb-…`). L'ancienne adresse `/v2/` redirige ici.

- `js/base.js` : stockage, formats, distance
- `js/routage.js` : recherche, calcul des variantes, tarifs
- `js/trace.js` : temps et distances cumulés, tronçons, parties payantes, coûts, horaires
- `js/import.js` : lecture GPX / GeoJSON / JSON GeoRouter
- `js/app.js` : vues du tiroir, carte, gestes, enregistrement, partage
