# LaWatture β — nouvelle interface (accueil et itinéraire)

Nouvelle interface de LaWatture, inspirée du parcours de l'app Android d'ABRP, sans les fonctions
propres à la voiture électrique (elles reviendront plus tard). Elle remplace la beta précédente
(recharge, guidage Roadbook), toujours disponible dans l'historique Git avant le commit de remplacement.

En ligne : https://alexkiddos.github.io/LaWatture_beta/

## Ce qui est en place

- **Accueil** (façon ABRP) : carte plein écran ouverte sur la dernière position connue (sinon la
  France), recadrée dès que le GPS répond. En haut à gauche ⚡ (bornes) et ⌖ (recentrer) ; en haut à
  droite ☰ (affichage de la carte). Tiroir réduit : « Où allez-vous ? » avec, à droite, les réglages
  de calcul d'itinéraire, puis les raccourcis Mes trajets / Maison / Travail / Modifier (favoris).
- **Bornes (⚡)** : bornes à moins de 30 km (fichier IRVE de data.gouv.fr, gardé 7 jours sur
  l'appareil), triées par distance ou puissance ; filtres puissance (< 50, 50+, 150+, 250+ kW),
  nombre de points, opérateurs, accès libre ; « Y aller » ou voir la borne sur la carte.
- **Affichage de la carte (☰)** : fond, péages en couleur, alternatives, opacité du tracé, bornes et
  favoris sur la carte, import d'un tracé.
- **Mes trajets** (enregistrés, récents et « Reprendre ») et **Favoris** (maison, travail, lieux,
  ajouter, afficher sur la carte) s'ouvrent en panneaux depuis les raccourcis.
- **Gestes sur la carte** : appui long (ou clic droit) → Y aller, ajouter une étape ou un point de
  passage, partir d'ici, favori, copier les coordonnées ; maintenir un marqueur (0,5 s) puis le glisser pour déplacer un
  point ; toucher un tracé bleu nuit pour comparer et choisir ; toucher le tracé actif pour ajouter
  un arrêt à cet endroit.
- **Éditeur de trajet** : départ (ma position ou un lieu), étapes avec durée d'arrêt, points de
  passage, réordonner en glissant ≡, inverser, heure de départ.
- **Options** : optimiser pour le temps, le coût ou la distance ; limite de vitesse (aucune, 130,
  110 ou 90 km/h) ; éviter péages, autoroutes, ferries.
- **Itinéraire** (présentation inspirée d'ABRP) : en-tête avec retour, destination (toucher pour
  modifier le trajet), partager/enregistrer et options ; une tuile par itinéraire (durée, badge Plus
  rapide / Moins cher / Plus court / Autre route, distance, péages, arrivée, étapes) qu'on fait
  glisser pour choisir, avec points de pagination ; un toucher sur un tracé de la carte fait aussi
  défiler les tuiles. Variantes calculées en parallèle, 3 au plus. Bouton « Rouler » toujours visible.
  Trace bleu vif ; alternatives bleu ciel de jour, bleu nuit de nuit.
- **Feuille de route** (en tirant le tiroir vers le haut) : une carte par point (heure, menu ⋮ des
  étapes : − 15 / + 15 min, en passage, retirer), entre deux cartes la ligne « durée · km · € » qui se
  déplie sur les parties gratuites et payantes (entrée → sortie de péage), puis récapitulatif des
  péages et type de route.
- **Fond de carte** (dans ☰) : LaWatture ou OpenStreetMap ; interrupteur « Fond LaWatture personnalisé » (désactivé : styles OpenFreeMap Positron et Dark d'origine).
- **Aperçu de la trace** (avant le guidage) : trace verte (gratuit) et rouge (payant), coût de chaque
  tronçon payant sur la carte, barre payant / gratuit, « Lancer le guidage ».
- **Partager** : envoyer un lien qui recrée le trajet, ou exporter en GPX.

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
