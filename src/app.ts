import express from 'express';
import { errorHandler } from './core/middlewares/error.middleware';
import fs from 'node:fs';
import AppConfig from './config/AppConfig';
import { limiter } from './core/middlewares/rate_limiter.middleware';
import cors from 'cors';
import { defaultRouteHandler } from './core/middlewares/default_route.middleware';
import path from 'node:path';
import helmet from 'helmet';
import { helmetOptions } from './core/middlewares/helmet_http_headers.middleware';
import healthRoutes from './modules/health/health.routes';
import vaultsRoutes from './modules/vaults/vaults.routes';
import { authorizationValidator } from './core/middlewares/validators/auth_validator.middleware';
import { jsonBodyParser } from './core/middlewares/json_body_parser.middleware';
import { accessLogger } from './core/middlewares/access_logger.middleware';
import { noStore } from './core/middlewares/no_store.middleware';



const app = express();



/* Trust proxy in production */
if (AppConfig.app_env.includes('prod')) {
    app.set('trust proxy', 1);
}

/* No automatic entity tag: Express would compute a weak one from the JSON of a vault, which If-Match refuses.
   The content routes send their own, strong one: the SHA-256 of the bytes of the vault */
app.set('etag', false);

/* Access log: first, so that every request is logged, even one refused by the rate limiter or the authentication */
app.use(accessLogger);

/* No cache: nothing the API answers may be kept by a browser or a proxy */
app.use(noStore);

/* Cross Origin Resource Sharing (CORS) */
app.use(cors(AppConfig.corsOptions));

/* Security headers (Helmet) */
app.use(helmet(helmetOptions));

/* Rate Limiter */
app.use(limiter);

/* Body parser of the JSON routes: the content routes read the bytes of a vault themselves (see rawBodyValidator) */
app.use(jsonBodyParser);

/* Liveness check: the server is running, whatever the state of its database */
app.get('/', (_req, res) => { res.status(200).send('HEALTH CHECK') });

/* Health check of the container, before the authentication: it also asks the database */
app.use('/health', healthRoutes);

/* Favicon */
app.get("/favicon.ico", (_req, res) => {
    res.sendFile(path.join(process.cwd(), "public", "icons", "favicon.ico"));
});

/* Static public files */
app.use(express.static(path.join(process.cwd(), "public")));

/* Swagger setup for API documentation in development environment */
if (AppConfig.app_env.includes('dev')) {
    const swaggerUi = require('swagger-ui-express');
    const swaggerJsDoc = require('swagger-jsdoc');
    const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const swaggerOptions = {
        swaggerDefinition: {
            openapi: '3.0.0',
            info: {
                title: AppConfig.app_name,
                version: packageJson.version,
                description: `${AppConfig.app_name} documentation`,
            },
        },
        apis: [
            `${__dirname}/modules/**/*.ts`,
            `${__dirname}/modules/**/*.js`,
            `${__dirname}/swagger/**/*.ts`,
            `${__dirname}/swagger/**/*.js`,
        ],
    };

    const swaggerUiOptions = {
        explorer: false,
        swaggerOptions: {
            deepLinking: false,
        },
    };

    const swaggerDocs = swaggerJsDoc(swaggerOptions);
    app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocs, swaggerUiOptions));
    app.get('/api-docs.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.send(swaggerDocs);
    });
}


/* Authentication Middleware */
app.use(authorizationValidator);


/* Vaults routes */
app.use('/vaults', vaultsRoutes);


/* Default Route Handler (404) */
app.use(defaultRouteHandler);

/* Error Handler */
app.use(errorHandler);



export default app;
