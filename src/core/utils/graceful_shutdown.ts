import { Server } from 'node:http';
import AppConfig from '../../config/AppConfig';
import { IDatabase } from '../models/Database.model';
import * as logger from './logger';



/* Signals asking the process to stop: SIGTERM from Docker (a deployment, "docker stop"), SIGINT from a terminal (Ctrl+C) */
const SHUTDOWN_SIGNALS: NodeJS.Signals[] = ["SIGTERM", "SIGINT"];



/**
 * Stops the server cleanly when the process is asked to stop, instead of letting it be killed in the middle of
 * its requests: an upload cut off by every deployment would make the devices synchronize again for nothing.
 * Only the first signal counts: the shutdown already in progress goes on.
 * @param server The HTTP server of the API
 * @param database The database, whose connections are closed last
 */
export function registerGracefulShutdown(server: Server, database: IDatabase): void {
    let isShuttingDown = false;

    const shutDownOnce = (signal: NodeJS.Signals) => {
        if (isShuttingDown) return;

        isShuttingDown = true;
        logger.info(`Received ${signal}: the requests in progress have ${AppConfig.shutdown_timeout} ms to finish`);
        void shutDown(server, database, AppConfig.shutdown_timeout);
    };

    for (const signal of SHUTDOWN_SIGNALS) {
        process.on(signal, shutDownOnce);
    }
}

/**
 * Stops the server, then the process: no new request is accepted, the requests in progress finish, and the
 * connections to the database are closed once nothing uses them any more.
 * @param server The HTTP server of the API
 * @param database The database
 * @param shutdownTimeout The time left to the requests in progress, in milliseconds. It must stay under the
 * delay after which Docker kills the container (stop_grace_period in docker-compose.yml)
 */
export async function shutDown(server: Server, database: IDatabase, shutdownTimeout: number): Promise<void> {
    await closeServer(server, shutdownTimeout);

    try {
        await database.close();
        logger.success("Server stopped");
    } catch (error) {
        logger.error("Failed to close the connections to the database:", error);
    }

    process.exit(0);
}


/**
 * Closes a server: it stops accepting connections at once, and is closed when its last request is answered.
 * The requests still in progress after the timeout are cut off, as the process is about to be killed anyway.
 * @param server The HTTP server to close
 * @param timeout The time left to the requests in progress, in milliseconds
 * @returns A promise resolved once the server is closed
 */
function closeServer(server: Server, timeout: number): Promise<void> {
    return new Promise((resolve) => {
        const forcedClose = setTimeout(() => { server.closeAllConnections(); }, timeout);

        server.close(() => {
            clearTimeout(forcedClose);
            resolve();
        });
    });
}
