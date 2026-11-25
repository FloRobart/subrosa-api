import { z } from "zod";



/* Largest value of an INTEGER column of PostgreSQL: a bigger id cannot exist, and would make the query fail */
export const POSTGRESQL_INTEGER_MAX = 2147483647;

/* Decimal digits only, at most the 10 of POSTGRESQL_INTEGER_MAX: "0x10", "1e2" or "1.5" are not ids */
const DECIMAL_INTEGER_PATTERN = /^\d{1,10}$/;

/* Positive integer that fits an INTEGER column of PostgreSQL */
const PositiveIntegerSchema = z.int().min(1).max(POSTGRESQL_INTEGER_MAX);

/* Longest name of a vault, extension included: the size of the name column (VARCHAR(255)) */
const VAULT_NAME_MAX_LENGTH = 255;

/* Name of a vault: an allow list, so that no name can break a query, a header, a log or
   the file system of a device. The base name holds letters and digits of any script, combining accents,
   spaces and _ - . ( ) ' only. It starts with a letter, a digit or one of _ - ( ' (never a dot: a hidden
   file, nor a space, nor a lone accent), and ends neither with a space nor a dot (Windows drops them).
   The extension is .kdbx, in lower case. Every check is linear: no name can make the regex backtrack */
const VAULT_NAME_PATTERN = /^[\p{L}\p{N}_\-(')][\p{L}\p{M}\p{N} ._\-(')]*(?<![ .])\.kdbx$/u;

/* Names Windows keeps for its devices, whatever their case and extension: such a file cannot be created */
const WINDOWS_RESERVED_NAME_PATTERN = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *\./i;

/* Name of a vault, checked against the allow list. Normalized to NFC first: an accent sent
   as a letter followed by a combining accent gives the same name as the accented letter, for the unique
   index of the names of a user */
const VaultNameSchema = z.string()
    .trim()
    .normalize("NFC")
    .min(1)
    .max(VAULT_NAME_MAX_LENGTH)
    .regex(VAULT_NAME_PATTERN)
    .refine((name) => !WINDOWS_RESERVED_NAME_PATTERN.test(name), { message: "Reserved file name" });

/* SHA-256 of the bytes of a vault, in lower case hexadecimal, as the server computes it */
const ContentSha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

/* Bytes of a vault envelope, checked by the raw body validator before they reach the module */
const VaultContentBytesSchema = z.instanceof(Buffer);



/*===========*/
/* UTILITIES */
/*===========*/
/**
 * Converts the text of an id into a number, when it is only made of decimal digits.
 * Any other text is left as is, for the schema of the number to refuse it.
 * @param value The text of the id, or anything else
 * @returns The id as a number, or the value untouched
 */
function parseDecimalInteger(value: unknown): unknown {
    if (typeof value === "string" && DECIMAL_INTEGER_PATTERN.test(value)) return Number(value);

    return value;
}

/**
 * Reads a header as UTF-8. Node reads the bytes of a header as Latin-1, while a client sends the name of
 * a vault in UTF-8: its accents and its other scripts would otherwise be stored as garbled text.
 * A header whose bytes are not UTF-8 is kept as Node read it.
 * @param value The header as Node read it, or anything else
 * @returns The header as UTF-8, or the value untouched
 */
function decodeUtf8Header(value: unknown): unknown {
    if (typeof value !== "string") return value;

    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(value, "latin1"));
    } catch (error) {
        return value;
    }
}



/*========*/
/* SELECT */
/*========*/
/* Metadata of a vault: everything but its bytes, which only the content routes send */
export const VaultsSchema = z.object({
    id: z.uuid(),
    user_id: z.int().min(1),
    name: VaultNameSchema,
    size_bytes: z.int().min(1),
    content_sha256: ContentSha256Schema,
    version: z.int().min(1),

    /* When the vault was deleted, until it is restored or purged. null for a vault that is not deleted */
    deleted_at: z.date().nullable().readonly(),
    created_at: z.date().readonly(),
    updated_at: z.date().readonly(),
});

/* Digest of the bytes of a vault, computed by the server before they are stored */
export const VaultsContentDigestSchema = VaultsSchema.pick({
    size_bytes: true,
    content_sha256: true,
});

/* Metadata of a revision: the bytes of a vault before one of its updates */
export const VaultsRevisionsSchema = z.object({
    id: z.int().min(1),
    vault_id: z.uuid(),
    version: z.int().min(1),
    size_bytes: z.int().min(1),
    content_sha256: ContentSha256Schema,

    created_at: z.date().readonly(),
});

/* Revision with the name of its vault, which the content route sends as the name of the file */
export const VaultsRevisionsWithNameSchema = VaultsRevisionsSchema.extend({
    name: VaultNameSchema,
});



/*========*/
/* INSERT */
/*========*/
/* Name of a new vault, sent in a header because its bytes take the whole body */
export const VaultsInsertHeadersSchema = z.object({
    "x-vault-name": z.preprocess(decodeUtf8Header, VaultNameSchema),
});

/* New vault, as the controller gives it to the service */
export const VaultsInsertSchema = VaultsSchema.pick({
    user_id: true,
    name: true,
}).extend({
    content: VaultContentBytesSchema,
});

/* New vault with the digest of its bytes, as the service gives it to the repository */
export const VaultsInsertRowSchema = VaultsInsertSchema.extend(VaultsContentDigestSchema.shape);



/*========*/
/* UPDATE */
/*========*/
export const VaultsIdSchema = z.object({
    id: VaultsSchema.shape.id,
});

/* Renaming of a vault, sent as a JSON body */
export const VaultsUpdateBodySchema = VaultsSchema.pick({
    name: true,
});

/* Renaming of a vault, as the controller gives it to the service */
export const VaultsUpdateSchema = VaultsUpdateBodySchema.extend({
    id: VaultsSchema.shape.id,
    user_id: VaultsSchema.shape.user_id,
});

/* Version of the vault the client last saw, from the If-Match header: the entity tag sent with the bytes
   ("3", or W/"3" once weakened by a proxy), or the bare number */
export const VaultsIfMatchSchema = z.preprocess(
    (val) => typeof val === "string" ? parseDecimalInteger(val.trim().replace(/^(W\/)?"(.*)"$/, "$2")) : val,
    PositiveIntegerSchema,
);

/* New bytes of a vault, as the controller gives them to the service */
export const VaultsContentUpdateSchema = VaultsSchema.pick({
    id: true,
    user_id: true,
}).extend({
    content: VaultContentBytesSchema,
    expected_version: VaultsSchema.shape.version,
});

/* New bytes of a vault with their digest, as the service gives them to the repository */
export const VaultsContentUpdateRowSchema = VaultsContentUpdateSchema.omit({
    expected_version: true,
}).extend(VaultsContentDigestSchema.shape);



/*===========*/
/* REVISIONS */
/*===========*/
export const VaultsRevisionsIdSchema = VaultsIdSchema.extend({
    revisionId: z.preprocess(parseDecimalInteger, PositiveIntegerSchema),
});
