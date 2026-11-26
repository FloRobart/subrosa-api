import { Request, Response, NextFunction, RequestHandler } from "express";
import AppConfig from "../../config/AppConfig";



/* Seconds after which a refused client may try again: a request of the content routes usually lasts under a second */
const RETRY_AFTER_SECONDS = "1";



/**
 * Builds a middleware limiting the number of requests handled at the same time by the routes it protects.
 * The content routes hold bytes of a vault in memory (the whole vault, up to 32 MiB, for an upload): without a cap,
 * a few concurrent uploads would exhaust the memory of the container. The counter lives in the process: each
 * instance of the API has its own.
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
 * with slow requests, and every other user would only get 503 answers. The user is the one given by the authorization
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
 * Concurrency limiter of the downloads (GET /vaults/:id/content). A download only holds one chunk of a vault
 * in memory: the downloads have many places, and never wait for the uploads, which have their own.
 *
 * @module middlewares/downloadConcurrencyLimiter
 */
export const downloadConcurrencyLimiter = buildConcurrencyLimiter(AppConfig.max_concurrent_downloads);


/**
 * Concurrency limiter of the downloads for each user, placed before the global one: a user at the maximum
 * never takes a place of the other users.
 *
 * @module middlewares/userDownloadConcurrencyLimiter
 */
export const userDownloadConcurrencyLimiter = buildUserConcurrencyLimiter(AppConfig.max_concurrent_downloads_per_user);


/**
 * Concurrency limiter of the uploads (POST /vaults, PUT /vaults/:id/content). An upload holds the whole vault
 * two or three times in memory (the body, then the query sending it to the database): the uploads are the ones
 * that fill the memory, so they have few places.
 *
 * @module middlewares/uploadConcurrencyLimiter
 */
export const uploadConcurrencyLimiter = buildConcurrencyLimiter(AppConfig.max_concurrent_uploads);


/**
 * Concurrency limiter of the uploads for each user, placed before the global one: a user at the maximum
 * never takes a place of the other users. The uploads have few places: a single user must not hold them all.
 *
 * @module middlewares/userUploadConcurrencyLimiter
 */
export const userUploadConcurrencyLimiter = buildUserConcurrencyLimiter(AppConfig.max_concurrent_uploads_per_user);
