import { createHash } from 'node:crypto';
import { ZodError } from 'zod';
import AppConfig from '../../config/AppConfig';
import { AppError } from '../../core/models/AppError.model';
import { Database, poolExecutor, QueryExecutor } from '../../core/models/Database.model';
import * as VaultsRepository from './vaults.repository';
import { VaultsRevisionsSchema, VaultsRevisionsWithNameSchema, VaultsSchema } from './vaults.schema';
import { Vault, VaultContentDigest, VaultContentStream, VaultContentUpdate, VaultContentUpdateResult, VaultInsert, VaultRevision, VaultUpdate } from './vaults.types';



/* A vault weighs up to 32 MiB and keeps 10 revisions: without this limit, a single account could fill the disk.
   A deleted vault counts until it is purged, as it keeps its bytes and its revisions until then. A user at the
   limit who creates a vault never waits: the deleted vaults are purged first, from the one deleted first */
const MAX_VAULTS_PER_USER = 20;

/* Revisions kept for each vault, to get a previous version back after a wrong synchronization */
const MAX_REVISIONS_PER_VAULT = 10;

/* Days a deleted vault can be restored. The expired vaults of every user are purged at a regular interval
   (see purge_deleted_vaults.job.ts), and the ones of a user also when the user lists, creates or deletes a vault */
const VAULT_RETENTION_DAYS = AppConfig.vault_retention_days;

/* Bytes of a vault read from the database at once: a download only holds one chunk in memory, sent to the
   client before the next one is read, instead of a whole vault weighing up to 32 MiB */
const CONTENT_CHUNK_BYTES = 1024 * 1024;

/* Reads the chunk of the bytes starting at offset, null when the bytes changed or are gone */
type ContentChunkReader = (offset: number, length: number) => Promise<Buffer | null>;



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
 * Get a vault of a user with its bytes, read chunk by chunk while they are sent (see readContentChunks).
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault.
 * @returns The VaultContentStream object.
 * @throws AppError 404 if the user has no vault with this ID, or if there is an issue retrieving the vault.
 */
export async function selectVaultContent(userId: number, vaultId: string): Promise<VaultContentStream> {
    try {
        const vault = VaultsSchema.parse(await VaultsRepository.selectVault(userId, vaultId));
        const readChunk: ContentChunkReader = (offset, length) => {
            return VaultsRepository.selectVaultContentChunk(userId, vaultId, vault.version, offset, length);
        };

        return { ...describeContent(vault), chunks: readContentChunks(vault.size_bytes, readChunk) };
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vault", 500) : error;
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
 * Get a revision of a vault of a user with its bytes, read chunk by chunk while they are sent (see readContentChunks).
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault.
 * @param revisionId The ID of the revision.
 * @returns The VaultContentStream object, named after the vault.
 * @throws AppError 404 if the user has no such revision, or if there is an issue retrieving the revision.
 */
export async function selectVaultRevisionContent(userId: number, vaultId: string, revisionId: number): Promise<VaultContentStream> {
    try {
        const revision = VaultsRevisionsWithNameSchema.parse(await VaultsRepository.selectVaultRevision(userId, vaultId, revisionId));
        const readChunk: ContentChunkReader = (offset, length) => {
            return VaultsRepository.selectVaultRevisionContentChunk(userId, vaultId, revisionId, offset, length);
        };

        return { ...describeContent(revision), chunks: readContentChunks(revision.size_bytes, readChunk) };
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vault revision", 500) : error;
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
 * The previous bytes are archived inside the database: only the new ones go through the memory of the API.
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

            await VaultsRepository.archiveVaultContent(execute, currentVault.id);
            const updatedVault = await VaultsRepository.updateVaultContent(execute, { ...vaultContent, ...digest });
            await VaultsRepository.deleteVaultRevisionsBeyond(execute, vaultContent.id, MAX_REVISIONS_PER_VAULT);

            return { conflict: false, vault: updatedVault };
        });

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



/**
 * Delete for good every vault of a user, the deleted ones included, with their revisions: the user deletes
 * the account. Nothing can be restored afterwards. The vaults of the user are locked first: a vault created
 * at the same time, by another device, cannot outlive the deletion.
 * @param userId The ID of the user.
 * @returns The vaults deleted, without their bytes.
 * @throws AppError if there is an issue deleting the vaults.
 */
export async function deleteVaults(userId: number): Promise<Vault[]> {
    try {
        const vaults = await Database.transaction(async (execute): Promise<Vault[]> => {
            await VaultsRepository.lockVaultsOfUser(execute, userId);
            return VaultsRepository.deleteVaults(execute, userId);
        });

        return VaultsSchema.array().parse(vaults);
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vaults (vaults deleted successfully)", 500) : error;
    }
}



/**
 * Delete for good the deleted vaults of every user whose retention delay is over, with their revisions.
 * @returns The number of vaults purged.
 * @throws AppError if there is an issue purging the vaults.
 */
export async function purgeExpiredVaultsOfAllUsers(): Promise<number> {
    return VaultsRepository.purgeExpiredVaultsOfAllUsers(VAULT_RETENTION_DAYS);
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
 * Keep what describes the bytes of a vault or of a revision, sent in the headers of the content routes.
 * @param content The vault or the revision, with the name of its vault.
 * @returns Its name, its version, the SHA-256 and the size of its bytes.
 */
function describeContent(content: Pick<Vault, "name" | "version" | "content_sha256" | "size_bytes">): Omit<VaultContentStream, "chunks"> {
    return {
        name: content.name,
        version: content.version,
        content_sha256: content.content_sha256,
        size_bytes: content.size_bytes,
    };
}

/**
 * Read the bytes of a vault chunk by chunk, each one when the previous one was sent: a download never holds
 * more than a chunk in memory. Every chunk must have the expected length: bytes that changed or vanished
 * during the download stop it, the client sees an incomplete answer and tries again.
 * @param sizeBytes The size of the bytes, as the metadata of the vault gives it.
 * @param readChunk The function reading the chunk starting at an offset.
 * @returns The chunks, in order.
 * @throws AppError 409 if the bytes changed or vanished during the download.
 */
async function* readContentChunks(sizeBytes: number, readChunk: ContentChunkReader): AsyncGenerator<Buffer> {
    for (let offset = 0; offset < sizeBytes; offset += CONTENT_CHUNK_BYTES) {
        const expectedLength = Math.min(CONTENT_CHUNK_BYTES, sizeBytes - offset);
        const chunk = await readChunk(offset, expectedLength);
        if (chunk === null || chunk.length !== expectedLength) {
            throw new AppError("The vault changed during the download", 409);
        }

        yield chunk;
    }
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

