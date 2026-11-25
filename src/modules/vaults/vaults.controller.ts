import { Request, Response, NextFunction } from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as logger from '../../core/utils/logger';
import * as VaultsService from './vaults.service';
import { VaultContentStream, VaultContentUpdate, VaultInsert, VaultUpdate } from './vaults.types';



/*========*/
/* SELECT */
/*========*/
/**
 * Get all vaults of a user, without their bytes.
 * @param req.body.user The user object containing the user ID.
 * @param res The response object.
 * @param next The next middleware function.
 */
export const selectVaults = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const userId: number = req.body.user.id;

        const vaults = await VaultsService.selectVaults(userId);
        res.status(vaults.length ? 200 : 204).json(vaults);
    } catch (error) {
        next(error);
    }
};

/**
 * Get a vault of a user, without its bytes.
 * @param req.body.user The user object containing the user ID.
 * @param req.body.validatedData.params.id The ID of the vault.
 * @param res The response object.
 * @param next The next middleware function.
 */
export const selectVault = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const userId: number = req.body.user.id;
        const vaultId: string = req.body.validatedData.params.id;

        const vault = await VaultsService.selectVault(userId, vaultId);
        res.status(200).json(vault);
    } catch (error) {
        next(error);
    }
};

/**
 * Get the bytes of a vault of a user.
 * @param req.body.user The user object containing the user ID.
 * @param req.body.validatedData.params.id The ID of the vault.
 * @param res The response object.
 * @param next The next middleware function.
 */
export const selectVaultContent = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const userId: number = req.body.user.id;
        const vaultId: string = req.body.validatedData.params.id;

        const vaultContent = await VaultsService.selectVaultContent(userId, vaultId);
        await sendVaultContent(req, res, vaultContent);
    } catch (error) {
        handleContentError(res, next, error);
    }
};

/**
 * Get all revisions of a vault of a user, without their bytes.
 * @param req.body.user The user object containing the user ID.
 * @param req.body.validatedData.params.id The ID of the vault.
 * @param res The response object.
 * @param next The next middleware function.
 */
export const selectVaultRevisions = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const userId: number = req.body.user.id;
        const vaultId: string = req.body.validatedData.params.id;

        const revisions = await VaultsService.selectVaultRevisions(userId, vaultId);
        res.status(revisions.length ? 200 : 204).json(revisions);
    } catch (error) {
        next(error);
    }
};

/**
 * Get the bytes of a revision of a vault of a user.
 * @param req.body.user The user object containing the user ID.
 * @param req.body.validatedData.params.id The ID of the vault.
 * @param req.body.validatedData.params.revisionId The ID of the revision.
 * @param res The response object.
 * @param next The next middleware function.
 */
export const selectVaultRevisionContent = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const userId: number = req.body.user.id;
        const vaultId: string = req.body.validatedData.params.id;
        const revisionId: number = req.body.validatedData.params.revisionId;

        const revisionContent = await VaultsService.selectVaultRevisionContent(userId, vaultId, revisionId);
        await sendVaultContent(req, res, revisionContent);
    } catch (error) {
        handleContentError(res, next, error);
    }
};


/*========*/
/* INSERT */
/*========*/
/**
 * Insert a new vault for a user: its name comes from the X-Vault-Name header, its bytes from the body.
 * @param req.body.user The user object containing the user ID.
 * @param req.body.validatedData.headers The validated headers, with the name of the vault.
 * @param req.body.validatedData.content The validated bytes of the vault.
 * @param res The response object.
 * @param next The next middleware function.
 */
export const insertVault = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const vaultInsert: VaultInsert = {
            user_id: req.body.user.id,
            name: req.body.validatedData.headers["x-vault-name"],
            content: req.body.validatedData.content,
        };

        const newVault = await VaultsService.insertVault(vaultInsert);
        res.status(201).json(newVault);
    } catch (error) {
        next(error);
    }
};


/*========*/
/* UPDATE */
/*========*/
/**
 * Rename a vault of a user.
 * @param req.body.user The user object containing the user ID.
 * @param req.body.validatedData.params.id The ID of the vault.
 * @param req.body.validatedData.body The validated new name of the vault.
 * @param res The response object.
 * @param next The next middleware function.
 */
export const updateVault = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const vaultUpdate: VaultUpdate = { ...req.body.validatedData.body, id: req.body.validatedData.params.id, user_id: req.body.user.id };

        const vault = await VaultsService.updateVault(vaultUpdate);
        res.status(200).json(vault);
    } catch (error) {
        next(error);
    }
};

