import morgan from "morgan";
import { Request, RequestHandler } from "express";
import AppConfig from "../../config/AppConfig";



/* Value morgan writes for a token that has no value */
const EMPTY_TOKEN = "-";



/* The user of a line is the id given by the authorization middleware, which runs after the logger
   but before the answer: the line is written once the response is finished. Never the email:
   the access log must not hold the identity of the users */
morgan.token("remote-user", (req: Request) => {
    const userId: unknown = req.body?.user?.id;

    return userId === undefined ? EMPTY_TOKEN : String(userId);
});



/**
 * Builds the middleware writing one line per request in the access log.
 * It is registered before the rate limiter and the authentication, so that a refused request (429, 401...)
 * is logged like any other.
 * @param format The format of the lines (combined, common, dev, short, tiny...)
 * @param stream The stream the lines are written to
 * @returns Express middleware writing a line once the response is finished
 */
export const buildAccessLogger = (format: string, stream: { write: (line: string) => void }): RequestHandler => {
    return morgan(format, { stream });
};


/**
 * Access logger of the API, writing on the standard output.
 *
 * @module middlewares/accessLogger
 */
export const accessLogger = buildAccessLogger(AppConfig.log_format, process.stdout);
