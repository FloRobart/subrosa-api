import { createHash } from 'node:crypto';
import AppConfig from '../../../src/config/AppConfig';
import { AppError } from '../../../src/core/models/AppError.model';
import { Database, QueryExecutor } from '../../../src/core/models/Database.model';
import * as VaultsRepository from '../../../src/modules/vaults/vaults.repository';
import { deleteVault, deleteVaults, insertVault, selectVaultContent, selectVaults, updateVaultContent } from '../../../src/modules/vaults/vaults.service';
import { Vault, VaultContentUpdate, VaultInsert } from '../../../src/modules/vaults/vaults.types';



/* Only the rules of the service are tested: the database is replaced by mocks */
jest.mock('../../../src/modules/vaults/vaults.repository', () => ({
    selectVaults: jest.fn(),
    selectVault: jest.fn(),
    selectVaultContentChunk: jest.fn(),
    deleteVaults: jest.fn(),
    lockVaultsOfUser: jest.fn(),
    countVaults: jest.fn(),
    sumVaultsSizeBytes: jest.fn(),
    insertVault: jest.fn(),
    selectVaultForUpdate: jest.fn(),
    updateVaultContent: jest.fn(),
    deleteVault: jest.fn(),
}));

const selectVaultsMock = VaultsRepository.selectVaults as jest.Mock;
const selectVaultMock = VaultsRepository.selectVault as jest.Mock;
const selectVaultContentChunkMock = VaultsRepository.selectVaultContentChunk as jest.Mock;
const deleteVaultsMock = VaultsRepository.deleteVaults as jest.Mock;
const lockVaultsOfUserMock = VaultsRepository.lockVaultsOfUser as jest.Mock;
const countVaultsMock = VaultsRepository.countVaults as jest.Mock;
const sumVaultsSizeBytesMock = VaultsRepository.sumVaultsSizeBytes as jest.Mock;
const insertVaultMock = VaultsRepository.insertVault as jest.Mock;
const selectVaultForUpdateMock = VaultsRepository.selectVaultForUpdate as jest.Mock;
const updateVaultContentMock = VaultsRepository.updateVaultContent as jest.Mock;
const deleteVaultMock = VaultsRepository.deleteVault as jest.Mock;

/* Executor of the transaction, given to the repository by the service */
const transactionExecute = jest.fn() as unknown as QueryExecutor;

/* Bytes the vaults of a user can weigh in total, as the service reads them from the configuration */
const ACCOUNT_STORAGE_BYTES = AppConfig.max_account_storage_bytes;
const STORAGE_LIMIT_ERROR = { httpStatus: 507, message: 'The vaults of a user cannot weigh more than 128 MiB in total' };

const USER_ID = 42;
const VAULT_ID = '0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d';
const VAULT_NAME = 'subrosa_keepass_2026-11-09_16-30-12.kdbx';

/* Envelopes sealed by the application: their magic bytes and version, then opaque bytes */
const ENVELOPE_MAGIC_BYTES = [0x53, 0x52, 0x56, 0x45, 0x02];
const STORED_CONTENT = Buffer.from([...ENVELOPE_MAGIC_BYTES, ...new Array(60).fill(0x01)]);
const NEW_CONTENT = Buffer.from([...ENVELOPE_MAGIC_BYTES, ...new Array(60).fill(0x02)]);

/* Bytes the vault held before STORED_CONTENT, and bytes sent by another device */
const OLDER_CONTENT = Buffer.from([...ENVELOPE_MAGIC_BYTES, ...new Array(60).fill(0x03)]);
const OTHER_DEVICE_CONTENT = Buffer.from([...ENVELOPE_MAGIC_BYTES, ...new Array(60).fill(0x04)]);



/**
 * insertVault tests: a user cannot have more than 20 vaults nor more bytes than the storage limit, both checked
 * in the transaction creating the vault, and the server digests the bytes.
 */
