import express, { Express, Request, Response } from 'express';
import { EventEmitter, once } from 'node:events';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { buildConcurrencyLimiter } from '../../../src/core/middlewares/concurrency_limiter.middleware';



/* Query string asking the route to hold the request, until the test answers it or its client leaves */
const HOLD_QUERY = '?hold';

const REFUSED_RESPONSE = { status: 503, body: { error: 'Too many requests in progress, please try again later.' }, retryAfter: '1' };

/* A request the route is holding: the test answers it (or abandons it) through its response */
type HeldRequest = { request: Promise<HttpResponse>, response: Response };

type HttpResponse = { status: number, body: unknown, retryAfter: string | null };



/**
 * Concurrency limiter tests, through a real HTTP server: the places are freed by the events of real responses.
 * The limiter allows one request at a time, so that a second one is always the refused one.
 */
describe('Concurrency limiter tests', () => {
    let server: Server;
    let url: string;
    /* Emits "held" with the response of each request the route is holding */
    let heldRequests: EventEmitter;


    beforeAll(async () => {
        heldRequests = new EventEmitter();
        server = buildApp(1, heldRequests).listen(0, '127.0.0.1');
        await once(server, 'listening');
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    });


    afterAll(() => {
        server.close();
    });


    it('Refuses a request while the maximum of requests is in progress, with a Retry-After header', async () => {
        const held = await holdRequest(url, heldRequests);

        const refusedResponse = await get(url);
        held.response.status(200).json('answered');

        expect(refusedResponse).toEqual(REFUSED_RESPONSE);
        expect((await held.request).status).toBe(200);
    });


    it('Accepts a request again once the previous one is finished', async () => {
        const held = await holdRequest(url, heldRequests);
        held.response.status(200).json('answered');
        await held.request;

        expect((await get(url)).status).toBe(200);
    });


    it('Accepts a request again once the client of the previous one left without an answer', async () => {
        const abortController = new AbortController();
        const abandoned = await holdRequest(url, heldRequests, abortController.signal);
        const abortedRequest = abandoned.request.catch(() => undefined);

        abortController.abort();
        await Promise.all([once(abandoned.response, 'close'), abortedRequest]);

        expect((await get(url)).status).toBe(200);
    });


    it('Frees the place of a request only once, whether its response is finished or closed', async () => {
        /* A sent response emits "finish" then "close": freeing the place at both would allow two requests at once */
        const finished = await holdRequest(url, heldRequests);
        const finishedResponseClosed = once(finished.response, 'close');
        finished.response.status(200).json('answered');
        await Promise.all([finished.request, finishedResponseClosed]);
        const held = await holdRequest(url, heldRequests);

        const refusedResponse = await get(url);
        held.response.status(200).json('answered');

        expect(refusedResponse).toEqual(REFUSED_RESPONSE);
        await held.request;
    });
});



/*=========*/
/* HELPERS */
/*=========*/
/**
 * Builds an application whose route is protected by a concurrency limiter.
 * The route answers at once, unless the request asks to be held: the test then answers it itself.
 * @param maxConcurrentRequests The maximum of the limiter
 * @param heldRequests The emitter given the response of each held request
 * @returns The application
 */
function buildApp(maxConcurrentRequests: number, heldRequests: EventEmitter): Express {
    const app = express();
    app.get('/', buildConcurrencyLimiter(maxConcurrentRequests), (req: Request, res: Response) => {
        if (req.query.hold !== undefined) { heldRequests.emit('held', res); return; }

        res.status(200).json('answered');
    });

    return app;
}

/**
 * Sends a request the route holds, and waits until the route holds it.
 * @param url The URL of the route
 * @param heldRequests The emitter given the response of each held request
 * @param signal The signal aborting the request
 * @returns The pending request, and the response the route is holding
 */
async function holdRequest(url: string, heldRequests: EventEmitter, signal?: AbortSignal): Promise<HeldRequest> {
    const held = once(heldRequests, 'held');
    const request = get(url + HOLD_QUERY, signal);
    const [response] = await held as [Response];

    return { request, response };
}

/**
 * Sends a request to the application.
 * @param url The URL of the route
 * @param signal The signal aborting the request
 * @returns The status, the JSON body and the Retry-After header of the response
 */
async function get(url: string, signal?: AbortSignal): Promise<HttpResponse> {
    const response = await fetch(url, { signal });

    return { status: response.status, body: await response.json(), retryAfter: response.headers.get('retry-after') };
}
