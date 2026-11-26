import { once } from 'node:events';
import http, { IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { IDatabase } from '../../../src/core/models/Database.model';
import { registerGracefulShutdown, shutDown } from '../../../src/core/utils/graceful_shutdown';



/* The steps of the shutdown are logged: nothing needs to be printed */
jest.mock('../../../src/core/utils/logger');

/* Time left to the requests in progress in these tests, in milliseconds */
const SHUTDOWN_TIMEOUT = 200;

/* A request the server is holding: the test answers it through its response */
type HeldRequest = { request: Promise<globalThis.Response>, response: ServerResponse };



/**
 * Graceful shutdown tests, through a real HTTP server: the requests in progress finish before the process stops.
 */
describe('Graceful shutdown tests', () => {
    let server: Server;
    let url: string;
    let database: { connect: jest.Mock, close: jest.Mock };
    let exitMock: jest.SpyInstance;


    beforeEach(async () => {
        /* The server holds every request: the test answers them itself */
        server = http.createServer((_req: IncomingMessage, res: ServerResponse) => { server.emit('held', res); });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

        database = { connect: jest.fn(), close: jest.fn().mockResolvedValue(undefined) };
        exitMock = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as () => never);
    });


    afterEach(() => {
        server.closeAllConnections();
        server.close();
        jest.restoreAllMocks();
    });


    it('Lets a request in progress finish, then closes the database and stops the process', async () => {
        const held = await holdRequest(url, server);

        const shutdown = shutDown(server, database as IDatabase, SHUTDOWN_TIMEOUT);
        expect(database.close).not.toHaveBeenCalled();
        held.response.end('answered during the shutdown');

        expect(await (await held.request).text()).toBe('answered during the shutdown');
        await shutdown;
        expect(database.close).toHaveBeenCalledTimes(1);
        expect(exitMock).toHaveBeenCalledWith(0);
    });


    it('Accepts no new connection once the shutdown started', async () => {
        const held = await holdRequest(url, server);
        const shutdown = shutDown(server, database as IDatabase, SHUTDOWN_TIMEOUT);

        await expect(fetch(url)).rejects.toThrow();

        held.response.end();
        await Promise.all([held.request, shutdown]);
    });


    it('Cuts off the requests still in progress after the timeout, instead of waiting for them forever', async () => {
        const held = await holdRequest(url, server);
        const cutOffRequest = held.request.then(() => 'answered', () => 'cut off');

        await shutDown(server, database as IDatabase, SHUTDOWN_TIMEOUT);

        expect(await cutOffRequest).toBe('cut off');
        expect(database.close).toHaveBeenCalledTimes(1);
        expect(exitMock).toHaveBeenCalledWith(0);
    });


    it('Stops the process even when the connections to the database cannot be closed', async () => {
        database.close.mockRejectedValue(new Error('Database disconnection failed'));

        await shutDown(server, database as IDatabase, SHUTDOWN_TIMEOUT);

        expect(exitMock).toHaveBeenCalledWith(0);
    });


    it('Shuts down at the first signal asking the process to stop, and only once', async () => {
        const listenersBefore = { SIGTERM: process.listeners('SIGTERM'), SIGINT: process.listeners('SIGINT') };
        registerGracefulShutdown(server, database as IDatabase);

        try {
            process.emit('SIGTERM');
            process.emit('SIGINT');
            await once(server, 'close');
            await waitFor(() => exitMock.mock.calls.length > 0);
        } finally {
            removeListenersAddedSince(listenersBefore);
        }

        expect(database.close).toHaveBeenCalledTimes(1);
        expect(exitMock).toHaveBeenCalledTimes(1);
    });
});



/*=========*/
/* HELPERS */
/*=========*/
/**
 * Sends a request the server holds, and waits until the server holds it.
 * @param url The URL of the server
 * @param server The server, which emits "held" with the response of each request
 * @returns The pending request, and the response the server is holding
 */
async function holdRequest(url: string, server: Server): Promise<HeldRequest> {
    const held = once(server, 'held');
    const request = fetch(url);
    const [response] = await held as [ServerResponse];

    return { request, response };
}

/**
 * Waits until a condition is true, checked at every turn of the event loop.
 * @param condition The condition to wait for
 */
async function waitFor(condition: () => boolean): Promise<void> {
    while (!condition()) {
        await new Promise((resolve) => setImmediate(resolve));
    }
}

/**
 * Removes the listeners of the shutdown signals added by a test, so that the next tests start without them.
 * @param listenersBefore The listeners each signal had before the test
 */
function removeListenersAddedSince(listenersBefore: Record<'SIGTERM' | 'SIGINT', Function[]>): void {
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
        const addedListeners = process.listeners(signal).filter((listener) => !listenersBefore[signal].includes(listener));

        for (const listener of addedListeners) {
            process.removeListener(signal, listener);
        }
    }
}
