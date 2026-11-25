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
 * Builds a middleware limiting the number of requests of a single user handled at the same time by the routes it
 * protects. It completes the global limit: without it, a single user could hold every place of the global limiter
 * with slow uploads, and every other user would only get 503 answers. The user is the one given by the authorization
 * middleware, which runs before: every request carries one.
 * @param maxConcurrentRequestsPerUser The number of requests of one user handled at the same time
 * @returns Express middleware answering 429 with a Retry-After header while the user is at the maximum
 */
export const buildUserConcurrencyLimiter = (maxConcurrentRequestsPerUser: number): RequestHandler => {
    const inFlightRequestsByUser = new Map<number, number>();

    return (req: Request, res: Response, next: NextFunction) => {
        const userId: number = req.body.user.id;
        const inFlightRequests = inFlightRequestsByUser.get(userId) ?? 0;
        if (inFlightRequests >= maxConcurrentRequestsPerUser) {
            res.status(429).set("Retry-After", RETRY_AFTER_SECONDS).json({ error: "Too many requests of this user in progress, please try again later." });
            return;
        }

        inFlightRequestsByUser.set(userId, inFlightRequests + 1);
        releaseOnce(res, () => { releaseUserPlace(inFlightRequestsByUser, userId); });
        next();
    };
};


/**
 * Frees a place of a user. A user without any request in progress is forgotten: the map only holds the users
 * whose requests are being handled.
 * @param inFlightRequestsByUser The number of requests in progress of each user
 * @param userId The user whose request ended
 */
function releaseUserPlace(inFlightRequestsByUser: Map<number, number>, userId: number) {
    const remainingRequests = (inFlightRequestsByUser.get(userId) ?? 1) - 1;
    if (remainingRequests <= 0) {
        inFlightRequestsByUser.delete(userId);
        return;
    }

    inFlightRequestsByUser.set(userId, remainingRequests);
}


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


/**
 * Concurrency limiter of the uploads (POST /vaults, PUT /vaults/:id/content), placed after the one of the content
 * routes. A download only holds one chunk of a vault in memory, while an upload holds the whole vault two or three
 * times (the body, then the query sending it to the database): the uploads are the ones that fill the memory.
 *
 * @module middlewares/uploadConcurrencyLimiter
 */
export const uploadConcurrencyLimiter = buildConcurrencyLimiter(AppConfig.max_concurrent_uploads);


/**
 * Concurrency limiter of the content routes for each user, placed before the global one: a user at the maximum
 * never takes a place of the other users.
 *
 * @module middlewares/userContentConcurrencyLimiter
 */
export const userContentConcurrencyLimiter = buildUserConcurrencyLimiter(AppConfig.max_concurrent_content_requests_per_user);
