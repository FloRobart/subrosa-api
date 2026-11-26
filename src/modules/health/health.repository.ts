import { AppError } from "../../core/models/AppError.model";
import { Database } from "../../core/models/Database.model";



/*========*/
/* SELECT */
/*========*/
/**
 * Ask the database for the simplest answer it can give, to know whether it is reachable.
 * @throws AppError if the database does not answer.
 */
export async function pingDatabase(): Promise<void> {
    try {
        await Database.execute({ text: "SELECT 1;", values: [] });
    } catch (error) {
        throw (error instanceof AppError) ? error : new AppError("Failed to reach the database", 500);
    }
}
