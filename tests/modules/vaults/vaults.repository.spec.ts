import { AppError } from '../../../src/core/models/AppError.model';
import { Database, QueryExecutor, UniqueViolationError } from '../../../src/core/models/Database.model';
import * as VaultsRepository from '../../../src/modules/vaults/vaults.repository';



const USER_ID = 42;
const VAULT_ID = '0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d';
const REVISION_ID = 7;
const VAULT_NAME = 'subrosa_keepass_2026-11-09_16-30-12.kdbx';
const RETENTION_DAYS = 30;

/* An envelope sealed by the application: its magic bytes, its version, then 60 opaque bytes */
const VAULT_CONTENT = Buffer.from([0x53, 0x52, 0x56, 0x45, 0x01, ...new Array(60).fill(0x5A)]);
const VAULT_CONTENT_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';



/**
 * Vaults repository tests: a user only reaches its own vaults, and never a deleted one.
 */
describe('Vaults repository tests', () => {
    let executeMock: jest.SpyInstance;


    beforeEach(() => {
        executeMock = jest.spyOn(Database, 'execute').mockResolvedValue([{ id: VAULT_ID, user_id: USER_ID, name: VAULT_NAME }]);
    });


    afterEach(() => {
        jest.restoreAllMocks();
    });


    it('Selects only the vaults of the user that are not deleted', async () => {
        await VaultsRepository.selectVaults(USER_ID);

        expect(executeMock).toHaveBeenCalledWith({ text: expect.stringContaining('WHERE user_id = $1 AND deleted_at IS NULL'), values: [USER_ID] });
    });


    it('Selects a vault only if it belongs to the user and is not deleted', async () => {
        await VaultsRepository.selectVault(USER_ID, VAULT_ID);

        expect(executeMock).toHaveBeenCalledWith({ text: expect.stringContaining('WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL'), values: [VAULT_ID, USER_ID] });
    });


    it('Reads a chunk of the bytes of a vault of the user, only at the version of its metadata', async () => {
        executeMock.mockResolvedValue([{ chunk: VAULT_CONTENT }]);

        const chunk = await VaultsRepository.selectVaultContentChunk(USER_ID, VAULT_ID, 3, 1024, 512);

        expect(executeMock).toHaveBeenCalledWith({
            text: expect.stringContaining('substring(content FROM $4 FOR $5) AS chunk FROM vaults WHERE id = $1 AND user_id = $2 AND version = $3 AND deleted_at IS NULL'),
            /* substring() counts the positions from 1 */
            values: [VAULT_ID, USER_ID, 3, 1025, 512],
        });
        expect(chunk).toEqual(VAULT_CONTENT);
    });


    it('Reads no chunk once the vault changed or was deleted', async () => {
        executeMock.mockResolvedValue([]);

        expect(await VaultsRepository.selectVaultContentChunk(USER_ID, VAULT_ID, 3, 0, 512)).toBeNull();
    });


    it('Counts every vault of the user, the deleted ones included, as a number, in the transaction', async () => {
        const transactionExecute = buildTransactionExecute([{ vaults_count: '12' }]);

        const vaultsCount = await VaultsRepository.countVaults(transactionExecute, USER_ID);

        expect(transactionExecute).toHaveBeenCalledWith({ text: 'SELECT COUNT(*) AS vaults_count FROM vaults WHERE user_id = $1;', values: [USER_ID] });
        expect(vaultsCount).toBe(12);
        expect(executeMock).not.toHaveBeenCalled();
    });


    it('Locks the vaults of the user until the end of the transaction', async () => {
        const transactionExecute = buildTransactionExecute([]);

        await VaultsRepository.lockVaultsOfUser(transactionExecute, USER_ID);

        expect(transactionExecute).toHaveBeenCalledWith({ text: expect.stringContaining('pg_advisory_xact_lock($1, $2)'), values: [expect.any(Number), USER_ID] });
    });


    it('Selects the revisions of a vault, and the chunks of their bytes, only if the vault belongs to the user and is not deleted', async () => {
        await VaultsRepository.selectVaultRevisions(USER_ID, VAULT_ID);
        await VaultsRepository.selectVaultRevision(USER_ID, VAULT_ID, REVISION_ID);
        await VaultsRepository.selectVaultRevisionContentChunk(USER_ID, VAULT_ID, REVISION_ID, 0, 512);

        expect(executeMock).toHaveBeenNthCalledWith(1, { text: expect.stringContaining('WHERE vaults.id = $1 AND vaults.user_id = $2 AND vaults.deleted_at IS NULL'), values: [VAULT_ID, USER_ID] });
        expect(executeMock).toHaveBeenNthCalledWith(2, { text: expect.stringContaining('WHERE vault_revisions.id = $1 AND vaults.id = $2 AND vaults.user_id = $3 AND vaults.deleted_at IS NULL'), values: [REVISION_ID, VAULT_ID, USER_ID] });
        expect(executeMock).toHaveBeenNthCalledWith(3, { text: expect.stringContaining('WHERE vault_revisions.id = $1 AND vaults.id = $2 AND vaults.user_id = $3 AND vaults.deleted_at IS NULL'), values: [REVISION_ID, VAULT_ID, USER_ID, 1, 512] });
    });


    it('Deletes for good every vault of the user, the deleted ones included, in the transaction', async () => {
        const transactionExecute = buildTransactionExecute([{ id: VAULT_ID }]);

        const deletedVaults = await VaultsRepository.deleteVaults(transactionExecute, USER_ID);

        const query = (transactionExecute as jest.Mock).mock.calls[0][0];
        expect(query.text).toContain('DELETE FROM vaults WHERE user_id = $1 RETURNING');
        expect(query.text).not.toContain('deleted_at IS');
        expect(query.values).toEqual([USER_ID]);
        expect(deletedVaults).toEqual([{ id: VAULT_ID }]);
        expect(executeMock).not.toHaveBeenCalled();
    });


    it('Renames a vault only if it belongs to the user and is not deleted', async () => {
        await VaultsRepository.updateVault({ id: VAULT_ID, user_id: USER_ID, name: VAULT_NAME });

        expect(executeMock).toHaveBeenCalledWith({ text: expect.stringContaining('WHERE id = $2 AND user_id = $3 AND deleted_at IS NULL'), values: [VAULT_NAME, VAULT_ID, USER_ID] });
    });


    it('Marks a vault as deleted, without deleting its row, only if it belongs to the user', async () => {
        await VaultsRepository.deleteVault(USER_ID, VAULT_ID);

        const query = executeMock.mock.calls[0][0];
        expect(query.text).toContain('UPDATE vaults SET deleted_at = CURRENT_TIMESTAMP WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL');
        expect(query.text).not.toContain('DELETE');
        expect(query.values).toEqual([VAULT_ID, USER_ID]);
    });


    it('Restores a deleted vault only if it belongs to the user and its retention delay is not over', async () => {
        await VaultsRepository.restoreVault(USER_ID, VAULT_ID, RETENTION_DAYS);

        const query = executeMock.mock.calls[0][0];
        expect(query.text).toContain('UPDATE vaults SET deleted_at = NULL WHERE id = $1 AND user_id = $2 AND deleted_at IS NOT NULL AND deleted_at > CURRENT_TIMESTAMP - make_interval(days => $3)');
        expect(query.values).toEqual([VAULT_ID, USER_ID, RETENTION_DAYS]);
    });


    it('Deletes for good only the vaults of the user whose retention delay is over', async () => {
        const transactionExecute = buildTransactionExecute([]);

        await VaultsRepository.purgeExpiredVaults(transactionExecute, USER_ID, RETENTION_DAYS);

        expect(transactionExecute).toHaveBeenCalledWith({
            text: 'DELETE FROM vaults WHERE user_id = $1 AND deleted_at IS NOT NULL AND deleted_at <= CURRENT_TIMESTAMP - make_interval(days => $2);',
            values: [USER_ID, RETENTION_DAYS],
        });
    });


    it('Deletes for good the vaults of every user whose retention delay is over, and counts them', async () => {
        executeMock.mockResolvedValue([{ id: VAULT_ID }, { id: 'another-vault' }]);

        const purgedVaultsCount = await VaultsRepository.purgeExpiredVaultsOfAllUsers(RETENTION_DAYS);

        expect(executeMock).toHaveBeenCalledWith({
            text: 'DELETE FROM vaults WHERE deleted_at IS NOT NULL AND deleted_at <= CURRENT_TIMESTAMP - make_interval(days => $1) RETURNING id;',
            values: [RETENTION_DAYS],
        });
        expect(purgedVaultsCount).toBe(2);
    });


    it('Deletes for good the deleted vaults of the user that were deleted first, as many as asked at most', async () => {
        const transactionExecute = buildTransactionExecute([{ id: VAULT_ID }]);

        const purgedVaultsCount = await VaultsRepository.purgeOldestDeletedVaults(transactionExecute, USER_ID, 2);

        expect(transactionExecute).toHaveBeenCalledWith({
            text: 'DELETE FROM vaults WHERE id IN (SELECT id FROM vaults WHERE user_id = $1 AND deleted_at IS NOT NULL ORDER BY deleted_at ASC LIMIT $2) RETURNING id;',
            values: [USER_ID, 2],
        });
        expect(purgedVaultsCount).toBe(1);
        expect(executeMock).not.toHaveBeenCalled();
    });


    it('Answers 404 when the user has no such vault', async () => {
        executeMock.mockResolvedValue([]);

        await expect(VaultsRepository.selectVault(USER_ID, VAULT_ID)).rejects.toMatchObject({ httpStatus: 404 });
        await expect(VaultsRepository.updateVault({ id: VAULT_ID, user_id: USER_ID, name: VAULT_NAME })).rejects.toMatchObject({ httpStatus: 404 });
        await expect(VaultsRepository.deleteVault(USER_ID, VAULT_ID)).rejects.toMatchObject({ httpStatus: 404 });
        await expect(VaultsRepository.restoreVault(USER_ID, VAULT_ID, RETENTION_DAYS)).rejects.toMatchObject({ httpStatus: 404 });
    });


    it('Answers 409 when the user already has a vault with the name', async () => {
        executeMock.mockRejectedValue(new UniqueViolationError());
        const transactionExecute = jest.fn().mockRejectedValue(new UniqueViolationError()) as jest.Mock & QueryExecutor;
        const vaultInsert = { user_id: USER_ID, name: VAULT_NAME, content: VAULT_CONTENT, content_sha256: VAULT_CONTENT_SHA256, size_bytes: VAULT_CONTENT.length };

        await expect(VaultsRepository.insertVault(transactionExecute, vaultInsert)).rejects.toBeInstanceOf(AppError);
        await expect(VaultsRepository.insertVault(transactionExecute, vaultInsert)).rejects.toMatchObject({ httpStatus: 409 });
        await expect(VaultsRepository.updateVault({ id: VAULT_ID, user_id: USER_ID, name: VAULT_NAME })).rejects.toMatchObject({ httpStatus: 409 });
        await expect(VaultsRepository.restoreVault(USER_ID, VAULT_ID, RETENTION_DAYS)).rejects.toMatchObject({ httpStatus: 409 });
    });


    it('Inserts a vault in the transaction', async () => {
        const transactionExecute = buildTransactionExecute([{ id: VAULT_ID, user_id: USER_ID, name: VAULT_NAME }]);
        const vaultInsert = { user_id: USER_ID, name: VAULT_NAME, content: VAULT_CONTENT, content_sha256: VAULT_CONTENT_SHA256, size_bytes: VAULT_CONTENT.length };

        await VaultsRepository.insertVault(transactionExecute, vaultInsert);

        expect(transactionExecute).toHaveBeenCalledWith({ text: expect.stringContaining('INSERT INTO vaults'), values: [USER_ID, VAULT_NAME, VAULT_CONTENT, VAULT_CONTENT_SHA256, VAULT_CONTENT.length] });
        expect(executeMock).not.toHaveBeenCalled();
    });


    it('Locks the vault for the update only if it belongs to the user and is not deleted, without reading its bytes, in the transaction', async () => {
        const transactionExecute = buildTransactionExecute([{ id: VAULT_ID, user_id: USER_ID, version: 2 }]);

        await VaultsRepository.selectVaultForUpdate(transactionExecute, USER_ID, VAULT_ID);

        const query = transactionExecute.mock.calls[0][0];
        expect(query.text).toContain('WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL FOR UPDATE');
        expect(query.text).not.toContain('content FROM');
        expect(query.values).toEqual([VAULT_ID, USER_ID]);
        expect(executeMock).not.toHaveBeenCalled();
    });


    it('Archives the current bytes of a vault inside the database, in the transaction', async () => {
        const transactionExecute = buildTransactionExecute([]);

        await VaultsRepository.archiveVaultContent(transactionExecute, VAULT_ID);

        expect(transactionExecute).toHaveBeenCalledWith({
            text: 'INSERT INTO vault_revisions (vault_id, version, content, content_sha256, size_bytes) SELECT id, version, content, content_sha256, size_bytes FROM vaults WHERE id = $1;',
            values: [VAULT_ID],
        });
        expect(executeMock).not.toHaveBeenCalled();
    });


    it('Replaces the bytes of a vault only if it belongs to the user and is not deleted, in the transaction', async () => {
        const transactionExecute = buildTransactionExecute([{ id: VAULT_ID, user_id: USER_ID, version: 2 }]);
        const vaultContent = { id: VAULT_ID, user_id: USER_ID, content: VAULT_CONTENT, content_sha256: VAULT_CONTENT_SHA256, size_bytes: VAULT_CONTENT.length };

        await VaultsRepository.updateVaultContent(transactionExecute, vaultContent);

        const query = transactionExecute.mock.calls[0][0];
        expect(query.text).toContain('version = version + 1 WHERE id = $4 AND user_id = $5 AND deleted_at IS NULL');
        expect(query.values.slice(-2)).toEqual([VAULT_ID, USER_ID]);
    });


    it('Keeps only the most recent revisions of a vault, in the transaction', async () => {
        const transactionExecute = buildTransactionExecute([]);

        await VaultsRepository.deleteVaultRevisionsBeyond(transactionExecute, VAULT_ID, 10);

        expect(transactionExecute).toHaveBeenCalledWith({ text: expect.stringContaining('ORDER BY version DESC LIMIT $2'), values: [VAULT_ID, 10] });
    });
});



/*=========*/
/* HELPERS */
/*=========*/
/**
 * Builds the executor of a transaction, answering the given rows to every query.
 * @param rows The rows answered
 * @returns The mocked executor
 */
function buildTransactionExecute(rows: object[]): jest.Mock & QueryExecutor {
    return jest.fn().mockResolvedValue(rows) as jest.Mock & QueryExecutor;
}
