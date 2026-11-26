import { AppError } from '../../core/models/AppError.model';
import * as HealthRepository from './health.repository';



/*========*/
/* SELECT */
/*========*/
/**
 * Check that the API can serve requests: every route of the vaults needs the database.
 * The cause of a failure is logged by the database model: the client only learns that the API is unavailable.
 * @throws AppError 503 if the database does not answer.
 */
export async function checkHealth(): Promise<void> {
    try {
        await HealthRepository.pingDatabase();
    } catch (error) {
        throw new AppError("Service unavailable: the database does not answer", 503);
    }
}
