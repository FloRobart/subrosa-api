import { createHash } from 'node:crypto';
import { ZodError } from 'zod';
import AppConfig from '../../config/AppConfig';
import { AppError } from '../../core/models/AppError.model';
import { Database, QueryExecutor } from '../../core/models/Database.model';
import * as VaultsRepository from './vaults.repository';
import { VaultsSchema } from './vaults.schema';
import { Vault, VaultContentDigest, VaultContentStream, VaultContentUpdate, VaultContentUpdateResult, VaultInsert, VaultUpdate } from './vaults.types';



/* Vaults a user can have, whatever their weight: the list of the vaults stays short */
const MAX_VAULTS_PER_USER = 20;

/* Bytes the vaults of a user can weigh in total: without this limit, a few accounts could fill the disk
   of the database with vaults of 32 MiB */
const MAX_ACCOUNT_STORAGE_BYTES = AppConfig.max_account_storage_bytes;

const BYTES_PER_MEBIBYTE = 1024 * 1024;

/* Bytes of a vault read from the database at once: a download only holds one chunk in memory, sent to the
   client before the next one is read, instead of a whole vault weighing up to 32 MiB */
const CONTENT_CHUNK_BYTES = BYTES_PER_MEBIBYTE;

/* Reads the chunk of the bytes starting at offset, null when the bytes changed or are gone */
type ContentChunkReader = (offset: number, length: number) => Promise<Buffer | null>;



/*========*/
/* SELECT */
/*========*/
/**
 * Get all vaults of a user, without their bytes.
 * @param userId The ID of the user.
 * @returns An array of Vault objects.
 * @throws AppError if there is an issue retrieving the vaults.
 */
export async function selectVaults(userId: number): Promise<Vault[]> {
    try {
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

        return {
            name: vault.name,
            version: vault.version,
            content_sha256: vault.content_sha256,
            size_bytes: vault.size_bytes,
            chunks: readContentChunks(vault.size_bytes, readChunk),
        };
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vault", 500) : error;
    }
}


/*========*/
/* INSERT */
/*========*/
/**
 * Insert a new vault for a user, with the digest of its bytes.
 * The vaults of the user are counted, weighed and the new one is inserted in one transaction, on the vaults
 * of the user locked: two uploads sent at the same time cannot both pass a limit.
 * @param vaultInsert The vault to insert.
 * @returns The newly created Vault object, without its bytes.
 * @throws AppError 403 if the user already has too many vaults, 507 if the vaults of the user would weigh
 * too much, 409 if the user already has a vault with this name, or if there is an issue inserting the vault.
 */
