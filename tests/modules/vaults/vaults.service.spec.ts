import { createHash } from 'node:crypto';
import AppConfig from '../../../src/config/AppConfig';
import { AppError } from '../../../src/core/models/AppError.model';
import { Database, poolExecutor, QueryExecutor } from '../../../src/core/models/Database.model';
import * as VaultsRepository from '../../../src/modules/vaults/vaults.repository';
import { deleteVault, insertVault, restoreVault, selectVaults, updateVaultContent } from '../../../src/modules/vaults/vaults.service';
import { Vault, VaultContent, VaultContentUpdate, VaultInsert } from '../../../src/modules/vaults/vaults.types';



/* Only the rules of the service are tested: the database is replaced by mocks */
jest.mock('../../../src/modules/vaults/vaults.repository', () => ({
    selectVaults: jest.fn(),
    lockVaultsOfUser: jest.fn(),
    purgeExpiredVaults: jest.fn(),
    countVaults: jest.fn(),
    purgeOldestDeletedVaults: jest.fn(),
    insertVault: jest.fn(),
    selectVaultForUpdate: jest.fn(),
    insertVaultRevision: jest.fn(),
    updateVaultContent: jest.fn(),
    deleteVaultRevisionsBeyond: jest.fn(),
    restoreVault: jest.fn(),
    deleteVault: jest.fn(),
}));

const selectVaultsMock = VaultsRepository.selectVaults as jest.Mock;
const lockVaultsOfUserMock = VaultsRepository.lockVaultsOfUser as jest.Mock;
const purgeExpiredVaultsMock = VaultsRepository.purgeExpiredVaults as jest.Mock;
const countVaultsMock = VaultsRepository.countVaults as jest.Mock;
const purgeOldestDeletedVaultsMock = VaultsRepository.purgeOldestDeletedVaults as jest.Mock;
const insertVaultMock = VaultsRepository.insertVault as jest.Mock;
const selectVaultForUpdateMock = VaultsRepository.selectVaultForUpdate as jest.Mock;
const insertVaultRevisionMock = VaultsRepository.insertVaultRevision as jest.Mock;
const updateVaultContentMock = VaultsRepository.updateVaultContent as jest.Mock;
const deleteVaultRevisionsBeyondMock = VaultsRepository.deleteVaultRevisionsBeyond as jest.Mock;
const restoreVaultMock = VaultsRepository.restoreVault as jest.Mock;
const deleteVaultMock = VaultsRepository.deleteVault as jest.Mock;

/* Executor of the transaction, given to the repository by the service */
const transactionExecute = jest.fn() as unknown as QueryExecutor;

/* Days a deleted vault is kept, as the service reads them from the configuration */
const RETENTION_DAYS = AppConfig.vault_retention_days;

const USER_ID = 42;
const VAULT_ID = '0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d';
const VAULT_NAME = 'subrosa_keepass_2026-11-09_16-30-12.kdbx';

/* Envelopes sealed by the application: their magic bytes and version, then opaque bytes */
const ENVELOPE_MAGIC_BYTES = [0x53, 0x52, 0x56, 0x45, 0x01];
const STORED_CONTENT = Buffer.from([...ENVELOPE_MAGIC_BYTES, ...new Array(60).fill(0x01)]);
const NEW_CONTENT = Buffer.from([...ENVELOPE_MAGIC_BYTES, ...new Array(60).fill(0x02)]);



/**
 * insertVault tests: a user cannot have more than 20 vaults, checked in the transaction creating the vault,
 * the deleted vaults make room for a new one, and the server digests the bytes.
 */
