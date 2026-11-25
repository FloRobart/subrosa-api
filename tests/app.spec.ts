import axios from 'axios';
import { Express } from 'express';
import { once } from 'node:events';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { Database } from '../src/core/models/Database.model';



/* The .env of the developer must not change the environment of the tests (APP_ENV=dev would load Swagger) */
jest.mock('dotenv', () => ({ config: jest.fn() }));

/* The refusals are expected in these tests: nothing needs to be printed */
jest.mock('../src/core/utils/logger');

/* The authentication server is replaced by a mock */
jest.mock('axios');
const axiosGetMock = axios.get as jest.Mock;

/* The lines of the access log are kept in memory, to check what the API writes */
const mockAccessLogLines: string[] = [];
jest.mock('../src/core/middlewares/access_logger.middleware', () => {
    const { buildAccessLogger } = jest.requireActual('../src/core/middlewares/access_logger.middleware');

    return { accessLogger: buildAccessLogger('combined', { write: (line: string) => { mockAccessLogLines.push(line); } }) };
});

/* The rate limiter of the API allows thousands of requests: this one refuses the second request of a key,
   given by a header so that each test has its own counter */
jest.mock('../src/core/middlewares/rate_limiter.middleware', () => {
    const rateLimit = jest.requireActual('express-rate-limit').default;

    return {
        limiter: rateLimit({
            windowMs: 60 * 1000,
            limit: 1,
            keyGenerator: (req: { headers: Record<string, string> }) => req.headers['x-test-limiter-key'] || 'shared',
            handler: (_req: unknown, res: { status: (code: number) => { json: (body: unknown) => void } }) => {
                res.status(429).json({ error: 'Too many requests, please try again later.' });
            },
            standardHeaders: true,
            legacyHeaders: false,
        }),
    };
});

const VALID_AUTHORIZATION_HEADER = 'Bearer header.payload.signature';

const USER_FROM_AUTHENTICATION_SERVER = {
    id: 42,
    email: 'user@subrosa.fr',
    pseudo: 'user',
    auth_methods_id: 1,
    is_connected: true,
    is_verified_email: true,
    last_logout_at: '2026-11-01T00:00:00.000Z',
    created_at: '2026-01-01T00:00:00.000Z',
};

const VAULT_ID = '0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d';
const OTHER_VAULT_ID = '9f8e7d6c-5b4a-4321-8765-0e1f2a3b4c5d';
/* An envelope sealed by the application: its magic bytes, its version, then 60 opaque bytes */
const VAULT_CONTENT = Buffer.from([0x53, 0x52, 0x56, 0x45, 0x01, ...new Array(60).fill(0x5A)]);
const VAULT_CONTENT_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/* A vault of the user, as the database returns it */
const STORED_VAULT = {
    id: VAULT_ID,
    user_id: USER_FROM_AUTHENTICATION_SERVER.id,
    name: 'subrosa_keepass_2026-11-09_16-30-12.kdbx',
    size_bytes: VAULT_CONTENT.length,
    content_sha256: VAULT_CONTENT_SHA256,
    version: 3,
    deleted_at: null,
    created_at: new Date('2026-11-09T15:30:12.000Z'),
    updated_at: new Date('2026-11-09T16:00:00.000Z'),
    content: VAULT_CONTENT,
};

type HttpResponse = { status: number, headers: Headers, body: string };



/**
 * Application tests, through a real HTTP server: the order of the middlewares and the headers of the responses.
 */