describe('insertVault tests', () => {
    let transactionMock: jest.SpyInstance;


    beforeEach(() => {
        /* The transaction only runs the queries: no database is needed to test the rules of the creation */
        transactionMock = jest.spyOn(Database, 'transaction').mockImplementation((queries) => queries(transactionExecute));
        countVaultsMock.mockResolvedValue(0);
        sumVaultsSizeBytesMock.mockResolvedValue(0);
        insertVaultMock.mockResolvedValue(buildVault());
    });


    afterEach(() => {
        jest.restoreAllMocks();
        jest.resetAllMocks();
    });


    it('Refuses a new vault to a user who already has 20 vaults, inside the transaction', async () => {
        countVaultsMock.mockResolvedValue(20);

        const insertion = insertVault(buildVaultInsert());

        await expect(insertion).rejects.toBeInstanceOf(AppError);
        await expect(insertion).rejects.toMatchObject({ httpStatus: 403, message: 'A user cannot have more than 20 vaults' });
        expect(transactionMock).toHaveBeenCalledTimes(1);
        expect(insertVaultMock).not.toHaveBeenCalled();
    });


    it('Creates the vault of a user below the limits, with the size and the SHA-256 of its bytes', async () => {
        countVaultsMock.mockResolvedValue(19);

        const vault = await insertVault(buildVaultInsert());

        expect(countVaultsMock).toHaveBeenCalledWith(transactionExecute, USER_ID);
        expect(insertVaultMock).toHaveBeenCalledWith(transactionExecute, {
            user_id: USER_ID,
            name: VAULT_NAME,
            content: STORED_CONTENT,
            size_bytes: STORED_CONTENT.length,
            content_sha256: sha256Of(STORED_CONTENT),
        });
        expect(vault).toEqual(buildVault());
    });


    it('Refuses a new vault that would make the vaults of the user weigh more than the storage limit', async () => {
        sumVaultsSizeBytesMock.mockResolvedValue(ACCOUNT_STORAGE_BYTES - STORED_CONTENT.length + 1);

        const insertion = insertVault(buildVaultInsert());

        await expect(insertion).rejects.toBeInstanceOf(AppError);
        await expect(insertion).rejects.toMatchObject(STORAGE_LIMIT_ERROR);
        expect(sumVaultsSizeBytesMock).toHaveBeenCalledWith(transactionExecute, USER_ID);
        expect(insertVaultMock).not.toHaveBeenCalled();
    });


    it('Creates the vault that brings the vaults of the user exactly to the storage limit', async () => {
        sumVaultsSizeBytesMock.mockResolvedValue(ACCOUNT_STORAGE_BYTES - STORED_CONTENT.length);

        await insertVault(buildVaultInsert());

        expect(insertVaultMock).toHaveBeenCalledTimes(1);
    });


    it('Locks the vaults of the user, then counts, weighs and inserts, all in one transaction', async () => {
        await insertVault(buildVaultInsert());

        expect(transactionMock).toHaveBeenCalledTimes(1);
        expect(lockVaultsOfUserMock).toHaveBeenCalledWith(transactionExecute, USER_ID);
        expect(getCallOrder(lockVaultsOfUserMock)).toBeLessThan(getCallOrder(countVaultsMock));
        expect(getCallOrder(countVaultsMock)).toBeLessThan(getCallOrder(sumVaultsSizeBytesMock));
        expect(getCallOrder(sumVaultsSizeBytesMock)).toBeLessThan(getCallOrder(insertVaultMock));
    });
});



/**
 * updateVaultContent tests: the bytes only change when the client is up to date and the storage limit allows
 * them, in one transaction. The previous bytes are not kept. The client is up to date when the bytes it names
 * by their SHA-256 are still the ones of the vault, whatever the version of the vault.
 */
