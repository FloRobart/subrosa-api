import { Request, Response } from 'express';
import * as VaultsController from '../../../src/modules/vaults/vaults.controller';
import * as VaultsService from '../../../src/modules/vaults/vaults.service';



/* Only the controller is tested: the service is replaced by a mock */
jest.mock('../../../src/modules/vaults/vaults.service', () => ({
    selectVaultContent: jest.fn(),
    insertVault: jest.fn(),
    updateVault: jest.fn(),
    updateVaultContent: jest.fn(),
    restoreVault: jest.fn(),
    deleteVault: jest.fn(),
}));

const selectVaultContentMock = VaultsService.selectVaultContent as jest.Mock;
const updateVaultContentMock = VaultsService.updateVaultContent as jest.Mock;
const restoreVaultMock = VaultsService.restoreVault as jest.Mock;

/* User given by the authorization middleware, from the token */
const AUTHENTICATED_USER = { id: 42 };

/* Another user, that a client could try to write for */
const OTHER_USER_ID = 999;

const VAULT_ID = '0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d';
const VAULT_NAME = 'subrosa_keepass_2026-11-09_16-30-12.kdbx';
/* An envelope sealed by the application: its magic bytes, its version, then 60 opaque bytes */
const VAULT_CONTENT = Buffer.from([0x53, 0x52, 0x56, 0x45, 0x01, ...new Array(60).fill(0x5A)]);
const VAULT_CONTENT_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';



/**
 * Vaults controller tests: the user of a vault always comes from the token, and the bytes travel with their headers.
 */
describe('Vaults controller tests', () => {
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
        const currentVault = { id: VAULT_ID, version: 3 };
        updateVaultContentMock.mockResolvedValue({ conflict: true, vault: currentVault });
        const request = buildRequest({ params: { id: VAULT_ID }, headers: { 'if-match': 2 }, content: VAULT_CONTENT });
        const response = buildResponse();

        await VaultsController.updateVaultContent(request, response, jest.fn());

        expect(VaultsService.updateVaultContent).toHaveBeenCalledWith({ id: VAULT_ID, user_id: AUTHENTICATED_USER.id, content: VAULT_CONTENT, expected_version: 2 });
        expect(response.status).toHaveBeenCalledWith(409);
        expect(response.json).toHaveBeenCalledWith(currentVault);
    });


    it('Answers 200 with the updated vault when the bytes are replaced', async () => {
        const updatedVault = { id: VAULT_ID, version: 4 };
        updateVaultContentMock.mockResolvedValue({ conflict: false, vault: updatedVault });
        const response = buildResponse();

        await VaultsController.updateVaultContent(buildRequest({ params: { id: VAULT_ID }, headers: { 'if-match': 3 }, content: VAULT_CONTENT }), response, jest.fn());

        expect(response.status).toHaveBeenCalledWith(200);
        expect(response.json).toHaveBeenCalledWith(updatedVault);
    });


    it('Sends the bytes of a vault with the headers describing them, and its name as the file to save', async () => {
        selectVaultContentMock.mockResolvedValue({ id: VAULT_ID, name: '密码.kdbx', version: 3, content_sha256: VAULT_CONTENT_SHA256, content: VAULT_CONTENT });
        const response = buildResponse();

        await VaultsController.selectVaultContent(buildRequest({ params: { id: VAULT_ID } }), response, jest.fn());

        expect(response.status).toHaveBeenCalledWith(200);
        expect(response.attachment).toHaveBeenCalledWith('密码.kdbx');
        expect(response.set).toHaveBeenCalledWith({
            'Content-Type': 'application/octet-stream',
            'ETag': '"3"',
            'X-Vault-Version': '3',
            'X-Vault-Sha256': VAULT_CONTENT_SHA256,
        });
        expect(response.send).toHaveBeenCalledWith(VAULT_CONTENT);
    });


    it('Restores the deleted vault of the authenticated user', async () => {
        const restoredVault = { id: VAULT_ID, deleted_at: null };
        restoreVaultMock.mockResolvedValue(restoredVault);
        const response = buildResponse();

        await VaultsController.restoreVault(buildRequest({ params: { id: VAULT_ID } }), response, jest.fn());

        expect(VaultsService.restoreVault).toHaveBeenCalledWith(AUTHENTICATED_USER.id, VAULT_ID);
        expect(response.status).toHaveBeenCalledWith(200);
        expect(response.json).toHaveBeenCalledWith(restoredVault);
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
function buildRequest(validatedData: object): Request {
    return { body: { user: AUTHENTICATED_USER, validatedData } } as unknown as Request;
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