describe('insertVault tests', () => {
    let transactionMock: jest.SpyInstance;


    beforeEach(() => {
        /* The transaction only runs the queries: no database is needed to test the rules of the creation */
        transactionMock = jest.spyOn(Database, 'transaction').mockImplementation((queries) => queries(transactionExecute));
    });


    afterEach(() => {
        jest.restoreAllMocks();
    });


    it('Refuses a new vault to a user who already has 20 vaults that are not deleted, inside the transaction', async () => {
        countVaultsMock.mockResolvedValue(20);
        purgeOldestDeletedVaultsMock.mockResolvedValue(0);

        const insertion = insertVault(buildVaultInsert());

        await expect(insertion).rejects.toBeInstanceOf(AppError);
        await expect(insertion).rejects.toMatchObject({ httpStatus: 403, message: 'A user cannot have more than 20 vaults' });
        expect(purgeOldestDeletedVaultsMock).toHaveBeenCalledWith(transactionExecute, USER_ID, 1);
        expect(transactionMock).toHaveBeenCalledTimes(1);
        expect(insertVaultMock).not.toHaveBeenCalled();
    });


    it('Purges the vault deleted first to make room for the new vault of a user at the limit', async () => {
        countVaultsMock.mockResolvedValue(20);
        purgeOldestDeletedVaultsMock.mockResolvedValue(1);
        insertVaultMock.mockResolvedValue(buildVault());

        const vault = await insertVault(buildVaultInsert());

        expect(purgeOldestDeletedVaultsMock).toHaveBeenCalledWith(transactionExecute, USER_ID, 1);
        expect(getCallOrder(countVaultsMock)).toBeLessThan(getCallOrder(purgeOldestDeletedVaultsMock));
        expect(getCallOrder(purgeOldestDeletedVaultsMock)).toBeLessThan(getCallOrder(insertVaultMock));
        expect(vault).toEqual(buildVault());
    });


    it('Creates the vault of a user below the limit, with the size and the SHA-256 of its bytes', async () => {
        countVaultsMock.mockResolvedValue(19);
        insertVaultMock.mockResolvedValue(buildVault());

        const vault = await insertVault(buildVaultInsert());

        expect(countVaultsMock).toHaveBeenCalledWith(transactionExecute, USER_ID);
        expect(purgeOldestDeletedVaultsMock).not.toHaveBeenCalled();
        expect(insertVaultMock).toHaveBeenCalledWith(transactionExecute, {
            user_id: USER_ID,
            name: VAULT_NAME,
            content: STORED_CONTENT,
            size_bytes: STORED_CONTENT.length,
            content_sha256: sha256Of(STORED_CONTENT),
        });
        expect(vault).toEqual(buildVault());
    });


    it('Locks the vaults of the user, purges the expired ones, then counts and inserts, all in one transaction', async () => {
        countVaultsMock.mockResolvedValue(0);
        insertVaultMock.mockResolvedValue(buildVault());

        await insertVault(buildVaultInsert());

        expect(transactionMock).toHaveBeenCalledTimes(1);
        expect(lockVaultsOfUserMock).toHaveBeenCalledWith(transactionExecute, USER_ID);
        expect(purgeExpiredVaultsMock).toHaveBeenCalledWith(transactionExecute, USER_ID, RETENTION_DAYS);
        expect(getCallOrder(lockVaultsOfUserMock)).toBeLessThan(getCallOrder(purgeExpiredVaultsMock));
        expect(getCallOrder(purgeExpiredVaultsMock)).toBeLessThan(getCallOrder(countVaultsMock));
        expect(getCallOrder(countVaultsMock)).toBeLessThan(getCallOrder(insertVaultMock));
    });
});



/**
 * updateVaultContent tests: the bytes only change when the client is up to date, in one transaction.
 */
describe('updateVaultContent tests', () => {
    let transactionMock: jest.SpyInstance;


    beforeEach(() => {
        /* The transaction only runs the queries: no database is needed to test the rules of the update */
        transactionMock = jest.spyOn(Database, 'transaction').mockImplementation((queries) => queries(transactionExecute));
    });


    afterEach(() => {
        jest.restoreAllMocks();
    });


    it('Answers a conflict with the current vault, untouched, when the client is not up to date', async () => {
        selectVaultForUpdateMock.mockResolvedValue(buildStoredVault({ version: 3 }));

        const result = await updateVaultContent(buildVaultContentUpdate({ expected_version: 2 }));

        expect(result).toEqual({ conflict: true, vault: buildVault({ version: 3 }) });
        expect(result.vault).not.toHaveProperty('content');
        expect(insertVaultRevisionMock).not.toHaveBeenCalled();
        expect(updateVaultContentMock).not.toHaveBeenCalled();
        expect(deleteVaultRevisionsBeyondMock).not.toHaveBeenCalled();
    });


    it('Archives the current bytes, stores the new ones with their digest and keeps 10 revisions when the client is up to date', async () => {
        const currentVault = buildStoredVault({ version: 3 });
        const updatedVault = buildVault({ version: 4, size_bytes: NEW_CONTENT.length, content_sha256: sha256Of(NEW_CONTENT) });
        selectVaultForUpdateMock.mockResolvedValue(currentVault);
        updateVaultContentMock.mockResolvedValue(updatedVault);

        const result = await updateVaultContent(buildVaultContentUpdate({ expected_version: 3, content: NEW_CONTENT }));

        expect(result).toEqual({ conflict: false, vault: updatedVault });
        expect(selectVaultForUpdateMock).toHaveBeenCalledWith(transactionExecute, USER_ID, VAULT_ID);
        expect(insertVaultRevisionMock).toHaveBeenCalledWith(transactionExecute, {
            vault_id: VAULT_ID,
            version: 3,
            content: STORED_CONTENT,
            content_sha256: sha256Of(STORED_CONTENT),
            size_bytes: STORED_CONTENT.length,
        });
        expect(updateVaultContentMock).toHaveBeenCalledWith(transactionExecute, {
            id: VAULT_ID,
            user_id: USER_ID,
            content: NEW_CONTENT,
            size_bytes: NEW_CONTENT.length,
            content_sha256: sha256Of(NEW_CONTENT),
        });
        expect(deleteVaultRevisionsBeyondMock).toHaveBeenCalledWith(transactionExecute, VAULT_ID, 10);
    });


    it('Runs everything in one transaction: the revision is archived before the update, the pruning comes last', async () => {
        selectVaultForUpdateMock.mockResolvedValue(buildStoredVault({ version: 3 }));
        updateVaultContentMock.mockResolvedValue(buildVault({ version: 4 }));

        await updateVaultContent(buildVaultContentUpdate({ expected_version: 3 }));

        expect(transactionMock).toHaveBeenCalledTimes(1);
        expect(getCallOrder(insertVaultRevisionMock)).toBeLessThan(getCallOrder(updateVaultContentMock));
        expect(getCallOrder(updateVaultContentMock)).toBeLessThan(getCallOrder(deleteVaultRevisionsBeyondMock));
    });


    it('Refuses the update of a vault the user does not have', async () => {
        selectVaultForUpdateMock.mockRejectedValue(new AppError('No vault found', 404));

        const update = updateVaultContent(buildVaultContentUpdate({ expected_version: 1 }));

        await expect(update).rejects.toBeInstanceOf(AppError);
        await expect(update).rejects.toHaveProperty('httpStatus', 404);
        expect(updateVaultContentMock).not.toHaveBeenCalled();
    });
});



