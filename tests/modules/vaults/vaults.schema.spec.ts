import { ZodError } from 'zod';
import { VaultsIdSchema, VaultsIfMatchSchema, VaultsInsertHeadersSchema, VaultsSchema, VaultsUpdateBodySchema } from '../../../src/modules/vaults/vaults.schema';



const VAULT_ID = '0b2c1a4e-5d6f-4a7b-8c9d-0e1f2a3b4c5d';
const VAULT_NAME = 'subrosa_keepass_2026-11-09_16-30-12.kdbx';
const CONTENT_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';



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


        it('Refuses the characters that Unicode counts as letters or accents although they draw nothing', () => {
            const invisibleCharacters = [
                '\u3164',     /* Hangul filler */
                '\uFFA0',     /* Halfwidth Hangul filler */
                '\u115F',     /* Hangul choseong filler */
                '\u1160',     /* Hangul jungseong filler */
                '\u034F',     /* Combining grapheme joiner */
                '\u17B4',     /* Khmer vowel inherent AQ */
                '\u17B5',     /* Khmer vowel inherent AA */
                '\u180B',     /* Mongolian free variation selector one */
                '\u180D',     /* Mongolian free variation selector three */
                '\u180F',     /* Mongolian free variation selector four */
                '\uFE00',     /* Variation selector 1 */
                '\uFE0F',     /* Variation selector 16 */
                '\u{E0100}',  /* Variation selector 17 */
                '\u{E01EF}',  /* Variation selector 256 */
                '\u{16FE4}',  /* Khitan small script filler */
            ];

            for (const character of invisibleCharacters) {
                /* Alone, where the name would look empty, and inside a name, where two names would look the same */
                for (const name of [`${character}.kdbx`, `vault${character}.kdbx`, `va${character}ult.kdbx`]) {
                    expect(() => VaultsUpdateBodySchema.parse({ name })).toThrow(ZodError);
                    expect(() => VaultsInsertHeadersSchema.parse({ 'x-vault-name': Buffer.from(name, 'utf8').toString('latin1') })).toThrow(ZodError);
                }
            }
        });


        it('Still accepts the visible letters and accents of the scripts the invisible characters belong to', () => {
            for (const name of ['비밀번호.kdbx', 'សោ.kdbx', 'ᠨᠢᠭᠤᠴᠠ.kdbx', '葛飾.kdbx', 'ｶﾞｷﾞ.kdbx']) {
                expect(VaultsUpdateBodySchema.parse({ name }).name).toBe(name.normalize('NFC'));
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

    });


    /*==========*/
    /* IF-MATCH */
    /*==========*/
    describe('If-Match', () => {
        it('Reads the SHA-256 of the bytes from an entity tag, weakened by a proxy or not, or from the bare SHA-256', () => {
            expect(VaultsIfMatchSchema.parse(`"${CONTENT_SHA256}"`)).toBe(CONTENT_SHA256);
            expect(VaultsIfMatchSchema.parse(` "${CONTENT_SHA256}" `)).toBe(CONTENT_SHA256);
            expect(VaultsIfMatchSchema.parse(`W/"${CONTENT_SHA256}"`)).toBe(CONTENT_SHA256);
            expect(VaultsIfMatchSchema.parse(CONTENT_SHA256)).toBe(CONTENT_SHA256);
        });


        it('Refuses a version, which a database restored from a backup gives again to other bytes', () => {
            for (const version of ['"3"', '3', 3, 'W/"3"']) {
                expect(() => VaultsIfMatchSchema.parse(version)).toThrow(ZodError);
            }
        });


        it('Refuses anything but 64 lower case hexadecimal characters', () => {
            const notSha256 = [
                `"${CONTENT_SHA256.slice(0, -1)}"`,   /* 63 characters */
                `"${CONTENT_SHA256}0"`,               /* 65 characters */
                `"${CONTENT_SHA256.toUpperCase()}"`,  /* Upper case, which the server never sends */
                `"${'g'.repeat(64)}"`,                /* Not hexadecimal */
                '*',
                '',
                '""',
                null,
                undefined,
            ];

            for (const ifMatch of notSha256) {
                expect(() => VaultsIfMatchSchema.parse(ifMatch)).toThrow(ZodError);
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
            content_sha256: CONTENT_SHA256,
            version: 3,
            created_at: new Date('2026-11-09T15:30:12.000Z'),
            updated_at: new Date('2026-11-09T16:00:00.000Z'),
        };


        it('Accepts the metadata of a vault, as the database returns them', () => {
            expect(VaultsSchema.parse(vault)).toEqual(vault);
        });


        it('Accepts a name stored under an older rule, that no vault can take any more', () => {
            /* A Hangul filler draws nothing: the allow list of the names refuses it since it was tightened */
            const nameStoredBefore = '\u3164.kdbx';

            expect(() => VaultsUpdateBodySchema.parse({ name: nameStoredBefore })).toThrow(ZodError);
            expect(VaultsSchema.parse({ ...vault, name: nameStoredBefore }).name).toBe(nameStoredBefore);
        });


        it('Carries no date of deletion: a deleted vault does not exist any more', () => {
            const parsedVault = VaultsSchema.parse({ ...vault, deleted_at: null });

            expect(parsedVault).not.toHaveProperty('deleted_at');
        });
    });
});
