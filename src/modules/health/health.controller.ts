import { Request, Response, NextFunction } from 'express';
import * as HealthService from './health.service';



/*========*/
/* SELECT */
/*========*/
/**
 * Tell whether the API can serve requests, the database included.
 * @param _req The request object.
 * @param res The response object.
 * @param next The next middleware function.
 */
export const selectHealth = async (_req: Request, res: Response, next: NextFunction) => {
    try {
        await HealthService.checkHealth();
        res.status(200).json({ status: "ok" });
    } catch (error) {
        next(error);
    }
};
