import { z } from "zod";
import { VaultsSchema, VaultsContentSchema, VaultsContentDigestSchema, VaultsRevisionsSchema, VaultsRevisionsContentSchema, VaultsInsertSchema, VaultsInsertRowSchema, VaultsRevisionsInsertSchema, VaultsUpdateSchema, VaultsContentUpdateSchema, VaultsContentUpdateRowSchema } from "./vaults.schema";


/* SELECT */
export type Vault = z.infer<typeof VaultsSchema>;
export type VaultContent = z.infer<typeof VaultsContentSchema>;
export type VaultContentDigest = z.infer<typeof VaultsContentDigestSchema>;
export type VaultRevision = z.infer<typeof VaultsRevisionsSchema>;
export type VaultRevisionContent = z.infer<typeof VaultsRevisionsContentSchema>;

/* INSERT */
export type VaultInsert = z.infer<typeof VaultsInsertSchema>;
export type VaultInsertRow = z.infer<typeof VaultsInsertRowSchema>;
export type VaultRevisionInsert = z.infer<typeof VaultsRevisionsInsertSchema>;

/* UPDATE */
export type VaultUpdate = z.infer<typeof VaultsUpdateSchema>;
export type VaultContentUpdate = z.infer<typeof VaultsContentUpdateSchema>;
export type VaultContentUpdateRow = z.infer<typeof VaultsContentUpdateRowSchema>;

/* Outcome of an update of the bytes: the updated vault, or the current one when the client was not up to date */
export type VaultContentUpdateResult = {
    conflict: boolean;
    vault: Vault;
};
