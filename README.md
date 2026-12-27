# Ma douche

App Android qui relit les douches gardées en mémoire par un pommeau connecté Hydrao : volume, durée estimée, température, énergie et coût.
Sans compte, sans serveur : l'app n'a même pas la permission d'accéder à Internet, et tout reste sur le téléphone.

## Installer

1. Sur ton téléphone Android (8 ou plus récent), ouvre ce lien : **[télécharger ma-douche.apk](https://github.com/clement000/ma-douche/releases/latest/download/ma-douche.apk)**
2. Ouvre le fichier téléchargé. La première fois, Android demande d'autoriser ton navigateur à installer des applis : accepte.
3. Touche « Installer ». Si Play Protect affiche un avertissement, choisis d'installer quand même : l'app ne vient pas du Play Store.

Pour mettre à jour, refais la même chose **sans désinstaller l'app** : la désinstaller efface tes données.

## Utiliser

1. Ferme l'app Hydrao officielle si elle est ouverte : le pommeau n'accepte qu'un téléphone à la fois.
2. **Fais couler l'eau** (sans elle, le pommeau est éteint) et touche « Synchroniser ».
3. Laisse couler jusqu'à la fin de la lecture.

Le pommeau numérote ses douches mais ne les date pas. L'app sait donc seulement qu'elles ont eu lieu entre deux synchros : chaque trait vertical du graphe est une synchro.

- **Tu prêtes la maison ?** Synchronise juste avant de partir et dès ton retour.
- **« + Nommer »** donne un nom à une ou plusieurs périodes voisines (« Noël », « Amis »).
- **Barres grises** : moins de 5 L. Elles comptent dans les totaux, pas dans les moyennes.
- **Bouton personne** : dans le détail d'une douche, il dit qui l'a prise. Au-dessus du graphe, il n'affiche que les douches d'une personne, ou celles sans attribution.
- **Comparer** classe les personnes selon leur moyenne par douche, de la plus basse à la plus haute.
- **Onglet Volume** : les barres reprennent les couleurs du pommeau, avec ses réglages actuels, même pour les douches passées.
- **Onglet €** : eau et énergie, avec le prix du litre et celui du kWh. Sur une facture d'eau en €/m³, divise par 1 000.
- **Réglages** : personnes, réglages du pommeau (volume où chaque couleur s'arrête, et pause maximale avant qu'une nouvelle douche commence), température de l'eau froide, export et import des données en CSV (pour Excel, ou pour changer de téléphone).

Chaque téléphone relit le pommeau de son côté. Les séjours, les personnes et les dates de synchro lui sont propres.

## Limites

- Testé avec un seul pommeau. Sur les versions 8, la température n'est pas lisible dans l'historique.
- La durée est estimée (volume ÷ débit moyen), et ne compte pas les pauses.
- L'énergie est théorique : `litres × (température − eau froide) × 1,163 ÷ 1000`, hors pertes du chauffe-eau.

## Développer

Il faut un JDK 17, le SDK Android 35 et Node.

| | |
|---|---|
| `app/src/main/assets/www` | l'écran et toute la logique, en JavaScript sans dépendance |
| `app/src/main/java` | Bluetooth, stockage et fichiers, en Kotlin |
| `docs/PROTOCOLE.md` | ce qu'on sait des échanges Bluetooth |
| `node --test tests/` | tests, avec un faux pommeau |
| `./gradlew :app:installDebug` | version de test, installée à côté de la vraie |

Pour publier : augmenter `versionCode` et `versionName` dans `app/build.gradle.kts`, commit, push, puis `scripts/release.sh "Ce qui change"`.
La clé de signature (`signing/`) n'est pas dans le dépôt. Sans elle, impossible de publier une mise à jour.

## Merci

Le protocole s'appuie sur les travaux de [kamaradclimber](https://github.com/kamaradclimber/hydrao-dump), [adizanni](https://github.com/adizanni/hydrao) et [Adrien40](https://github.com/Adrien40/ha-hydrao-custom).
Police : [Figtree](https://github.com/erikdkennedy/figtree), licence OFL. Projet personnel, sans lien avec la société Hydrao.
