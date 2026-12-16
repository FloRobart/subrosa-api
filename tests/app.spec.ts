import axios from 'axios';
import { Express } from 'express';
import { once } from 'node:events';
import { Server } from 'node:http';
import { AddressInfo, connect, Socket } from 'node:net';
import AppConfig from '../src/config/AppConfig';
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
const VAULT_CONTENT = Buffer.from([0x53, 0x52, 0x56, 0x45, 0x02, ...new Array(60).fill(0x5A)]);
const VAULT_CONTENT_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/* SHA-256 of bytes the vault held before: a client naming them is not up to date */
const OLDER_CONTENT_SHA256 = '2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae';

/* A vault of the user, as the database returns it */
const STORED_VAULT = {
    id: VAULT_ID,
    user_id: USER_FROM_AUTHENTICATION_SERVER.id,
    name: 'subrosa_keepass_2026-11-09_16-30-12.kdbx',
    size_bytes: VAULT_CONTENT.length,
    content_sha256: VAULT_CONTENT_SHA256,
    version: 3,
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
        it('Sends the SHA-256 of the bytes as the entity tag of a download, next to their version', async () => {
            const response = await request(`${url}/vaults/${VAULT_ID}/content`);

            expect(response.status).toBe(200);
            expect(response.headers.get('etag')).toBe(`"${VAULT_CONTENT_SHA256}"`);
            expect(response.headers.get('x-vault-version')).toBe('3');
        });


        it('Sends no entity tag with the metadata of a vault, which If-Match would refuse', async () => {
            const read = await request(`${url}/vaults/${VAULT_ID}`);
            const updated = await request(`${url}/vaults/${VAULT_ID}/content`, { 'if-match': `"${VAULT_CONTENT_SHA256}"`, 'content-type': 'application/octet-stream' }, 'PUT', VAULT_CONTENT);

            expect(read.status).toBe(200);
            expect(read.headers.get('etag')).toBeNull();
            expect(updated.status).toBe(200);
            expect(updated.headers.get('etag')).toBeNull();
        });


        it('Answers 409 with the current vault, and keeps its bytes, when If-Match names bytes the vault does not hold any more', async () => {
            const response = await request(`${url}/vaults/${VAULT_ID}/content`, { 'if-match': `"${OLDER_CONTENT_SHA256}"`, 'content-type': 'application/octet-stream' }, 'PUT', VAULT_CONTENT);

            expect(response.status).toBe(409);
            expect(JSON.parse(response.body)).toMatchObject({ id: VAULT_ID, content_sha256: VAULT_CONTENT_SHA256, version: STORED_VAULT.version });
            expect(executeMock).not.toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining('UPDATE vaults SET content') }));
        });


        it('Refuses with 400 an If-Match holding a version, which a restored backup gives again to other bytes', async () => {
            const response = await request(`${url}/vaults/${VAULT_ID}/content`, { 'if-match': `"${STORED_VAULT.version}"`, 'content-type': 'application/octet-stream' }, 'PUT', VAULT_CONTENT);

            expect(response.status).toBe(400);
            expect(executeMock).not.toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining('UPDATE vaults SET content') }));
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
            executeMock.mockImplementation(answerLikeTheDatabase({ ...STORED_VAULT, name }));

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
        });
    });


    /*=====================================*/
    /* RESTORATION AND REVISIONS, REMOVED  */
    /*=====================================*/
    describe('Restoration and revisions', () => {
        it('Deletes a vault for good: its row is deleted, nothing marks it as deleted', async () => {
            const response = await request(`${url}/vaults/${VAULT_ID}`, {}, 'DELETE');

            expect(response.status).toBe(200);
            expect(JSON.parse(response.body)).not.toHaveProperty('deleted_at');
            expect(executeMock).toHaveBeenCalledWith({ text: expect.stringContaining('DELETE FROM vaults WHERE id = $1 AND user_id = $2'), values: [VAULT_ID, USER_FROM_AUTHENTICATION_SERVER.id] });
        });


        it('Has no route to restore a vault nor to read its previous bytes any more', async () => {
            const restored = await request(`${url}/vaults/${VAULT_ID}/restore`, {}, 'POST');
            const revisions = await request(`${url}/vaults/${VAULT_ID}/revisions`);
            const revisionContent = await request(`${url}/vaults/${VAULT_ID}/revisions/1/content`);

            expect([restored.status, revisions.status, revisionContent.status]).toEqual([404, 404, 404]);
            expect(executeMock).not.toHaveBeenCalled();
        });
    });


    /*===============*/
    /* STORAGE LIMIT */
    /*===============*/
    describe('Storage limit', () => {
        it('Refuses with 507 a new vault that would make the vaults of the user weigh more than the limit', async () => {
            executeMock.mockImplementation(answerLikeTheDatabase(STORED_VAULT, AppConfig.max_account_storage_bytes));

            const response = await request(`${url}/vaults`, { 'x-vault-name': 'other.kdbx', 'content-type': 'application/octet-stream' }, 'POST', VAULT_CONTENT);

            expect(response.status).toBe(507);
            expect(JSON.parse(response.body)).toBe('The vaults of a user cannot weigh more than 128 MiB in total');
            expect(executeMock).not.toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining('INSERT INTO vaults') }));
        });


        it('Refuses with 507 new bytes of a vault that would break the limit, and keeps the current ones', async () => {
            const largerContent = Buffer.concat([VAULT_CONTENT, Buffer.alloc(16)]);
            executeMock.mockImplementation(answerLikeTheDatabase(STORED_VAULT, AppConfig.max_account_storage_bytes));

            const response = await request(`${url}/vaults/${VAULT_ID}/content`, { 'if-match': `"${VAULT_CONTENT_SHA256}"`, 'content-type': 'application/octet-stream' }, 'PUT', largerContent);

            expect(response.status).toBe(507);
            expect(executeMock).not.toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining('UPDATE vaults SET content') }));
        });
    });


    /*========*/
    /* HEALTH */
    /*========*/
    describe('Health', () => {
        it('Tells that the API and its database answer, without any authentication', async () => {
            const response = await request(`${url}/health`, { authorization: undefined });

            expect(response.status).toBe(200);
            expect(JSON.parse(response.body)).toEqual({ status: 'ok' });
            expect(executeMock).toHaveBeenCalledWith({ text: 'SELECT 1;', values: [] });
            expect(axiosGetMock).not.toHaveBeenCalled();
        });


        it('Answers 503 when the database does not answer, while the liveness check still answers 200', async () => {
            executeMock.mockRejectedValue(new Error('connection refused'));

            const health = await request(`${url}/health`, { authorization: undefined });
            const liveness = await request(`${url}/`, { authorization: undefined });

            expect(health.status).toBe(503);
            expect(JSON.parse(health.body)).toBe('Service unavailable: the database does not answer');
            expect(liveness.status).toBe(200);
        });
    });


    /*==================*/
    /* PLACES OF A USER */
    /*==================*/
    describe('Places of the uploads and of the downloads', () => {
        it('Keeps a slow upload from taking a second upload of its user, but not from downloading', async () => {
            const slowUpload = await startSlowUpload(server);

            const secondUpload = await request(`${url}/vaults`, { 'x-vault-name': 'other.kdbx', 'content-type': 'application/octet-stream' }, 'POST', VAULT_CONTENT);
            const download = await request(`${url}/vaults/${VAULT_ID}/content`);
            slowUpload.destroy();
            await once(slowUpload, 'close');

            expect(secondUpload.status).toBe(429);
            expect(secondUpload.headers.get('retry-after')).toBe('1');
            expect(download.status).toBe(200);
        });


        it('Gives the place of an upload back once its client left', async () => {
            const slowUpload = await startSlowUpload(server);
            slowUpload.destroy();
            await once(slowUpload, 'close');

            const response = await retryWhileBusy(() => request(`${url}/vaults`, { 'x-vault-name': 'other.kdbx', 'content-type': 'application/octet-stream' }, 'POST', VAULT_CONTENT));

            expect(response.status).toBe(201);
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
 * the queries of a download, the number and the weight of the vaults of the user for the limits, its row for
 * the other ones.
 * @param vault The vault held by the database, with its bytes
 * @param storedBytes The bytes the vaults of the user weigh in total: the ones of the vault unless given
 * @returns The function answering a query
 */
function answerLikeTheDatabase(vault: typeof STORED_VAULT, storedBytes: number = vault.size_bytes): (query: { text: string, values?: unknown[] }) => Promise<object[]> {
    return async ({ text, values }) => {
        if (text.includes('COUNT(*)')) return [{ vaults_count: '1' }];
        if (text.includes('SUM(size_bytes)')) return [{ total_size_bytes: String(storedBytes) }];
        if (!text.includes('substring(')) return [vault];

        /* The position given to substring() counts from 1 */
        const [, , , position, length] = values as number[];
        return [{ chunk: vault.content.subarray(position - 1, position - 1 + length) }];
    };
}

/**
 * Starts the upload of a vault whose body never comes: the headers announce more bytes than the client sends.
 * The upload holds its places until its connection is closed.
 * @param server The server of the application
 * @returns The connection of the upload, once the application answered that it waits for the body
 */
async function startSlowUpload(server: Server): Promise<Socket> {
    const socket = connect((server.address() as AddressInfo).port, '127.0.0.1');
    await once(socket, 'connect');

    /* "Expect: 100-continue" makes Node answer as soon as it read the headers, when it gives the request to the
       application: the upload takes its places before any request sent afterwards on another connection */
    socket.write([
        'POST /vaults HTTP/1.1',
        'Host: 127.0.0.1',
        `Authorization: ${VALID_AUTHORIZATION_HEADER}`,
        `X-Test-Limiter-Key: slow-upload-${requestsCount++}`,
        'X-Vault-Name: slow.kdbx',
        'Content-Type: application/octet-stream',
        'Content-Length: 1048576',
        'Expect: 100-continue',
        '',
        '',
    ].join('\r\n'));
    await once(socket, 'data');

    return socket;
}

/**
 * Sends a request again while the application answers that the user already has a request in progress:
 * the place of a closed connection is freed a moment after the client saw it closed.
 * @param send The function sending the request
 * @returns The first response that is not a refusal of the limiter
 */
async function retryWhileBusy(send: () => Promise<HttpResponse>): Promise<HttpResponse> {
    const response = await send();
    if (response.status !== 429) return response;

    await new Promise((resolve) => setTimeout(resolve, 20));
    return retryWhileBusy(send);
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
