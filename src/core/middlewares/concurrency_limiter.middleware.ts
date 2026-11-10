import { Request, Response, NextFunction, RequestHandler } from "express";
import AppConfig from "../../config/AppConfig";



/* Seconds after which a refused client may try again: a request of the content routes lasts well under a second */
const RETRY_AFTER_SECONDS = "1";



/**
 * Builds a middleware limiting the number of requests handled at the same time by the routes it protects.
 * The content routes hold the bytes of a vault in memory (up to 32 MiB each): without a cap, a few concurrent
 * uploads would exhaust the memory of the container. The counter lives in the process: each instance of the API has its own.
 * @param maxConcurrentRequests The number of requests handled at the same time, beyond which the others are refused
 * @returns Express middleware answering 503 with a Retry-After header while the maximum is reached
 */
export const buildConcurrencyLimiter = (maxConcurrentRequests: number): RequestHandler => {
    let inFlightRequests = 0;

    return (_req: Request, res: Response, next: NextFunction) => {
        if (inFlightRequests >= maxConcurrentRequests) {
            res.status(503).set("Retry-After", RETRY_AFTER_SECONDS).json({ error: "Too many requests in progress, please try again later." });
            return;
        }

        inFlightRequests++;
        releaseOnce(res, () => { inFlightRequests--; });
        next();
    };
};


/**
 * Calls release when the response is finished or when its connection is closed, whichever comes first, and only once:
 * Node emits both events for a response that was sent, and only "close" for a client that left before the answer.
 * @param res The response to watch
 * @param release The function freeing the place of the request
 */
function releaseOnce(res: Response, release: () => void) {
    let released = false;

    const releaseIfStillHeld = () => {
        if (released) return;

        released = true;
        release();
    };

    res.once("finish", releaseIfStillHeld);
    res.once("close", releaseIfStillHeld);
}


/**
 * Concurrency limiter of the content routes, shared by all of them: they are the ones holding the bytes of a vault in memory.
 *
 * @module middlewares/contentConcurrencyLimiter
 */
export const contentConcurrencyLimiter = buildConcurrencyLimiter(AppConfig.max_concurrent_content_requests);
