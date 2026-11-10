import express from "express";



/**
 * Body parser of the JSON routes. The content routes read the bytes of a vault themselves (see rawBodyValidator).
 * A compressed body is refused (inflate: false): a few kilobytes of gzip could inflate to the whole limit in memory.
 * The error middleware turns the refusal into a 415.
 *
 * @module middlewares/jsonBodyParser
 */
export const jsonBodyParser = express.json({ inflate: false });
