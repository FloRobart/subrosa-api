import pg from 'pg';
import { Database, DatabaseTimeouts } from '../../../src/core/models/Database.model';



/* The driver is replaced by a mock: no database is needed to check how the pool is built */
jest.mock('pg', () => ({ Pool: jest.fn() }));
const poolMock = pg.Pool as unknown as jest.Mock;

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
});
