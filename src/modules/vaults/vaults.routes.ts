import { Router } from "express";
import * as VaultsController from "./vaults.controller";
import { bodyValidator } from "../../core/middlewares/validators/body_validator.middleware";
import { headersValidator } from "../../core/middlewares/validators/headers_validator.middleware";
import { ifMatchValidator } from "../../core/middlewares/validators/if_match_validator.middleware";
import { paramsValidator } from "../../core/middlewares/validators/params_query_validator.middleware";
import { rawBodyValidator } from "../../core/middlewares/validators/raw_body_validator.middleware";
import { userWriteLimiter } from "../../core/middlewares/user_write_limiter.middleware";
import { downloadConcurrencyLimiter, uploadConcurrencyLimiter, userDownloadConcurrencyLimiter, userUploadConcurrencyLimiter } from "../../core/middlewares/concurrency_limiter.middleware";
import { VaultsIdSchema, VaultsIfMatchSchema, VaultsInsertHeadersSchema, VaultsUpdateBodySchema } from "./vaults.schema";



const router = Router();



/*========*/
/* SELECT */
/*========*/
/**
 * @swagger
 * /vaults:
 *   get:
 *     tags:
 *       - Vaults
 *     summary: Retrieve a list of vaults of the authenticated user
 *     description: Retrieve the metadata of the vaults associated with the authenticated user, without their bytes.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: A list of vaults
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Vaults'
 *       204:
 *         description: No content. No vaults found.
 *       401:
 *         description: Unauthorized access.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error401'
 *       500:
 *         description: Internal server error. Please create an issue on Github
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error500'
 */
router.get('/', VaultsController.selectVaults);


/**
 * @swagger
 * /vaults/{id}:
 *   get:
 *     tags:
 *       - Vaults
 *     summary: Retrieve a vault of the authenticated user
 *     description: Retrieve the metadata of a vault associated with the authenticated user, without its bytes.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *           example: "0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d"
 *     responses:
 *       200:
 *         description: The vault
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Vaults'
 *       400:
 *         description: Bad request. Please check the input data.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error400'
 *       401:
 *         description: Unauthorized access.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error401'
 *       404:
 *         description: Not found. The authenticated user has no vault with this id.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error404'
 *       500:
 *         description: Internal server error. Please create an issue on Github
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error500'
 */
router.get('/:id', paramsValidator(VaultsIdSchema), VaultsController.selectVault);


/**
 * @swagger
 * /vaults/{id}/content:
 *   get:
 *     tags:
 *       - Vaults
 *     summary: Download the bytes of a vault of the authenticated user
 *     description: Download the envelope of a vault associated with the authenticated user, as is. The server never decrypts it. A download that lasts longer than DOWNLOAD_TIMEOUT (5 minutes by default) is cut off, the Content-Length header lets the client see it.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *           example: "0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d"
 *     responses:
 *       200:
 *         description: The bytes of the vault
 *         headers:
 *           ETag:
 *             description: The SHA-256 of the bytes, quoted, to give back in If-Match to update them
 *             schema:
 *               type: string
 *               example: '"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"'
 *           X-Vault-Version:
 *             description: The version of the vault
 *             schema:
 *               type: integer
 *               example: 3
 *           X-Vault-Sha256:
 *             description: SHA-256 of the bytes, in lower case hexadecimal
 *             schema:
 *               type: string
 *               example: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
 *           Content-Disposition:
 *             description: The name of the vault, as a file to save. A name with accents or another script is percent-encoded in the filename* parameter (RFC 5987), next to an ASCII fallback.
 *             schema:
 *               type: string
 *               example: "attachment; filename=\"Mes cl?s.kdbx\"; filename*=UTF-8''Mes%20cl%C3%A9s.kdbx"
 *         content:
 *           application/octet-stream:
 *             schema:
 *               $ref: '#/components/schemas/VaultsContent'
 *       400:
 *         description: Bad request. Please check the input data.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error400'
 *       401:
 *         description: Unauthorized access.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error401'
 *       404:
 *         description: Not found. The authenticated user has no vault with this id.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error404'
 *       429:
 *         description: Too many requests. The user already has the maximum number of downloads in progress, try again after the number of seconds given by the Retry-After header.
 *         headers:
 *           Retry-After:
 *             description: Seconds to wait before trying again
 *             schema:
 *               type: integer
 *               example: 1
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error429'
 *       500:
 *         description: Internal server error. Please create an issue on Github
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error500'
 *       503:
 *         description: Service unavailable. Too many downloads are already in progress, try again after the number of seconds given by the Retry-After header.
 *         headers:
 *           Retry-After:
 *             description: Seconds to wait before trying again
 *             schema:
 *               type: integer
 *               example: 1
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error503'
 */
