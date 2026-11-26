import { AppError } from "../../core/models/AppError.model";
import { Database, QueryExecutor, UniqueViolationError } from "../../core/models/Database.model";
import { Vault, VaultContentUpdateRow, VaultInsertRow, VaultUpdate } from "./vaults.types";



/* Columns describing a vault: its bytes are only read by the content routes, which name them */
const VAULT_METADATA_COLUMNS = "id, user_id, name, size_bytes, content_sha256, version, created_at, updated_at";

/* Both the creation and the renaming of a vault can break the unique index on (user_id, name) */
const DUPLICATE_NAME_MESSAGE = "A vault with this name already exists";

/* First key of the advisory lock taken on the vaults of a user, the second one being the id of the user.
   Every advisory lock of the database has two keys: this one names "the vaults of a user" */
const VAULTS_OF_USER_LOCK_KEY = 1;



/*========*/
/* SELECT */
/*========*/
/**
 * Get all vaults of a user, without their bytes.
 * @param userId The ID of the user.
 * @returns An array of Vault objects, sorted by name.
 * @throws AppError if there is an issue retrieving the vaults.
 */
export async function selectVaults(userId: number): Promise<Vault[]> {
    try {
        const query = `SELECT ${VAULT_METADATA_COLUMNS} FROM vaults WHERE user_id = $1 ORDER BY name;`;
        const values = [userId];

        return await Database.execute<Vault>({ text: query, values });
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to retrieve vaults", 500);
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
        const query = `SELECT ${VAULT_METADATA_COLUMNS} FROM vaults WHERE id = $1 AND user_id = $2;`;
        const values = [vaultId, userId];

        const rows = await Database.execute<Vault>({ text: query, values });
        if (rows.length === 0) { throw new AppError("No vault found", 404); }

        return rows[0];
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to retrieve vault", 500);
    }
}

/**
 * Get a chunk of the bytes of a vault of a user, as long as the vault is still at the given version.
 * The bytes are read by chunks: node-postgres reads a BYTEA as hexadecimal text, twice its size, so a
 * whole vault would weigh several times its size in the memory of the API. The version makes every chunk
 * come from the same bytes: a vault updated or deleted during a download is not found any more.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault.
 * @param version The version of the vault whose bytes are read.
 * @param offset The position of the first byte of the chunk, from 0.
 * @param length The number of bytes of the chunk.
 * @returns The bytes of the chunk, or null if the vault is not found at this version.
 * @throws AppError if there is an issue retrieving the bytes.
 */
export async function selectVaultContentChunk(userId: number, vaultId: string, version: number, offset: number, length: number): Promise<Buffer | null> {
    try {
        const query = "SELECT substring(content FROM $4 FOR $5) AS chunk FROM vaults WHERE id = $1 AND user_id = $2 AND version = $3;";
        const values = [vaultId, userId, version, toPostgresPosition(offset), length];

        const rows = await Database.execute<{ chunk: Buffer }>({ text: query, values });
        return rows[0]?.chunk ?? null;
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to retrieve vault content", 500);
    }
}

/**
 * Get a vault of a user, without its bytes, locked until the end of the transaction: no other transaction
 * can change it before the new bytes are stored. The previous bytes stay in the database: only the new ones
 * go through the memory of the API.
 * @param execute The executor of the transaction.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault.
 * @returns The Vault object.
 * @throws AppError 404 if the user has no vault with this ID, or if there is an issue retrieving the vault.
 */
export async function selectVaultForUpdate(execute: QueryExecutor, userId: number, vaultId: string): Promise<Vault> {
    try {
        const query = `SELECT ${VAULT_METADATA_COLUMNS} FROM vaults WHERE id = $1 AND user_id = $2 FOR UPDATE;`;
        const values = [vaultId, userId];

        const rows = await execute<Vault>({ text: query, values });
        if (rows.length === 0) { throw new AppError("No vault found", 404); }

        return rows[0];
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to retrieve vault content", 500);
    }
}

/**
 * Lock the vaults of a user until the end of the transaction: no other transaction can count, weigh, create
 * or fill the vaults of this user before this one ends. The lock is advisory: it stops nothing but the other
 * transactions taking the same lock, which every upload and the deletion of every vault always do.
 * @param execute The executor of the transaction.
 * @param userId The ID of the user.
 * @throws AppError if there is an issue taking the lock.
 */
export async function lockVaultsOfUser(execute: QueryExecutor, userId: number): Promise<void> {
    try {
        const query = "SELECT pg_advisory_xact_lock($1, $2);";
        const values = [VAULTS_OF_USER_LOCK_KEY, userId];

        await execute({ text: query, values });
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to lock the vaults of the user", 500);
    }
}

/**
 * Count the vaults of a user.
 * @param execute The executor of the transaction.
 * @param userId The ID of the user.
 * @returns The number of vaults of the user.
 * @throws AppError if there is an issue counting the vaults.
 */
export async function countVaults(execute: QueryExecutor, userId: number): Promise<number> {
    try {
        const query = "SELECT COUNT(*) AS vaults_count FROM vaults WHERE user_id = $1;";

        const rows = await execute<{ vaults_count: string }>({ text: query, values: [userId] });

        /* PostgreSQL counts with a bigint, which the driver returns as a string */
        return Number(rows[0].vaults_count);
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to count vaults", 500);
    }
}

