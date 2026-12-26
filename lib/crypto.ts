
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { log as baseLog } from './log.js';

const log = baseLog.child({ module: 'lib.crypto' });

const ALGORITHM = 'aes-256-gcm';
const ENCRYPTED_PREFIX = 'enc:';
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;

/**
 * Derive a 32-byte key from an env secret using scrypt. Cached per *raw value*:
 * steady-state is a single derivation (scrypt is intentionally expensive), but a
 * changed env var (key rotation, or tests) transparently re-derives.
 */
const KEY_SALT = 'myrsi-org-secrets';

let _primaryRaw: string | undefined;
let _primaryKey: Buffer | null = null;
function getPrimaryKey(): Buffer | null {
    const raw = process.env.SECRETS_ENCRYPTION_KEY;
    if (raw !== _primaryRaw) {
        _primaryRaw = raw;
        _primaryKey = raw ? scryptSync(raw, KEY_SALT, 32) : null;
    }
    return _primaryKey;
}

/**
 * Optional previous key, consulted ONLY when decrypting. Set SECRETS_ENCRYPTION_KEY_OLD
 * during a key rotation so values written with the old key still read while they are
 * migrated to the new key (see reencryptOrgSecrets). New values are ALWAYS encrypted
 * with the primary key.
 */
let _oldRaw: string | undefined;
let _oldKey: Buffer | null = null;
function getOldKey(): Buffer | null {
    // 15.x called it SECRETS_ENCRYPTION_KEY_PREVIOUS.
    const raw = process.env.SECRETS_ENCRYPTION_KEY_OLD || process.env.SECRETS_ENCRYPTION_KEY_PREVIOUS;
    if (raw !== _oldRaw) {
        _oldRaw = raw;
        _oldKey = raw ? scryptSync(raw, KEY_SALT, 32) : null;
    }
    return _oldKey;
}

/** Whether a rotation fallback key is currently configured. */
export function hasOldKey(): boolean {
    return getOldKey() !== null;
}

/**
 * Encrypt a plaintext string. Returns prefixed ciphertext string.
 * FAILS CLOSED: throws if SECRETS_ENCRYPTION_KEY is not configured rather than
 * silently persisting the secret as plaintext. server.ts requires the key at
 * boot (production), so in a correctly-configured deploy this throw is
 * unreachable — it exists to make a misconfig loud instead of silent.
 * (Empty input is passed through — there's nothing to protect.)
 */
