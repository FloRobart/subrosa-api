import { AppError } from "../models/AppError.model";



/* Types of the errors raised by body-parser, which say why a body was refused */
export const BODY_TOO_LARGE_ERROR_TYPE = "entity.too.large";
export const BODY_COMPRESSED_ERROR_TYPE = "encoding.unsupported";



/**
 * Checks the type of an error raised by body-parser.
 * @param error Error given by a body parser
 * @param errorType The type to look for (BODY_TOO_LARGE_ERROR_TYPE, BODY_COMPRESSED_ERROR_TYPE...)
 * @returns true if the error is a body-parser error of this type
 */
export function isBodyParserError(error: unknown, errorType: string): boolean {
    return (error as { type?: unknown } | null)?.type === errorType;
}

/**
 * Builds the error refusing a compressed body. The body parsers of the API never inflate a body (inflate: false):
 * a few kilobytes of gzip could inflate to the whole body limit in memory.
 * @returns An AppError with status 415
 */
export function buildCompressedBodyError(): AppError {
    return new AppError("Compressed bodies are not accepted", 415);
}
