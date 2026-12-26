import { describe, it, expect, beforeEach } from 'vitest';
import { encryptSecret, decryptSecret } from '../lib/crypto';

// Locks the zero-downtime SECRETS_ENCRYPTION_KEY rotation contract:
// decrypt tries the primary key then the SECRETS_ENCRYPTION_KEY_OLD fallback,
// encrypt always uses the primary. crypto.ts caches the derived key per raw env
// value, so flipping process.env between calls re-derives correctly.
const KEY_A = 'rotation-test-key-aaaaaaaaaaaaaaaaaaaa';
const KEY_B = 'rotation-test-key-bbbbbbbbbbbbbbbbbbbb';

describe('SECRETS_ENCRYPTION_KEY rotation (dual-key decrypt)', () => {
    beforeEach(() => {
        delete process.env.SECRETS_ENCRYPTION_KEY;
        delete process.env.SECRETS_ENCRYPTION_KEY_OLD;
    });

    it('round-trips with a single key', () => {
        process.env.SECRETS_ENCRYPTION_KEY = KEY_A;
        const ct = encryptSecret('hunter2');
        expect(ct.startsWith('enc:')).toBe(true);
        expect(decryptSecret(ct)).toBe('hunter2');
    });

    it('decrypts an OLD-key value via the fallback after rotation', () => {
        process.env.SECRETS_ENCRYPTION_KEY = KEY_A;
        const ctOld = encryptSecret('discord-bot-token');

        // Rotate: new primary = B, old fallback = A
        process.env.SECRETS_ENCRYPTION_KEY = KEY_B;
        process.env.SECRETS_ENCRYPTION_KEY_OLD = KEY_A;

        expect(decryptSecret(ctOld)).toBe('discord-bot-token'); // old value still reads
        const ctNew = encryptSecret('new-secret');             // new writes use primary (B)
        expect(decryptSecret(ctNew)).toBe('new-secret');
    });

    it('throws when a value matches neither the primary nor the old key', () => {
        process.env.SECRETS_ENCRYPTION_KEY = KEY_A;
        const ct = encryptSecret('orphan');

        process.env.SECRETS_ENCRYPTION_KEY = KEY_B; // unrelated key, no fallback
        expect(() => decryptSecret(ct)).toThrow(/Failed to decrypt/);
    });

    it('passes plaintext (non-enc:) values through unchanged', () => {
        process.env.SECRETS_ENCRYPTION_KEY = KEY_A;
        expect(decryptSecret('plain-value')).toBe('plain-value');
    });

    it('fails closed: throws (does not return ciphertext) for an enc: value with no key configured', () => {
        process.env.SECRETS_ENCRYPTION_KEY = KEY_A;
        const ct = encryptSecret('orphaned-ciphertext');

        // Operator misconfig: key removed/never set while enc: data exists.
        delete process.env.SECRETS_ENCRYPTION_KEY;
        expect(() => decryptSecret(ct)).toThrow(/not configured/);
        // Plaintext still passes through even with no key — nothing to protect.
        expect(decryptSecret('plain-value')).toBe('plain-value');
    });

    it('re-encryption migrates an OLD value to read under the NEW key alone', () => {
        process.env.SECRETS_ENCRYPTION_KEY = KEY_A;
        const ctOld = encryptSecret('feed-key');

        // Rotation window: B primary, A fallback — this is what reencryptOrgSecrets does
        process.env.SECRETS_ENCRYPTION_KEY = KEY_B;
        process.env.SECRETS_ENCRYPTION_KEY_OLD = KEY_A;
        const migrated = encryptSecret(decryptSecret(ctOld));

        // Old key fully retired
        delete process.env.SECRETS_ENCRYPTION_KEY_OLD;
        expect(decryptSecret(migrated)).toBe('feed-key');         // migrated value reads
        expect(() => decryptSecret(ctOld)).toThrow(/Failed to decrypt/); // proves migration was required
    });
});
