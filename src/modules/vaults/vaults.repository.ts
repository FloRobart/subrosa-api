import { AppError } from "../../core/models/AppError.model";
import { Database, QueryExecutor, UniqueViolationError } from "../../core/models/Database.model";
import { Vault, VaultContentUpdateRow, VaultInsertRow, VaultRevision, VaultRevisionWithName, VaultUpdate } from "./vaults.types";



/* Columns describing a vault: its bytes are only read by the content routes, which name them */
const VAULT_METADATA_COLUMNS = "id, user_id, name, size_bytes, content_sha256, version, deleted_at, created_at, updated_at";

/* Columns describing a revision, prefixed because the revisions are always joined with their vault */
const REVISION_METADATA_COLUMNS = "vault_revisions.id, vault_revisions.vault_id, vault_revisions.version, vault_revisions.size_bytes, vault_revisions.content_sha256, vault_revisions.created_at";

/* Both the creation and the renaming of a vault can break the unique index on (user_id, name) */
const DUPLICATE_NAME_MESSAGE = "A vault with this name already exists";

/* First key of the advisory lock taken on the vaults of a user, the second one being the id of the user.
   Every advisory lock of the database has two keys: this one names "the vaults of a user" */
const VAULTS_OF_USER_LOCK_KEY = 1;



/*========*/
/* SELECT */
/*========*/
/**
 * Get all vaults of a user, without their bytes. A deleted vault is left out.
 * @param userId The ID of the user.
 * @returns An array of Vault objects, sorted by name.
 * @throws AppError if there is an issue retrieving the vaults.
 */
export async function selectVaults(userId: number): Promise<Vault[]> {
    try {
        const query = `SELECT ${VAULT_METADATA_COLUMNS} FROM vaults WHERE user_id = $1 AND deleted_at IS NULL ORDER BY name;`;
        const values = [userId];

        return await Database.execute<Vault>({ text: query, values });
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to retrieve vaults", 500);
    }
}

/**
 * Get a vault of a user, without its bytes. A deleted vault is not found.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault.
 * @returns The Vault object.
 * @throws AppError 404 if the user has no vault with this ID, or if there is an issue retrieving the vault.
 */
export async function selectVault(userId: number, vaultId: string): Promise<Vault> {
    try {
        const query = `SELECT ${VAULT_METADATA_COLUMNS} FROM vaults WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL;`;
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
 * come from the same bytes: a vault updated during a download is not found any more.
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
        const query = "SELECT substring(content FROM $4 FOR $5) AS chunk FROM vaults WHERE id = $1 AND user_id = $2 AND version = $3 AND deleted_at IS NULL;";
        const values = [vaultId, userId, version, toPostgresPosition(offset), length];

        const rows = await Database.execute<{ chunk: Buffer }>({ text: query, values });
        return rows[0]?.chunk ?? null;
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to retrieve vault content", 500);
    }
}

/**
 * Get a vault of a user, without its bytes, locked until the end of the transaction: no other transaction
 * can change it before the new bytes are stored. A deleted vault is not found. The bytes stay in the
 * database: the revision is archived there too (see archiveVaultContent), a vault never goes through the
 * memory of the API twice for an update.
 * @param execute The executor of the transaction.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault.
 * @returns The Vault object.
 * @throws AppError 404 if the user has no vault with this ID, or if there is an issue retrieving the vault.
 */
export async function selectVaultForUpdate(execute: QueryExecutor, userId: number, vaultId: string): Promise<Vault> {
    try {
        const query = `SELECT ${VAULT_METADATA_COLUMNS} FROM vaults WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL FOR UPDATE;`;
        const values = [vaultId, userId];

        const rows = await execute<Vault>({ text: query, values });
        if (rows.length === 0) { throw new AppError("No vault found", 404); }

        return rows[0];
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to retrieve vault content", 500);
    }
}

