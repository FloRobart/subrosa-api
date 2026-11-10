import { Request, Response, NextFunction } from "express";



/**
 * Middleware forbidding every cache to keep a response of the API: the bytes of a vault, its metadata,
 * and even an error must never be served again from a browser or a proxy.
 * The static public files (the favicon) set their own cache header afterwards, as they are public.
 * @param req Request
 * @param res Response
 * @param next NextFunction
 */
export const noStore = (_req: Request, res: Response, next: NextFunction) => {
    res.set({
        "Cache-Control": "no-store",
        /* For the HTTP/1.0 caches, which ignore Cache-Control */
        "Pragma": "no-cache",
    });

    next();
};
