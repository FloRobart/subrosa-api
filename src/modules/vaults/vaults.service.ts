import { createHash } from 'node:crypto';
import { ZodError } from 'zod';
import AppConfig from '../../config/AppConfig';
import { AppError } from '../../core/models/AppError.model';
import { Database, poolExecutor, QueryExecutor } from '../../core/models/Database.model';
import * as VaultsRepository from './vaults.repository';
import { VaultsContentSchema, VaultsRevisionsContentSchema, VaultsRevisionsSchema, VaultsSchema } from './vaults.schema';
import { Vault, VaultContent, VaultContentDigest, VaultContentUpdate, VaultContentUpdateResult, VaultInsert, VaultRevision, VaultRevisionContent, VaultRevisionInsert, VaultUpdate } from './vaults.types';



/* A vault weighs up to 32 MiB and keeps 10 revisions: without this limit, a single account could fill the disk.
   A deleted vault counts until it is purged, as it keeps its bytes and its revisions until then. A user at the
   limit who creates a vault never waits: the deleted vaults are purged first, from the one deleted first */
const MAX_VAULTS_PER_USER = 20;

/* Revisions kept for each vault, to get a previous version back after a wrong synchronization */
const MAX_REVISIONS_PER_VAULT = 10;

/* Days a deleted vault can be restored. The expired vaults of a user are purged when the user lists,
   creates or deletes a vault: the API has no scheduled task */
const VAULT_RETENTION_DAYS = AppConfig.vault_retention_days;



/*========*/
/* SELECT */
/*========*/
/**
 * Get all vaults of a user, without their bytes. The deleted vaults are left out, and the ones whose
 * retention delay is over are purged first.
 * @param userId The ID of the user.
 * @returns An array of Vault objects.
 * @throws AppError if there is an issue retrieving the vaults.
 */
export async function selectVaults(userId: number): Promise<Vault[]> {
    try {
        await VaultsRepository.purgeExpiredVaults(poolExecutor, userId, VAULT_RETENTION_DAYS);

        const vaults = await VaultsRepository.selectVaults(userId);
        return VaultsSchema.array().parse(vaults);
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vaults", 500) : error;
    }
}

/**
 * Get a vault of a user, without its bytes.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault.
 * @returns The Vault object.
 * @throws AppError 404 if the user has no vault with this ID, or if there is an issue retrieving the vault.
 */
export async function selectVault(userId: number, vaultId: string): Promise<Vault> {
    try {
        const vault = await VaultsRepository.selectVault(userId, vaultId);
        return VaultsSchema.parse(vault);
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vault", 500) : error;
    }
}

/**
 * Get a vault of a user with its bytes.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault.
 * @returns The VaultContent object.
 * @throws AppError 404 if the user has no vault with this ID, or if there is an issue retrieving the vault.
 */
export async function selectVaultContent(userId: number, vaultId: string): Promise<VaultContent> {
    try {
        const vaultContent = await VaultsRepository.selectVaultContent(userId, vaultId);
        return VaultsContentSchema.parse(vaultContent);
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vault content", 500) : error;
    }
}

/**
 * Get all revisions of a vault of a user, without their bytes.
 * The vault is read first, so that a vault of another user answers 404 rather than an empty list.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault.
 * @returns An array of VaultRevision objects, from the most recent to the oldest.
 * @throws AppError 404 if the user has no vault with this ID, or if there is an issue retrieving the revisions.
 */
export async function selectVaultRevisions(userId: number, vaultId: string): Promise<VaultRevision[]> {
    try {
        await VaultsRepository.selectVault(userId, vaultId);

        const revisions = await VaultsRepository.selectVaultRevisions(userId, vaultId);
        return VaultsRevisionsSchema.array().parse(revisions);
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vault revisions", 500) : error;
    }
}

/**
 * Get a revision of a vault of a user with its bytes.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault.
 * @param revisionId The ID of the revision.
 * @returns The VaultRevisionContent object.
 * @throws AppError 404 if the user has no such revision, or if there is an issue retrieving the revision.
 */
export async function selectVaultRevisionContent(userId: number, vaultId: string, revisionId: number): Promise<VaultRevisionContent> {
    try {
        const revisionContent = await VaultsRepository.selectVaultRevisionContent(userId, vaultId, revisionId);
        return VaultsRevisionsContentSchema.parse(revisionContent);
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vault revision content", 500) : error;
    }
}


/*========*/
/* INSERT */
/*========*/
/**
 * Insert a new vault for a user, with the digest of its bytes.
 * The vaults of the user are counted and the new one is inserted in one transaction, on the vaults of the
 * user locked: two creations sent at the same time cannot both pass the limit. The vaults whose retention
 * delay is over are purged first, so that they do not count. When the user is still at the limit, the deleted
 * vaults are purged before their retention delay is over, from the one deleted first, to make room.
 * @param vaultInsert The vault to insert.
 * @returns The newly created Vault object, without its bytes.
 * @throws AppError 403 if the user already has too many vaults that are not deleted, 409 if the user already
 * has a vault with this name, or if there is an issue inserting the vault.
 */
export async function insertVault(vaultInsert: VaultInsert): Promise<Vault> {
    try {
        const vaultRow = { ...vaultInsert, ...digestContent(vaultInsert.content) };

        const vault = await Database.transaction(async (execute): Promise<Vault> => {
            await VaultsRepository.lockVaultsOfUser(execute, vaultInsert.user_id);
            await VaultsRepository.purgeExpiredVaults(execute, vaultInsert.user_id, VAULT_RETENTION_DAYS);
            await makeRoomForNewVault(execute, vaultInsert.user_id);

            return VaultsRepository.insertVault(execute, vaultRow);
        });

        return VaultsSchema.parse(vault);
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vault (vault inserted successfully)", 500) : error;
    }
}


