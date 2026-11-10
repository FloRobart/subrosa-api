import { Request, Response, NextFunction } from "express";
import { ZodType } from "zod";
import { AppError } from "../../models/AppError.model";



/**
 * Generic middleware validating the headers of the request with Zod.
 * The validated headers keep the lower case name Node gives them (example: "x-vault-name").
 * @param schema Zod schema to validate the headers with.
 * @returns Express middleware with req.body.validatedData.headers containing the validated headers.
 * @throws AppError with status 400 if the validation fails.
 */
export const headersValidator = (schema: ZodType) => (req: Request, _res: Response, next: NextFunction) => {
    try {
        req.body = { ...req.body, validatedData: { ...req.body.validatedData, headers: schema.parse(req.headers) } };
        next();
    } catch (error) {
        next(new AppError("Invalid request data", 400));
    }
};