/**
 * Deletion tests: a deleted vault is kept during its retention delay, and the expired ones are purged on the way.
 */
describe('Deletion tests', () => {
    it('Purges the expired vaults of the user before listing the vaults', async () => {
        selectVaultsMock.mockResolvedValue([buildVault()]);

        const vaults = await selectVaults(USER_ID);

        expect(purgeExpiredVaultsMock).toHaveBeenCalledWith(poolExecutor, USER_ID, RETENTION_DAYS);
        expect(getCallOrder(purgeExpiredVaultsMock)).toBeLessThan(getCallOrder(selectVaultsMock));
        expect(vaults).toEqual([buildVault()]);
    });


    it('Purges the expired vaults of the user, then marks the vault as deleted', async () => {
        const deletedVault = buildVault({ deleted_at: new Date('2026-11-10T10:00:00.000Z') });
        deleteVaultMock.mockResolvedValue(deletedVault);

        const vault = await deleteVault(USER_ID, VAULT_ID);

        expect(purgeExpiredVaultsMock).toHaveBeenCalledWith(poolExecutor, USER_ID, RETENTION_DAYS);
        expect(deleteVaultMock).toHaveBeenCalledWith(USER_ID, VAULT_ID);
        expect(getCallOrder(purgeExpiredVaultsMock)).toBeLessThan(getCallOrder(deleteVaultMock));
        expect(vault).toEqual(deletedVault);
    });


    it('Restores a deleted vault within the retention delay of the configuration', async () => {
        restoreVaultMock.mockResolvedValue(buildVault());

        const vault = await restoreVault(USER_ID, VAULT_ID);

        expect(restoreVaultMock).toHaveBeenCalledWith(USER_ID, VAULT_ID, RETENTION_DAYS);
        expect(vault).toEqual(buildVault());
    });
});



/*=========*/
/* HELPERS */
/*=========*/
/**
 * Builds a new vault of the user USER_ID, as the controller gives it to the service.
 * @returns The vault to insert
 */
function buildVaultInsert(): VaultInsert {
    return {
        user_id: USER_ID,
        name: VAULT_NAME,
        content: STORED_CONTENT,
    };
}

/**
 * Builds the metadata of the vault VAULT_ID, as the database returns it.
 * @param overrides The fields that differ from the default vault
 * @returns The vault
 */
function buildVault(overrides: Partial<Vault> = {}): Vault {
    return {
        id: VAULT_ID,
        user_id: USER_ID,
        name: VAULT_NAME,
        size_bytes: STORED_CONTENT.length,
        content_sha256: sha256Of(STORED_CONTENT),
        version: 1,

        deleted_at: null,
        created_at: new Date('2026-11-09T15:30:12.000Z'),
        updated_at: new Date('2026-11-09T16:00:00.000Z'),

        ...overrides,
    };
}

/**
 * Builds the vault VAULT_ID with its stored bytes, as the database returns it for an update.
 * @param overrides The fields that differ from the default vault
 * @returns The vault with its bytes
 */
function buildStoredVault(overrides: Partial<VaultContent> = {}): VaultContent {
    return { ...buildVault(), content: STORED_CONTENT, ...overrides };
}

/**
 * Builds the update of the bytes of the vault VAULT_ID, as the controller gives it to the service.
 * @param overrides The fields that differ from the default update
 * @returns The update
 */
function buildVaultContentUpdate(overrides: Partial<VaultContentUpdate> = {}): VaultContentUpdate {
    return {
        id: VAULT_ID,
        user_id: USER_ID,
        content: NEW_CONTENT,
        expected_version: 1,

        ...overrides,
    };
}

/**
 * Computes the SHA-256 of bytes, as the service stores it.
 * @param content The bytes
 * @returns The SHA-256, in lower case hexadecimal
 */
function sha256Of(content: Buffer): string {
    return createHash('sha256').update(content).digest('hex');
}

/**
 * Gets the rank of the first call of a mock among the calls of every mock.
 * @param mock The mock
 * @returns The rank of its first call
 */
function getCallOrder(mock: jest.Mock): number {
    return mock.mock.invocationCallOrder[0];
}