export async function insertVault(vaultInsert: VaultInsert): Promise<Vault> {
    try {
        const vaultRow = { ...vaultInsert, ...digestContent(vaultInsert.content) };

        const vault = await Database.transaction(async (execute): Promise<Vault> => {
            await VaultsRepository.lockVaultsOfUser(execute, vaultInsert.user_id);
            await checkVaultsCount(execute, vaultInsert.user_id);
            await checkAccountStorage(execute, vaultInsert.user_id, vaultRow.size_bytes);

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
 * Replace the bytes of a vault of a user, if the client is up to date: the bytes it last saw, named by their
 * SHA-256, must still be the ones of the vault. Their version could not tell it: a database restored from a
 * backup gives a version number again, to other bytes, which the client would overwrite without ever seeing them.
 * The previous bytes are not kept and the version of the vault grows by one. A client that is not up to date
 * gets the current vault back instead, to synchronize before trying again.
 * Everything happens in one transaction, on a locked vault: two devices cannot update it at the same time.
 * The vaults of the user are locked first, like for a creation: two uploads cannot both pass the storage limit.
 * @param vaultContentUpdate The vault to update, with its new bytes and the SHA-256 of the bytes the client last saw.
 * @returns The updated Vault object, or the current one when the client was not up to date (conflict).
 * @throws AppError 404 if the user has no vault with this ID, 507 if the vaults of the user would weigh too much,
 * or if there is an issue updating the vault.
 */
export async function updateVaultContent(vaultContentUpdate: VaultContentUpdate): Promise<VaultContentUpdateResult> {
    try {
        const { expected_content_sha256, ...vaultContent } = vaultContentUpdate;
        const digest = digestContent(vaultContent.content);

        const result = await Database.transaction(async (execute): Promise<VaultContentUpdateResult> => {
            await VaultsRepository.lockVaultsOfUser(execute, vaultContent.user_id);
            const currentVault = await VaultsRepository.selectVaultForUpdate(execute, vaultContent.user_id, vaultContent.id);
            if (currentVault.content_sha256 !== expected_content_sha256) return { conflict: true, vault: currentVault };

            await checkAccountStorage(execute, vaultContent.user_id, digest.size_bytes - currentVault.size_bytes);
            const updatedVault = await VaultsRepository.updateVaultContent(execute, { ...vaultContent, ...digest });

            return { conflict: false, vault: updatedVault };
        });

        return { conflict: result.conflict, vault: VaultsSchema.parse(result.vault) };
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vault", 500) : error;
    }
}


/*========*/
/* DELETE */
/*========*/
/**
 * Delete a vault of a user, for good: nothing of it is kept, and nothing can restore it.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault to delete.
 * @returns The deleted Vault object, without its bytes.
 * @throws AppError 404 if the user has no vault with this ID, or if there is an issue deleting the vault.
 */
export async function deleteVault(userId: number, vaultId: string): Promise<Vault> {
    try {
        const vault = await VaultsRepository.deleteVault(userId, vaultId);
        return VaultsSchema.parse(vault);
    } catch (error) {
        throw (error instanceof ZodError) ? new AppError("Failed to parse vault (vault deleted successfully)", 500) : error;
    }
}



/**
 * Delete for good every vault of a user: the user deletes the account. The vaults of the user are locked
 * first: a vault created at the same time, by another device, cannot outlive the deletion.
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



/*===========*/
/* UTILITIES */
/*===========*/
/**
 * Check that a user can have one more vault.
 * @param execute The executor of the transaction creating the vault, which locked the vaults of the user.
 * @param userId The ID of the user.
 * @throws AppError 403 if the user already has MAX_VAULTS_PER_USER vaults.
 */
async function checkVaultsCount(execute: QueryExecutor, userId: number): Promise<void> {
    const vaultsCount = await VaultsRepository.countVaults(execute, userId);
    if (vaultsCount < MAX_VAULTS_PER_USER) return;

    throw new AppError(`A user cannot have more than ${MAX_VAULTS_PER_USER} vaults`, 403);
}

/**
 * Check that the vaults of a user can weigh more bytes, without going over MAX_ACCOUNT_STORAGE_BYTES.
 * An upload that adds no byte always passes: a user who is over a limit that was lowered can still
 * synchronize the vaults that do not grow, and delete some to get under the limit again.
 * @param execute The executor of the transaction storing the bytes, which locked the vaults of the user.
 * @param userId The ID of the user.
 * @param addedBytes The bytes the upload adds to the account: the size of a new vault, or the difference
 * between the new bytes of a vault and the ones they replace.
 * @throws AppError 507 if the vaults of the user would weigh more than the limit.
 */
async function checkAccountStorage(execute: QueryExecutor, userId: number, addedBytes: number): Promise<void> {
    if (addedBytes <= 0) return;

    const storedBytes = await VaultsRepository.sumVaultsSizeBytes(execute, userId);
    if (storedBytes + addedBytes <= MAX_ACCOUNT_STORAGE_BYTES) return;

    throw new AppError(`The vaults of a user cannot weigh more than ${MAX_ACCOUNT_STORAGE_BYTES / BYTES_PER_MEBIBYTE} MiB in total`, 507);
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
 * The client compares the SHA-256 with the one of its own file to know whether it must download the vault,
 * and sends it back in If-Match to name the bytes its update replaces.
 * @param content The bytes of the vault
 * @returns The digest of the bytes
 */
function digestContent(content: Buffer): VaultContentDigest {
    return {
        size_bytes: content.length,
        content_sha256: createHash('sha256').update(content).digest('hex'),
    };
}

