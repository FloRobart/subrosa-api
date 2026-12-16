import { Request, Response } from 'express';
import { PassThrough, Writable } from 'node:stream';
import AppConfig from '../../../src/config/AppConfig';
import { AppError } from '../../../src/core/models/AppError.model';
import * as VaultsController from '../../../src/modules/vaults/vaults.controller';
import * as VaultsService from '../../../src/modules/vaults/vaults.service';



/* Only the controller is tested: the service is replaced by a mock */
jest.mock('../../../src/modules/vaults/vaults.service', () => ({
    selectVaultContent: jest.fn(),
    insertVault: jest.fn(),
    updateVault: jest.fn(),
    updateVaultContent: jest.fn(),
    deleteVault: jest.fn(),
    deleteVaults: jest.fn(),
}));

/* A download stopped halfway is logged: nothing needs to be printed */
jest.mock('../../../src/core/utils/logger');

const selectVaultContentMock = VaultsService.selectVaultContent as jest.Mock;
const updateVaultContentMock = VaultsService.updateVaultContent as jest.Mock;
const deleteVaultsMock = VaultsService.deleteVaults as jest.Mock;

/* User given by the authorization middleware, from the token */
const AUTHENTICATED_USER = { id: 42 };

/* Another user, that a client could try to write for */
const OTHER_USER_ID = 999;

const VAULT_ID = '0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d';
const VAULT_NAME = 'subrosa_keepass_2026-11-09_16-30-12.kdbx';
/* An envelope sealed by the application: its magic bytes, its version, then 60 opaque bytes */
const VAULT_CONTENT = Buffer.from([0x53, 0x52, 0x56, 0x45, 0x02, ...new Array(60).fill(0x5A)]);
const VAULT_CONTENT_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/* SHA-256 of bytes the vault held before: a client naming them is not up to date */
const OLDER_CONTENT_SHA256 = '2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae';



/**
 * Vaults controller tests: the user of a vault always comes from the token, and the bytes travel with their headers.
 */
describe('Vaults controller tests', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });


    it('Creates the vault for the authenticated user, with the name of the header and the bytes of the body', async () => {
        const request = buildRequest({ headers: { 'x-vault-name': VAULT_NAME }, content: VAULT_CONTENT });

        await VaultsController.insertVault(request, buildResponse(), jest.fn());

        expect(VaultsService.insertVault).toHaveBeenCalledWith({ user_id: AUTHENTICATED_USER.id, name: VAULT_NAME, content: VAULT_CONTENT });
    });


    it('Renames the vault of the authenticated user, whatever user_id the client sends', async () => {
        const request = buildRequest({ body: { name: VAULT_NAME, user_id: OTHER_USER_ID }, params: { id: VAULT_ID } });

        await VaultsController.updateVault(request, buildResponse(), jest.fn());

        expect(VaultsService.updateVault).toHaveBeenCalledWith(expect.objectContaining({ id: VAULT_ID, user_id: AUTHENTICATED_USER.id, name: VAULT_NAME }));
    });


    it('Answers 409 with the current vault when the client updating the bytes is not up to date', async () => {
        const currentVault = { id: VAULT_ID, version: 3, content_sha256: VAULT_CONTENT_SHA256 };
        updateVaultContentMock.mockResolvedValue({ conflict: true, vault: currentVault });
        const request = buildRequest({ params: { id: VAULT_ID }, headers: { 'if-match': OLDER_CONTENT_SHA256 }, content: VAULT_CONTENT });
        const response = buildResponse();

        await VaultsController.updateVaultContent(request, response, jest.fn());

        expect(VaultsService.updateVaultContent).toHaveBeenCalledWith({ id: VAULT_ID, user_id: AUTHENTICATED_USER.id, content: VAULT_CONTENT, expected_content_sha256: OLDER_CONTENT_SHA256 });
        expect(response.status).toHaveBeenCalledWith(409);
        expect(response.json).toHaveBeenCalledWith(currentVault);
    });


    it('Answers 200 with the updated vault when the bytes are replaced', async () => {
        const updatedVault = { id: VAULT_ID, version: 4 };
        updateVaultContentMock.mockResolvedValue({ conflict: false, vault: updatedVault });
        const response = buildResponse();

        await VaultsController.updateVaultContent(buildRequest({ params: { id: VAULT_ID }, headers: { 'if-match': VAULT_CONTENT_SHA256 }, content: VAULT_CONTENT }), response, jest.fn());

        expect(response.status).toHaveBeenCalledWith(200);
        expect(response.json).toHaveBeenCalledWith(updatedVault);
    });


    it('Streams the bytes of a vault with the headers describing them, and its name as the file to save', async () => {
        selectVaultContentMock.mockResolvedValue(buildContentStream([VAULT_CONTENT.subarray(0, 20), VAULT_CONTENT.subarray(20)]));
        const response = buildStreamResponse();

        await VaultsController.selectVaultContent(buildRequest({ params: { id: VAULT_ID } }), response, jest.fn());

        expect(response.status).toHaveBeenCalledWith(200);
        expect(response.attachment).toHaveBeenCalledWith('密码.kdbx');
        expect(response.set).toHaveBeenCalledWith({
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(VAULT_CONTENT.length),
            'ETag': `"${VAULT_CONTENT_SHA256}"`,
            'X-Vault-Version': '3',
            'X-Vault-Sha256': VAULT_CONTENT_SHA256,
        });
        expect(Buffer.concat(response.sentChunks)).toEqual(VAULT_CONTENT);
    });


    it('Answers a HEAD request with the headers only, without reading the bytes', async () => {
        let bytesRead = false;
        const chunks = (async function* () { bytesRead = true; yield VAULT_CONTENT; })();
        selectVaultContentMock.mockResolvedValue({ ...buildContentStream([]), chunks });
        const response = buildStreamResponse();

        await VaultsController.selectVaultContent(buildRequest({ params: { id: VAULT_ID } }, 'HEAD'), response, jest.fn());

        expect(response.set).toHaveBeenCalledWith(expect.objectContaining({ 'Content-Length': String(VAULT_CONTENT.length) }));
        expect(bytesRead).toBe(false);
        expect(response.sentChunks).toHaveLength(0);
    });


    it('Gives an error met before the bytes are sent to the error middleware', async () => {
        const notFound = new AppError('No vault found', 404);
        selectVaultContentMock.mockRejectedValue(notFound);
        const next = jest.fn();

        await VaultsController.selectVaultContent(buildRequest({ params: { id: VAULT_ID } }), buildStreamResponse(), next);

        expect(next).toHaveBeenCalledWith(notFound);
    });


    it('Closes the connection when the bytes change halfway, the answer having started already', async () => {
        const chunks = (async function* () {
            yield VAULT_CONTENT.subarray(0, 20);
            throw new AppError('The vault changed during the download', 409);
        })();
        selectVaultContentMock.mockResolvedValue({ ...buildContentStream([]), chunks });
        const response = buildStreamResponse();
        const next = jest.fn();

        await VaultsController.selectVaultContent(buildRequest({ params: { id: VAULT_ID } }), response, next);

        expect(next).not.toHaveBeenCalled();
        expect(response.destroyed).toBe(true);
    });


    it('Deletes every vault of the authenticated user, and answers 204 when there was none', async () => {
        const deletedVaults = [{ id: VAULT_ID }];
        deleteVaultsMock.mockResolvedValueOnce(deletedVaults).mockResolvedValueOnce([]);
        const firstResponse = buildResponse();
        const secondResponse = buildResponse();

        await VaultsController.deleteVaults(buildRequest({}), firstResponse, jest.fn());
        await VaultsController.deleteVaults(buildRequest({}), secondResponse, jest.fn());

        expect(VaultsService.deleteVaults).toHaveBeenCalledWith(AUTHENTICATED_USER.id);
        expect(firstResponse.status).toHaveBeenCalledWith(200);
        expect(firstResponse.json).toHaveBeenCalledWith(deletedVaults);
        expect(secondResponse.status).toHaveBeenCalledWith(204);
    });


    it('Cuts off a download whose client does not take the bytes within the download timeout', async () => {
        jest.replaceProperty(AppConfig, 'download_timeout', 50);
        selectVaultContentMock.mockResolvedValue(buildContentStream([VAULT_CONTENT.subarray(0, 20), VAULT_CONTENT.subarray(20)]));
        const response = buildStalledResponse();
        const next = jest.fn();

        await VaultsController.selectVaultContent(buildRequest({ params: { id: VAULT_ID } }), response, next);

        expect(response.destroyed).toBe(true);
        expect(next).not.toHaveBeenCalled();
    });
});