describe('updateVaultContent tests', () => {
    let transactionMock: jest.SpyInstance;


    beforeEach(() => {
        /* The transaction only runs the queries: no database is needed to test the rules of the update */
        transactionMock = jest.spyOn(Database, 'transaction').mockImplementation((queries) => queries(transactionExecute));
        sumVaultsSizeBytesMock.mockResolvedValue(0);
    });


    afterEach(() => {
        jest.restoreAllMocks();
        jest.resetAllMocks();
    });


    it('Answers a conflict with the current vault, untouched, when the client is not up to date', async () => {
        selectVaultForUpdateMock.mockResolvedValue(buildVault({ version: 3 }));

        const result = await updateVaultContent(buildVaultContentUpdate({ expected_content_sha256: sha256Of(OLDER_CONTENT) }));

        expect(result).toEqual({ conflict: true, vault: buildVault({ version: 3 }) });
        expect(result.vault).not.toHaveProperty('content');
        expect(updateVaultContentMock).not.toHaveBeenCalled();
    });


    it('Answers a conflict when the bytes the client saw are gone, even though the vault is back at the same version', async () => {
        /* The database was restored from a backup: version 3 now holds the bytes of another device */
        const vaultOfAnotherDevice = buildVault({ version: 3, content_sha256: sha256Of(OTHER_DEVICE_CONTENT) });
        selectVaultForUpdateMock.mockResolvedValue(vaultOfAnotherDevice);

        const result = await updateVaultContent(buildVaultContentUpdate({ expected_content_sha256: sha256Of(STORED_CONTENT) }));

        expect(result).toEqual({ conflict: true, vault: vaultOfAnotherDevice });
        expect(updateVaultContentMock).not.toHaveBeenCalled();
    });


    it('Stores the new bytes with their digest when the client is up to date', async () => {
        const currentVault = buildVault({ version: 3 });
        const updatedVault = buildVault({ version: 4, size_bytes: NEW_CONTENT.length, content_sha256: sha256Of(NEW_CONTENT) });
        selectVaultForUpdateMock.mockResolvedValue(currentVault);
        updateVaultContentMock.mockResolvedValue(updatedVault);

        const result = await updateVaultContent(buildVaultContentUpdate({ content: NEW_CONTENT }));

        expect(result).toEqual({ conflict: false, vault: updatedVault });
        expect(selectVaultForUpdateMock).toHaveBeenCalledWith(transactionExecute, USER_ID, VAULT_ID);
        expect(updateVaultContentMock).toHaveBeenCalledWith(transactionExecute, {
            id: VAULT_ID,
            user_id: USER_ID,
            content: NEW_CONTENT,
            size_bytes: NEW_CONTENT.length,
            content_sha256: sha256Of(NEW_CONTENT),
        });
    });


    it('Runs everything in one transaction: the vaults of the user are locked first, then the vault, then the update', async () => {
        selectVaultForUpdateMock.mockResolvedValue(buildVault({ version: 3 }));
        updateVaultContentMock.mockResolvedValue(buildVault({ version: 4 }));

        await updateVaultContent(buildVaultContentUpdate());

        expect(transactionMock).toHaveBeenCalledTimes(1);
        expect(lockVaultsOfUserMock).toHaveBeenCalledWith(transactionExecute, USER_ID);
        expect(getCallOrder(lockVaultsOfUserMock)).toBeLessThan(getCallOrder(selectVaultForUpdateMock));
        expect(getCallOrder(selectVaultForUpdateMock)).toBeLessThan(getCallOrder(updateVaultContentMock));
    });


    it('Refuses the update of a vault the user does not have', async () => {
        selectVaultForUpdateMock.mockRejectedValue(new AppError('No vault found', 404));

        const update = updateVaultContent(buildVaultContentUpdate());

        await expect(update).rejects.toBeInstanceOf(AppError);
        await expect(update).rejects.toHaveProperty('httpStatus', 404);
        expect(updateVaultContentMock).not.toHaveBeenCalled();
    });


    it('Refuses bytes larger than the previous ones when they would break the storage limit, counting only what they add', async () => {
        const largerContent = Buffer.concat([NEW_CONTENT, Buffer.alloc(10)]);
        selectVaultForUpdateMock.mockResolvedValue(buildVault({ version: 3 }));
        sumVaultsSizeBytesMock.mockResolvedValue(ACCOUNT_STORAGE_BYTES - 9);

        const update = updateVaultContent(buildVaultContentUpdate({ content: largerContent }));

        await expect(update).rejects.toMatchObject(STORAGE_LIMIT_ERROR);
        expect(updateVaultContentMock).not.toHaveBeenCalled();
    });


    it('Accepts bytes larger than the previous ones as long as the storage limit holds', async () => {
        const largerContent = Buffer.concat([NEW_CONTENT, Buffer.alloc(10)]);
        selectVaultForUpdateMock.mockResolvedValue(buildVault({ version: 3 }));
        updateVaultContentMock.mockResolvedValue(buildVault({ version: 4 }));
        sumVaultsSizeBytesMock.mockResolvedValue(ACCOUNT_STORAGE_BYTES - 10);

        const result = await updateVaultContent(buildVaultContentUpdate({ content: largerContent }));

        expect(result.conflict).toBe(false);
    });


    it('Always accepts bytes that are not larger than the previous ones, even for a user over a lowered storage limit', async () => {
        selectVaultForUpdateMock.mockResolvedValue(buildVault({ version: 3 }));
        updateVaultContentMock.mockResolvedValue(buildVault({ version: 4 }));
        sumVaultsSizeBytesMock.mockResolvedValue(2 * ACCOUNT_STORAGE_BYTES);

        const result = await updateVaultContent(buildVaultContentUpdate({ content: NEW_CONTENT }));

        expect(result.conflict).toBe(false);
        expect(updateVaultContentMock).toHaveBeenCalledTimes(1);
    });
});



