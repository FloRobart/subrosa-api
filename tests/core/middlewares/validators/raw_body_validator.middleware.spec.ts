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

const KDBX_MAGIC_BYTES = [0x03, 0xD9, 0xA2, 0x9A, 0x67, 0xFB, 0x4B, 0xB5];

/* First bytes of a ZIP file: a valid file, but not a KDBX one */
const ZIP_MAGIC_BYTES = [0x50, 0x4B, 0x03, 0x04];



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

        expect(response).toEqual({ status: 400, body: 'Invalid KDBX file' });
    });


    it('Refuses a body larger than 32 MiB', async () => {
        const response = await postContent(url, buildKdbxContent(MAX_VAULT_CONTENT_BYTES + 1));

        expect(response).toEqual({ status: 413, body: 'KDBX file too large' });
    });


    it('Refuses a body compressed with gzip, without inflating it', async () => {
        const compressedContent = new Uint8Array(gzipSync(buildKdbxContent(64)));

        const response = await postContent(url, compressedContent, { 'Content-Encoding': 'gzip' });

        expect(response).toEqual({ status: 415, body: 'Compressed bodies are not accepted' });
    });


    it('Refuses a body compressed with brotli, without inflating it', async () => {
        const compressedContent = new Uint8Array(brotliCompressSync(buildKdbxContent(64)));

        const response = await postContent(url, compressedContent, { 'Content-Encoding': 'br' });

        expect(response).toEqual({ status: 415, body: 'Compressed bodies are not accepted' });
    });


    it('Refuses a body that does not start with the KDBX magic bytes', async () => {
        const response = await postContent(url, new Uint8Array([...ZIP_MAGIC_BYTES, 0x0A, 0x00, 0x00, 0x00]));

        expect(response).toEqual({ status: 400, body: 'Invalid KDBX file' });
    });


    it('Refuses a body that is not sent as application/octet-stream', async () => {
        /* "{}": a JSON body, which the JSON parser reads before the raw body validator */
        const jsonBody = new Uint8Array([0x7B, 0x7D]);

        const response = await postContent(url, jsonBody, { 'Content-Type': 'application/json' });

        expect(response).toEqual({ status: 400, body: 'Invalid KDBX file' });
    });


    it('Gives a KDBX file to the route, with the user of the request', async () => {
        const content = buildKdbxContent(64);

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
 * Builds bytes that start like a KDBX file.
 * @param length The number of bytes
 * @returns The bytes
 */
function buildKdbxContent(length: number): Uint8Array<ArrayBuffer> {
    const content = new Uint8Array(length);
    content.set(KDBX_MAGIC_BYTES);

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