/*========*/
/* UPDATE */
/*========*/
/**
 * Rename a vault of a user.
 * @param vaultUpdate The vault to rename, with its new name.
 * @returns The updated Vault object, without its bytes.
 * @throws AppError 404 if the user has no vault with this ID, 409 if the user already has a vault with this name,
 * or if there is an issue updating the vault.
 */
export async function updateVault(vaultUpdate: VaultUpdate): Promise<Vault> {
    try {
        const vault = await VaultsRepository.updateVault(vaultUpdate);
        return VaultsSchema.parse(vault);
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vault (vault updated successfully)", 500) : error;
    }
}

/**
 * Replace the bytes of a vault of a user, if the client is up to date.
 * The previous bytes are archived as a revision and the version of the vault grows by one. A client holding
 * an older version gets the current vault back instead, to synchronize before trying again.
 * Everything happens in one transaction, on a locked vault: two devices cannot update it at the same time.
 * @param vaultContentUpdate The vault to update, with its new bytes and the version the client last saw.
 * @returns The updated Vault object, or the current one when the client was not up to date (conflict).
 * @throws AppError 404 if the user has no vault with this ID, or if there is an issue updating the vault.
 */
export async function updateVaultContent(vaultContentUpdate: VaultContentUpdate): Promise<VaultContentUpdateResult> {
    try {
        const { expected_version, ...vaultContent } = vaultContentUpdate;
        const digest = digestContent(vaultContent.content);

        const result = await Database.transaction(async (execute): Promise<VaultContentUpdateResult> => {
            const currentVault = await VaultsRepository.selectVaultForUpdate(execute, vaultContent.user_id, vaultContent.id);
            if (currentVault.version !== expected_version) return { conflict: true, vault: currentVault };

            await VaultsRepository.insertVaultRevision(execute, buildRevision(currentVault));
            const updatedVault = await VaultsRepository.updateVaultContent(execute, { ...vaultContent, ...digest });
            await VaultsRepository.deleteVaultRevisionsBeyond(execute, vaultContent.id, MAX_REVISIONS_PER_VAULT);

            return { conflict: false, vault: updatedVault };
        });

        /* The schema of the metadata leaves the bytes of the current vault out of the answer of a conflict */
        return { conflict: result.conflict, vault: VaultsSchema.parse(result.vault) };
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vault", 500) : error;
    }
}

/**
 * Restore a deleted vault of a user, while its retention delay is not over.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault to restore.
 * @returns The restored Vault object, without its bytes.
 * @throws AppError 404 if the user has no deleted vault with this ID that can still be restored, 409 if the user
 * created another vault with its name in the meantime, or if there is an issue restoring the vault.
 */
export async function restoreVault(userId: number, vaultId: string): Promise<Vault> {
    try {
        const vault = await VaultsRepository.restoreVault(userId, vaultId, VAULT_RETENTION_DAYS);
        return VaultsSchema.parse(vault);
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vault (vault restored successfully)", 500) : error;
    }
}


/*========*/
/* DELETE */
/*========*/
/**
 * Delete a vault of a user. The vault is only marked as deleted: it can be restored, with its revisions,
 * until its retention delay is over. The vaults of the user whose delay is over are purged first.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault to delete.
 * @returns The deleted Vault object, without its bytes.
 * @throws AppError 404 if the user has no vault with this ID, or if there is an issue deleting the vault.
 */
export async function deleteVault(userId: number, vaultId: string): Promise<Vault> {
    try {
        await VaultsRepository.purgeExpiredVaults(poolExecutor, userId, VAULT_RETENTION_DAYS);

        const vault = await VaultsRepository.deleteVault(userId, vaultId);
        return VaultsSchema.parse(vault);
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vault (vault deleted successfully)", 500) : error;
    }
}



/*===========*/
/* UTILITIES */
/*===========*/
/**
 * Make room for a new vault of a user who already has MAX_VAULTS_PER_USER vaults, the deleted ones included:
 * the deleted vaults are purged, from the one deleted first, until the new vault fits. The user is only
 * refused when the vaults that are not deleted already fill the limit.
 * @param execute The executor of the transaction creating the vault.
 * @param userId The ID of the user.
 * @throws AppError 403 if the user has reached the limit with vaults that are not deleted.
 */
async function makeRoomForNewVault(execute: QueryExecutor, userId: number): Promise<void> {
    const vaultsCount = await VaultsRepository.countVaults(execute, userId);
    if (vaultsCount < MAX_VAULTS_PER_USER) return;

    const vaultsToPurgeCount = vaultsCount - MAX_VAULTS_PER_USER + 1;
    const purgedVaultsCount = await VaultsRepository.purgeOldestDeletedVaults(execute, userId, vaultsToPurgeCount);
    if (purgedVaultsCount === vaultsToPurgeCount) return;

    throw new AppError(`A user cannot have more than ${MAX_VAULTS_PER_USER} vaults`, 403);
}

/**
 * Compute the digest stored with the bytes of a vault: their size and their SHA-256.
 * The client compares the SHA-256 with the one of its own file to know whether it must download the vault.
 * @param content The bytes of the vault
 * @returns The digest of the bytes
 */
function digestContent(content: Buffer): VaultContentDigest {
    return {
        size_bytes: content.length,
        content_sha256: createHash('sha256').update(content).digest('hex'),
    };
}

/**
 * Build the revision archiving the current bytes of a vault, before they are replaced.
 * @param vault The vault with its current bytes
 * @returns The revision to insert
 */
function buildRevision(vault: VaultContent): VaultRevisionInsert {
    return {
        vault_id: vault.id,
        version: vault.version,
        content: vault.content,
        content_sha256: vault.content_sha256,
        size_bytes: vault.size_bytes,
    };
}
