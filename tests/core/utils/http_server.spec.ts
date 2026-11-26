import express, { Express, Request, Response } from 'express';
import { once } from 'node:events';
import { Server } from 'node:http';
import { AddressInfo, connect, Socket } from 'node:net';
import { buildConcurrencyLimiter } from '../../../src/core/middlewares/concurrency_limiter.middleware';
import { createHttpServer } from '../../../src/core/utils/http_server';



/* Longest time to receive a whole request in these tests, in milliseconds */
const REQUEST_TIMEOUT = 200;

/* Bytes the slow client announces, and never finishes sending */
const ANNOUNCED_BODY_BYTES = 1024;



/**
 * HTTP server tests, through real connections: a request that takes too long to arrive is cut off, and the place
 * it held on a route limited to one request at a time is given back.
 */
describe('HTTP server tests', () => {
    let server: Server;
    let port: number;


    beforeAll(async () => {
        server = createHttpServer(buildApp(), REQUEST_TIMEOUT).listen(0, '127.0.0.1');
        await once(server, 'listening');
        port = (server.address() as AddressInfo).port;
    });


    afterAll(() => {
        server.closeAllConnections();
        server.close();
    });


    it('Answers 408 and closes the connection of a request whose body is not received within the timeout', async () => {
        const slowUpload = await startSlowUpload(port);

        const answer = await readUntilClosed(slowUpload);

        expect(answer).toContain('HTTP/1.1 408 Request Timeout');
        expect(slowUpload.destroyed).toBe(true);
    });


    it('Gives back the place held by a request cut off by the timeout', async () => {
        const slowUpload = await startSlowUpload(port);
        const refusedWhileHeld = await upload(port);

        await readUntilClosed(slowUpload);
        const acceptedOnceCutOff = await upload(port);

        expect(refusedWhileHeld.status).toBe(503);
        expect(acceptedOnceCutOff.status).toBe(200);
    });


    it('Leaves a request received in time alone, however long the application takes to answer it', async () => {
        const response = await fetch(`http://127.0.0.1:${port}/slow-answer`, { method: 'POST', body: 'received at once' });

        expect(response.status).toBe(200);
    });
});



/*=========*/
/* HELPERS */
/*=========*/
/**
 * Builds an application reading the body of its requests like the upload routes of the API: behind a limiter
 * of one request at a time, which holds its place until the response is finished or its connection closed.
 * @returns The application
 */
function buildApp(): Express {
    const app = express();
    const readBody = express.raw({ type: () => true });

    app.post('/', buildConcurrencyLimiter(1), readBody, (_req: Request, res: Response) => {
        res.status(200).json('received');
    });

    /* Answers after twice the request timeout: the timeout only counts the time to receive the request */
    app.post('/slow-answer', readBody, (_req: Request, res: Response) => {
        setTimeout(() => { res.status(200).json('answered late'); }, 2 * REQUEST_TIMEOUT);
    });

    return app;
}

/**
 * Starts an upload whose body never comes whole: the headers announce more bytes than the client sends.
 * @param port The port of the server
 * @returns The connection of the upload, once the server read its headers
 */
async function startSlowUpload(port: number): Promise<Socket> {
    const socket = connect(port, '127.0.0.1');
    await once(socket, 'connect');

    /* "Expect: 100-continue" makes Node answer as soon as it read the headers, when the application takes the request */
    socket.write([
        'POST / HTTP/1.1',
        'Host: 127.0.0.1',
        'Content-Type: application/octet-stream',
        `Content-Length: ${ANNOUNCED_BODY_BYTES}`,
        'Expect: 100-continue',
        '',
        'only a few bytes',
    ].join('\r\n'));
    await once(socket, 'data');

    return socket;
}

/**
 * Reads what the server sends on a connection until it closes it.
 * @param socket The connection
 * @returns The text received
 */
async function readUntilClosed(socket: Socket): Promise<string> {
    const received: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => received.push(chunk));
    await once(socket, 'close');

    return Buffer.concat(received).toString();
}

/**
 * Sends a whole upload to the limited route.
 * @param port The port of the server
 * @returns The response
 */
async function upload(port: number): Promise<globalThis.Response> {
    return fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body: 'a whole body', headers: { 'Content-Type': 'application/octet-stream' } });
}