/**
 * Replace the bytes of a vault of a user.
 * A client that is not up to date gets a 409 with the current vault, to synchronize before trying again.
 * @param req.body.user The user object containing the user ID.
 * @param req.body.validatedData.params.id The ID of the vault.
 * @param req.body.validatedData.headers The validated headers, with the version the client last saw (If-Match).
 * @param req.body.validatedData.content The validated new bytes of the vault.
 * @param res The response object.
 * @param next The next middleware function.
 */
export const updateVaultContent = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const vaultContentUpdate: VaultContentUpdate = {
            id: req.body.validatedData.params.id,
            user_id: req.body.user.id,
            content: req.body.validatedData.content,
            expected_version: req.body.validatedData.headers["if-match"],
        };

        const result = await VaultsService.updateVaultContent(vaultContentUpdate);
        res.status(result.conflict ? 409 : 200).json(result.vault);
    } catch (error) {
        next(error);
    }
};

/**
 * Restore a deleted vault of a user, while its retention delay is not over.
 * @param req.body.user The user object containing the user ID.
 * @param req.body.validatedData.params.id The ID of the vault to restore.
 * @param res The response object.
 * @param next The next middleware function.
 */
export const restoreVault = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const userId: number = req.body.user.id;
        const vaultId: string = req.body.validatedData.params.id;

        const vault = await VaultsService.restoreVault(userId, vaultId);
        res.status(200).json(vault);
    } catch (error) {
        next(error);
    }
};


/*========*/
/* DELETE */
/*========*/
/**
 * Delete a vault of a user: it can be restored, with its revisions, until its retention delay is over.
 * @param req.body.user The user object containing the user ID.
 * @param req.body.validatedData.params.id The ID of the vault to delete.
 * @param res The response object.
 * @param next The next middleware function.
 */
export const deleteVault = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const userId: number = req.body.user.id;
        const vaultId: string = req.body.validatedData.params.id;

        const vault = await VaultsService.deleteVault(userId, vaultId);
        res.status(200).json(vault);
    } catch (error) {
        next(error);
    }
};

/**
 * Delete for good every vault of a user, with their revisions: the user deletes the account.
 * @param req.body.user The user object containing the user ID.
 * @param res The response object.
 * @param next The next middleware function.
 */
export const deleteVaults = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const userId: number = req.body.user.id;

        const vaults = await VaultsService.deleteVaults(userId);
        res.status(vaults.length ? 200 : 204).json(vaults);
    } catch (error) {
        next(error);
    }
};



/*===========*/
/* UTILITIES */
/*===========*/
/**
 * Send the bytes of a vault or of one of its revisions, with the headers describing them.
 * The version is also sent as the entity tag, which the client gives back in If-Match when it updates the vault.
 * The name goes in the Content-Disposition header as Express writes it (RFC 6266): a name with accents or
 * another script is percent-encoded in a filename* parameter, next to an ASCII fallback (RFC 5987).
 * The bytes are streamed: each chunk is read once the client took the previous one, so that a download only
 * holds one chunk in memory. Content-Length lets the client detect a download stopped halfway.
 * @param req The request object: a HEAD request only gets the headers.
 * @param res The response object.
 * @param content The vault or the revision, with its bytes to read.
 */
async function sendVaultContent(req: Request, res: Response, content: VaultContentStream): Promise<void> {
    res.status(200).attachment(content.name).set({
        "Content-Type": "application/octet-stream",
        "Content-Length": String(content.size_bytes),
        "ETag": `"${content.version}"`,
        "X-Vault-Version": String(content.version),
        "X-Vault-Sha256": content.content_sha256,
    });

    if (req.method === "HEAD") {
        res.end();
        return;
    }

    /* Bytes, not objects: the stream reads a new chunk only once the previous one was taken by the client */
    await pipeline(Readable.from(content.chunks, { objectMode: false }), res);
}

/**
 * Handle an error of a content route. Before the bytes are sent, the error middleware answers it as usual.
 * Once they are sent, the answer cannot change any more: the stream already closed the connection, and the
 * client sees an incomplete download (vault changed meanwhile, client gone...).
 * @param res The response object.
 * @param next The next middleware function.
 * @param error The error thrown while reading or sending the bytes.
 */
function handleContentError(res: Response, next: NextFunction, error: unknown): void {
    if (!res.headersSent && !res.destroyed) {
        next(error);
        return;
    }

    logger.warning("Vault download stopped halfway:", error instanceof Error ? error.message : error);
}
