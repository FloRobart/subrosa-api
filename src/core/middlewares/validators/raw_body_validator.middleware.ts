import express, { Request, Response, NextFunction } from "express";
import { AppError } from "../../models/AppError.model";
import { BODY_COMPRESSED_ERROR_TYPE, BODY_TOO_LARGE_ERROR_TYPE, buildCompressedBodyError, isBodyParserError } from "../../utils/body_parser_errors";



/* Every KDBX file starts with these bytes, whatever its version (KDBX 3 or 4) */
const KDBX_MAGIC_BYTES = Buffer.from([0x03, 0xD9, 0xA2, 0x9A, 0x67, 0xFB, 0x4B, 0xB5]);

/* Largest vault accepted: a KeePass file weighs a few hundred kilobytes, or a few megabytes with attachments */
export const MAX_VAULT_CONTENT_BYTES = 32 * 1024 * 1024;

/* Reads the body of a request as a Buffer. Only the content routes use it: the other routes have a JSON body.
   A compressed body is refused (inflate: false): a few kilobytes of gzip could inflate to 32 MiB in memory */
const rawBodyParser = express.raw({ type: "application/octet-stream", limit: MAX_VAULT_CONTENT_BYTES, inflate: false });



/**
 * Middleware reading the raw body of the request as a KDBX file, then adding it in req.body.validatedData.content.
 * The raw body parser replaces req.body with the bytes: the rest of the body (the user, the data validated
 * so far) is restored around them.
 * @throws AppError with status 400 if the body is not a KDBX file, 413 if it is larger than MAX_VAULT_CONTENT_BYTES,
 * 415 if it is compressed.
 */
export const rawBodyValidator = (req: Request, res: Response, next: NextFunction) => {
    const bodyBeforeParsing = req.body;

    rawBodyParser(req, res, (error?: unknown) => {
        /* Restored first: even a refused request is logged with its user */
        const parsedBody = req.body;
        req.body = bodyBeforeParsing;

        if (error) { next(toAppError(error)); return; }

        try {
            const content = parseKdbxContent(parsedBody);
            req.body = { ...bodyBeforeParsing, validatedData: { ...bodyBeforeParsing?.validatedData, content } };
            next();
        } catch (validationError) {
            next(validationError);
        }
    });
};


/**
 * Checks that a body is a KDBX file: a Buffer that is not empty and starts with the KDBX magic bytes.
 * @param body The body read by the raw body parser
 * @returns The body, as a Buffer
 * @throws AppError with status 400 if the body is not a KDBX file
 */
function parseKdbxContent(body: unknown): Buffer {
    if (!Buffer.isBuffer(body) || body.length === 0) throw new AppError("Invalid KDBX file", 400);
    if (!body.subarray(0, KDBX_MAGIC_BYTES.length).equals(KDBX_MAGIC_BYTES)) throw new AppError("Invalid KDBX file", 400);

    return body;
}

/**
 * Converts an error of the raw body parser into an AppError.
 * @param error Error given by the raw body parser
 * @returns An AppError 413 for a body larger than the limit, 415 for a compressed body,
 * otherwise the error itself for the error middleware
 */
function toAppError(error: unknown): unknown {
    if (isBodyParserError(error, BODY_TOO_LARGE_ERROR_TYPE)) return new AppError("KDBX file too large", 413);
    if (isBodyParserError(error, BODY_COMPRESSED_ERROR_TYPE)) return buildCompressedBodyError();

    return error;
}