router.get('/:id/content', userDownloadConcurrencyLimiter, downloadConcurrencyLimiter, paramsValidator(VaultsIdSchema), VaultsController.selectVaultContent);


/*========*/
/* INSERT */
/*========*/
/**
 * @swagger
 * /vaults:
 *   post:
 *     tags:
 *       - Vaults
 *     summary: Create a new vault for the authenticated user
 *     description: Upload a new vault for the authenticated user. Its name comes from the X-Vault-Name header, its bytes (an envelope encrypted on the device) from the body. The vault starts at version 1.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: X-Vault-Name
 *         required: true
 *         description: Name of the KeePass file, from 1 to 255 characters, ending with .kdbx (lower case). The base name holds letters and digits of any script, combining accents, spaces and _ - . ( ) ' only, without any character that draws nothing (Hangul fillers, variation selectors...); it starts neither with a dot, a space nor an accent, ends neither with a dot nor a space, and is not a name Windows keeps for a device (CON, NUL, COM1...). Normalized to NFC. Sent in UTF-8 when it holds accents or another script.
 *         schema:
 *           type: string
 *           example: "subrosa_keepass_2026-11-09_16-30-12.kdbx"
 *     requestBody:
 *       required: true
 *       content:
 *         application/octet-stream:
 *           schema:
 *             $ref: '#/components/schemas/VaultsContent'
 *     responses:
 *       201:
 *         description: Created vault
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Vaults'
 *       400:
 *         description: Bad request. The name is invalid or the body is not a vault envelope.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error400'
 *       401:
 *         description: Unauthorized access.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error401'
 *       403:
 *         description: Forbidden. The user already has the maximum number of vaults (20).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error403'
 *       408:
 *         description: Request timeout. The request was not received within REQUEST_TIMEOUT (60 seconds by default), the connection is closed.
 *       409:
 *         description: Conflict. The user already has a vault with this name.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error409'
 *       413:
 *         description: Payload too large. The vault exceeds 32 MiB.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error413'
 *       415:
 *         description: Unsupported media type. The body is compressed (Content-Encoding), which the API never inflates.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error415'
 *       429:
 *         description: Too many requests. The IP address exceeded its number of requests, the user its number of uploads, or the user already has the maximum number of uploads in progress.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error429'
 *       500:
 *         description: Internal server error. Please create an issue on Github
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error500'
 *       503:
 *         description: Service unavailable. Too many uploads are already holding a vault in memory, try again after the number of seconds given by the Retry-After header.
 *         headers:
 *           Retry-After:
 *             description: Seconds to wait before trying again
 *             schema:
 *               type: integer
 *               example: 1
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error503'
 *       507:
 *         description: Insufficient storage. With these bytes, the vaults of the user would weigh more than MAX_ACCOUNT_STORAGE_MEBIBYTES in total (128 MiB by default). Nothing changes.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error507'
 */
router.post('/', userWriteLimiter, userUploadConcurrencyLimiter, uploadConcurrencyLimiter, headersValidator(VaultsInsertHeadersSchema), rawBodyValidator, VaultsController.insertVault);


/*========*/
/* UPDATE */
/*========*/
/**
 * @swagger
 * /vaults/{id}:
 *   patch:
 *     tags:
 *       - Vaults
 *     summary: Rename a vault of the authenticated user
 *     description: Rename a vault associated with the authenticated user. Its bytes and its version do not change.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *           example: "0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d"
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/VaultsUpdate'
 *     responses:
 *       200:
 *         description: Updated vault
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Vaults'
 *       400:
 *         description: Bad request. Please check the input data.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error400'
 *       401:
 *         description: Unauthorized access.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error401'
 *       404:
 *         description: Not found. The authenticated user has no vault with this id.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error404'
 *       409:
 *         description: Conflict. The user already has a vault with this name.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error409'
 *       500:
 *         description: Internal server error. Please create an issue on Github
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error500'
 */
router.patch('/:id', paramsValidator(VaultsIdSchema), bodyValidator(VaultsUpdateBodySchema), VaultsController.updateVault);