describe('Application tests', () => {
    let server: Server;
    let url: string;
    let executeMock: jest.SpyInstance;


    beforeAll(async () => {
        /* Loaded here: the access log of the mock must exist before the application is built */
        const app: Express = require('../src/app').default;

        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });


    afterAll(() => {
        server.close();
    });


    beforeEach(() => {
        mockAccessLogLines.length = 0;
        axiosGetMock.mockResolvedValue({ status: 200, data: USER_FROM_AUTHENTICATION_SERVER });
        executeMock = jest.spyOn(Database, 'execute').mockImplementation(answerLikeTheDatabase(STORED_VAULT));
        jest.spyOn(Database, 'transaction').mockImplementation((queries) => queries((query) => Database.execute(query)));
    });


    afterEach(() => {
        jest.restoreAllMocks();
    });


    /*============*/
    /* ACCESS LOG */
    /*============*/
    describe('Access log', () => {
        it('Logs a request refused by the authentication, without any user', async () => {
            const response = await request(`${url}/vaults`, { authorization: undefined });

            expect(response.status).toBe(401);
            expect(mockAccessLogLines).toHaveLength(1);
            expect(mockAccessLogLines[0]).toMatch(/^127\.0\.0\.1 - - \[.*"GET \/vaults HTTP\/1\.1" 401 /);
        });


        it('Logs a request refused by the rate limiter', async () => {
            await request(`${url}/vaults`, { 'x-test-limiter-key': 'rate-limited-client' });

            const response = await request(`${url}/vaults`, { 'x-test-limiter-key': 'rate-limited-client' });

            expect(response.status).toBe(429);
            expect(mockAccessLogLines).toHaveLength(2);
            expect(mockAccessLogLines[1]).toMatch(/"GET \/vaults HTTP\/1\.1" 429 /);
        });


        it('Logs an authenticated request with the id of the user, never its email', async () => {
            executeMock.mockResolvedValue([]);

            const response = await request(`${url}/vaults`);

            expect(response.status).toBe(204);
            expect(mockAccessLogLines).toHaveLength(1);
            expect(mockAccessLogLines[0]).toMatch(/^127\.0\.0\.1 - 42 \[.*"GET \/vaults HTTP\/1\.1" 204 /);
            expect(mockAccessLogLines[0]).not.toContain(USER_FROM_AUTHENTICATION_SERVER.email);
        });
    });


    /*=======*/
    /* CACHE */
    /*=======*/
    describe('Cache', () => {
        it('Forbids every cache to keep a response, whatever its status', async () => {
            const refused = await request(`${url}/vaults`, { authorization: undefined });
            const listed = await request(`${url}/vaults`);
            const unknown = await request(`${url}/unknown`);
            const content = await request(`${url}/vaults/${VAULT_ID}/content`);

            expect([refused.status, listed.status, unknown.status, content.status]).toEqual([401, 200, 404, 200]);
            for (const response of [refused, listed, unknown, content]) {
                expect(response.headers.get('cache-control')).toBe('no-store');
                expect(response.headers.get('pragma')).toBe('no-cache');
            }
        });
    });


    /*=============*/
    /* ENTITY TAGS */
    /*=============*/
    describe('Entity tags', () => {
        it('Sends the version of the bytes as the entity tag of a download', async () => {
            const response = await request(`${url}/vaults/${VAULT_ID}/content`);

            expect(response.status).toBe(200);
            expect(response.headers.get('etag')).toBe('"3"');
            expect(response.headers.get('x-vault-version')).toBe('3');
        });


        it('Sends no entity tag with the metadata of a vault, which If-Match would refuse', async () => {
            const read = await request(`${url}/vaults/${VAULT_ID}`);
            const updated = await request(`${url}/vaults/${VAULT_ID}/content`, { 'if-match': '"3"', 'content-type': 'application/octet-stream' }, 'PUT', VAULT_CONTENT);

            expect(read.status).toBe(200);
            expect(read.headers.get('etag')).toBeNull();
            expect(updated.status).toBe(200);
            expect(updated.headers.get('etag')).toBeNull();
        });
    });


    /*=======*/
    /* NAMES */
    /*=======*/
    describe('Names', () => {
        it('Downloads a vault whose name holds another script, with the name percent-encoded', async () => {
            executeMock.mockImplementation(answerLikeTheDatabase({ ...STORED_VAULT, name: '密码.kdbx' }));

            const response = await request(`${url}/vaults/${VAULT_ID}/content`);

            expect(response.status).toBe(200);
            expect(response.headers.get('content-disposition')).toBe(`attachment; filename="??.kdbx"; filename*=UTF-8''%E5%AF%86%E7%A0%81.kdbx`);
            expect(response.body).toBe(VAULT_CONTENT.toString());
        });


        it('Downloads a vault whose name holds accents, with the name percent-encoded next to an ASCII fallback', async () => {
            executeMock.mockImplementation(answerLikeTheDatabase({ ...STORED_VAULT, name: 'Mes clés.kdbx' }));

            const response = await request(`${url}/vaults/${VAULT_ID}/content`);

            expect(response.headers.get('content-disposition')).toBe(`attachment; filename="Mes cl?s.kdbx"; filename*=UTF-8''Mes%20cl%C3%A9s.kdbx`);
        });


        it('Creates a vault with the name of the header read as UTF-8', async () => {
            const name = 'Mes clés.kdbx';
            executeMock.mockImplementation(async ({ text }) => text.startsWith('SELECT COUNT') ? [{ vaults_count: '0' }] : [{ ...STORED_VAULT, name }]);

            /* The client sends the bytes of the name in UTF-8, which Node reads as Latin-1 */
            const headerAsNodeReadsIt = Buffer.from(name, 'utf8').toString('latin1');
            const response = await request(`${url}/vaults`, { 'x-vault-name': headerAsNodeReadsIt, 'content-type': 'application/octet-stream' }, 'POST', VAULT_CONTENT);

            expect(response.status).toBe(201);
            expect(executeMock).toHaveBeenCalledWith({ text: expect.stringContaining('INSERT INTO vaults'), values: expect.arrayContaining([name]) });
        });
    });


    /*===========*/
    /* DOWNLOADS */
    /*===========*/
    describe('Downloads', () => {
        it('Sends a vault larger than a chunk in several chunks, each one read at the version of the metadata', async () => {
            const largeContent = Buffer.alloc(2.5 * 1024 * 1024, 0x5A);
            executeMock.mockImplementation(answerLikeTheDatabase({ ...STORED_VAULT, size_bytes: largeContent.length, content: largeContent }));

            const response = await request(`${url}/vaults/${VAULT_ID}/content`);

            const chunkQueries = executeMock.mock.calls.map(([query]) => query).filter(({ text }) => text.includes('substring('));
            expect(response.status).toBe(200);
            expect(response.headers.get('content-length')).toBe(String(largeContent.length));
            expect(Buffer.from(response.body, 'latin1').equals(largeContent)).toBe(true);
            expect(chunkQueries).toHaveLength(3);
            expect(chunkQueries.map(({ values }) => values[2])).toEqual([STORED_VAULT.version, STORED_VAULT.version, STORED_VAULT.version]);
        });


        it('Stops the download halfway when the vault changes meanwhile, so that the client never takes it for whole', async () => {
            const largeContent = Buffer.alloc(1.5 * 1024 * 1024, 0x5A);
            const changingVault = { ...STORED_VAULT, size_bytes: largeContent.length, content: largeContent };
            const answerFirstChunkOnly = answerLikeTheDatabase(changingVault);
            let chunksRead = 0;
            executeMock.mockImplementation(async (query) => {
                if (!query.text.includes('substring(')) return answerFirstChunkOnly(query);

                chunksRead++;
                return chunksRead === 1 ? answerFirstChunkOnly(query) : [];
            });

            await expect(request(`${url}/vaults/${VAULT_ID}/content`)).rejects.toThrow();
        });
    });


    /*========================*/
    /* DELETION OF THE VAULTS */
    /*========================*/
    describe('Deletion of every vault', () => {
        it('Deletes every vault of the user for good, the route of a single vault being apart', async () => {
            const response = await request(`${url}/vaults`, {}, 'DELETE');

            expect(response.status).toBe(200);
            expect(executeMock).toHaveBeenCalledWith({ text: expect.stringContaining('DELETE FROM vaults WHERE user_id = $1'), values: [USER_FROM_AUTHENTICATION_SERVER.id] });
            expect(executeMock).not.toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining('SET deleted_at') }));
        });
    });


    /*============*/
    /* PARAMETERS */
    /*============*/
    describe('Parameters', () => {
        it('Reads the id of the vault from the path, never from the query string', async () => {
            const response = await request(`${url}/vaults/${VAULT_ID}?id=${OTHER_VAULT_ID}`);

            expect(response.status).toBe(200);
            expect(executeMock).toHaveBeenCalledWith({ text: expect.stringContaining('WHERE id = $1 AND user_id = $2'), values: [VAULT_ID, USER_FROM_AUTHENTICATION_SERVER.id] });
        });
    });
});



