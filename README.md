# SubRosa — API

# Table des matières

<details>
<summary>Expand contents</summary>

- [SubRosa — API](#subrosa--api)
- [Table des matières](#table-des-matières)
- [Présentation](#présentation)
- [Fonctionnalités](#fonctionnalités)
- [Routes](#routes)
- [Protocole de synchronisation](#protocole-de-synchronisation)
- [Limites](#limites)
- [Technologies utilisées](#technologies-utilisées)
- [Installation](#installation)
  - [Pour le développement](#pour-le-développement)
  - [Pour la production](#pour-la-production)
- [Auteur](#auteur)
- [Report de bug et suggestions](#report-de-bug-et-suggestions)
- [License](#license)

</details>

# Présentation

SubRosa est un gestionnaire de mots de passe compatible KeePass. Cette API synchronise les fichiers KeePass chiffrés (`.kdbx`), appelés **coffres**, entre les appareils d'un utilisateur. Elle ne reçoit jamais le fichier lui-même, mais une **enveloppe** chiffrée sur l'appareil autour du fichier.

Elle fonctionne **sans aucune connaissance du contenu** (*zero-knowledge*) :

- l'application chiffre et déchiffre le fichier KeePass sur l'appareil, avec le mot de passe principal de l'utilisateur. Ce mot de passe ne quitte jamais l'appareil ;
- avant l'envoi, l'application enferme le fichier dans une enveloppe chiffrée (AES-256-GCM, clé dérivée du mot de passe principal par Argon2id, nonce aléatoire à chaque envoi, taille bourrée à un multiple de 64 Kio). L'API ne reçoit, ne stocke et ne renvoie que cette enveloppe, telle quelle. Elle ne connaît ni le mot de passe principal, ni la clé, ni le contenu du fichier, ni même son en-tête KeePass (qui, dans un `.kdbx`, indique en clair les paramètres de dérivation de clé), ni sa taille exacte ; deux envois du même fichier ne se ressemblent pas ;
- elle vérifie seulement que les octets reçus commencent par la signature d'une enveloppe (`SRVE` puis la version `02`, la seule acceptée) et ont au moins la taille d'une enveloppe vide, calcule leur taille et leur empreinte SHA-256, puis les range dans la base de données ;
- un coffre appartient à un seul utilisateur. Les utilisateurs sont authentifiés par [FlorAccess](https://github.com/FloRobart/FlorAccess_server) : chaque requête porte un JWT, que l'API fait vérifier par le serveur d'authentification avant de toucher aux coffres de l'utilisateur. Chaque requête SQL filtre par utilisateur. Un compte dont l'adresse email n'est pas vérifiée (`is_verified_email` faux) est refusé avec `401`.

Une fuite de la base de données ne donnerait donc accès qu'à des enveloppes chiffrées. La clé d'une enveloppe est dérivée du mot de passe principal avec des paramètres fixés par l'application (Argon2id, 64 Mio, 10 itérations), qui sont ceux d'un coffre par défaut. Ils ne suivent pas les réglages du fichier : si l'utilisateur a renforcé la dérivation de son fichier KeePass, l'enveloppe reste moins coûteuse à attaquer que le fichier. Dans tous les cas, c'est la solidité du mot de passe principal qui protège le coffre.

La base ne garde que les octets actuels de chaque coffre : une mise à jour remplace les précédents, et une suppression est immédiate et définitive.

# Fonctionnalités

- [x] Envoi d'un fichier KeePass (jusqu'à 20 coffres par utilisateur, de 32 Mio chacun au plus)
- [x] Téléchargement d'un coffre
- [x] Mise à jour d'un coffre, avec détection des modifications faites depuis un autre appareil
- [x] Renommage et suppression définitive d'un coffre
- [x] Suppression définitive de tous les coffres d'un utilisateur, lorsqu'il supprime son compte
- [x] Quota de stockage par utilisateur (128 Mio par défaut)
- [x] Authentification par FlorAccess
- [x] Documentation Swagger en développement (`/api-docs`)

# Routes

Toutes les routes des coffres exigent l'en-tête `Authorization: Bearer <JWT>`. Un utilisateur n'atteint que ses propres coffres : le coffre d'un autre utilisateur répond `404`, comme un coffre qui n'existe pas.

Les métadonnées d'un coffre sont renvoyées en JSON. Ses octets ne le sont jamais : seules les routes `content` les envoient, tels quels (`application/octet-stream`).

```json
{
  "id": "0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d",
  "user_id": 42,
  "name": "subrosa_keepass_2026-11-09_16-30-12.kdbx",
  "size_bytes": 12345,
  "content_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "version": 3,
  "created_at": "2026-11-09T15:30:12.000Z",
  "updated_at": "2026-11-09T16:00:00.000Z"
}
```

| Méthode | Route | Description |
| --- | --- | --- |
| `GET` | `/vaults` | Liste des coffres de l'utilisateur (`204` s'il n'en a aucun). |
| `POST` | `/vaults` | Crée un coffre. Le corps est l'enveloppe chiffrée du coffre, le nom vient de l'en-tête `X-Vault-Name` (voir les [règles du nom](#nom-dun-coffre), envoyé en UTF-8 s'il contient des accents ou un autre alphabet). Répond `201` avec les métadonnées (version 1), `409` si un coffre porte déjà ce nom, `403` au-delà de 20 coffres, `507` au-delà du [quota de stockage](#limites), `413` au-delà de 32 Mio, `415` si le corps est compressé, `408` si le corps met trop de temps à arriver, `429` ou `503` au-delà des [limites](#limites). |
| `GET` | `/vaults/:id` | Métadonnées d'un coffre. |
| `GET` | `/vaults/:id/content` | Octets d'un coffre, avec les en-têtes `ETag: "<sha256>"`, `X-Vault-Version`, `X-Vault-Sha256` et `Content-Disposition: attachment; filename="<nom ASCII>"; filename*=UTF-8''<nom encodé>` (RFC 6266 : un nom avec des accents ou un autre alphabet est encodé en pour-cent dans `filename*`, à côté d'un nom de repli ASCII). Répond `429` ou `503` au-delà des [limites](#limites). |
| `PUT` | `/vaults/:id/content` | Remplace les octets d'un coffre. Exige l'en-tête `If-Match` (voir le [protocole de synchronisation](#protocole-de-synchronisation)). Répond `200` avec les nouvelles métadonnées, `409` avec les métadonnées actuelles en cas de conflit, `428` sans `If-Match`, `507` au-delà du [quota de stockage](#limites), `413` au-delà de 32 Mio, `415` si le corps est compressé, `408` si le corps met trop de temps à arriver, `429` ou `503` au-delà des [limites](#limites). |
| `PATCH` | `/vaults/:id` | Renomme un coffre : `{ "name": "..." }` (mêmes règles que `X-Vault-Name`). Répond `409` si un coffre porte déjà ce nom. |
| `DELETE` | `/vaults/:id` | Supprime **définitivement** un coffre : rien n'est conservé, rien ne peut le restaurer. Répond les métadonnées du coffre supprimé. |
| `DELETE` | `/vaults` | Supprime **définitivement** tous les coffres de l'utilisateur : c'est la suppression du compte, lancée par l'application avant celle du compte FlorAccess. Répond `200` avec les métadonnées des coffres supprimés, `204` si l'utilisateur n'en avait aucun. |

Deux routes ne demandent aucune authentification :

| Méthode | Route | Description |
| --- | --- | --- |
| `GET` | `/` | Répond `200` dès que le serveur tourne, quel que soit l'état de la base de données. |
| `GET` | `/health` | Interroge aussi la base de données : répond `200` avec `{ "status": "ok" }`, ou `503` si elle ne répond pas. C'est la route qu'utilise le contrôle de santé du conteneur. |

### Nom d'un coffre

Le nom d'un coffre est lisible : c'est le nom du fichier KeePass, affiché dans la liste des coffres de l'utilisateur. Il est contrôlé par une liste blanche, pour qu'aucun nom ne puisse injecter quoi que ce soit (requête SQL, en-tête HTTP, log, page) ni faire échouer le serveur ou le système de fichiers d'un appareil. Un nom qui ne respecte pas ces règles répond `400` :

- de 1 à 255 caractères, terminé par `.kdbx` en minuscules ;
- le nom sans l'extension ne contient que des lettres et des chiffres de n'importe quel alphabet, des accents, des espaces et `_ - . ( ) '` : aucun caractère de contrôle, invisible (espace sans largeur, inversion du sens du texte...) ni emoji ;
- il ne contient aucun des caractères qu'Unicode range parmi les lettres ou les accents alors qu'ils ne dessinent rien : les caractères de remplissage du hangeul (`U+115F`, `U+1160`, `U+3164`, `U+FFA0`) et du khitan (`U+16FE4`), le liant de graphèmes (`U+034F`), les voyelles inhérentes du khmer (`U+17B4`, `U+17B5`) et les sélecteurs de variante (`U+180B` à `U+180F`, `U+FE00` à `U+FE0F`, `U+E0100` à `U+E01EF`). Un nom fait de ces caractères paraîtrait vide, et deux noms différents pourraient paraître identiques ;
- il ne commence ni par un point (fichier caché), ni par un espace, ni par un accent seul, et ne finit ni par un point ni par un espace ;
- il n'est pas un nom réservé par Windows (`CON`, `PRN`, `AUX`, `NUL`, `COM0` à `COM9`, `LPT0` à `LPT9`), quelle que soit sa casse ;
- il est normalisé en NFC : un accent écrit en deux caractères donne le même nom que la lettre accentuée.

L'application nettoie le nom du fichier avec les mêmes règles avant de l'envoyer. Ces règles s'appliquent aux noms reçus (création, renommage) : un nom déjà enregistré est renvoyé tel quel, pour qu'un durcissement des règles ne fasse jamais échouer la liste des coffres.

Les erreurs sont renvoyées en JSON, sous la forme d'un message : `"No vault found"`. La documentation complète est servie par Swagger sur `/api-docs` en développement.

Toutes les réponses portent `Cache-Control: no-store` (et `Pragma: no-cache`) : ni un navigateur ni un proxy ne doit conserver les octets ou les métadonnées d'un coffre. Seules les routes `content` envoient un `ETag`, qui est l'empreinte SHA-256 des octets du coffre ; les réponses JSON n'en portent aucun. `If-Match` n'accepte que cette empreinte, en 64 caractères hexadécimaux minuscules, entre guillemets ou non ; toute autre valeur, un numéro de version par exemple, répond `400`.

Chaque requête est inscrite dans le journal d'accès (`LOG_FORMAT`), y compris celles refusées par le limiteur de requêtes ou l'authentification (`429`, `401`). Le journal porte au plus l'identifiant de l'utilisateur, jamais son email.

# Protocole de synchronisation

Un même coffre peut être modifié depuis plusieurs appareils. Pour qu'une modification ne soit jamais écrasée sans être vue, l'appareil désigne les octets dont il est parti par leur **empreinte SHA-256**, et l'API ne remplace que ceux-là. Chaque coffre porte aussi une **version**, qui augmente de un à chaque mise à jour de ses octets.

1. L'appareil télécharge le coffre (`GET /vaults/:id/content`) et retient son empreinte, donnée par l'en-tête `ETag` (`"<sha256>"`) ou `X-Vault-Sha256`, ainsi que sa version (`X-Vault-Version`).
2. L'utilisateur modifie le fichier sur l'appareil.
3. L'appareil envoie le fichier modifié (`PUT /vaults/:id/content`) avec l'en-tête `If-Match: "<sha256>"` : l'empreinte des octets qu'il a téléchargés.
4. Si le coffre a toujours ces octets, l'API les remplace par les nouveaux, augmente la version de un et répond `200` avec les nouvelles métadonnées. Les anciens octets ne sont pas conservés.
5. Si le coffre a changé entre-temps (un autre appareil a envoyé d'autres octets), l'API ne touche à rien et répond `409` avec les métadonnées **actuelles** du coffre. L'appareil télécharge alors les nouveaux octets, fusionne ses modifications avec eux, puis renvoie le résultat avec leur empreinte dans `If-Match`.

La comparaison et la mise à jour se font dans une seule transaction, sur un coffre verrouillé : deux appareils ne peuvent pas le mettre à jour en même temps.

**Pourquoi l'empreinte, et pas la version.** Quand la base est restaurée depuis une sauvegarde, la version d'un coffre revient en arrière, et le numéro suivant est donné une seconde fois, à d'autres octets. Un appareil qui ne regarderait que la version croirait le coffre inchangé et écraserait ces octets sans les avoir vus. L'empreinte ne désigne jamais deux contenus différents : l'application chiffre chaque enveloppe avec un nonce aléatoire, donc deux envois n'ont jamais les mêmes octets.

L'empreinte `content_sha256` des métadonnées permet aussi à l'appareil de savoir, sans télécharger le coffre, si le serveur a toujours les octets qu'il connaît.

# Limites

L'API refuse les requêtes qui dépasseraient ce que le serveur peut traiter. Chaque limite se règle dans le fichier `.env` (voir `.env.example`) ; les valeurs par défaut conviennent à une instance qui synchronise les coffres de quelques dizaines d'utilisateurs.

- **Requêtes par adresse IP** : `REQUEST_LIMIT_PER_SECOND` requêtes par seconde en moyenne, comptées sur une fenêtre de `REQUEST_LIMIT_TIME` (10 par seconde sur 30 minutes par défaut). Au-delà, toutes les routes répondent `429` avec `{ "error": "Too many requests, please try again later." }`.
- **Envois par utilisateur** : `USER_WRITE_LIMIT` envois de coffre (`POST /vaults` et `PUT /vaults/:id/content`) par fenêtre de `USER_WRITE_LIMIT_WINDOW` (60 par 10 minutes par défaut), quelles que soient les adresses IP utilisées. Au-delà, ces deux routes répondent `429` avec `{ "error": "Too many writes, please try again later." }`. Les en-têtes `RateLimit-*` et `Retry-After` de la réponse indiquent où en est le compteur et quand réessayer.
- **Téléchargements simultanés** : `MAX_CONCURRENT_DOWNLOADS` téléchargements (`GET /vaults/:id/content`) traités en même temps (16 par défaut), pour chaque instance de l'API, dont `MAX_CONCURRENT_DOWNLOADS_PER_USER` au plus pour un même utilisateur (2 par défaut). Un téléchargement ne tient jamais un coffre entier en mémoire : les octets sont lus dans la base par morceaux de 1 Mio, chacun envoyé avant de lire le suivant, tous à la version donnée par les métadonnées. Si le coffre change pendant le téléchargement, la connexion est coupée avant la fin (l'en-tête `Content-Length` permet au client de le voir) et l'appareil réessaie.
- **Envois simultanés** : `MAX_CONCURRENT_UPLOADS` envois (`POST /vaults` et `PUT /vaults/:id/content`) traités en même temps (2 par défaut), pour chaque instance de l'API, dont `MAX_CONCURRENT_UPLOADS_PER_USER` au plus pour un même utilisateur (1 par défaut). Un envoi tient son coffre deux ou trois fois en mémoire (le corps, puis la requête qui l'écrit dans la base), soit environ 110 Mio pour un coffre de 32 Mio : la limite mémoire du conteneur (`docker-compose.yml`, 512 Mio) est calculée pour ces deux envois, les téléchargements et Node. Les envois et les téléchargements ont chacun leurs places : des envois lents ne bloquent jamais les téléchargements, et inversement.
- **Réponses des deux limites précédentes** : un utilisateur à sa limite reçoit `429` avec `{ "error": "Too many requests of this user in progress, please try again later." }` ; quand toutes les places sont prises, la route répond `503` avec `{ "error": "Too many requests in progress, please try again later." }`. Les deux portent l'en-tête `Retry-After: 1` et sont envoyées avant de lire le corps : l'appareil réessaie plus tard. Le contrôle par utilisateur passe en premier : un utilisateur à sa limite ne prend jamais la place d'un autre.
- **Durée d'une requête** : une requête doit être reçue en entier, corps compris, en `REQUEST_TIMEOUT` (60 secondes par défaut). Au-delà, l'API répond `408` et coupe la connexion : un client qui envoie son coffre au compte-gouttes ne garde pas une place d'envoi plus longtemps. Un téléchargement dure au plus `DOWNLOAD_TIMEOUT` (5 minutes par défaut) ; au-delà, la connexion est coupée et la place libérée. Avec les valeurs par défaut, un coffre de 32 Mio demande un débit montant d'environ 4,5 Mbit/s : derrière un reverse proxy qui met les corps en tampon (voir [Pour la production](#pour-la-production)), cette contrainte ne pèse plus sur l'appareil.
- **Taille d'un coffre** : 32 Mio au plus. Au-delà, `POST /vaults` et `PUT /vaults/:id/content` répondent `413`.
- **Coffres par utilisateur** : 20 au plus. Au-delà, `POST /vaults` répond `403`.
- **Stockage par utilisateur** : les coffres d'un utilisateur pèsent au plus `MAX_ACCOUNT_STORAGE_MEBIBYTES` au total (128 Mio par défaut). Un envoi qui ferait dépasser ce quota répond `507` avec le message `"The vaults of a user cannot weigh more than 128 MiB in total"`, sans rien modifier. Sans ce quota, un seul compte pouvait remplir plusieurs gigaoctets, et quelques comptes le disque de la base. Un envoi qui n'ajoute aucun octet (un coffre remplacé par des octets de même taille ou plus petits) est toujours accepté : un utilisateur au-dessus d'un quota abaissé peut encore synchroniser ses coffres, et en supprimer pour repasser dessous. Le décompte, la pesée et l'écriture se font dans une même transaction, sur les coffres de l'utilisateur verrouillés : deux envois simultanés ne peuvent pas dépasser une limite. La place nécessaire sur le disque de la base est au plus le quota multiplié par le nombre de comptes : surveiller l'espace libre reste nécessaire.
- **Corps compressés** : aucune route n'accepte un corps portant un en-tête `Content-Encoding` (`gzip`, `br`, `deflate`...), car quelques kilooctets compressés pourraient occuper 32 Mio une fois décompressés. Un tel corps répond `415`, sans être décompressé. Une enveloppe est déjà chiffrée, donc incompressible : l'envoyer telle quelle ne coûte rien.
- **Base de données** : une requête SQL est annulée au-delà de `DB_STATEMENT_TIMEOUT` (30 secondes par défaut), l'attente d'une connexion du pool échoue au-delà de `DB_CONNECTION_TIMEOUT` (5 secondes par défaut), et une connexion inutilisée est fermée après `DB_IDLE_TIMEOUT` (30 secondes par défaut). Sans ces limites, une requête bloquée garderait une connexion, et les requêtes de l'API avec elle. Le mot de passe de la base peut contenir n'importe quel caractère : l'API l'encode dans l'URI de connexion.

# Technologies utilisées

SubRosa API est une application web développée avec les technologies suivantes :

- Langages :
  - [JavaScript (TypeScript)](https://developer.mozilla.org/fr/docs/Web/JavaScript)
- Frameworks et librairies :
  - [ExpressJS](https://www.npmjs.com/package/express)
  - [Zod](https://www.npmjs.com/package/zod)
  - [dotenv](https://www.npmjs.com/package/dotenv)
  - [node postgres](https://www.npmjs.com/package/pg)
- Base de données :
  - [PostgreSQL](https://www.postgresql.org/), dans le dépôt [subrosa-database](https://github.com/FloRobart/subrosa-database)
- Authentification :
  - [FlorAccess](https://github.com/FloRobart/FlorAccess_server)
- Déploiement :
  - [Docker](https://www.docker.com/)

# Installation

## Pour le développement

1. Démarrer la base de données depuis le dépôt [subrosa-database](https://github.com/FloRobart/subrosa-database). Son `docker-compose.dev.yml` crée le réseau `subrosa-net`, que l'API rejoint :

    ```bash
    docker compose -f docker-compose.dev.yml up -d
    ```

2. Démarrer le serveur d'authentification [FlorAccess](https://github.com/FloRobart/FlorAccess_server), à l'adresse donnée par `AUTH_APP_URL` (`http://localhost:26001` par défaut).

3. Cloner ce dépôt et s'y placer :

    ```bash
    git clone https://github.com/FloRobart/subrosa-api.git
    ```

    ```bash
    cd subrosa-api
    ```

4. Créer le fichier `.env` à partir de `.env.example`. Les variables de développement y ont une valeur par défaut : les modifier seulement si nécessaire (`HOST_UID` et `HOST_GID` : résultats de `id -u` et `id -g`, pour que les fichiers écrits par le conteneur restent modifiables).

    ```bash
    cp .env.example .env
    ```

5. Démarrer l'API. Le conteneur installe les dépendances, puis redémarre le serveur à chaque modification des sources :

    ```bash
    npm run dev-docker
    ```

6. L'API est accessible à l'adresse `http://localhost:26102`, et sa documentation Swagger à l'adresse `http://localhost:26102/api-docs`.

Les dépendances peuvent aussi être installées sur la machine (`npm install`), pour l'autocomplétion de l'éditeur, le typage et les tests. Vérifier le typage et lancer les tests (sans base de données : tout est simulé) :

```bash
npm run typecheck
```

```bash
npm test
```

## Pour la production

En production, l'API tourne dans l'image `florobart/subrosa-api`, publiée sur [Docker Hub](https://hub.docker.com/u/florobart) et GHCR par la CI à chaque release. Le `docker-compose.yml` de ce dépôt la déploie durcie (aucun port publié, système de fichiers en lecture seule, utilisateur sans privilège) ; elle n'est joignable qu'à travers le reverse proxy Traefik, par le réseau `subrosa-api-net`.

1. Déployer la base de données depuis le dépôt `subrosa-database` : ses migrations et le rôle `subrosa_api` doivent être en place avant l'API.

2. Créer le fichier `.env` à partir de `.env.example`, avec `DB_USER=subrosa_api` : l'API ne se connecte pas avec le propriétaire de la base, mais avec un rôle qui peut seulement lire et écrire les lignes des tables.

3. Écrire le mot de passe de ce rôle, seul, dans `secrets/db_password` (le même que `secrets/api_db_password` de `subrosa-database`). Le dossier `secrets/` n'est jamais commité.

4. Récupérer l'image et démarrer :

    ```bash
    docker compose pull
    ```

    ```bash
    docker compose up -d
    ```

Le conteneur est déclaré en bonne santé quand `GET /health` répond `200`, c'est-à-dire quand l'API joint sa base de données. À l'arrêt (`docker compose up -d` d'une nouvelle version, `docker stop`), l'API n'accepte plus de requête, laisse `SHUTDOWN_TIMEOUT` (25 secondes par défaut) aux requêtes en cours pour se terminer, ferme ses connexions à la base, puis s'arrête. Le `stop_grace_period` du `docker-compose.yml` (30 secondes) doit rester plus long que ce délai.

### Mettre les corps en tampon dans Traefik

Un envoi garde une des rares places d'envoi (2 par défaut) tant que son corps n'est pas entièrement reçu. L'API coupe les envois trop lents (`REQUEST_TIMEOUT`) et limite chaque utilisateur à un envoi à la fois, mais quelques comptes qui envoient lentement peuvent encore occuper ces places à tour de rôle. Pour l'empêcher, Traefik doit recevoir le corps en entier avant de le transmettre à l'API : la place n'est alors prise que le temps d'un transfert sur le réseau Docker.

Ajouter le middleware [`buffering`](https://doc.traefik.io/traefik/middlewares/http/buffering/) au routeur de l'API, là où Traefik est configuré (ce dépôt ne porte pas ses labels) :

```yaml
labels:
  # Largest body accepted: the 32 MiB of a vault, with a margin for the headers
  - "traefik.http.middlewares.subrosa-api-buffering.buffering.maxRequestBodyBytes=34603008"
  # Beyond 1 MiB, the body is written on the disk of Traefik instead of being held in its memory
  - "traefik.http.middlewares.subrosa-api-buffering.buffering.memRequestBodyBytes=1048576"
  - "traefik.http.routers.subrosa-api.middlewares=subrosa-api-buffering"
```

Le nom du routeur (`subrosa-api`) est à adapter à celui de la configuration de Traefik. Avec ce tampon, `REQUEST_TIMEOUT` ne mesure plus que le lien entre Traefik et l'API et peut être abaissé (10 secondes par exemple), et un appareil au débit faible n'est plus coupé.

# Auteur

SubRosa est un projet open-source développé uniquement par [Floris Robart](https://florobart.github.io/)

# Report de bug et suggestions

Si vous découvrez une erreur, quelle qu'elle soit, cela peut être une faute de frappe ou d'orthographe, une erreur de conception, un bug qui empêche le bon fonctionnement de l'application, ou tout autre problème, merci de me la signaler par mail à l'adresse [florobart.github@gmail.com](mailto:florobart.github@gmail.com). Toutes les erreurs, quelle que soit leur nature ou leur importance, seront traitées le plus rapidement possible.

Si vous avez une **suggestion**, une **idée**, une **amélioration**, ou une **demande de fonctionnalité**, merci de me la communiquer par mail à l'adresse [florobart.github@gmail.com](mailto:florobart.github@gmail.com). Toutes les suggestions, quelle que soit leur nature ou leur importance, seront étudiées et prises en compte dans la mesure du possible.

Pour une faille de sécurité, voir [SECURITY.md](SECURITY.md).

# License

SubRosa est un projet open-source sous licence [GNU General Public License v3.0](https://opensource.org/licenses/GPL-3.0). Le texte complet de la licence est dans [COPYING.md](COPYING.md).
