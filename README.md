# 13-24 — le jeu de cartes en ligne

Variante de Rami pour **2 à 6 joueurs** (104 cartes + 0 à 4 jokers au choix du créateur de la salle, 2 par défaut ; 13 cartes chacun ; élimination à 24 points ; bots possibles pour compléter la table).
Chaque joueur se connecte depuis **son propre appareil** (téléphone, tablette ou ordinateur) avec un simple navigateur : rien à installer.
Interface en **français** (par défaut), **العربية** (affichage de droite à gauche) et **English**.

Aucune dépendance : il suffit de Node.js 18 ou plus récent.

## Jouer en 1 minute (même Wi-Fi)

```bash
node server/index.js
```

Le terminal affiche deux adresses, par exemple `http://192.168.1.20:3000`.
Un joueur ouvre l'adresse, saisit son prénom et touche **Créer une partie**. Il obtient un code à 4 chiffres et un bouton **Inviter** (lien direct). Les autres ouvrent la même adresse et saisissent le code, ou touchent le lien.

## Jouer à distance (Internet)

Il faut que le serveur soit joignable en HTTPS. Trois solutions, de la plus simple à la plus durable :

1. **Tunnel temporaire** (aucun compte requis avec Cloudflare) :
   ```bash
   node server/index.js
   cloudflared tunnel --url http://localhost:3000
   ```
   Partagez l'adresse `https://….trycloudflare.com` affichée.
2. **Render (gratuit)** : poussez ce dossier sur GitHub, puis « New + → Blueprint » : `render.yaml` fait le reste.
   Sur l'offre gratuite le serveur s'endort après un moment d'inactivité ; la première ouverture prend alors une trentaine de secondes.
3. **Docker** (n'importe quel hébergeur : Fly.io, Railway, VPS…) :
   ```bash
   docker build -t jeu-13-24 .
   docker run -p 3000:3000 jeu-13-24
   ```

Le serveur lit le port dans la variable `PORT` (3000 par défaut). Les WebSockets passent sur la même adresse (`/ws`), il n'y a rien d'autre à ouvrir.

## Comment ça se joue

- **Piocher** : touchez la pioche, ou glissez-la vers votre main. Pour prendre la défausse du joueur précédent, touchez-la.
- **Ranger** : glissez les cartes pour former vos combinaisons ; déposez entre deux groupes ou dans le vide pour en créer un nouveau. **Trier** range par couleur ou par valeur ; **Auto** propose un arrangement.
- **Défausser** : glissez une carte sur la défausse (ou touchez-la, puis **Défausser**).
- **Fermer** : bouton **Fermer** une fois la carte piochée. Le jeu vérifie la main et propose la carte à défausser ; si elle n'est pas complète, la fermeture est refusée (+13 points).
- Le compteur ★ 0/13 indique combien de cartes sont combinées, et si la tierce franche est présente.

## Choix faits pour vous

- La distribution, la vérification de la fermeture et le calcul des pénalités sont automatiques.
- Sens de jeu : dans le sens des aiguilles d'une montre (le joueur suivant est à gauche). Le règlement dit à la fois « voisin de gauche » et « sens horaire » ; ici c'est la même chose.
- Fermeture refusée : la 14ᵉ carte reste visible sur la défausse, la main redevient de 13 cartes, +13 points, et le tour passe.
- Un joueur déconnecté a 15 secondes pour revenir, puis son tour est joué automatiquement ; il peut rejoindre sa partie à tout moment avec le même appareil (même après un rechargement de la page).
- Minuteur de tour optionnel, réglé par le chef de table dans le salon.
- Le chef de table peut retirer un joueur du salon et relancer une partie à la fin.

## Pour les développeurs

```bash
npm test                 # règles du jeu (17 tests) + serveur (16 tests)
node test/simulate.js    # parties complètes simulées à 2, 3, 4 et 6 joueurs
```

- `public/js/rules.js` : moteur de règles partagé client/serveur (validation des combinaisons, solveur de fermeture).
- `server/game.js` : salle de jeu (état autoritaire : chaque joueur ne reçoit que sa propre main).
- `server/ws.js` : WebSocket (RFC 6455) écrit à la main, sans bibliothèque.
- `public/js/i18n.js` : traductions ; ajouter une langue = ajouter un dictionnaire.
