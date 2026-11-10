import express, { Express, Request, Response } from 'express';
import { once } from 'node:events';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { z } from 'zod';
import { errorHandler } from '../../../../src/core/middlewares/error.middleware';
import { paramsValidator, queryValidator } from '../../../../src/core/middlewares/validators/params_query_validator.middleware';



/* The refusals are expected in these tests: nothing needs to be printed */
jest.mock('../../../../src/core/utils/logger');

const VAULT_ID = '0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d';
const OTHER_VAULT_ID = '9f8e7d6c-5b4a-4321-8765-0e1f2a3b4c5d';

const ParamsSchema = z.object({ id: z.uuid() });
const QuerySchema = z.object({ page: z.coerce.number().int().min(1) });



/**
 * Parameters and query string validators tests, through a real HTTP server: the parameters are read from the URL like in the API.
 */
describe('Parameters and query string validators tests', () => {
    let server: Server;
    let url: string;


    beforeAll(async () => {
        server = buildApp().listen(0, '127.0.0.1');
        await once(server, 'listening');
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });


    afterAll(() => {
        server.close();
    });


    it('Validates the path parameters and the query string apart from each other', async () => {
        const response = await get(`${url}/vaults/${VAULT_ID}?page=2`);

        expect(response).toEqual({ status: 200, body: { params: { id: VAULT_ID }, query: { page: 2 } } });
    });


    it('Never lets a query parameter replace a path parameter of the same name', async () => {
        const response = await get(`${url}/vaults/${VAULT_ID}?id=${OTHER_VAULT_ID}&page=1`);

        expect(response).toEqual({ status: 200, body: { params: { id: VAULT_ID }, query: { page: 1 } } });
    });


    it('Keeps only the validated fields, from the path parameters as from the query string', async () => {
        const response = await get(`${url}/vaults/${VAULT_ID}?page=1&unknown=value`);

        expect(response).toEqual({ status: 200, body: { params: { id: VAULT_ID }, query: { page: 1 } } });
    });


    it('Refuses an invalid path parameter, then an invalid query string', async () => {
        const invalidId = await get(`${url}/vaults/not-a-uuid?page=1`);
        const invalidPage = await get(`${url}/vaults/${VAULT_ID}?page=0`);

        expect(invalidId).toEqual({ status: 400, body: 'Invalid request data' });
        expect(invalidPage).toEqual({ status: 400, body: 'Invalid request data' });
    });
});



/*=========*/
/* HELPERS */
/*=========*/
/**
 * Builds an application with the same error handler as the API, whose route validates its path parameters
 * and its query string, then answers with the validated data.
 * @returns The application
 */
function buildApp(): Express {
    const app = express();
    app.get('/vaults/:id', paramsValidator(ParamsSchema), queryValidator(QuerySchema), (req: Request, res: Response) => {
        res.status(200).json({ params: req.body.validatedData.params, query: req.body.validatedData.query });
    });
    app.use(errorHandler);

    return app;
}

/**
 * Sends a request to the application.
 * @param url The URL of the route
 * @returns The status and the JSON body of the response
 */
async function get(url: string): Promise<{ status: number, body: unknown }> {
    const response = await fetch(url);

    return { status: response.status, body: await response.json() };
}
