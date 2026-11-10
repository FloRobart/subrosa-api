import express, { Express, Request, Response } from 'express';
import { once } from 'node:events';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { buildUserWriteLimiter } from '../../../src/core/middlewares/user_write_limiter.middleware';



/* Each user may upload twice in the window: the third upload is the refused one */
const WRITE_LIMIT = 2;
const WRITE_LIMIT_WINDOW_MS = 60 * 1000;

/* Header the authorization middleware of the tests takes the user from */
const USER_ID_HEADER = 'x-test-user-id';

const REFUSED_RESPONSE = { status: 429, body: { error: 'Too many writes, please try again later.' } };



/**
 * User write limiter tests, through a real HTTP server, with a fresh limiter for each test.
 */
describe('User write limiter tests', () => {
    let server: Server;
    let url: string;


    beforeEach(async () => {
        server = buildApp().listen(0, '127.0.0.1');
        await once(server, 'listening');
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    });


    afterEach(() => {
        server.close();
    });


    it('Refuses the upload of a user beyond the limit, and tells when to try again', async () => {
        await postAsUser(url, 42);
        await postAsUser(url, 42);

        const response = await postAsUser(url, 42);

        expect(response).toEqual({ ...REFUSED_RESPONSE, retryAfter: expect.stringMatching(/^[1-9][0-9]*$/) });
    });


    it('Counts the uploads of each user separately', async () => {
        await postAsUser(url, 42);
        await postAsUser(url, 42);

        const response = await postAsUser(url, 43);

        expect(response.status).toBe(200);
    });
});



/*=========*/
/* HELPERS */
/*=========*/
/**
 * Builds an application where the authorization middleware is replaced by one that takes the user from a header,
 * and whose route is protected by a user write limiter.
 * @returns The application
 */
function buildApp(): Express {
    const app = express();
    app.use((req: Request, _res: Response, next) => { req.body = { ...req.body, user: { id: Number(req.headers[USER_ID_HEADER]) } }; next(); });
    app.post('/', buildUserWriteLimiter(WRITE_LIMIT, WRITE_LIMIT_WINDOW_MS), (_req: Request, res: Response) => { res.status(200).json('uploaded'); });

    return app;
}

/**
 * Sends an upload to the application, as the given user.
 * @param url The URL of the route
 * @param userId The id of the user making the upload
 * @returns The status, the JSON body and the Retry-After header of the response
 */
async function postAsUser(url: string, userId: number): Promise<{ status: number, body: unknown, retryAfter: string | null }> {
    const response = await fetch(url, { method: 'POST', headers: { [USER_ID_HEADER]: String(userId) } });

    return { status: response.status, body: await response.json(), retryAfter: response.headers.get('retry-after') };
}
