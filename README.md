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
- elle vérifie seulement que les octets reçus commencent par la signature d'une enveloppe (`SRVE` puis la version `01`) et ont au moins la taille d'une enveloppe vide, calcule leur taille et leur empreinte SHA-256, puis les range dans la base de données ;
- un coffre appartient à un seul utilisateur. Les utilisateurs sont authentifiés par [FlorAccess](https://github.com/FloRobart/FlorAccess_server) : chaque requête porte un JWT, que l'API fait vérifier par le serveur d'authentification avant de toucher aux coffres de l'utilisateur. Chaque requête SQL filtre par utilisateur. Un compte dont l'adresse email n'est pas vérifiée (`is_verified_email` faux) est refusé avec `401`.

Une fuite de la base de données ne donnerait donc accès qu'à des enveloppes chiffrées, au moins aussi bien protégées que le fichier d'origine sur l'appareil : la dérivation de la clé de l'enveloppe a des paramètres fixés par l'application (Argon2id, 64 Mio, 3 itérations), quels que soient ceux choisis pour le fichier.

# Fonctionnalités

- [x] Envoi d'un fichier KeePass (jusqu'à 20 coffres par utilisateur, de 32 Mio chacun au plus)
- [x] Téléchargement d'un coffre
- [x] Mise à jour d'un coffre, avec détection des modifications faites depuis un autre appareil
- [x] Conservation des 10 dernières versions de chaque coffre, et téléchargement d'une version précédente
- [x] Renommage et suppression d'un coffre, avec un délai de 30 jours pour le restaurer
- [x] Suppression définitive de tous les coffres d'un utilisateur, lorsqu'il supprime son compte
- [x] Authentification par FlorAccess
- [x] Documentation Swagger en développement (`/api-docs`)

# Routes

Toutes les routes exigent l'en-tête `Authorization: Bearer <JWT>`. Un utilisateur n'atteint que ses propres coffres : le coffre d'un autre utilisateur répond `404`, comme un coffre qui n'existe pas.

Les métadonnées d'un coffre sont renvoyées en JSON. Ses octets ne le sont jamais : seules les routes `content` les envoient, tels quels (`application/octet-stream`).

```json
{
  "id": "0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d",
  "user_id": 42,
  "name": "subrosa_keepass_2026-11-09_16-30-12.kdbx",
  "size_bytes": 12345,
  "content_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "version": 3,
  "deleted_at": null,
  "created_at": "2026-11-09T15:30:12.000Z",
  "updated_at": "2026-11-09T16:00:00.000Z"
}
```

