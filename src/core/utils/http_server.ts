import http, { RequestListener, Server } from 'node:http';
import AppConfig from '../../config/AppConfig';



/* Interval at which Node looks for the requests that take too long to arrive: a request is cut off at most
   this long after the timeout. The default of Node (30 seconds) would let a request last half as long again */
const CONNECTIONS_CHECKING_INTERVAL_MILLISECONDS = 5 * 1000;



/**
 * Builds the HTTP server of the API. A request must be received in whole, body included, within the request
 * timeout: beyond it, Node answers 408 and closes the connection. Without this limit, a client sending the bytes
 * of a vault a few at a time would hold a place of the uploads for the 5 minutes Node allows by default.
 * The headers alone have the same limit, or the 60 seconds of Node when the request timeout is longer.
 * @param requestListener The application handling the requests
 * @param requestTimeout The longest time to receive a whole request, in milliseconds
 * @returns The server, not listening yet
 */
export function createHttpServer(requestListener: RequestListener, requestTimeout: number = AppConfig.request_timeout): Server {
    return http.createServer({
        requestTimeout,
        connectionsCheckingInterval: Math.min(CONNECTIONS_CHECKING_INTERVAL_MILLISECONDS, requestTimeout),
    }, requestListener);
}