export function encryptSecret(plaintext: string): string {
    if (!plaintext) return plaintext;
    const key = getPrimaryKey();
    if (!key) throw new Error('SECRETS_ENCRYPTION_KEY is not configured. Refusing to store a secret in plaintext.');

    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    // Format: enc:<iv>:<authTag>:<ciphertext> (all base64)
    return `${ENCRYPTED_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

/** One `enc:` value opened with one key. Throws on the wrong key or a corrupt value (GCM's tag). */
function openWith(key: Buffer, value: string): string {
    const [ivB64, tagB64, dataB64] = value.slice(ENCRYPTED_PREFIX.length).split(':');
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}

/** Is this stored value ciphertext (ours, by its prefix)? */
export function isCiphertext(value: string): boolean {
    return value.startsWith(ENCRYPTED_PREFIX);
}

/** The whole shape encryptSecret writes: `enc:`, a 16-byte IV, a 16-byte tag and a non-empty body, each in base64. Free text that
 *  merely begins `enc:` does not have it. */
const CIPHERTEXT_SHAPE = /^enc:[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]{22}==:(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{4})$/;
export function hasCiphertextShape(value: string): boolean {
    return CIPHERTEXT_SHAPE.test(value);
}

/** Does the CURRENT key alone open this stored value? A plaintext value, or one only the old key opens, does not. */
export function isUnderCurrentKey(value: string): boolean {
    const key = getPrimaryKey();
    if (!key || !isCiphertext(value)) return false;
    try {
        openWith(key, value);
        return true;
    } catch {
        return false;
    }
}

/**
 * Decrypt an encrypted string. Handles both encrypted (prefixed) and plaintext values.
 * Plaintext (non-`enc:`) values pass through unchanged. FAILS CLOSED: an `enc:`
 * value with no key configured throws rather than returning the raw ciphertext —
 * a missing key for an encrypted value is a misconfig, and silently handing the
 * blob downstream (Discord/LiveKit/etc.) just fails confusingly far from the cause.
 */
export function decryptSecret(value: string): string {
    if (!value) return value;
    if (!value.startsWith(ENCRYPTED_PREFIX)) return value; // Plaintext passthrough

    // Try the current key first, then the rotation fallback (if configured). GCM's
    // auth tag makes a wrong key fail cleanly, so trying both is safe.
    const keys = [getPrimaryKey(), getOldKey()].filter((k): k is Buffer => k !== null);
    if (keys.length === 0) {
        // Fail closed — symmetric with encryptSecret and the key-mismatch path below.
        // server.ts requires the key at boot in production, so this throw is a
        // misconfig guard (dev/non-prod pointed at encrypted data, key removed
        // without re-entry), not a normal code path.
        log.error('encrypted value found but SECRETS_ENCRYPTION_KEY is not configured');
        throw new Error('Encrypted secret found but SECRETS_ENCRYPTION_KEY is not configured.');
    }

    let lastErr: unknown;
    for (const key of keys) {
        try {
            return openWith(key, value);
        } catch (e) {
            lastErr = e;
        }
    }
    // Throw rather than returning ciphertext — silent fallback would hand the
    // encrypted blob to downstream callers (Discord API, LiveKit, etc.) where it
    // fails in a confusing way far from the root cause. Most common cause: a
    // SECRETS_ENCRYPTION_KEY mismatch (and, during a rotation, the value matching
    // neither SECRETS_ENCRYPTION_KEY nor SECRETS_ENCRYPTION_KEY_OLD).
    log.error('decryption failed with all configured keys', { err: lastErr });
    throw new Error('Failed to decrypt stored secret (key mismatch or corrupted ciphertext).');
}

/**
 * Mask a secret value for safe display.
 * Returns a hint showing the last 4 characters prefixed with bullets, or null if empty.
 * Example: "sk_abc123xyz" → "••••3xyz"
 */
export function maskSecret(value: string | undefined | null): string | null {
    if (!value || typeof value !== 'string') return null;
    // Don't mask already-encrypted values that weren't decrypted
    if (value.startsWith(ENCRYPTED_PREFIX)) return null;
    const visibleChars = Math.min(4, value.length);
    return '••••' + value.slice(-visibleChars);
}

/**
 * Replace sensitive fields in a config object with masked hints.
 * Returns an object with the same shape but sensitive values replaced with
 * `{ configured: true, hint: "••••xxxx" }`.
 * Non-sensitive fields are left as-is.
 */
export function maskConfigSecrets(key: string, config: any): any {
    if (!config || typeof config !== 'object') return config;
    const fields = SENSITIVE_FIELDS[key];
    if (!fields) return config;

    const result = { ...config };
    for (const field of fields) {
        if (result[field] && typeof result[field] === 'string') {
            result[field] = { configured: true, hint: maskSecret(result[field]) };
        }
    }
    return result;
}

/** List of sensitive field names within config JSONB objects */
export const SENSITIVE_FIELDS: Record<string, string[]> = {
    discordConfig: ['clientSecret', 'botToken'],
    radioConfig: ['apiKey', 'apiSecret'],
    aiConfig: ['apiKey'],
    // Star Comms Owner API key (scok_…) — privileged/destructive; encrypted at
    // rest like LiveKit creds. baseUrl is non-secret (validated, not encrypted).
    starCommsConfig: ['apiKey'],
};

/** Settings rows whose WHOLE value is one secret string (older rows hold an object; its `enc:` fields count too). */
export const SENSITIVE_STRING_KEYS: readonly string[] = ['geminiKey', 'uexKey'];

/** Every settings key that can hold ciphertext: what a key rotation reads (lib/db/secretRotation.ts). Derived, so a config blob
 *  added to SENSITIVE_FIELDS is rotated without anyone remembering to. */
export const ENCRYPTED_SETTINGS_KEYS: readonly string[] = Object.freeze([...Object.keys(SENSITIVE_FIELDS), ...SENSITIVE_STRING_KEYS]);

/**
 * Encrypt sensitive fields within a config object before writing to DB.
 * Non-sensitive fields are left as-is.
 */
export function encryptConfigSecrets(key: string, config: any): any {
    if (!config || typeof config !== 'object') return config;
    const fields = SENSITIVE_FIELDS[key];
    if (!fields) return config;

    const result = { ...config };
    for (const field of fields) {
        if (result[field] && typeof result[field] === 'string') {
            result[field] = encryptSecret(result[field]);
        }
    }
    return result;
}

/**
 * A stored config object for a change to it. A secret this encryption key does not open is set apart as it is stored: it can be replaced
 * or taken out, the others can be saved, and it is not lost if the old encryption key comes back.
 */
export function openConfigSecrets(key: string, stored: unknown): { opened: Record<string, unknown>; unopened: Record<string, unknown> } {
    const opened: Record<string, unknown> = stored !== null && typeof stored === 'object' && !Array.isArray(stored) ? { ...stored } : {};
    const unopened: Record<string, unknown> = {};
    for (const field of SENSITIVE_FIELDS[key] ?? []) {
        const value = opened[field];
        if (typeof value !== 'string' || !isCiphertext(value)) continue;
        try {
            opened[field] = decryptSecret(value);
        } catch {
            unopened[field] = value;
            delete opened[field];
        }
    }
    return { opened, unopened };
}

/**
 * Decrypt sensitive fields within a config object after reading from DB.
 * Handles both encrypted and plaintext values transparently.
 */
export function decryptConfigSecrets(key: string, config: any): any {
    if (!config || typeof config !== 'object') return config;
    const fields = SENSITIVE_FIELDS[key];
    if (!fields) return config;

    const result = { ...config };
    for (const field of fields) {
        if (result[field] && typeof result[field] === 'string') {
            result[field] = decryptSecret(result[field]);
        }
    }
    return result;
}