/*=========*/
/* HELPERS */
/*=========*/
/**
 * Builds a request as the validators and the authorization middleware leave it.
 * @param validatedData The data validated from the body, the parameters, the headers and the bytes
 * @returns The request
 */
function buildRequest(validatedData: object, method: string = 'GET'): Request {
    return { method, body: { user: AUTHENTICATED_USER, validatedData } } as unknown as Request;
}

/**
 * Builds a response whose methods can be chained, like the Express ones.
 * @returns The response
 */
function buildResponse(): Response {
    const response = { status: jest.fn(), attachment: jest.fn(), set: jest.fn(), json: jest.fn(), send: jest.fn() };
    response.status.mockReturnValue(response);
    response.attachment.mockReturnValue(response);
    response.set.mockReturnValue(response);

    return response as unknown as Response;
}


/**
 * Builds the bytes of the vault VAULT_ID as the service gives them, read chunk by chunk.
 * @param chunks The chunks of the bytes, in order
 * @returns The bytes with what describes them
 */
function buildContentStream(chunks: Buffer[]) {
    return {
        name: '密码.kdbx',
        version: 3,
        content_sha256: VAULT_CONTENT_SHA256,
        size_bytes: VAULT_CONTENT.length,
        chunks: (async function* () { yield* chunks; })(),
    };
}

/**
 * Builds a response whose client never takes the bytes: the first chunk written to it stays pending forever.
 * @returns The response
 */
function buildStalledResponse(): Response {
    const stream = new Writable({ write: () => { /* The callback is never called: the client is stalled */ } });

    const response = Object.assign(stream, { headersSent: false, status: jest.fn(), attachment: jest.fn(), set: jest.fn() });
    response.status.mockReturnValue(response);
    response.attachment.mockReturnValue(response);
    response.set.mockReturnValue(response);

    return response as unknown as Response;
}

/**
 * Builds a response that is a real stream, like the Express one, keeping the bytes written to it.
 * @returns The response, with the chunks sent
 */
function buildStreamResponse(): Response & { sentChunks: Buffer[] } {
    const stream = new PassThrough();
    const sentChunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => sentChunks.push(chunk));

    const response = Object.assign(stream, { sentChunks, headersSent: false, status: jest.fn(), attachment: jest.fn(), set: jest.fn() });
    response.status.mockReturnValue(response);
    response.attachment.mockReturnValue(response);
    response.set.mockReturnValue(response);

    return response as unknown as Response & { sentChunks: Buffer[] };
}
