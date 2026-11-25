import { z } from "zod";
import { VaultsSchema, VaultsContentDigestSchema, VaultsRevisionsSchema, VaultsRevisionsWithNameSchema, VaultsInsertSchema, VaultsInsertRowSchema, VaultsUpdateSchema, VaultsContentUpdateSchema, VaultsContentUpdateRowSchema } from "./vaults.schema";


/* SELECT */
export type Vault = z.infer<typeof VaultsSchema>;
export type VaultContentDigest = z.infer<typeof VaultsContentDigestSchema>;
export type VaultRevision = z.infer<typeof VaultsRevisionsSchema>;
export type VaultRevisionWithName = z.infer<typeof VaultsRevisionsWithNameSchema>;

/* Bytes of a vault or of a revision, read chunk by chunk while they are sent, with what describes them */
export type VaultContentStream = Pick<Vault, "name" | "version" | "content_sha256" | "size_bytes"> & {
    chunks: AsyncIterable<Buffer>;
};

/* INSERT */
export type VaultInsert = z.infer<typeof VaultsInsertSchema>;
export type VaultInsertRow = z.infer<typeof VaultsInsertRowSchema>;

/* UPDATE */
export type VaultUpdate = z.infer<typeof VaultsUpdateSchema>;
export type VaultContentUpdate = z.infer<typeof VaultsContentUpdateSchema>;
export type VaultContentUpdateRow = z.infer<typeof VaultsContentUpdateRowSchema>;

/* Outcome of an update of the bytes: the updated vault, or the current one when the client was not up to date */
export type VaultContentUpdateResult = {
    conflict: boolean;
    vault: Vault;
};
