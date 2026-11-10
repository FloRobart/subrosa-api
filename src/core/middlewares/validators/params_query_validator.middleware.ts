import { Request, Response, NextFunction } from "express";
import { ZodType } from "zod";
import { AppError } from "../../models/AppError.model";



/**
 * Generic middleware validating the path parameters of the request with Zod.
 * Only the path parameters are read: a query parameter of the same name can never replace one.
 * @param schema Zod schema to validate the parameters with.
 * @returns Express middleware with req.body.validatedData.params containing the validated parameters.
 * @throws AppError with status 400 if the validation fails.
 */
export const paramsValidator = (schema: ZodType) => (req: Request, _res: Response, next: NextFunction) => {
    try {
        req.body = { ...req.body, validatedData: { ...req.body?.validatedData, params: schema.parse(req.params) } };
        next();
    } catch (error) {
        next(new AppError("Invalid request data", 400));
    }
};


/**
 * Generic middleware validating the query string of the request with Zod.
 * @param schema Zod schema to validate the query string with.
 * @returns Express middleware with req.body.validatedData.query containing the validated query string.
 * @throws AppError with status 400 if the validation fails.
 */
export const queryValidator = (schema: ZodType) => (req: Request, _res: Response, next: NextFunction) => {
    try {
        req.body = { ...req.body, validatedData: { ...req.body?.validatedData, query: schema.parse(req.query) } };
        next();
    } catch (error) {
        next(new AppError("Invalid request data", 400));
    }
};
