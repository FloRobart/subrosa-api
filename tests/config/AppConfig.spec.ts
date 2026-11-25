import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';



/**
 * AppConfig secrets tests
 */
describe('AppConfig secrets tests', () => {
    const originalEnvironment = process.env;
    let temporaryDirectory: string;


    /**
     * Writes a secret in the temporary directory.
     * @param content The content of the file
     * @returns The path of the file
     */
    function writeSecretFile(content: string): string {
        const secretFile = path.join(temporaryDirectory, 'secret');
        fs.writeFileSync(secretFile, content);

        return secretFile;
    }


    beforeEach(() => {
        process.env = { ...originalEnvironment };
        delete process.env.DB_PASSWORD_FILE;

        process.env.DB_SCHEME = 'postgresql';
        process.env.DB_USER = 'subrosa';
        process.env.DB_HOST = 'subrosa-database';
        process.env.DB_NAME = 'subrosa';

        temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'subrosa-secrets-'));
    });


    afterEach(() => {
        process.env = originalEnvironment;
        fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    });


    it('Reads the database password from the variable when no file is given', () => {
        process.env.DB_PASSWORD = 'from-variable';

        expect(loadAppConfig().db_uri).toBe('postgresql://subrosa:from-variable@subrosa-database:5432/subrosa');
    });


    it('Prefers the file to the variable, without its line break', () => {
        process.env.DB_PASSWORD = 'from-variable';
        process.env.DB_PASSWORD_FILE = writeSecretFile('from-file\n');

        expect(loadAppConfig().db_uri).toBe('postgresql://subrosa:from-file@subrosa-database:5432/subrosa');
    });


    it('Stops when the file cannot be read', () => {
        process.env.DB_PASSWORD_FILE = path.join(temporaryDirectory, 'missing');

        expect(() => loadAppConfig()).toThrow();
    });


    it('Percent-encodes the user and the password in the URI, so that a reserved character cannot break it', () => {
        process.env.DB_USER = 'sub rosa';
        process.env.DB_PASSWORD = 'p@ss:w/rd#1?é';

        expect(loadAppConfig().db_uri).toBe('postgresql://sub%20rosa:p%40ss%3Aw%2Frd%231%3F%C3%A9@subrosa-database:5432/subrosa');
    });
});



/**
 * AppConfig database tests
 */
describe('AppConfig database tests', () => {
    const originalEnvironment = process.env;


    beforeEach(() => {
        process.env = { ...originalEnvironment };

        /* Without this mock, dotenv would read the timeouts from the .env file of the developer */
        jest.doMock('dotenv', () => ({ config: jest.fn() }));
    });


    afterEach(() => {
        process.env = originalEnvironment;
        jest.dontMock('dotenv');
    });


    it('Uses the default timeouts of the database when the variables are not set', () => {
        delete process.env.DB_STATEMENT_TIMEOUT;
        delete process.env.DB_CONNECTION_TIMEOUT;
        delete process.env.DB_IDLE_TIMEOUT;

        const appConfig = loadAppConfig();

        expect(appConfig.db_statement_timeout).toBe(30 * 1000);
        expect(appConfig.db_connection_timeout).toBe(5 * 1000);
        expect(appConfig.db_idle_timeout).toBe(30 * 1000);
    });


    it('Reads the timeouts of the database from the environment, in milliseconds', () => {
        process.env.DB_STATEMENT_TIMEOUT = '10s';
        process.env.DB_CONNECTION_TIMEOUT = '2s';
        process.env.DB_IDLE_TIMEOUT = '1min';

        const appConfig = loadAppConfig();

        expect(appConfig.db_statement_timeout).toBe(10 * 1000);
        expect(appConfig.db_connection_timeout).toBe(2 * 1000);
        expect(appConfig.db_idle_timeout).toBe(60 * 1000);
    });


    it('Keeps a deleted vault 30 days unless the environment says otherwise', () => {
        delete process.env.VAULT_RETENTION_DAYS;
        expect(loadAppConfig().vault_retention_days).toBe(30);

        process.env.VAULT_RETENTION_DAYS = '7';
        expect(loadAppConfig().vault_retention_days).toBe(7);
    });
});



/**
 * AppConfig environment tests
 */
describe('AppConfig environment tests', () => {
    const originalEnvironment = process.env;


    beforeEach(() => {
        process.env = { ...originalEnvironment };

        /* Without this mock, dotenv would read APP_ENV from the .env file of the developer */
        jest.doMock('dotenv', () => ({ config: jest.fn() }));
    });


    afterEach(() => {
        process.env = originalEnvironment;
        jest.dontMock('dotenv');
    });


    it('Uses the production behaviours when APP_ENV is not set', () => {
        delete process.env.APP_ENV;

        expect(loadAppConfig().app_env).toBe('prod');
    });


    it('Keeps the environment given by APP_ENV, in lower case', () => {
        process.env.APP_ENV = 'DEV';

        expect(loadAppConfig().app_env).toBe('dev');
    });
});



/**
 * AppConfig limits tests
 */
describe('AppConfig limits tests', () => {
    const originalEnvironment = process.env;


    beforeEach(() => {
        process.env = { ...originalEnvironment };

        /* Without this mock, dotenv would read the limits from the .env file of the developer */
        jest.doMock('dotenv', () => ({ config: jest.fn() }));
    });


    afterEach(() => {
        process.env = originalEnvironment;
        jest.dontMock('dotenv');
    });


    it('Uses the default limits when the variables are not set', () => {
        delete process.env.USER_WRITE_LIMIT;
        delete process.env.USER_WRITE_LIMIT_WINDOW;
        delete process.env.MAX_CONCURRENT_CONTENT_REQUESTS;
        delete process.env.MAX_CONCURRENT_UPLOADS;

        const appConfig = loadAppConfig();

        expect(appConfig.user_write_limit).toBe(60);
        expect(appConfig.user_write_limit_window).toBe(10 * 60 * 1000);
        expect(appConfig.max_concurrent_content_requests).toBe(4);
        expect(appConfig.max_concurrent_uploads).toBe(2);
    });


    it('Reads the limits from the environment', () => {
        process.env.USER_WRITE_LIMIT = '5';
        process.env.USER_WRITE_LIMIT_WINDOW = '1min';
        process.env.MAX_CONCURRENT_CONTENT_REQUESTS = '2';
        process.env.MAX_CONCURRENT_UPLOADS = '1';

        const appConfig = loadAppConfig();

        expect(appConfig.user_write_limit).toBe(5);
        expect(appConfig.user_write_limit_window).toBe(60 * 1000);
        expect(appConfig.max_concurrent_content_requests).toBe(2);
        expect(appConfig.max_concurrent_uploads).toBe(1);
    });
});



/*=========*/
/* HELPERS */
/*=========*/
/**
 * Loads a fresh copy of AppConfig, because it reads the environment when it is imported.
 */
function loadAppConfig() {
    let appConfig;

    jest.isolateModules(() => {
        appConfig = require('../../src/config/AppConfig').default;
    });

    return appConfig as any;
}