/**
 * Listing and deletion tests: nothing is purged on the way any more, and a deleted vault is deleted for good.
 */
describe('Listing and deletion tests', () => {
    afterEach(() => {
        jest.resetAllMocks();
    });


    it('Lists the vaults of the user', async () => {
        selectVaultsMock.mockResolvedValue([buildVault()]);

        const vaults = await selectVaults(USER_ID);

        expect(selectVaultsMock).toHaveBeenCalledWith(USER_ID);
        expect(vaults).toEqual([buildVault()]);
    });


    it('Deletes the vault of the user', async () => {
        deleteVaultMock.mockResolvedValue(buildVault());

        const vault = await deleteVault(USER_ID, VAULT_ID);

        expect(deleteVaultMock).toHaveBeenCalledWith(USER_ID, VAULT_ID);
        expect(vault).toEqual(buildVault());
    });
});



/**
 * selectVaultContent tests: the bytes are read chunk by chunk, all of them at the version given by the metadata,
 * and a vault changed halfway stops the download.
 */
describe('Content download tests', () => {
    /* Size of a chunk read by the service, and a vault of two chunks and a half */
    const CHUNK_BYTES = 1024 * 1024;
    const LARGE_CONTENT = Buffer.alloc(2.5 * CHUNK_BYTES, 0x5A);


    afterEach(() => {
        jest.resetAllMocks();
    });


    it('Reads the bytes of a vault chunk by chunk, each one at the version of its metadata', async () => {
        selectVaultMock.mockResolvedValue(buildVault({ version: 4, size_bytes: LARGE_CONTENT.length }));
        selectVaultContentChunkMock.mockImplementation(async (_userId, _vaultId, _version, offset, length) => LARGE_CONTENT.subarray(offset, offset + length));

        const content = await selectVaultContent(USER_ID, VAULT_ID);
        const chunks = await collect(content.chunks);

        expect(content).toMatchObject({ name: VAULT_NAME, version: 4, size_bytes: LARGE_CONTENT.length });
        expect(Buffer.concat(chunks)).toEqual(LARGE_CONTENT);
        expect(selectVaultContentChunkMock.mock.calls).toEqual([
            [USER_ID, VAULT_ID, 4, 0, CHUNK_BYTES],
            [USER_ID, VAULT_ID, 4, CHUNK_BYTES, CHUNK_BYTES],
            [USER_ID, VAULT_ID, 4, 2 * CHUNK_BYTES, CHUNK_BYTES / 2],
        ]);
    });


    it('Reads nothing before the bytes are sent', async () => {
        selectVaultMock.mockResolvedValue(buildVault());

        await selectVaultContent(USER_ID, VAULT_ID);

        expect(selectVaultContentChunkMock).not.toHaveBeenCalled();
    });


    it('Stops the download when the vault changed or vanished halfway', async () => {
        selectVaultMock.mockResolvedValue(buildVault({ size_bytes: LARGE_CONTENT.length }));
        selectVaultContentChunkMock.mockResolvedValueOnce(LARGE_CONTENT.subarray(0, CHUNK_BYTES)).mockResolvedValueOnce(null);

        const content = await selectVaultContent(USER_ID, VAULT_ID);

        await expect(collect(content.chunks)).rejects.toMatchObject({ httpStatus: 409 });
    });


    it('Stops the download when a chunk is shorter than expected', async () => {
        selectVaultMock.mockResolvedValue(buildVault({ size_bytes: LARGE_CONTENT.length }));
        selectVaultContentChunkMock.mockResolvedValue(Buffer.alloc(10));

        const content = await selectVaultContent(USER_ID, VAULT_ID);

        await expect(collect(content.chunks)).rejects.toMatchObject({ httpStatus: 409 });
    });

});



