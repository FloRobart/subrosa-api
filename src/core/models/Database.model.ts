import pg from 'pg';
import * as logger from "../utils/logger";
import { AppError } from './AppError.model';



/* Code of the error raised by PostgreSQL when a row breaks a unique constraint */
const UNIQUE_VIOLATION_CODE = '23505';



/*=========================*/
/* Abstract Database Model */
/*=========================*/
/**
 * Database schema defining the IDatabase interface and Query type.
 */
export interface IDatabase {
    connect(): Promise<void>;
    close(): Promise<void>;
}

/**
 * Query type representing a database query with text and optional values.
 * A Buffer carries the bytes of a BYTEA column.
 */
export type Query = {
    text: string;
    values: (string | number | boolean | Buffer | null)[] | undefined;
};

/**
 * Function executing a query: on the pool, or on the connection of a transaction.
 */
export type QueryExecutor = <T = any>(query: Query) => Promise<T[]>;

/**
 * Timeouts of the pool of connections, in milliseconds.
 */
export type DatabaseTimeouts = {
    /* Longest query: beyond it, PostgreSQL cancels the query instead of holding a connection */
    statementTimeout: number;
    /* Longest wait for a connection of the pool: beyond it, the query fails instead of queueing forever */
    connectionTimeout: number;
    /* Time after which an unused connection of the pool is closed */
    idleTimeout: number;
};

/**
 * Error thrown when a query breaks a unique constraint: the row already exists.
 * The repositories catch it to name the duplicate in their own message.
 */
export class UniqueViolationError extends AppError {
    constructor() {
        super("Row already exists", 409);
    }
}

/**
 * Abstract Database class implementing the IDatabase interface.
 * This class provides methods to connect to, close, and execute queries on the database.
 * @abstract
 * @implements {IDatabase}
 * @method connect - Connects to the database.
 * @method close - Closes the database connection.
 * @method static execute - Executes a query on the database.
 * @method static transaction - Executes several queries in one transaction.
 */
export abstract class ADatabase implements IDatabase {
    protected static pool: pg.Pool | null = null;

    abstract connect(): Promise<void>;
    abstract close(): Promise<void>;

    /**
     * Executes a query on the database
     * @async
     * @param query The query to execute
     * @returns Array of rows returned by the query or an empty array if no rows are returned
     * @throws AppError if the database is not connected or if the query fails
     */
    static async execute<T = any>(query: Query): Promise<T[]> {
        if (!this.pool) throw new AppError('Database not connected');

        return executeOn<T>(this.pool, query);
    }

    /**
     * Executes several queries in one transaction: either all of them are applied, or none.
     * The queries run on a single connection of the pool, through the executor given to the callback.
     * @async
     * @param queries The queries to execute, given the executor of the transaction
     * @returns The value returned by the callback, once the transaction is committed
     * @throws AppError if the database is not connected or if a query fails, once the transaction is rolled back
     * @example
     * const vault = await Database.transaction(async (execute) => {
     *     await execute({ text: 'SELECT pg_advisory_xact_lock(...)', values: [...] });
     *     const rows = await execute({ text: 'UPDATE vaults SET ... RETURNING *', values: [...] });
     *     return rows[0];
     * });
     */
    static async transaction<T>(queries: (execute: QueryExecutor) => Promise<T>): Promise<T> {
        if (!this.pool) throw new AppError('Database not connected');
        const client = await this.pool.connect().catch((error: unknown) => {
            logDatabaseError("connection of a transaction", error);
            throw new AppError('Database connection failed');
        });

        try {
            await client.query('BEGIN');
            const result = await queries((query) => executeOn(client, query));
            await client.query('COMMIT');

            return result;
        } catch (error) {
            /* A failed rollback is not reported: the error of the query matters more, and the
               database rolls a broken connection back by itself */
            await client.query('ROLLBACK').catch(() => undefined);
            throw toAppError(error);
        } finally {
            client.release();
        }
    }
}


