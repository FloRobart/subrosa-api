import { AppError } from '../../../src/core/models/AppError.model';
import { Database, QueryExecutor, UniqueViolationError } from '../../../src/core/models/Database.model';
import * as VaultsRepository from '../../../src/modules/vaults/vaults.repository';



const USER_ID = 42;
const VAULT_ID = '0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d';
const VAULT_NAME = 'subrosa_keepass_2026-11-09_16-30-12.kdbx';

/* An envelope sealed by the application: its magic bytes, its version, then 60 opaque bytes */
const VAULT_CONTENT = Buffer.from([0x53, 0x52, 0x56, 0x45, 0x02, ...new Array(60).fill(0x5A)]);
const VAULT_CONTENT_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';



/**
 * Vaults repository tests: a user only reaches its own vaults, and a deleted vault is deleted for good.
 */
describe('Vaults repository tests', () => {
    let executeMock: jest.SpyInstance;


    beforeEach(() => {
        executeMock = jest.spyOn(Database, 'execute').mockResolvedValue([{ id: VAULT_ID, user_id: USER_ID, name: VAULT_NAME }]);
    });


    afterEach(() => {
        jest.restoreAllMocks();
    });


    it('Selects only the vaults of the user', async () => {
        await VaultsRepository.selectVaults(USER_ID);

        expect(executeMock).toHaveBeenCalledWith({ text: expect.stringContaining('FROM vaults WHERE user_id = $1 ORDER BY name'), values: [USER_ID] });
    });


    it('Selects a vault only if it belongs to the user', async () => {
        await VaultsRepository.selectVault(USER_ID, VAULT_ID);

        expect(executeMock).toHaveBeenCalledWith({ text: expect.stringContaining('FROM vaults WHERE id = $1 AND user_id = $2;'), values: [VAULT_ID, USER_ID] });
    });


    it('Never reads a column of the retention delay nor the table of the revisions, which are gone', async () => {
        const transactionExecute = buildTransactionExecute([{ id: VAULT_ID, vaults_count: '1', total_size_bytes: '1' }]);
        const vaultRow = { user_id: USER_ID, name: VAULT_NAME, content: VAULT_CONTENT, content_sha256: VAULT_CONTENT_SHA256, size_bytes: VAULT_CONTENT.length };

        await VaultsRepository.selectVaults(USER_ID);
        await VaultsRepository.selectVault(USER_ID, VAULT_ID);
        await VaultsRepository.selectVaultContentChunk(USER_ID, VAULT_ID, 3, 0, 512);
        await VaultsRepository.updateVault({ id: VAULT_ID, user_id: USER_ID, name: VAULT_NAME });
        await VaultsRepository.deleteVault(USER_ID, VAULT_ID);
        await VaultsRepository.selectVaultForUpdate(transactionExecute, USER_ID, VAULT_ID);
        await VaultsRepository.countVaults(transactionExecute, USER_ID);
        await VaultsRepository.sumVaultsSizeBytes(transactionExecute, USER_ID);
        await VaultsRepository.insertVault(transactionExecute, vaultRow);
        await VaultsRepository.updateVaultContent(transactionExecute, { ...vaultRow, id: VAULT_ID });
        await VaultsRepository.deleteVaults(transactionExecute, USER_ID);

        const queries = [...executeMock.mock.calls, ...transactionExecute.mock.calls].map(([query]) => query.text);
        expect(queries).toHaveLength(11);
        for (const query of queries) {
            expect(query).not.toContain('deleted_at');
            expect(query).not.toContain('vault_revisions');
        }
    });


    it('Reads a chunk of the bytes of a vault of the user, only at the version of its metadata', async () => {
        executeMock.mockResolvedValue([{ chunk: VAULT_CONTENT }]);

        const chunk = await VaultsRepository.selectVaultContentChunk(USER_ID, VAULT_ID, 3, 1024, 512);

        expect(executeMock).toHaveBeenCalledWith({
            text: expect.stringContaining('substring(content FROM $4 FOR $5) AS chunk FROM vaults WHERE id = $1 AND user_id = $2 AND version = $3;'),
            /* substring() counts the positions from 1 */
            values: [VAULT_ID, USER_ID, 3, 1025, 512],
        });
        expect(chunk).toEqual(VAULT_CONTENT);
    });


    it('Reads no chunk once the vault changed or was deleted', async () => {
        executeMock.mockResolvedValue([]);

        expect(await VaultsRepository.selectVaultContentChunk(USER_ID, VAULT_ID, 3, 0, 512)).toBeNull();
    });


    it('Counts the vaults of the user, as a number, in the transaction', async () => {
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


    it('Sums the size of the vaults of the user, as a number, in the transaction', async () => {
        const transactionExecute = buildTransactionExecute([{ total_size_bytes: '67108864' }]);

        const totalSizeBytes = await VaultsRepository.sumVaultsSizeBytes(transactionExecute, USER_ID);

        expect(transactionExecute).toHaveBeenCalledWith({ text: 'SELECT COALESCE(SUM(size_bytes), 0) AS total_size_bytes FROM vaults WHERE user_id = $1;', values: [USER_ID] });
        expect(totalSizeBytes).toBe(64 * 1024 * 1024);
        expect(executeMock).not.toHaveBeenCalled();
    });


    it('Deletes for good every vault of the user, in the transaction', async () => {
        const transactionExecute = buildTransactionExecute([{ id: VAULT_ID }]);

        const deletedVaults = await VaultsRepository.deleteVaults(transactionExecute, USER_ID);

        const query = (transactionExecute as jest.Mock).mock.calls[0][0];
        expect(query.text).toContain('DELETE FROM vaults WHERE user_id = $1 RETURNING');
        expect(query.values).toEqual([USER_ID]);
        expect(deletedVaults).toEqual([{ id: VAULT_ID }]);
        expect(executeMock).not.toHaveBeenCalled();
    });


    it('Renames a vault only if it belongs to the user', async () => {
        await VaultsRepository.updateVault({ id: VAULT_ID, user_id: USER_ID, name: VAULT_NAME });

        expect(executeMock).toHaveBeenCalledWith({ text: expect.stringContaining('UPDATE vaults SET name = $1 WHERE id = $2 AND user_id = $3 RETURNING'), values: [VAULT_NAME, VAULT_ID, USER_ID] });
    });


    it('Deletes the row of a vault for good, only if it belongs to the user', async () => {
        await VaultsRepository.deleteVault(USER_ID, VAULT_ID);

        const query = executeMock.mock.calls[0][0];
        expect(query.text).toContain('DELETE FROM vaults WHERE id = $1 AND user_id = $2 RETURNING');
        expect(query.values).toEqual([VAULT_ID, USER_ID]);
    });


    it('Answers 404 when the user has no such vault', async () => {
        executeMock.mockResolvedValue([]);

        await expect(VaultsRepository.selectVault(USER_ID, VAULT_ID)).rejects.toMatchObject({ httpStatus: 404 });
        await expect(VaultsRepository.updateVault({ id: VAULT_ID, user_id: USER_ID, name: VAULT_NAME })).rejects.toMatchObject({ httpStatus: 404 });
        await expect(VaultsRepository.deleteVault(USER_ID, VAULT_ID)).rejects.toMatchObject({ httpStatus: 404 });
    });


    it('Answers 409 when the user already has a vault with the name', async () => {
        executeMock.mockRejectedValue(new UniqueViolationError());
        const transactionExecute = jest.fn().mockRejectedValue(new UniqueViolationError()) as jest.Mock & QueryExecutor;
        const vaultInsert = { user_id: USER_ID, name: VAULT_NAME, content: VAULT_CONTENT, content_sha256: VAULT_CONTENT_SHA256, size_bytes: VAULT_CONTENT.length };

        await expect(VaultsRepository.insertVault(transactionExecute, vaultInsert)).rejects.toBeInstanceOf(AppError);
        await expect(VaultsRepository.insertVault(transactionExecute, vaultInsert)).rejects.toMatchObject({ httpStatus: 409 });
        await expect(VaultsRepository.updateVault({ id: VAULT_ID, user_id: USER_ID, name: VAULT_NAME })).rejects.toMatchObject({ httpStatus: 409 });
    });


    it('Inserts a vault in the transaction', async () => {
        const transactionExecute = buildTransactionExecute([{ id: VAULT_ID, user_id: USER_ID, name: VAULT_NAME }]);
        const vaultInsert = { user_id: USER_ID, name: VAULT_NAME, content: VAULT_CONTENT, content_sha256: VAULT_CONTENT_SHA256, size_bytes: VAULT_CONTENT.length };

        await VaultsRepository.insertVault(transactionExecute, vaultInsert);

        expect(transactionExecute).toHaveBeenCalledWith({ text: expect.stringContaining('INSERT INTO vaults'), values: [USER_ID, VAULT_NAME, VAULT_CONTENT, VAULT_CONTENT_SHA256, VAULT_CONTENT.length] });
        expect(executeMock).not.toHaveBeenCalled();
    });


    it('Locks the vault for the update only if it belongs to the user, without reading its bytes, in the transaction', async () => {
        const transactionExecute = buildTransactionExecute([{ id: VAULT_ID, user_id: USER_ID, version: 2 }]);

        await VaultsRepository.selectVaultForUpdate(transactionExecute, USER_ID, VAULT_ID);

        const query = transactionExecute.mock.calls[0][0];
        expect(query.text).toContain('WHERE id = $1 AND user_id = $2 FOR UPDATE');
        expect(query.text).not.toContain('content FROM');
        expect(query.values).toEqual([VAULT_ID, USER_ID]);
        expect(executeMock).not.toHaveBeenCalled();
    });


    it('Replaces the bytes of a vault only if it belongs to the user, in the transaction', async () => {
        const transactionExecute = buildTransactionExecute([{ id: VAULT_ID, user_id: USER_ID, version: 2 }]);
        const vaultContent = { id: VAULT_ID, user_id: USER_ID, content: VAULT_CONTENT, content_sha256: VAULT_CONTENT_SHA256, size_bytes: VAULT_CONTENT.length };

        await VaultsRepository.updateVaultContent(transactionExecute, vaultContent);

        const query = transactionExecute.mock.calls[0][0];
        expect(query.text).toContain('version = version + 1 WHERE id = $4 AND user_id = $5 RETURNING');
        expect(query.values.slice(-2)).toEqual([VAULT_ID, USER_ID]);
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
