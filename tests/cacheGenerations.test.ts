// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import { cache } from '../lib/cache';

// The cache's prefix generations are let go: every operation delete adds a prefix (`verifyOpAccess:<op>:`), and
// generation() walks them all. Past the same bound as the key generations the remembered prefixes are cut and the floor
// rises, so a read begun before the cut is old and puts nothing back; under it, as today.

const prefixesKept = () => (cache as unknown as { prefixGenerations: Map<string, number> }).prefixGenerations.size;
const KEPT = 10_000;

beforeEach(() => cache.clear());

describe('prefix generations stay bounded', () => {
    it('50,000 operation deletes leave at most the bound remembered (the reviewer\'s growth case)', () => {
        for (let i = 0; i < 50_000; i++) cache.invalidatePrefix(`verifyOpAccess:op-${i}::`);
        expect(prefixesKept()).toBeLessThanOrEqual(KEPT);
    });

    it('a read begun before the cut does not write the cache', () => {
        const key = 'system_roles:org-a';
        const g = cache.generation(key);
        for (let i = 0; i < KEPT + 1; i++) cache.invalidatePrefix(`verifyOpAccess:op-${i}::`);
        expect(prefixesKept()).toBeLessThan(KEPT);
        expect(cache.setIfCurrent(key, 'old', 60_000, g)).toBe(false);
        expect(cache.get(key)).toBeUndefined();
        const now = cache.generation(key);
        expect(cache.setIfCurrent(key, 'fresh', 60_000, now)).toBe(true);
        expect(cache.get(key)).toBe('fresh');
    });

    it('under the bound: a prefix invalidate still makes a read of a key under it old, and leaves others current', () => {
        const under = 'verifyOpAccess:op-1::user-7';
        const other = 'verifyOpAccess:op-2::user-7';
        const gUnder = cache.generation(under);
        const gOther = cache.generation(other);
        cache.invalidatePrefix('verifyOpAccess:op-1::');
        expect(prefixesKept()).toBe(1);
        expect(cache.setIfCurrent(under, 'old', 60_000, gUnder)).toBe(false);
        expect(cache.setIfCurrent(other, 'ok', 60_000, gOther)).toBe(true);
    });
});
