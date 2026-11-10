import { Request, Response, NextFunction } from "express";
import { ZodType } from "zod";
import { AppError } from "../../models/AppError.model";



/**
 * Middleware validating the 'If-Match' header, which carries the version of the resource the client last saw.
 * A request without this header is refused: the client must say which version it updates, so that a change
 * made on another device is never overwritten without being seen.
 * @param schema Zod schema to validate the header with.
 * @returns Express middleware with req.body.validatedData.headers["if-match"] containing the validated version.
 * @throws AppError with status 428 if the header is missing, 400 if it is invalid.
 */
export const ifMatchValidator = (schema: ZodType) => (req: Request, _res: Response, next: NextFunction) => {
    const ifMatchHeader = req.headers["if-match"];
    if (ifMatchHeader === undefined) { next(new AppError("If-Match header required", 428)); return; }

    try {
        const headers = { ...req.body.validatedData?.headers, "if-match": schema.parse(ifMatchHeader) };
        req.body = { ...req.body, validatedData: { ...req.body.validatedData, headers } };
        next();
    } catch (error) {
        next(new AppError("Invalid If-Match header", 400));
    }
};