/*=========*/
/* HELPERS */
/*=========*/
/**
 * Builds an answer to the queries like a database holding a single vault: the requested chunk of its bytes for
 * the queries of a download, its row for the other ones.
 * @param vault The vault held by the database, with its bytes
 * @returns The function answering a query
 */
function answerLikeTheDatabase(vault: typeof STORED_VAULT): (query: { text: string, values?: unknown[] }) => Promise<object[]> {
    return async ({ text, values }) => {
        if (!text.includes('substring(')) return [vault];

        /* The position given to substring() counts from 1 */
        const [, , , position, length] = values as number[];
        return [{ chunk: vault.content.subarray(position - 1, position - 1 + length) }];
    };
}

/* Each request gets its own key for the rate limiter of the tests, unless a test gives one */
let requestsCount = 0;

/**
 * Sends a request to the application, authenticated unless the Authorization header is set to undefined.
 * @param url The URL of the route
 * @param headers The headers of the request, added to the Authorization or replacing it
 * @param method The HTTP method
 * @param body The body of the request
 * @returns The status, the headers and the body of the response
 */
async function request(url: string, headers: Record<string, string | undefined> = {}, method: string = 'GET', body?: Buffer): Promise<HttpResponse> {
    const requestHeaders: Record<string, string> = {};
    const defaultHeaders = { authorization: VALID_AUTHORIZATION_HEADER, 'x-test-limiter-key': `request-${requestsCount++}` };

    for (const [name, value] of Object.entries({ ...defaultHeaders, ...headers })) {
        if (value !== undefined) requestHeaders[name] = value;
    }

    const response = await fetch(url, { method, headers: requestHeaders, body: body === undefined ? undefined : new Uint8Array(body) });

    return { status: response.status, headers: response.headers, body: await response.text() };
}
