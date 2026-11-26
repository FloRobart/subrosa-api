import rateLimit, { RateLimitRequestHandler } from "express-rate-limit";
import { Request } from "express";
import AppConfig from "../../config/AppConfig";



/**
 * Builds a rate limiter middleware limiting the number of vault uploads of a single user, whatever the IP
 * addresses they come from. It completes the limiter per IP address: an upload weighs up to 32 MiB, held
 * in memory then written in the database, so these are the heaviest requests of the API.
 * The user is the one given by the authorization middleware, which runs before: every request carries one.
 * @param limit The number of uploads allowed per user in the window
 * @param windowMs The length of the window, in milliseconds
 * @returns Express middleware answering 429 beyond the limit
 */
export const buildUserWriteLimiter = (limit: number, windowMs: number): RateLimitRequestHandler => rateLimit({
    windowMs,
    limit,
    keyGenerator: (req: Request) => String(req.body.user.id),

    // Return JSON response for 429 so clients (like the swagger UI) can handle it cleanly
    handler: (_req, res) => {
        res.status(429).json({ error: "Too many writes, please try again later." });
    },
    // Enable standard rate limit headers and disable legacy ones
    standardHeaders: true,
    legacyHeaders: false,
});


/**
 * Rate limiter of the routes uploading the bytes of a vault (POST /vaults, PUT /vaults/:id/content).
 *
 * @module middlewares/userWriteLimiter
 */
export const userWriteLimiter = buildUserWriteLimiter(AppConfig.user_write_limit, AppConfig.user_write_limit_window);
