/**
 * @swagger
 * components:
 *   schemas:
 *     error400:
 *       type: string
 *       example: "Invalid request data"
 *     error401:
 *       type: string
 *       example: "Invalid Authorization header"
 *     error403:
 *       type: string
 *       example: "A user cannot have more than 20 vaults"
 *     error404:
 *       type: string
 *       example: "No vault found"
 *     error409:
 *       type: string
 *       example: "A vault with this name already exists"
 *     error413:
 *       type: string
 *       example: "Vault file too large"
 *     error415:
 *       type: string
 *       example: "Compressed bodies are not accepted"
 *     error428:
 *       type: string
 *       example: "If-Match header required"
 *     error429:
 *       type: object
 *       required:
 *         - error
 *       properties:
 *         error:
 *           type: string
 *           example: "Too many requests, please try again later."
 *     error500:
 *       type: string
 *       example: "Internal Server Error"
 *     error503:
 *       type: object
 *       required:
 *         - error
 *       properties:
 *         error:
 *           type: string
 *           example: "Too many requests in progress, please try again later."
 *     error507:
 *       type: string
 *       example: "The vaults of a user cannot weigh more than 128 MiB in total"
 */

/* Security Schemes */
/**
 * @swagger
 * components:
 *   securitySchemes:
 *     bearerAuth:
 *       type: http
 *       scheme: bearer
 *       bearerFormat: JWT
 */
