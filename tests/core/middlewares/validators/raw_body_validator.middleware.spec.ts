import express, { Express, Request, Response } from 'express';
import { once } from 'node:events';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { errorHandler } from '../../../../src/core/middlewares/error.middleware';
import { jsonBodyParser } from '../../../../src/core/middlewares/json_body_parser.middleware';
import { MAX_VAULT_CONTENT_BYTES, rawBodyValidator } from '../../../../src/core/middlewares/validators/raw_body_validator.middleware';



/* The refusals are expected in these tests: nothing needs to be printed */
jest.mock('../../../../src/core/utils/logger');

/* User given by the authorization middleware, which runs before the bytes are read */
const AUTHENTICATED_USER = { id: 42 };

/* First bytes of an envelope sealed by the application: "SRVE" then the version */
const ENVELOPE_MAGIC_BYTES = [0x53, 0x52, 0x56, 0x45, 0x02];

/* Smallest envelope: its 49-byte header and the 16-byte authentication tag */
const ENVELOPE_MIN_LENGTH = 65;

/* First bytes of a KeePass file: what the application stores on the device, never what it sends */
const KDBX_MAGIC_BYTES = [0x03, 0xD9, 0xA2, 0x9A, 0x67, 0xFB, 0x4B, 0xB5];



/**
 * Raw body validator tests, through a real HTTP server: the bytes are read from the request like in the API.
 */
describe('Raw body validator tests', () => {
    let server: Server;
    let url: string;


    beforeAll(async () => {
        server = buildApp().listen(0, '127.0.0.1');
        await once(server, 'listening');
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    });


    afterAll(() => {
        server.close();
    });


    it('Refuses an empty body', async () => {
        const response = await postContent(url, new Uint8Array(0));

        expect(response).toEqual({ status: 400, body: 'Invalid vault file' });
    });


    it('Refuses a body shorter than an empty envelope', async () => {
        const response = await postContent(url, buildEnvelopeContent(ENVELOPE_MIN_LENGTH - 1));

        expect(response).toEqual({ status: 400, body: 'Invalid vault file' });
    });


    it('Refuses a body larger than 32 MiB', async () => {
        const response = await postContent(url, buildEnvelopeContent(MAX_VAULT_CONTENT_BYTES + 1));

        expect(response).toEqual({ status: 413, body: 'Vault file too large' });
    });


    it('Refuses a body compressed with gzip, without inflating it', async () => {
        const compressedContent = new Uint8Array(gzipSync(buildEnvelopeContent(ENVELOPE_MIN_LENGTH)));

        const response = await postContent(url, compressedContent, { 'Content-Encoding': 'gzip' });

        expect(response).toEqual({ status: 415, body: 'Compressed bodies are not accepted' });
    });


    it('Refuses a body compressed with brotli, without inflating it', async () => {
        const compressedContent = new Uint8Array(brotliCompressSync(buildEnvelopeContent(ENVELOPE_MIN_LENGTH)));

        const response = await postContent(url, compressedContent, { 'Content-Encoding': 'br' });

        expect(response).toEqual({ status: 415, body: 'Compressed bodies are not accepted' });
    });


    it('Refuses a KeePass file sent without its envelope', async () => {
        const kdbxContent = new Uint8Array(ENVELOPE_MIN_LENGTH);
        kdbxContent.set(KDBX_MAGIC_BYTES);

        const response = await postContent(url, kdbxContent);

        expect(response).toEqual({ status: 400, body: 'Invalid vault file' });
    });


    it('Refuses an envelope of an unknown version', async () => {
        const unknownVersion = buildEnvelopeContent(ENVELOPE_MIN_LENGTH);
        unknownVersion[4] = 0x03;

        const response = await postContent(url, unknownVersion);

        expect(response).toEqual({ status: 400, body: 'Invalid vault file' });
    });


    it('Refuses an envelope of version 1, which does not tell which vault and which version of it it holds', async () => {
        const firstVersion = buildEnvelopeContent(ENVELOPE_MIN_LENGTH);
        firstVersion[4] = 0x01;

        const response = await postContent(url, firstVersion);

        expect(response).toEqual({ status: 400, body: 'Invalid vault file' });
    });


    it('Refuses a body that is not sent as application/octet-stream', async () => {
        /* "{}": a JSON body, which the JSON parser reads before the raw body validator */
        const jsonBody = new Uint8Array([0x7B, 0x7D]);

        const response = await postContent(url, jsonBody, { 'Content-Type': 'application/json' });

        expect(response).toEqual({ status: 400, body: 'Invalid vault file' });
    });


    it('Gives an envelope to the route, with the user of the request', async () => {
        const content = buildEnvelopeContent(ENVELOPE_MIN_LENGTH + 64);

        const response = await postContent(url, content);

        expect(response).toEqual({ status: 200, body: { user: AUTHENTICATED_USER, content: Buffer.from(content).toString('base64') } });
    });
});



/*=========*/
/* HELPERS */
/*=========*/
/**
 * Builds an application with the same JSON parser and error handler as the API, where the authorization
 * middleware is replaced by one that gives the request a user.
 * The route answers with the user and the bytes it received, to check that both reach it.
 * @returns The application
 */
function buildApp(): Express {
    const app = express();
    app.use(jsonBodyParser);
    app.use((req: Request, _res: Response, next) => { req.body = { ...req.body, user: AUTHENTICATED_USER }; next(); });
    app.post('/', rawBodyValidator, (req: Request, res: Response) => {
        res.status(200).json({ user: req.body.user, content: req.body.validatedData.content.toString('base64') });
    });
    app.use(errorHandler);

    return app;
}

/**
 * Builds bytes that start like an envelope sealed by the application.
 * @param length The number of bytes
 * @returns The bytes
 */
function buildEnvelopeContent(length: number): Uint8Array<ArrayBuffer> {
    const content = new Uint8Array(length);
    content.set(ENVELOPE_MAGIC_BYTES);

    return content;
}

/**
 * Sends bytes to the application, as application/octet-stream unless the headers say otherwise.
 * @param url The URL of the route
 * @param content The bytes to send
 * @param headers The headers of the request, added to the Content-Type or replacing it
 * @returns The status and the JSON body of the response
 */
async function postContent(url: string, content: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}): Promise<{ status: number, body: unknown }> {
    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', ...headers },
        body: content,
    });

    return { status: response.status, body: await response.json() };
}
