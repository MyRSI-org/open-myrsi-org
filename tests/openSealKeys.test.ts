// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readSealPublicKey } from '../lib/exportSeal';
import { SEAL_KEYS } from '../lib/orgImport/keys';

// The real list, not a stand-in: with none, or with one that cannot be read, a server takes no file of myrsi.org at all.
describe('the keys this release takes files of myrsi.org with', () => {
    it('holds at least one, each a public Ed25519 key, none twice', () => {
        expect(SEAL_KEYS.length).toBeGreaterThan(0);
        for (const key of SEAL_KEYS) expect(readSealPublicKey(key)).toMatchObject({ type: 'public', asymmetricKeyType: 'ed25519' });
        expect(new Set(SEAL_KEYS).size).toBe(SEAL_KEYS.length);
    });
});
