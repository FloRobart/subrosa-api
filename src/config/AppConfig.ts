import dotenv from 'dotenv';
import fs from 'node:fs';
import ms, { type StringValue } from 'ms';


dotenv.config();



interface AppConfigInterface {
    /* Application configuration */
    readonly app_name: string;
    readonly app_port: number;
    readonly host_name: string;
    readonly base_url: string;
    readonly app_env: string;
    readonly log_format: string;

    /* Database */
    readonly db_uri: string;
    /* Longest query, in milliseconds: beyond it, PostgreSQL cancels the query instead of holding a connection */
    readonly db_statement_timeout: number;
    /* Longest wait for a connection of the pool, in milliseconds: beyond it, the query fails instead of queueing forever */
    readonly db_connection_timeout: number;
    /* Time after which an unused connection of the pool is closed, in milliseconds */
    readonly db_idle_timeout: number;

    /* Vaults */
    /* Days a deleted vault can be restored, before it is purged with its revisions */
    readonly vault_retention_days: number;
    /* Interval between two purges of the deleted vaults whose retention delay is over, in milliseconds */
    readonly vault_purge_interval: number;

    /* Rate Limiting */
    readonly request_limit_per_second: number;
    readonly request_limit_time: number;
    /* Number of vault uploads a user can make in a window, whatever the IP addresses they come from */
    readonly user_write_limit: number;
    readonly user_write_limit_window: number;
    /* Number of requests the content routes handle at the same time: each one holds a vault in memory */
    readonly max_concurrent_content_requests: number;
    /* Number of requests of a single user the content routes handle at the same time */
    readonly max_concurrent_content_requests_per_user: number;
    /* Number of uploads handled at the same time: each one holds its vault two or three times in memory */
    readonly max_concurrent_uploads: number;

    /* Authentication */
    readonly auth_app_url: string;
    /* Maximum wait for an answer of the authentication server, in milliseconds */
    readonly auth_request_timeout: number;

    /* CORS */
    readonly corsOptions: {
        origin: string[];
        methods: string[];
        credentials: boolean;
        allowedHeaders: string[];
        exposedHeaders: string[];
    };
}


/**
 * Reads a secret from the file named by the variable <name>_FILE, otherwise from the variable <name>.
 * Production uses a file, so that the secret does not appear in "docker inspect".
 * A file that cannot be read stops the application: it must not start without its secrets.
 * @param name The name of the variable holding the secret in development
 * @returns The value of the secret, or an empty string if it is not set
 */
function readSecret(name: string): string {
    const secretFile = process.env[`${name}_FILE`];

    if (secretFile) {
        return fs.readFileSync(secretFile, 'utf8').trim();
    }

    return process.env[name] || '';
}

/**
 * Reads a duration from a variable of the environment (example: "30s", "5min"), in milliseconds.
 * @param name The name of the variable
 * @param defaultValue The duration used when the variable is not set or cannot be read (example: "30s")
 * @returns The duration, in milliseconds
 */
function readDuration(name: string, defaultValue: StringValue): number {
    return ms((process.env[name] as StringValue) || defaultValue) || ms(defaultValue);
}

/**
 * Builds the connection URI of the database. The user and the password are percent-encoded: a password
 * holding a reserved character ("@", "/", ":", "#"...) would otherwise break the URI.
 * @returns The connection URI
 */
function buildDatabaseUri(): string {
    const user = encodeURIComponent(process.env.DB_USER || '');
    const password = encodeURIComponent(readSecret('DB_PASSWORD'));

    return `${process.env.DB_SCHEME}://${user}:${password}@${process.env.DB_HOST}:5432/${process.env.DB_NAME}`;
}


const config: AppConfigInterface = {
    /* Application configuration */
    app_name: "SubRosa",
    app_port: 80,
    host_name: process.env.HOST_NAME || 'localhost',
    base_url: process.env.BASE_URL || 'http://localhost:80',
    /* Production when not set: a forgotten variable must not expose Swagger nor disable the Content-Security-Policy */
    app_env: process.env.APP_ENV?.toLowerCase() || 'prod',
    log_format: process.env.LOG_FORMAT || 'combined',

    /* Database */
    db_uri: buildDatabaseUri(),
    db_statement_timeout: readDuration('DB_STATEMENT_TIMEOUT', "30s"),
    db_connection_timeout: readDuration('DB_CONNECTION_TIMEOUT', "5s"),
    db_idle_timeout: readDuration('DB_IDLE_TIMEOUT', "30s"),

    /* Vaults */
    vault_retention_days: Math.round(Number(process.env.VAULT_RETENTION_DAYS)) || 30,
    vault_purge_interval: readDuration('VAULT_PURGE_INTERVAL', "1h"),

    /* Rate Limiting */
    request_limit_per_second: Math.round(Number(process.env.REQUEST_LIMIT_PER_SECOND)) || 10,
    request_limit_time: readDuration('REQUEST_LIMIT_TIME', "30min"),
    user_write_limit: Math.round(Number(process.env.USER_WRITE_LIMIT)) || 60,
    user_write_limit_window: readDuration('USER_WRITE_LIMIT_WINDOW', "10min"),
    max_concurrent_content_requests: Math.round(Number(process.env.MAX_CONCURRENT_CONTENT_REQUESTS)) || 4,
    max_concurrent_content_requests_per_user: Math.round(Number(process.env.MAX_CONCURRENT_CONTENT_REQUESTS_PER_USER)) || 2,
    max_concurrent_uploads: Math.round(Number(process.env.MAX_CONCURRENT_UPLOADS)) || 2,

    /* Authentication */
    auth_app_url: process.env.AUTH_APP_URL || 'http://localhost:26001',
    /* Without a limit, a slow authentication server would keep every request of the API waiting */
    auth_request_timeout: 5000,

    /* CORS */
    corsOptions: {
        origin: (process.env.CORS_ALLOWED_ORIGINS || '').split(',').map(origin => origin.trim()),
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        credentials: true,
        /* The headers of the content routes: the name of a new vault, and the version the client updates */
        allowedHeaders: ['Content-Type', 'Authorization', 'If-Match', 'X-Vault-Name'],
        /* The headers describing the bytes of a vault, which a browser hides from the client unless they are exposed */
        exposedHeaders: ['ETag', 'Content-Disposition', 'X-Vault-Version', 'X-Vault-Sha256'],
    },
};


export default config;
