import app from './app';
import { Database } from './core/models/Database.model';
import AppConfig from './config/AppConfig';
import { registerGracefulShutdown } from './core/utils/graceful_shutdown';
import { createHttpServer } from './core/utils/http_server';
import * as logger from './core/utils/logger';



(async () => {
    /*========================*/
    /* Connection to Database */
    /*========================*/
    const database = new Database(AppConfig.db_uri, {
        statementTimeout: AppConfig.db_statement_timeout,
        connectionTimeout: AppConfig.db_connection_timeout,
        idleTimeout: AppConfig.db_idle_timeout,
    });

    try {
        await database.connect();
        logger.success("Connected to database successfully");
    } catch (error) {
        logger.error(error);
        process.exit(1);
    }


    /*==================*/
    /* Server listening */
    /*==================*/
    const server = createHttpServer(app);

    server.listen(AppConfig.app_port, AppConfig.host_name, () => {
        logger.success("Server running at PORT :", AppConfig.app_port, "!");
        logger.success("Server running at URL :", AppConfig.base_url, "!");
        logger.success("Server documentation running at URL :", AppConfig.base_url + "/api-docs", "!");
    });

    server.on("error", (error: Error) => {
        logger.error("FAILED STARTING SERVER\n");
        logger.error(error);
        process.exit(1);
    });


    /*==========*/
    /* Shutdown */
    /*==========*/
    registerGracefulShutdown(server, database);
})();
