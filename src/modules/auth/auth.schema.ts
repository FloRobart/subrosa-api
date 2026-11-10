import z from "zod";



/*=========*/
/* Headers */
/*=========*/
/**
 * Validation schema of the 'Authorization' header holding a JWT.
 * The expected format is 'Bearer token'.
 */
export const AuthorizationHeaderSchema = z.string().trim().regex(/^Bearer\s[a-zA-Z0-9-_]+\.[a-zA-Z0-9-_]+\.[a-zA-Z0-9-_]+$/);


/*======*/
/* User */
/*======*/
/**
 * Validation schema of an email, with a preprocessing that normalizes it.
 */
const EmailSchema = z.preprocess(
    (val) => typeof val === "string" ? val.toLowerCase().replace(/\s+/g, "") : val,
    z.email()
);

/**
 * Validation schema of a pseudo.
 */
const PseudoSchema = z.string().trim().min(3).max(255);

/**
 * Validation schema of a "safe" user (without sensitive information), as the authentication server sends it.
 */
export const UserSafeSchema = z.object({
    id: z.int().min(1),
    email: EmailSchema,
    pseudo: PseudoSchema,

    auth_methods_id: z.int().min(1),
    is_connected: z.boolean(),
    is_verified_email: z.boolean(),
    last_logout_at: z.string().nonempty(),

    created_at: z.string().nonempty(),
});
