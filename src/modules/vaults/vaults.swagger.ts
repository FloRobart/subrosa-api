/*========*/
/* SELECT */
/*========*/
/**
 * @swagger
 * components:
 *   schemas:
 *     Vaults:
 *       type: object
 *       description: Metadata of a vault. Its bytes are only sent by the content routes.
 *       required:
 *         - id
 *         - user_id
 *         - name
 *         - size_bytes
 *         - content_sha256
 *         - version
 *         - deleted_at
 *         - created_at
 *         - updated_at
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *           example: "0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d"
 *         user_id:
 *           type: number
 *           example: 1
 *         name:
 *           type: string
 *           example: "subrosa_keepass_2026-11-09_16-30-12.kdbx"
 *         size_bytes:
 *           type: number
 *           example: 12345
 *         content_sha256:
 *           type: string
 *           description: SHA-256 of the bytes of the vault, in lower case hexadecimal
 *           example: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
 *         version:
 *           type: number
 *           description: Grows by one at every update of the bytes. Sent back in If-Match to update them.
 *           example: 3
 *         deleted_at:
 *           type: string
 *           nullable: true
 *           description: When the vault was deleted, until it is restored or purged. null for a vault that is not deleted.
 *           example: null
 *         created_at:
 *           type: string
 *           example: "2026-11-09T15:30:12.000Z"
 *         updated_at:
 *           type: string
 *           example: "2026-11-09T16:00:00.000Z"
 *     VaultRevisions:
 *       type: object
 *       description: Metadata of a revision, the bytes of a vault before one of its updates. Its bytes are only sent by the content route.
 *       required:
 *         - id
 *         - vault_id
 *         - version
 *         - size_bytes
 *         - content_sha256
 *         - created_at
 *       properties:
 *         id:
 *           type: number
 *           example: 1
 *         vault_id:
 *           type: string
 *           format: uuid
 *           example: "0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d"
 *         version:
 *           type: number
 *           description: The version of the vault these bytes belonged to
 *           example: 2
 *         size_bytes:
 *           type: number
 *           example: 12345
 *         content_sha256:
 *           type: string
 *           example: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
 *         created_at:
 *           type: string
 *           example: "2026-11-09T16:00:00.000Z"
 */


/*========*/
/* INSERT */
/*========*/
/**
 * @swagger
 * components:
 *   schemas:
 *     VaultsContent:
 *       type: string
 *       format: binary
 *       description: The vault as the application sends it, at most 32 MiB. An envelope encrypted on the device around the KeePass file, starting with the bytes 53 52 56 45 01 (SRVE, version 1). The server cannot open it.
 */


/*========*/
/* UPDATE */
/*========*/
/**
 * @swagger
 * components:
 *   schemas:
 *     VaultsUpdate:
 *       type: object
 *       required:
 *         - name
 *       properties:
 *         name:
 *           type: string
 *           description: Name of the KeePass file, from 1 to 255 characters, ending with .kdbx (lower case). The base name holds letters and digits of any script, combining accents, spaces and _ - . ( ) ' only; it starts neither with a dot, a space nor an accent, ends neither with a dot nor a space, and is not a name Windows keeps for a device (CON, NUL, COM1...). Normalized to NFC.
 *           example: "subrosa_keepass_2026-11-09_16-30-12.kdbx"
 */