/**
 * deleteVaults tests: every vault of the user is deleted for good, in a transaction holding the lock of its vaults.
 */
describe('deleteVaults tests', () => {
    beforeEach(() => {
        jest.spyOn(Database, 'transaction').mockImplementation((queries) => queries(transactionExecute));
    });


    afterEach(() => {
        jest.restoreAllMocks();
        jest.resetAllMocks();
    });


    it('Locks the vaults of the user, then deletes all of them for good, in one transaction', async () => {
        deleteVaultsMock.mockResolvedValue([buildVault()]);

        const deletedVaults = await deleteVaults(USER_ID);

        expect(lockVaultsOfUserMock).toHaveBeenCalledWith(transactionExecute, USER_ID);
        expect(deleteVaultsMock).toHaveBeenCalledWith(transactionExecute, USER_ID);
        expect(getCallOrder(lockVaultsOfUserMock)).toBeLessThan(getCallOrder(deleteVaultsMock));
        expect(deletedVaults).toEqual([buildVault()]);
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

        created_at: new Date('2026-11-09T15:30:12.000Z'),
        updated_at: new Date('2026-11-09T16:00:00.000Z'),

        ...overrides,
    };
}

/**
 * Builds the update of the bytes of the vault VAULT_ID, as the controller gives it to the service. By default,
 * the client is up to date: it names the bytes of the default vault.
 * @param overrides The fields that differ from the default update
 * @returns The update
 */
function buildVaultContentUpdate(overrides: Partial<VaultContentUpdate> = {}): VaultContentUpdate {
    return {
        id: VAULT_ID,
        user_id: USER_ID,
        content: NEW_CONTENT,
        expected_content_sha256: sha256Of(STORED_CONTENT),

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


/**
 * Reads every chunk of a download.
 * @param chunks The chunks, read one after the other
 * @returns The chunks
 */
async function collect(chunks: AsyncIterable<Buffer>): Promise<Buffer[]> {
    const collected: Buffer[] = [];
    for await (const chunk of chunks) {
        collected.push(chunk);
    }

    return collected;
}