/**
 * Sum the size of the bytes of every vault of a user: what the account weighs on the server.
 * @param execute The executor of the transaction, which locked the vaults of the user (see lockVaultsOfUser).
 * @param userId The ID of the user.
 * @returns The number of bytes of the vaults of the user, 0 when the user has no vault.
 * @throws AppError if there is an issue weighing the vaults.
 */
export async function sumVaultsSizeBytes(execute: QueryExecutor, userId: number): Promise<number> {
    try {
        const query = "SELECT COALESCE(SUM(size_bytes), 0) AS total_size_bytes FROM vaults WHERE user_id = $1;";

        const rows = await execute<{ total_size_bytes: string }>({ text: query, values: [userId] });

        /* PostgreSQL sums integers into a bigint, which the driver returns as a string */
        return Number(rows[0].total_size_bytes);
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to weigh the vaults of the user", 500);
    }
}


/*========*/
/* INSERT */
/*========*/
/**
 * Insert a new vault for a user, in the transaction checking the number and the weight of its vaults.
 * @param execute The executor of the transaction.
 * @param vault The vault to insert, with the digest of its bytes.
 * @returns The newly created Vault object, without its bytes.
 * @throws AppError 409 if the user already has a vault with this name, or if there is an issue inserting the vault.
 */
export async function insertVault(execute: QueryExecutor, vault: VaultInsertRow): Promise<Vault> {
    try {
        const query = `INSERT INTO vaults (user_id, name, content, content_sha256, size_bytes) VALUES ($1, $2, $3, $4, $5) RETURNING ${VAULT_METADATA_COLUMNS};`;
        const values = [vault.user_id, vault.name, vault.content, vault.content_sha256, vault.size_bytes];

        const rows = await execute<Vault>({ text: query, values });
        if (rows.length === 0) { throw new AppError("No vault inserted", 500); }

        return rows[0];
    } catch (error) {
        if (error instanceof UniqueViolationError) throw new AppError(DUPLICATE_NAME_MESSAGE, 409);
        throw (error instanceof AppError) ? error : new AppError("Failed to insert vault", 500);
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
        const query = `UPDATE vaults SET name = $1 WHERE id = $2 AND user_id = $3 RETURNING ${VAULT_METADATA_COLUMNS};`;
        const values = [vaultUpdate.name, vaultUpdate.id, vaultUpdate.user_id];

        const rows = await Database.execute<Vault>({ text: query, values });
        if (rows.length === 0) { throw new AppError("No vault updated", 404); }

        return rows[0];
    } catch (error) {
        if (error instanceof UniqueViolationError) throw new AppError(DUPLICATE_NAME_MESSAGE, 409);
        throw (error instanceof AppError) ? error : new AppError("Failed to update vault", 500);
    }
}

/**
 * Replace the bytes of a vault of a user, in the transaction that checked the version the client last saw.
 * The previous bytes are not kept. The version of the vault grows by one.
 * @param execute The executor of the transaction.
 * @param vaultContent The vault to update, with its new bytes and their digest.
 * @returns The updated Vault object, without its bytes.
 * @throws AppError 404 if the user has no vault with this ID, or if there is an issue updating the vault.
 */
export async function updateVaultContent(execute: QueryExecutor, vaultContent: VaultContentUpdateRow): Promise<Vault> {
    try {
        const query = `UPDATE vaults SET content = $1, content_sha256 = $2, size_bytes = $3, version = version + 1 WHERE id = $4 AND user_id = $5 RETURNING ${VAULT_METADATA_COLUMNS};`;
        const values = [vaultContent.content, vaultContent.content_sha256, vaultContent.size_bytes, vaultContent.id, vaultContent.user_id];

        const rows = await execute<Vault>({ text: query, values });
        if (rows.length === 0) { throw new AppError("No vault updated", 404); }

        return rows[0];
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to update vault content", 500);
    }
}


/*========*/
/* DELETE */
/*========*/
/**
 * Delete a vault of a user, for good: nothing of it is kept.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault to delete.
 * @returns The deleted Vault object, without its bytes.
 * @throws AppError 404 if the user has no vault with this ID, or if there is an issue deleting the vault.
 */
export async function deleteVault(userId: number, vaultId: string): Promise<Vault> {
    try {
        const query = `DELETE FROM vaults WHERE id = $1 AND user_id = $2 RETURNING ${VAULT_METADATA_COLUMNS};`;
        const values = [vaultId, userId];

        const rows = await Database.execute<Vault>({ text: query, values });
        if (rows.length === 0) { throw new AppError("No vault deleted", 404); }

        return rows[0];
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to delete vault", 500);
    }
}

/**
 * Delete for good every vault of a user, when the user deletes the account.
 * @param execute The executor of the transaction, which locked the vaults of the user (see lockVaultsOfUser).
 * @param userId The ID of the user.
 * @returns The vaults deleted, without their bytes.
 * @throws AppError if there is an issue deleting the vaults.
 */
export async function deleteVaults(execute: QueryExecutor, userId: number): Promise<Vault[]> {
    try {
        const query = `DELETE FROM vaults WHERE user_id = $1 RETURNING ${VAULT_METADATA_COLUMNS};`;
        const values = [userId];

        return await execute<Vault>({ text: query, values });
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to delete the vaults of the user", 500);
    }
}



/*===========*/
/* UTILITIES */
/*===========*/
/**
 * Converts the position of a byte, counted from 0, into the position substring() of PostgreSQL expects,
 * counted from 1.
 * @param offset The position of the byte, from 0.
 * @returns The position of the byte, from 1.
 */
function toPostgresPosition(offset: number): number {
    return offset + 1;
}