/**
 * Lock the vaults of a user until the end of the transaction: no other transaction can count or create
 * the vaults of this user before this one ends. The lock is advisory: it stops nothing but the other
 * transactions taking the same lock, which the creation of a vault always does.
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
 * Count the vaults of a user, the deleted ones included: they keep their bytes and their revisions
 * until they are purged (see purgeOldestDeletedVaults).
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
 * Get all revisions of a vault of a user, without their bytes. The revisions of a deleted vault are left out.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault.
 * @returns An array of VaultRevision objects, from the most recent to the oldest.
 * @throws AppError if there is an issue retrieving the revisions.
 */
export async function selectVaultRevisions(userId: number, vaultId: string): Promise<VaultRevision[]> {
    try {
        const query = `SELECT ${REVISION_METADATA_COLUMNS} FROM vault_revisions JOIN vaults ON vaults.id = vault_revisions.vault_id WHERE vaults.id = $1 AND vaults.user_id = $2 AND vaults.deleted_at IS NULL ORDER BY vault_revisions.version DESC;`;
        const values = [vaultId, userId];

        return await Database.execute<VaultRevision>({ text: query, values });
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to retrieve vault revisions", 500);
    }
}

/**
 * Get a revision of a vault of a user, without its bytes, and the name of the vault. A revision of a deleted vault is not found.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault.
 * @param revisionId The ID of the revision.
 * @returns The VaultRevisionWithName object.
 * @throws AppError 404 if the user has no such revision, or if there is an issue retrieving the revision.
 */
export async function selectVaultRevision(userId: number, vaultId: string, revisionId: number): Promise<VaultRevisionWithName> {
    try {
        const query = `SELECT ${REVISION_METADATA_COLUMNS}, vaults.name FROM vault_revisions JOIN vaults ON vaults.id = vault_revisions.vault_id WHERE vault_revisions.id = $1 AND vaults.id = $2 AND vaults.user_id = $3 AND vaults.deleted_at IS NULL;`;
        const values = [revisionId, vaultId, userId];

        const rows = await Database.execute<VaultRevisionWithName>({ text: query, values });
        if (rows.length === 0) { throw new AppError("No revision found", 404); }

        return rows[0];
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to retrieve vault revision", 500);
    }
}

/**
 * Get a chunk of the bytes of a revision of a vault of a user (see selectVaultContentChunk). A revision never
 * changes: it is only deleted, with its vault or once it is too old.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault.
 * @param revisionId The ID of the revision.
 * @param offset The position of the first byte of the chunk, from 0.
 * @param length The number of bytes of the chunk.
 * @returns The bytes of the chunk, or null if the revision is not found any more.
 * @throws AppError if there is an issue retrieving the bytes.
 */
export async function selectVaultRevisionContentChunk(userId: number, vaultId: string, revisionId: number, offset: number, length: number): Promise<Buffer | null> {
    try {
        const query = "SELECT substring(vault_revisions.content FROM $4 FOR $5) AS chunk FROM vault_revisions JOIN vaults ON vaults.id = vault_revisions.vault_id WHERE vault_revisions.id = $1 AND vaults.id = $2 AND vaults.user_id = $3 AND vaults.deleted_at IS NULL;";
        const values = [revisionId, vaultId, userId, toPostgresPosition(offset), length];

        const rows = await Database.execute<{ chunk: Buffer }>({ text: query, values });
        return rows[0]?.chunk ?? null;
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to retrieve vault revision content", 500);
    }
}


/*========*/
/* INSERT */
/*========*/
/**
 * Insert a new vault for a user, in the transaction checking the number of its vaults.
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

/**
 * Archive the current bytes of a vault as a revision, in the transaction updating them. The bytes are
 * copied inside the database: they are never loaded in the memory of the API.
 * @param execute The executor of the transaction, which locked the vault (see selectVaultForUpdate).
 * @param vaultId The ID of the vault.
 * @throws AppError if there is an issue archiving the bytes.
 */