/**
 * Executes a query on a pool or on one of its connections.
 * @param connection The pool, or the connection of a transaction
 * @param query The query to execute
 * @returns Array of rows returned by the query or an empty array if no rows are returned
 * @throws AppError if the query fails
 */
async function executeOn<T>(connection: pg.Pool | pg.PoolClient, query: Query): Promise<T[]> {
    try {
        const res = await connection.query(query.text, query.values);
        if (res.rows === null) { throw new AppError('Database query failed'); }

        return res.rows || [];
    } catch (error) {
        throw toAppError(error);
    }
}

/**
 * Converts an error of the database into an AppError, whose message can be sent to the client.
 * A unique violation comes from a value sent by the client, which can fix it. Any other error is
 * unexpected: its message could reveal how the database works, so it only goes to the logs.
 * @param error Error thrown by the driver or by a query
 * @returns The AppError to throw
 */
function toAppError(error: unknown): AppError {
    if (error instanceof AppError) return error;
    if ((error as { code?: unknown } | null)?.code === UNIQUE_VIOLATION_CODE) return new UniqueViolationError();

    logDatabaseError("query", error);
    return new AppError("Database unknown error");
}

/**
 * Logs the cause of an error of the database, before the error is replaced by a message a client may read:
 * a timeout, a missing privilege and a wrong password would otherwise all leave the same line in the logs.
 * Only the code and the message of the error are logged. Its other fields (the detail of PostgreSQL, the
 * query, its parameters) may hold values sent by a client, and never reach the logs.
 * @param operation What the API was asking the database
 * @param error Error thrown by the driver or by a query
 */
function logDatabaseError(operation: string, error: unknown): void {
    const { code, message } = (error ?? {}) as { code?: unknown, message?: unknown };

    logger.error(`DATABASE ERROR (${operation}) :`, `[${code ?? "no code"}]`, message ?? error);
}



/*================*/
/* Database Model */
/*================*/
/**
 * Database class to manage PostgreSQL connections and queries.
 * A pool of connections is used: a connection broken by a restart of the database is replaced
 * by a new one at the next query, so the server never has to be restarted for it.
 * @extends ADatabase
 * @method connect - Connects to the database.
 * @method close - Closes the database connection.
 * @method static execute - Executes a query on the database.
 * @method static transaction - Executes several queries in one transaction.
 * @example
 * const db = new Database('postgresql://user:password@localhost:5432/mydb');
 * const rows = await Database.execute({ text: 'SELECT * FROM mytable', values: [] });
 */
export class Database extends ADatabase {
    constructor(private dburi: string, private timeouts: DatabaseTimeouts) { super(); }

    /**
     * Creates the pool of connections, then checks that the database answers.
     * Every connection carries the timeouts: a query that never ends, or a pool that never answers,
     * would otherwise keep the requests of the API waiting forever.
     * @async
     * @example dburi = "postgresql://<user>:<password>@<host>:<port>/<db_name>"
     * @throws AppError if the database cannot be reached
     */
    async connect(): Promise<void> {
        try {
            if (Database.pool) return;
            const pool = new pg.Pool({
                connectionString: this.dburi,
                statement_timeout: this.timeouts.statementTimeout,
                connectionTimeoutMillis: this.timeouts.connectionTimeout,
                idleTimeoutMillis: this.timeouts.idleTimeout,
            });

            /* Without this listener, an idle connection broken by the database would stop the whole server */
            pool.on('error', (error: Error) => logDatabaseError("idle connection", error));

            /* The pool only connects at the first query: this one keeps the server from starting without its database */
            await pool.query('SELECT 1');
            Database.pool = pool;
        } catch (error) {
            logDatabaseError("connection", error);
            throw new AppError('Database connection failed');
        }
    }

    /**
     * Closes every connection of the pool
     * @async
     * @throws AppError if the connections cannot be closed
     */
    async close(): Promise<void> {
        try {
            if (!Database.pool) return;
            await Database.pool.end();
            Database.pool = null;
        } catch (error) {
            logDatabaseError("disconnection", error);
            throw new AppError('Database disconnection failed');
        }
    }
}
