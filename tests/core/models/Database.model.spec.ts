import pg from 'pg';
import { Database, DatabaseTimeouts, UniqueViolationError } from '../../../src/core/models/Database.model';
import * as logger from '../../../src/core/utils/logger';



/* The driver is replaced by a mock: no database is needed to check how the pool is built */
jest.mock('pg', () => ({ Pool: jest.fn() }));
const poolMock = pg.Pool as unknown as jest.Mock;

/* The lines of the log are checked, not printed */
jest.mock('../../../src/core/utils/logger');
const logErrorMock = logger.error as jest.Mock;

/* Bytes of a vault and name sent by a client, which must never reach the logs */
const SECRET_PARAMETER = 'secret-parameter-value';

const DB_URI = 'postgresql://subrosa:secret@subrosa-database:5432/subrosa';

const TIMEOUTS: DatabaseTimeouts = {
    statementTimeout: 30 * 1000,
    connectionTimeout: 5 * 1000,
    idleTimeout: 10 * 1000,
};



/**
 * Database tests: the pool of connections carries the timeouts of the configuration.
 */
describe('Database tests', () => {
    let pool: { on: jest.Mock, query: jest.Mock, end: jest.Mock };


    beforeEach(() => {
        pool = { on: jest.fn(), query: jest.fn().mockResolvedValue({ rows: [] }), end: jest.fn().mockResolvedValue(undefined) };
        poolMock.mockImplementation(() => pool);
    });


    afterEach(async () => {
        /* The pool is shared by the whole application: the next test must start without one */
        await new Database(DB_URI, TIMEOUTS).close();
    });


    it('Builds the pool with the timeouts of the queries, of the connections and of the idle connections', async () => {
        await new Database(DB_URI, TIMEOUTS).connect();

        expect(poolMock).toHaveBeenCalledWith({
            connectionString: DB_URI,
            statement_timeout: TIMEOUTS.statementTimeout,
            connectionTimeoutMillis: TIMEOUTS.connectionTimeout,
            idleTimeoutMillis: TIMEOUTS.idleTimeout,
        });
    });


    it('Checks that the database answers before keeping the pool', async () => {
        pool.query.mockRejectedValue(new Error('connection refused'));

        await expect(new Database(DB_URI, TIMEOUTS).connect()).rejects.toMatchObject({ message: 'Database connection failed' });
        await expect(Database.execute({ text: 'SELECT 1', values: [] })).rejects.toMatchObject({ message: 'Database not connected' });
    });


    it('Logs why the database could not be reached, without the connection string', async () => {
        pool.query.mockRejectedValue(buildDatabaseError('28P01', 'password authentication failed for user "subrosa"'));

        await expect(new Database(DB_URI, TIMEOUTS).connect()).rejects.toMatchObject({ message: 'Database connection failed' });

        expect(loggedText()).toContain('28P01');
        expect(loggedText()).toContain('password authentication failed for user "subrosa"');
        expect(loggedText()).not.toContain('secret@');
    });


    it('Logs the code and the message of a failed query, while the client only gets a neutral message', async () => {
        await new Database(DB_URI, TIMEOUTS).connect();
        pool.query.mockRejectedValue(buildDatabaseError('57014', 'canceling statement due to statement timeout'));

        const query = Database.execute({ text: 'UPDATE vaults SET name = $1', values: [SECRET_PARAMETER] });

        await expect(query).rejects.toMatchObject({ message: 'Database unknown error', httpStatus: 500 });
        expect(loggedText()).toContain('57014');
        expect(loggedText()).toContain('canceling statement due to statement timeout');
    });


    it('Never logs the parameters of a failed query, nor the detail PostgreSQL builds from them', async () => {
        await new Database(DB_URI, TIMEOUTS).connect();
        pool.query.mockRejectedValue(buildDatabaseError('23514', 'new row violates check constraint'));

        await expect(Database.execute({ text: 'UPDATE vaults SET name = $1', values: [SECRET_PARAMETER] })).rejects.toBeDefined();

        expect(logErrorMock).toHaveBeenCalledTimes(1);
        expect(loggedText()).not.toContain(SECRET_PARAMETER);
    });


    it('Does not log a unique violation, which is an answer to the client and not a failure', async () => {
        await new Database(DB_URI, TIMEOUTS).connect();
        pool.query.mockRejectedValue(buildDatabaseError('23505', 'duplicate key value violates unique constraint'));

        await expect(Database.execute({ text: 'INSERT INTO vaults ...', values: [SECRET_PARAMETER] })).rejects.toBeInstanceOf(UniqueViolationError);

        expect(logErrorMock).not.toHaveBeenCalled();
    });


    it('Logs an error met in a transaction once, then rolls the transaction back', async () => {
        const client = { query: jest.fn().mockResolvedValue({ rows: [] }), release: jest.fn() };
        const failingPool = { ...pool, connect: jest.fn().mockResolvedValue(client) };
        poolMock.mockImplementation(() => failingPool);
        await new Database(DB_URI, TIMEOUTS).connect();

        const transaction = Database.transaction(async (execute) => {
            client.query.mockRejectedValueOnce(buildDatabaseError('42501', 'permission denied for table vaults'));
            await execute({ text: 'DELETE FROM vaults WHERE user_id = $1', values: [42] });
        });

        await expect(transaction).rejects.toMatchObject({ message: 'Database unknown error' });
        expect(logErrorMock).toHaveBeenCalledTimes(1);
        expect(loggedText()).toContain('permission denied for table vaults');
        expect(client.query).toHaveBeenLastCalledWith('ROLLBACK');
        expect(client.release).toHaveBeenCalledTimes(1);
    });
});



/*=========*/
/* HELPERS */
/*=========*/
/**
 * Builds an error like the ones of the driver: a code, a message, and the fields built from the values of the
 * query, which must stay out of the logs.
 * @param code The code PostgreSQL gives to the error
 * @param message The message of the error
 * @returns The error
 */
function buildDatabaseError(code: string, message: string): Error {
    return Object.assign(new Error(message), {
        code,
        detail: `Failing row contains (${SECRET_PARAMETER}).`,
        where: `parameter $1 = '${SECRET_PARAMETER}'`,
        parameters: [SECRET_PARAMETER],
    });
}

/**
 * Gathers everything given to the error log.
 * @returns The text of the logged lines
 */
function loggedText(): string {
    return logErrorMock.mock.calls.flat().map((part) => typeof part === 'string' ? part : JSON.stringify(part)).join(' ');
}
