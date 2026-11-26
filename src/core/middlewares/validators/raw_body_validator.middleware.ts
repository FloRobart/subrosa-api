import express, { Request, Response, NextFunction } from "express";
import { AppError } from "../../models/AppError.model";
import { BODY_COMPRESSED_ERROR_TYPE, BODY_TOO_LARGE_ERROR_TYPE, buildCompressedBodyError, isBodyParserError } from "../../utils/body_parser_errors";



/* The application never sends a KeePass file as is: it wraps it in an envelope encrypted on the device
   (SubRosa Vault Envelope, "SRVE" then the version byte). The API only checks these 5 bytes: the rest of
   the envelope (salt, nonce, ciphertext, authentication tag) is opaque to it, by design.
   Version 2 is the only one accepted: the envelopes of version 1 did not tell which vault and which version
   of it they hold, and the application does not open them any more */
const ENVELOPE_MAGIC_BYTES = Buffer.from([0x53, 0x52, 0x56, 0x45, 0x02]);

/* Header of the envelope (magic bytes, version, salt, nonce) and the authentication tag that ends it:
   nothing shorter can be an envelope */
const ENVELOPE_MIN_BYTES = 49 + 16;

/* Largest vault accepted: a KeePass file weighs a few hundred kilobytes, or a few megabytes with attachments */
export const MAX_VAULT_CONTENT_BYTES = 32 * 1024 * 1024;

/* Reads the body of a request as a Buffer. Only the content routes use it: the other routes have a JSON body.
   A compressed body is refused (inflate: false): a few kilobytes of gzip could inflate to 32 MiB in memory */
const rawBodyParser = express.raw({ type: "application/octet-stream", limit: MAX_VAULT_CONTENT_BYTES, inflate: false });



/**
 * Middleware reading the raw body of the request as a vault envelope, then adding it in req.body.validatedData.content.
 * The raw body parser replaces req.body with the bytes: the rest of the body (the user, the data validated
 * so far) is restored around them.
 * @throws AppError with status 400 if the body is not a vault envelope, 413 if it is larger than MAX_VAULT_CONTENT_BYTES,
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
            const content = parseEnvelopeContent(parsedBody);
            req.body = { ...bodyBeforeParsing, validatedData: { ...bodyBeforeParsing?.validatedData, content } };
            next();
        } catch (validationError) {
            next(validationError);
        }
    });
};


/**
 * Checks that a body is a vault envelope: a Buffer at least as long as an empty envelope, starting with the
 * magic bytes and the version of the envelope. A check of form only: the API cannot open an envelope.
 * @param body The body read by the raw body parser
 * @returns The body, as a Buffer
 * @throws AppError with status 400 if the body is not a vault envelope
 */
function parseEnvelopeContent(body: unknown): Buffer {
    if (!Buffer.isBuffer(body) || body.length < ENVELOPE_MIN_BYTES) throw new AppError("Invalid vault file", 400);
    if (!body.subarray(0, ENVELOPE_MAGIC_BYTES.length).equals(ENVELOPE_MAGIC_BYTES)) throw new AppError("Invalid vault file", 400);

    return body;
}

/**
 * Converts an error of the raw body parser into an AppError.
 * @param error Error given by the raw body parser
 * @returns An AppError 413 for a body larger than the limit, 415 for a compressed body,
 * otherwise the error itself for the error middleware
 */
function toAppError(error: unknown): unknown {
    if (isBodyParserError(error, BODY_TOO_LARGE_ERROR_TYPE)) return new AppError("Vault file too large", 413);
    if (isBodyParserError(error, BODY_COMPRESSED_ERROR_TYPE)) return buildCompressedBodyError();

    return error;
}