| Méthode | Route | Description |
| --- | --- | --- |
| `GET` | `/vaults` | Liste des coffres de l'utilisateur (`204` s'il n'en a aucun). |
| `POST` | `/vaults` | Crée un coffre. Le corps est l'enveloppe chiffrée du coffre, le nom vient de l'en-tête `X-Vault-Name` (voir les [règles du nom](#nom-dun-coffre), envoyé en UTF-8 s'il contient des accents ou un autre alphabet). Répond `201` avec les métadonnées (version 1), `409` si un coffre porte déjà ce nom, `403` au-delà de 20 coffres non supprimés, `413` au-delà de 32 Mio, `415` si le corps est compressé, `429` ou `503` au-delà des [limites](#limites). |
| `GET` | `/vaults/:id` | Métadonnées d'un coffre. |
| `GET` | `/vaults/:id/content` | Octets d'un coffre, avec les en-têtes `ETag: "<version>"`, `X-Vault-Version`, `X-Vault-Sha256` et `Content-Disposition: attachment; filename="<nom ASCII>"; filename*=UTF-8''<nom encodé>` (RFC 6266 : un nom avec des accents ou un autre alphabet est encodé en pour-cent dans `filename*`, à côté d'un nom de repli ASCII). Répond `503` au-delà des [limites](#limites). |
| `PUT` | `/vaults/:id/content` | Remplace les octets d'un coffre. Exige l'en-tête `If-Match` (voir le [protocole de synchronisation](#protocole-de-synchronisation)). Répond `200` avec les nouvelles métadonnées, `409` avec les métadonnées actuelles en cas de conflit, `428` sans `If-Match`, `413` au-delà de 32 Mio, `415` si le corps est compressé, `429` ou `503` au-delà des [limites](#limites). |
| `PATCH` | `/vaults/:id` | Renomme un coffre : `{ "name": "..." }` (mêmes règles que `X-Vault-Name`). Répond `409` si un coffre porte déjà ce nom. |
| `DELETE` | `/vaults/:id` | Supprime un coffre. Il disparaît des listes et répond `404`, mais il est conservé avec ses révisions pendant le [délai de rétention](#limites) (30 jours par défaut), durant lequel il peut être restauré. Répond les métadonnées du coffre supprimé, avec la date de suppression dans `deleted_at`. |
| `DELETE` | `/vaults` | Supprime **définitivement** tous les coffres de l'utilisateur, y compris ceux en délai de rétention, avec leurs révisions : c'est la suppression du compte, lancée par l'application avant celle du compte FlorAccess. Rien n'est conservé ni restaurable. Répond `200` avec les métadonnées des coffres supprimés, `204` si l'utilisateur n'en avait aucun. |
| `POST` | `/vaults/:id/restore` | Restaure un coffre supprimé, avec ses révisions, tant que le délai de rétention n'est pas écoulé. Répond `200` avec les métadonnées du coffre, `404` si le coffre n'est pas supprimé ou si le délai est écoulé, `409` si un autre coffre a reçu son nom entre-temps. |
| `GET` | `/vaults/:id/revisions` | Révisions d'un coffre, de la plus récente à la plus ancienne (`204` s'il n'en a aucune) : `{ "id", "vault_id", "version", "size_bytes", "content_sha256", "created_at" }`. |
| `GET` | `/vaults/:id/revisions/:revisionId/content` | Octets d'une révision, avec les mêmes en-têtes que ceux d'un coffre (`X-Vault-Version` est la version de la révision). Répond `503` au-delà des [limites](#limites). |

### Nom d'un coffre

Le nom d'un coffre est lisible : c'est le nom du fichier KeePass, affiché dans la liste des coffres de l'utilisateur. Il est contrôlé par une liste blanche, pour qu'aucun nom ne puisse injecter quoi que ce soit (requête SQL, en-tête HTTP, log, page) ni faire échouer le serveur ou le système de fichiers d'un appareil. Un nom qui ne respecte pas ces règles répond `400` :

- de 1 à 255 caractères, terminé par `.kdbx` en minuscules ;
- le nom sans l'extension ne contient que des lettres et des chiffres de n'importe quel alphabet, des accents, des espaces et `_ - . ( ) '` : aucun caractère de contrôle, invisible (espace sans largeur, inversion du sens du texte...) ni emoji ;
- il ne commence ni par un point (fichier caché), ni par un espace, ni par un accent seul, et ne finit ni par un point ni par un espace ;
- il n'est pas un nom réservé par Windows (`CON`, `PRN`, `AUX`, `NUL`, `COM0` à `COM9`, `LPT0` à `LPT9`), quelle que soit sa casse ;
- il est normalisé en NFC : un accent écrit en deux caractères donne le même nom que la lettre accentuée.

L'application nettoie le nom du fichier avec les mêmes règles avant de l'envoyer.

Les erreurs sont renvoyées en JSON, sous la forme d'un message : `"No vault found"`. La documentation complète est servie par Swagger sur `/api-docs` en développement.

Toutes les réponses portent `Cache-Control: no-store` (et `Pragma: no-cache`) : ni un navigateur ni un proxy ne doit conserver les octets ou les métadonnées d'un coffre. Seules les routes `content` envoient un `ETag`, qui est la version du coffre ; les réponses JSON n'en portent aucun. Les identifiants numériques (`:revisionId`, la version de `If-Match`) ne sont acceptés qu'en chiffres décimaux, jusqu'à `2147483647` ; une autre écriture (`0x10`, `1e2`) ou une valeur plus grande répond `400`.

Chaque requête est inscrite dans le journal d'accès (`LOG_FORMAT`), y compris celles refusées par le limiteur de requêtes ou l'authentification (`429`, `401`). Le journal porte au plus l'identifiant de l'utilisateur, jamais son email.

# Protocole de synchronisation

Un même coffre peut être modifié depuis plusieurs appareils. Pour qu'une modification ne soit jamais écrasée sans être vue, chaque coffre porte une **version**, qui augmente de un à chaque mise à jour de ses octets.

1. L'appareil télécharge le coffre (`GET /vaults/:id/content`) et retient sa version, donnée par l'en-tête `ETag` (`"3"`) ou `X-Vault-Version` (`3`).
2. L'utilisateur modifie le fichier sur l'appareil.
3. L'appareil envoie le fichier modifié (`PUT /vaults/:id/content`) avec l'en-tête `If-Match: "3"` : la version qu'il a téléchargée.
4. Si le coffre est toujours en version 3, l'API archive les anciens octets dans une révision, enregistre les nouveaux, passe le coffre en version 4 et répond `200` avec les nouvelles métadonnées.
5. Si le coffre a changé entre-temps (un autre appareil l'a mis en version 4), l'API ne touche à rien et répond `409` avec les métadonnées **actuelles** du coffre. L'appareil télécharge alors la version 4, fusionne ses modifications avec elle, puis renvoie le résultat avec `If-Match: "4"`.

La comparaison et la mise à jour se font dans une seule transaction, sur un coffre verrouillé : deux appareils ne peuvent pas le mettre à jour en même temps. Les 10 dernières révisions d'un coffre sont conservées, pour revenir en arrière après une synchronisation malheureuse.

L'empreinte `content_sha256` des métadonnées permet à l'appareil de savoir, sans télécharger le coffre, si son fichier local est identique à celui du serveur.

# Limites

L'API refuse les requêtes qui dépasseraient ce que le serveur peut traiter. Chaque limite se règle dans le fichier `.env` (voir `.env.example`) ; les valeurs par défaut conviennent à une instance qui synchronise les coffres de quelques dizaines d'utilisateurs.

- **Requêtes par adresse IP** : `REQUEST_LIMIT_PER_SECOND` requêtes par seconde en moyenne, comptées sur une fenêtre de `REQUEST_LIMIT_TIME` (10 par seconde sur 30 minutes par défaut). Au-delà, toutes les routes répondent `429` avec `{ "error": "Too many requests, please try again later." }`.
- **Envois par utilisateur** : `USER_WRITE_LIMIT` envois de coffre (`POST /vaults` et `PUT /vaults/:id/content`) par fenêtre de `USER_WRITE_LIMIT_WINDOW` (60 par 10 minutes par défaut), quelles que soient les adresses IP utilisées. Au-delà, ces deux routes répondent `429` avec `{ "error": "Too many writes, please try again later." }`. Les en-têtes `RateLimit-*` et `Retry-After` de la réponse indiquent où en est le compteur et quand réessayer.
- **Requêtes simultanées sur les octets** : `MAX_CONCURRENT_CONTENT_REQUESTS` requêtes traitées en même temps par les routes `content` (4 par défaut), pour chaque instance de l'API. Au-delà, ces routes répondent `503` avec `{ "error": "Too many requests in progress, please try again later." }` et l'en-tête `Retry-After: 1`, avant de lire le corps. L'appareil réessaie plus tard. Un téléchargement ne tient jamais un coffre entier en mémoire : les octets sont lus dans la base par morceaux de 1 Mio, chacun envoyé avant de lire le suivant, tous à la version donnée par les métadonnées. Si le coffre change pendant le téléchargement, la connexion est coupée avant la fin (l'en-tête `Content-Length` permet au client de le voir) et l'appareil réessaie.
- **Envois simultanés** : `MAX_CONCURRENT_UPLOADS` envois (`POST /vaults` et `PUT /vaults/:id/content`) traités en même temps (2 par défaut), pour chaque instance de l'API, en plus de la limite précédente. Un envoi tient son coffre deux ou trois fois en mémoire (le corps, puis la requête qui l'écrit dans la base), soit environ 110 Mio pour un coffre de 32 Mio : la limite mémoire du conteneur (`docker-compose.yml`, 512 Mio) est calculée pour ces deux envois, les téléchargements et Node. Au-delà, ces routes répondent `503`, comme pour la limite précédente.
- **Requêtes simultanées d'un utilisateur** : `MAX_CONCURRENT_CONTENT_REQUESTS_PER_USER` requêtes d'un même utilisateur traitées en même temps par ces routes (2 par défaut). Sans cette limite, un seul utilisateur pourrait occuper toutes les places avec des envois lents. Au-delà, ces routes répondent `429` avec `{ "error": "Too many requests of this user in progress, please try again later." }` et l'en-tête `Retry-After: 1`. Ce contrôle passe avant le précédent : un utilisateur à sa limite ne prend jamais la place d'un autre.
- **Taille d'un coffre** : 32 Mio au plus. Au-delà, `POST /vaults` et `PUT /vaults/:id/content` répondent `413`.
- **Coffres par utilisateur** : 20 au plus, car chaque coffre peut peser 32 Mio et garde 10 révisions. Un coffre supprimé compte jusqu'à sa purge : il garde ses octets et ses révisions pendant le délai de rétention. Un utilisateur qui crée un coffre alors qu'il en a déjà 20 n'est pas bloqué pour autant : l'API purge d'abord ses coffres supprimés, en commençant par le plus ancien supprimé, sans attendre la fin de leur délai de rétention. `POST /vaults` ne répond `403` que lorsque les 20 coffres sont tous non supprimés. Le décompte, la purge et la création se font dans une même transaction, sur les coffres de l'utilisateur verrouillés : deux créations simultanées ne peuvent pas dépasser la limite.
- **Délai de rétention** : `VAULT_RETENTION_DAYS` jours (30 par défaut) pendant lesquels un coffre supprimé peut être restauré (`POST /vaults/:id/restore`), sauf s'il a été purgé plus tôt pour faire de la place à un nouveau coffre. Les coffres dont le délai est écoulé sont réellement supprimés, avec leurs révisions, par une tâche planifiée qui passe au démarrage puis toutes les `VAULT_PURGE_INTERVAL` (1 heure par défaut), pour tous les utilisateurs, y compris ceux qui ne reviennent jamais. Les coffres d'un utilisateur sont aussi purgés lorsqu'il liste, crée ou supprime un coffre.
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

# Auteur

SubRosa est un projet open-source développé uniquement par [Floris Robart](https://florobart.github.io/)

# Report de bug et suggestions

Si vous découvrez une erreur, quelle qu'elle soit, cela peut être une faute de frappe ou d'orthographe, une erreur de conception, un bug qui empêche le bon fonctionnement de l'application, ou tout autre problème, merci de me la signaler par mail à l'adresse [florobart.github@gmail.com](mailto:florobart.github@gmail.com). Toutes les erreurs, quelle que soit leur nature ou leur importance, seront traitées le plus rapidement possible.

Si vous avez une **suggestion**, une **idée**, une **amélioration**, ou une **demande de fonctionnalité**, merci de me la communiquer par mail à l'adresse [florobart.github@gmail.com](mailto:florobart.github@gmail.com). Toutes les suggestions, quelle que soit leur nature ou leur importance, seront étudiées et prises en compte dans la mesure du possible.

Pour une faille de sécurité, voir [SECURITY.md](SECURITY.md).

# License

SubRosa est un projet open-source sous licence [GNU General Public License v3.0](https://opensource.org/licenses/GPL-3.0). Le texte complet de la licence est dans [COPYING.md](COPYING.md).
