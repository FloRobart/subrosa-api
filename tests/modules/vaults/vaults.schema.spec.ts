import { ZodError } from 'zod';
import { POSTGRESQL_INTEGER_MAX, VaultsIdSchema, VaultsIfMatchSchema, VaultsInsertHeadersSchema, VaultsRevisionsIdSchema, VaultsSchema, VaultsUpdateBodySchema } from '../../../src/modules/vaults/vaults.schema';



const VAULT_ID = '0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d';
const VAULT_NAME = 'subrosa_keepass_2026-11-09_16-30-12.kdbx';

/* Texts that Number() would read as a number, but that are not the decimal digits of an id */
const NOT_DECIMAL_INTEGERS = ['0x10', '1e2', '1.5', ' 3', '3 ', '+3', '0b11', 'Infinity'];

/* Ids too big for an INTEGER column of PostgreSQL */
const TOO_BIG_INTEGERS = [String(POSTGRESQL_INTEGER_MAX + 1), '99999999999', '12345678901234567890'];



/**
 * Vaults schemas tests
 */
describe('Vaults schemas tests', () => {
    /*=======*/
    /* NAMES */
    /*=======*/
    describe('Names', () => {
        it('Accepts the name of a KeePass file, trimmed, from the header or from the body', () => {
            expect(VaultsInsertHeadersSchema.parse({ 'x-vault-name': `  ${VAULT_NAME}  `, host: 'localhost' })).toEqual({ 'x-vault-name': VAULT_NAME });
            expect(VaultsUpdateBodySchema.parse({ name: 'Mes mots de passe.kdbx' })).toEqual({ name: 'Mes mots de passe.kdbx' });
        });


        it('Reads the name of the header as UTF-8, as the client sent it', () => {
            for (const name of ['Mes clés été.kdbx', '密码.kdbx', 'Ключи.kdbx']) {
                /* The client sends the bytes of the name in UTF-8, which Node reads as Latin-1 */
                const headerAsNodeReadsIt = Buffer.from(name, 'utf8').toString('latin1');

                expect(VaultsInsertHeadersSchema.parse({ 'x-vault-name': headerAsNodeReadsIt })).toEqual({ 'x-vault-name': name });
            }
        });


        it('Keeps the name of a header that is not UTF-8 as Node read it', () => {
            const latin1Name = 'Mes cl\xE9s.kdbx';

            expect(VaultsInsertHeadersSchema.parse({ 'x-vault-name': latin1Name })).toEqual({ 'x-vault-name': 'Mes clés.kdbx' });
        });


        it('Accepts a name of up to 255 characters', () => {
            const longestName = 'a'.repeat(250) + '.kdbx';

            expect(VaultsUpdateBodySchema.parse({ name: longestName }).name).toBe(longestName);
            expect(() => VaultsUpdateBodySchema.parse({ name: 'a' + longestName })).toThrow(ZodError);
        });


        it('Refuses a name that is not a KeePass file name', () => {
            for (const name of ['vault.txt', 'vault', '.kdbx', 'vault.kdbx.bak', '   ', '']) {
                expect(() => VaultsUpdateBodySchema.parse({ name })).toThrow(ZodError);
            }
        });


        it('Refuses a name holding a path separator or a control character', () => {
            for (const name of ['folder/vault.kdbx', 'folder\\vault.kdbx', '../vault.kdbx', 'vault\n.kdbx', 'vault\t.kdbx']) {
                expect(() => VaultsUpdateBodySchema.parse({ name })).toThrow(ZodError);
                expect(() => VaultsInsertHeadersSchema.parse({ 'x-vault-name': name })).toThrow(ZodError);
            }
        });


        it('Refuses a missing name', () => {
            expect(() => VaultsInsertHeadersSchema.parse({ host: 'localhost' })).toThrow(ZodError);
            expect(() => VaultsUpdateBodySchema.parse({})).toThrow(ZodError);
        });


        it('Accepts the letters and digits of any script, spaces and the allowed punctuation', () => {
            const allowedNames = [
                "Coffre d'Alice (2).kdbx",
                'mes-mots_de.passe.kdbx',
                '_perso.kdbx',
                '(pro).kdbx',
                'a.kdbx',
                '2026.kdbx',
                'Ключи.kdbx',
                'console.kdbx',
                'CON_perso.kdbx',
            ];

            for (const name of allowedNames) {
                expect(VaultsUpdateBodySchema.parse({ name }).name).toBe(name);
            }
        });


        it('Normalizes the name to NFC, so that an accent gives the same name however it is written', () => {
            const decomposedName = 'Cle\u0301s.kdbx';

            expect(VaultsUpdateBodySchema.parse({ name: decomposedName }).name).toBe('Cl\u00E9s.kdbx');
        });


        it('Refuses the characters that could inject something into a query, a header, a log or a page', () => {
            const injectionNames = [
                "'; DROP TABLE vaults; --.kdbx",
                '<script>alert(1)</script>.kdbx',
                'vault"name.kdbx',
                'vault;name.kdbx',
                'vault%00.kdbx',
                'vault\u0000.kdbx',
                'vault\r\nSet-Cookie: a=b.kdbx',
                '${process.exit()}.kdbx',
                'vault`whoami`.kdbx',
                'vault|name.kdbx',
                'vault*.kdbx',
                'vault:name.kdbx',
            ];

            for (const name of injectionNames) {
                expect(() => VaultsUpdateBodySchema.parse({ name })).toThrow(ZodError);
            }
        });


        it('Refuses the invisible and misleading Unicode characters', () => {
            const misleadingNames = [
                '\u202Exbdk.exe.kdbx',  /* Right-to-left override */
                'vault\u200B.kdbx',     /* Zero width space */
                'vault\u00A0name.kdbx', /* No-break space */
                'vault\u0085.kdbx',     /* C1 control character */
                'vault\uFFFD.kdbx',     /* Replacement character */
                'vault\uD800.kdbx',     /* Lone surrogate */
                '\u0301vault.kdbx',     /* Combining accent without a letter */
                '🔑.kdbx',              /* Emoji */
            ];

            for (const name of misleadingNames) {
                expect(() => VaultsUpdateBodySchema.parse({ name })).toThrow(ZodError);
            }
        });


        it('Refuses a name that a file system would hide, change or refuse', () => {
            const unsafeFileNames = [
                '.hidden.kdbx',
                'vault .kdbx',
                'vault..kdbx',
                'vault.KDBX',
                'CON.kdbx',
                'nul.kdbx',
                'Com1.kdbx',
                'LPT9.backup.kdbx',
                'aux .kdbx',
            ];

            for (const name of unsafeFileNames) {
                expect(() => VaultsUpdateBodySchema.parse({ name })).toThrow(ZodError);
            }
        });


        it('Refuses a very long header quickly, without making the pattern backtrack', () => {
            const hugeName = 'a'.repeat(100_000) + '.kdb';

            const startedAt = Date.now();
            expect(() => VaultsInsertHeadersSchema.parse({ 'x-vault-name': hugeName })).toThrow(ZodError);
            expect(Date.now() - startedAt).toBeLessThan(500);
        });
    });


    /*=====*/
    /* IDS */
    /*=====*/
    describe('Ids', () => {
        it('Accepts a UUID as the id of a vault', () => {
            expect(VaultsIdSchema.parse({ id: VAULT_ID })).toEqual({ id: VAULT_ID });
        });


        it('Refuses an id of vault that is not a UUID', () => {
            for (const id of ['1', 'not-a-uuid', VAULT_ID.slice(0, -1), '', undefined]) {
                expect(() => VaultsIdSchema.parse({ id })).toThrow(ZodError);
            }
        });


        it('Converts the id of a revision to a positive integer, up to the largest one of the database', () => {
            expect(VaultsRevisionsIdSchema.parse({ id: VAULT_ID, revisionId: '12' })).toEqual({ id: VAULT_ID, revisionId: 12 });
            expect(VaultsRevisionsIdSchema.parse({ id: VAULT_ID, revisionId: String(POSTGRESQL_INTEGER_MAX) })).toEqual({ id: VAULT_ID, revisionId: POSTGRESQL_INTEGER_MAX });
        });


        it('Refuses an id of revision that is not a positive integer', () => {
            for (const revisionId of ['0', '-1', 'abc', '', undefined]) {
                expect(() => VaultsRevisionsIdSchema.parse({ id: VAULT_ID, revisionId })).toThrow(ZodError);
            }
        });


        it('Refuses an id of revision that is not written with decimal digits only', () => {
            for (const revisionId of NOT_DECIMAL_INTEGERS) {
                expect(() => VaultsRevisionsIdSchema.parse({ id: VAULT_ID, revisionId })).toThrow(ZodError);
            }
        });


        it('Refuses an id of revision too big for the database', () => {
            for (const revisionId of TOO_BIG_INTEGERS) {
                expect(() => VaultsRevisionsIdSchema.parse({ id: VAULT_ID, revisionId })).toThrow(ZodError);
            }
        });
    });


    /*==========*/
    /* IF-MATCH */
    /*==========*/
    describe('If-Match', () => {
        it('Reads the version from an entity tag or from a bare number', () => {
            expect(VaultsIfMatchSchema.parse('"3"')).toBe(3);
            expect(VaultsIfMatchSchema.parse('3')).toBe(3);
            expect(VaultsIfMatchSchema.parse(3)).toBe(3);
            expect(VaultsIfMatchSchema.parse(' "12" ')).toBe(12);
            expect(VaultsIfMatchSchema.parse('W/"3"')).toBe(3);
            expect(VaultsIfMatchSchema.parse(`"${POSTGRESQL_INTEGER_MAX}"`)).toBe(POSTGRESQL_INTEGER_MAX);
        });


        it('Refuses anything but a positive integer version', () => {
            for (const ifMatch of ['"0"', '0', '"abc"', '*', '', '""', '"1.5"', '"-1"', null, undefined]) {
                expect(() => VaultsIfMatchSchema.parse(ifMatch)).toThrow(ZodError);
            }
        });


        it('Refuses a version that is not written with decimal digits only, or too big for the database', () => {
            for (const version of [...NOT_DECIMAL_INTEGERS, ...TOO_BIG_INTEGERS]) {
                expect(() => VaultsIfMatchSchema.parse(`"${version}"`)).toThrow(ZodError);
            }
        });
    });


    /*==========*/
    /* METADATA */
    /*==========*/
    describe('Metadata', () => {
        const vault = {
            id: VAULT_ID,
            user_id: 42,
            name: VAULT_NAME,
            size_bytes: 12345,
            content_sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
            version: 3,
            deleted_at: null,
            created_at: new Date('2026-11-09T15:30:12.000Z'),
            updated_at: new Date('2026-11-09T16:00:00.000Z'),
        };


        it('Carries the date of deletion of a vault, or null for a vault that is not deleted', () => {
            const deletedAt = new Date('2026-11-10T10:00:00.000Z');

            expect(VaultsSchema.parse(vault).deleted_at).toBeNull();
            expect(VaultsSchema.parse({ ...vault, deleted_at: deletedAt }).deleted_at).toEqual(deletedAt);
        });


        it('Refuses a vault without the date of deletion', () => {
            const { deleted_at, ...vaultWithoutDeletedAt } = vault;

            expect(() => VaultsSchema.parse(vaultWithoutDeletedAt)).toThrow(ZodError);
        });
    });
});
