import { describe, it, expect } from 'vitest';
import {
    PENDING_IDENTITY_KEY, PENDING_IDENTITY_LIFETIME_MS, clearPendingIdentity, loadPendingIdentity, savePendingIdentity,
    stampPendingIdentity, type PendingIdentity, type StorageLike,
} from '../lib/pendingIdentity';

// =============================================================================
// The pre-session identity's tab store. What is pinned: a stamped identity round-trips; the
// clock is the rsiCodeToken's (60 min); an expired, malformed or foreign blob answers null AND
// clears the slot; a stray key never rides into React state; a storage that throws never
// throws out of the store.
// =============================================================================

function memoryStorage(): StorageLike & { map: Map<string, string> } {
    const map = new Map<string, string>();
    return {
        map,
        getItem: (k) => map.get(k) ?? null,
        setItem: (k, v) => { map.set(k, v); },
        removeItem: (k) => { map.delete(k); },
    };
}

const NOW = 1_800_000_000_000;

const server = {
    discordId: '1234567890',
    name: 'mira.vaunt',
    avatarUrl: 'https://cdn.discordapp.com/avatars/1/a.png',
    rsiVerificationCode: 'RSI-ABCDEF123456',
    rsiCodeToken: 'signed.token.here',
    isAdminSetup: false,
};

describe('stampPendingIdentity', () => {
    it('stamps exp = now + the token lifetime (60 min) on a server-shaped identity', () => {
        const stamped = stampPendingIdentity(server, NOW);
        expect(stamped.exp).toBe(NOW + PENDING_IDENTITY_LIFETIME_MS);
        expect(PENDING_IDENTITY_LIFETIME_MS).toBe(60 * 60 * 1000);
    });

    it('keeps an existing FUTURE exp (idempotent) and replaces a past one', () => {
        const future = NOW + 10_000;
        expect(stampPendingIdentity({ ...server, exp: future }, NOW).exp).toBe(future);
        expect(stampPendingIdentity({ ...server, exp: NOW - 1 }, NOW).exp).toBe(NOW + PENDING_IDENTITY_LIFETIME_MS);
    });
});

describe('save → load', () => {
    it('round-trips the identity including the wizard-added fields', () => {
        const storage = memoryStorage();
        const identity: PendingIdentity = { ...stampPendingIdentity(server, NOW), rsiHandle: 'MiraVaunt', claimed: true, adminSetupToken: 'admin.token' };
        savePendingIdentity(storage, identity);
        expect(storage.map.has(PENDING_IDENTITY_KEY)).toBe(true);
        expect(loadPendingIdentity(storage, NOW + 1)).toEqual(identity);
    });

    it('answers null when nothing is stored', () => {
        expect(loadPendingIdentity(memoryStorage(), NOW)).toBeNull();
        expect(loadPendingIdentity(null, NOW)).toBeNull();
    });

    it('EXPIRES: at or past exp it answers null and clears the slot', () => {
        const storage = memoryStorage();
        const identity = stampPendingIdentity(server, NOW);
        savePendingIdentity(storage, identity);
        expect(loadPendingIdentity(storage, identity.exp)).toBeNull();
        expect(storage.map.has(PENDING_IDENTITY_KEY)).toBe(false);
    });

    it('a blob that is not JSON, or not ours, answers null and clears the slot', () => {
        const storage = memoryStorage();
        storage.setItem(PENDING_IDENTITY_KEY, '{not json');
        expect(loadPendingIdentity(storage, NOW)).toBeNull();
        expect(storage.map.has(PENDING_IDENTITY_KEY)).toBe(false);

        storage.setItem(PENDING_IDENTITY_KEY, JSON.stringify({ discordId: '1', exp: NOW + 1 }));
        expect(loadPendingIdentity(storage, NOW)).toBeNull();
        expect(storage.map.has(PENDING_IDENTITY_KEY)).toBe(false);
    });

    it('is an ALLOWLIST rebuild: a stray key in storage never reaches the caller', () => {
        const storage = memoryStorage();
        storage.setItem(PENDING_IDENTITY_KEY, JSON.stringify({ ...stampPendingIdentity(server, NOW), token: 'session-token', role: 'Admin' }));
        const loaded = loadPendingIdentity(storage, NOW);
        expect(loaded).not.toBeNull();
        expect(loaded).not.toHaveProperty('token');
        expect(loaded).not.toHaveProperty('role');
        expect(loaded?.isAdminSetup).toBe(false);
    });

    it('clear removes the slot', () => {
        const storage = memoryStorage();
        savePendingIdentity(storage, stampPendingIdentity(server, NOW));
        clearPendingIdentity(storage);
        expect(storage.map.has(PENDING_IDENTITY_KEY)).toBe(false);
        expect(loadPendingIdentity(storage, NOW)).toBeNull();
    });

    it('a storage that throws (private window) never throws out of the store', () => {
        const angry: StorageLike = {
            getItem: () => { throw new Error('denied'); },
            setItem: () => { throw new Error('denied'); },
            removeItem: () => { throw new Error('denied'); },
        };
        expect(() => savePendingIdentity(angry, stampPendingIdentity(server, NOW))).not.toThrow();
        expect(loadPendingIdentity(angry, NOW)).toBeNull();
        expect(() => clearPendingIdentity(angry)).not.toThrow();
    });
});
