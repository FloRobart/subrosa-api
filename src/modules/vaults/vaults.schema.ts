import { z } from "zod";



/* Largest value of an INTEGER column of PostgreSQL: a bigger id cannot exist, and would make the query fail */
export const POSTGRESQL_INTEGER_MAX = 2147483647;

/* Decimal digits only, at most the 10 of POSTGRESQL_INTEGER_MAX: "0x10", "1e2" or "1.5" are not ids */
const DECIMAL_INTEGER_PATTERN = /^\d{1,10}$/;

/* Positive integer that fits an INTEGER column of PostgreSQL */
const PositiveIntegerSchema = z.int().min(1).max(POSTGRESQL_INTEGER_MAX);

/* Name of the KeePass file, as the client saves it. No path separator nor control character: the name
   is sent back in the Content-Disposition header, and must never name a folder */
const VaultNameSchema = z.string().trim().min(1).max(255).regex(/^[^/\\\x00-\x1F\x7F]+\.kdbx$/);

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

/* Vault with its bytes, as the content routes read it */
export const VaultsContentSchema = VaultsSchema.extend({
    content: VaultContentBytesSchema,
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

/* Revision with its bytes and the name of its vault, as the content route reads it */
export const VaultsRevisionsContentSchema = VaultsRevisionsSchema.extend({
    name: VaultNameSchema,
    content: VaultContentBytesSchema,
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

/* Revision archived before the bytes of a vault change, as the service gives it to the repository */
export const VaultsRevisionsInsertSchema = VaultsRevisionsSchema.omit({
    id: true,
    created_at: true,
}).extend({
    content: VaultContentBytesSchema,
});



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