export async function archiveVaultContent(execute: QueryExecutor, vaultId: string): Promise<void> {
    try {
        const query = "INSERT INTO vault_revisions (vault_id, version, content, content_sha256, size_bytes) SELECT id, version, content, content_sha256, size_bytes FROM vaults WHERE id = $1;";
        const values = [vaultId];

        await execute({ text: query, values });
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to archive vault content", 500);
    }
}


/*========*/
/* UPDATE */
/*========*/
/**
 * Rename a vault of a user. A deleted vault is not found.
 * @param vaultUpdate The vault to rename, with its new name.
 * @returns The updated Vault object, without its bytes.
 * @throws AppError 404 if the user has no vault with this ID, 409 if the user already has a vault with this name,
 * or if there is an issue updating the vault.
 */
export async function updateVault(vaultUpdate: VaultUpdate): Promise<Vault> {
    try {
        const query = `UPDATE vaults SET name = $1 WHERE id = $2 AND user_id = $3 AND deleted_at IS NULL RETURNING ${VAULT_METADATA_COLUMNS};`;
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
 * Replace the bytes of a vault of a user, in the transaction archiving the previous ones.
 * The version of the vault grows by one. A deleted vault is not found.
 * @param execute The executor of the transaction.
 * @param vaultContent The vault to update, with its new bytes and their digest.
 * @returns The updated Vault object, without its bytes.
 * @throws AppError 404 if the user has no vault with this ID, or if there is an issue updating the vault.
 */
export async function updateVaultContent(execute: QueryExecutor, vaultContent: VaultContentUpdateRow): Promise<Vault> {
    try {
        const query = `UPDATE vaults SET content = $1, content_sha256 = $2, size_bytes = $3, version = version + 1 WHERE id = $4 AND user_id = $5 AND deleted_at IS NULL RETURNING ${VAULT_METADATA_COLUMNS};`;
        const values = [vaultContent.content, vaultContent.content_sha256, vaultContent.size_bytes, vaultContent.id, vaultContent.user_id];

        const rows = await execute<Vault>({ text: query, values });
        if (rows.length === 0) { throw new AppError("No vault updated", 404); }

        return rows[0];
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to update vault content", 500);
    }
}

/**
 * Restore a deleted vault of a user, while its retention delay is not over.
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault to restore.
 * @param retentionDays The number of days a deleted vault can be restored.
 * @returns The restored Vault object, without its bytes.
 * @throws AppError 404 if the user has no deleted vault with this ID that can still be restored, 409 if the user
 * created another vault with its name in the meantime, or if there is an issue restoring the vault.
 */
export async function restoreVault(userId: number, vaultId: string, retentionDays: number): Promise<Vault> {
    try {
        const query = `UPDATE vaults SET deleted_at = NULL WHERE id = $1 AND user_id = $2 AND deleted_at IS NOT NULL AND deleted_at > CURRENT_TIMESTAMP - make_interval(days => $3) RETURNING ${VAULT_METADATA_COLUMNS};`;
        const values = [vaultId, userId, retentionDays];

        const rows = await Database.execute<Vault>({ text: query, values });
        if (rows.length === 0) { throw new AppError("No vault restored", 404); }

        return rows[0];
    } catch (error) {
        if (error instanceof UniqueViolationError) throw new AppError(DUPLICATE_NAME_MESSAGE, 409);
        throw (error instanceof AppError) ? error : new AppError("Failed to restore vault", 500);
    }
}


/*========*/
/* DELETE */
/*========*/
/**
 * Delete a vault of a user: the vault is only marked as deleted, with its bytes and its revisions kept,
 * so that it can be restored until its retention delay is over (see purgeExpiredVaults).
 * @param userId The ID of the user.
 * @param vaultId The ID of the vault to delete.
 * @returns The deleted Vault object, without its bytes.
 * @throws AppError 404 if the user has no vault with this ID, or if there is an issue deleting the vault.
 */
export async function deleteVault(userId: number, vaultId: string): Promise<Vault> {
    try {
        const query = `UPDATE vaults SET deleted_at = CURRENT_TIMESTAMP WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL RETURNING ${VAULT_METADATA_COLUMNS};`;
        const values = [vaultId, userId];

        const rows = await Database.execute<Vault>({ text: query, values });
        if (rows.length === 0) { throw new AppError("No vault deleted", 404); }

        return rows[0];
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to delete vault", 500);
    }
}

/**
 * Delete for good every vault of a user, the deleted ones included, when the user deletes the account.
 * Their revisions are deleted by the database (ON DELETE CASCADE).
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

/**
 * Delete for good the vaults of a user whose retention delay is over. Their revisions are deleted by
 * the database (ON DELETE CASCADE).
 * @param execute The executor of the transaction, or the executor of the pool outside a transaction.
 * @param userId The ID of the user.
 * @param retentionDays The number of days a deleted vault is kept.
 * @throws AppError if there is an issue purging the vaults.
 */
export async function purgeExpiredVaults(execute: QueryExecutor, userId: number, retentionDays: number): Promise<void> {
    try {
        const query = "DELETE FROM vaults WHERE user_id = $1 AND deleted_at IS NOT NULL AND deleted_at <= CURRENT_TIMESTAMP - make_interval(days => $2);";
        const values = [userId, retentionDays];

        await execute({ text: query, values });
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to purge vaults", 500);
    }
}

/**
 * Delete for good the vaults of every user whose retention delay is over. Their revisions are deleted by
 * the database (ON DELETE CASCADE). Run at a regular interval (see purge_deleted_vaults.job.ts), so that a
 * user who never comes back does not keep a deleted vault longer than the retention delay.
 * @param retentionDays The number of days a deleted vault is kept.
 * @returns The number of vaults purged.
 * @throws AppError if there is an issue purging the vaults.
 */
export async function purgeExpiredVaultsOfAllUsers(retentionDays: number): Promise<number> {
    try {
        const query = "DELETE FROM vaults WHERE deleted_at IS NOT NULL AND deleted_at <= CURRENT_TIMESTAMP - make_interval(days => $1) RETURNING id;";
        const values = [retentionDays];

        const rows = await Database.execute<{ id: string }>({ text: query, values });
        return rows.length;
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to purge the vaults of every user", 500);
    }
}

/**
 * Delete for good the deleted vaults of a user that were deleted first, to make room for a new vault
 * when the user is at the limit. Their revisions are deleted by the database (ON DELETE CASCADE).
 * @param execute The executor of the transaction creating the vault.
 * @param userId The ID of the user.
 * @param vaultsCount The number of deleted vaults to purge, at most.
 * @returns The number of vaults purged: fewer than asked when the user has fewer deleted vaults.
 * @throws AppError if there is an issue purging the vaults.
 */
export async function purgeOldestDeletedVaults(execute: QueryExecutor, userId: number, vaultsCount: number): Promise<number> {
    try {
        const query = "DELETE FROM vaults WHERE id IN (SELECT id FROM vaults WHERE user_id = $1 AND deleted_at IS NOT NULL ORDER BY deleted_at ASC LIMIT $2) RETURNING id;";
        const values = [userId, vaultsCount];

        const rows = await execute<{ id: string }>({ text: query, values });
        return rows.length;
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to purge the oldest deleted vaults", 500);
    }
}

/**
 * Delete the oldest revisions of a vault, keeping only the most recent ones.
 * @param execute The executor of the transaction.
 * @param vaultId The ID of the vault.
 * @param keptRevisionsCount The number of revisions to keep.
 * @throws AppError if there is an issue deleting the revisions.
 */
export async function deleteVaultRevisionsBeyond(execute: QueryExecutor, vaultId: string, keptRevisionsCount: number): Promise<void> {
    try {
        const query = "DELETE FROM vault_revisions WHERE vault_id = $1 AND id NOT IN (SELECT id FROM vault_revisions WHERE vault_id = $1 ORDER BY version DESC LIMIT $2);";
        const values = [vaultId, keptRevisionsCount];

        await execute({ text: query, values });
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to delete vault revisions", 500);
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