/**
 * @swagger
 * /vaults/{id}/content:
 *   put:
 *     tags:
 *       - Vaults
 *     summary: Replace the bytes of a vault of the authenticated user
 *     description: Upload the new envelope of a vault associated with the authenticated user. The If-Match header carries the SHA-256 of the bytes the client last saw. If they are still the bytes of the vault, the new bytes replace them, which are not kept, the version grows by one and the new metadata is returned. Otherwise nothing changes and the current metadata is returned with a 409, so that the client downloads the current bytes, merges them and tries again. The version cannot name the bytes, since a database restored from a backup gives a version number again to other bytes.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *           example: "0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d"
 *       - in: header
 *         name: If-Match
 *         required: true
 *         description: The SHA-256 of the bytes of the vault the client last saw, in lower case hexadecimal, as the ETag of their download gives it (quoted) or bare
 *         schema:
 *           type: string
 *           example: '"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"'
 *     requestBody:
 *       required: true
 *       content:
 *         application/octet-stream:
 *           schema:
 *             $ref: '#/components/schemas/VaultsContent'
 *     responses:
 *       200:
 *         description: Updated vault
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Vaults'
 *       400:
 *         description: Bad request. The If-Match header is invalid or the body is not a vault envelope.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error400'
 *       401:
 *         description: Unauthorized access.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error401'
 *       404:
 *         description: Not found. The authenticated user has no vault with this id.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error404'
 *       408:
 *         description: Request timeout. The request was not received within REQUEST_TIMEOUT (60 seconds by default), the connection is closed.
 *       409:
 *         description: Conflict. The bytes of the vault are not the ones named in If-Match any more. The body is the current vault, untouched.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Vaults'
 *       413:
 *         description: Payload too large. The vault exceeds 32 MiB.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error413'
 *       415:
 *         description: Unsupported media type. The body is compressed (Content-Encoding), which the API never inflates.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error415'
 *       428:
 *         description: Precondition required. The If-Match header is missing.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error428'
 *       429:
 *         description: Too many requests. The IP address exceeded its number of requests, the user its number of uploads, or the user already has the maximum number of uploads in progress.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error429'
 *       500:
 *         description: Internal server error. Please create an issue on Github
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error500'
 *       503:
 *         description: Service unavailable. Too many uploads are already holding a vault in memory, try again after the number of seconds given by the Retry-After header.
 *         headers:
 *           Retry-After:
 *             description: Seconds to wait before trying again
 *             schema:
 *               type: integer
 *               example: 1
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error503'
 *       507:
 *         description: Insufficient storage. With these bytes, the vaults of the user would weigh more than MAX_ACCOUNT_STORAGE_MEBIBYTES in total (128 MiB by default). Nothing changes.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error507'
 */
router.put('/:id/content', userWriteLimiter, userUploadConcurrencyLimiter, uploadConcurrencyLimiter, paramsValidator(VaultsIdSchema), ifMatchValidator(VaultsIfMatchSchema), rawBodyValidator, VaultsController.updateVaultContent);


/*========*/
/* DELETE */
/*========*/
/**
 * @swagger
 * /vaults/{id}:
 *   delete:
 *     tags:
 *       - Vaults
 *     summary: Delete a vault of the authenticated user
 *     description: Delete a vault associated with the authenticated user, for good. Nothing of it is kept and nothing can restore it.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *           example: "0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d"
 *     responses:
 *       200:
 *         description: Deleted vault, without its bytes
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Vaults'
 *       400:
 *         description: Bad request. Please check the input data.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error400'
 *       401:
 *         description: Unauthorized access.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error401'
 *       404:
 *         description: Not found. The authenticated user has no vault with this id.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error404'
 *       500:
 *         description: Internal server error. Please create an issue on Github
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error500'
 */
router.delete('/:id', paramsValidator(VaultsIdSchema), VaultsController.deleteVault);


/**
 * @swagger
 * /vaults:
 *   delete:
 *     tags:
 *       - Vaults
 *     summary: Delete every vault of the authenticated user for good
 *     description: Delete for good every vault of the authenticated user. Used when the user deletes the account. Nothing is kept and nothing can be restored.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: The vaults deleted, without their bytes
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Vaults'
 *       204:
 *         description: No content. The user had no vault.
 *       401:
 *         description: Unauthorized access.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error401'
 *       500:
 *         description: Internal server error. Please create an issue on Github
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/error500'
 */
router.delete('/', VaultsController.deleteVaults);



export default router;
