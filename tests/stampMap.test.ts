import { describe, it, expect } from 'vitest';
import { stampKey, pruneStampMap } from '../lib/stampMap';

// =============================================================================
// =============================================================================
//
// That is false for a RE-SET key. `Map.set` on an existing key updates the value and
// keeps the key's original POSITION, so a re-stamped key sits early in iteration
// order carrying a late timestamp. The tombstone map reaches this in production: the
// delete path deliberately bypasses the 250 ms dedupe, so a repeated delete hint for
// one id re-stamps one key indefinitely.
//
// These pin the TTL half.

const TTL = 1000;
const MAX = 500;

describe('stampKey keeps iteration order in age order', () => {
    it('moves a re-stamped key to the BACK', () => {
        const m = new Map<string, number>();
        stampKey(m, 'a', 1);
        stampKey(m, 'b', 2);
        stampKey(m, 'a', 3);
        expect([...m.keys()]).toEqual(['b', 'a']);
    });

    it('a plain Map.set does NOT — which is the bug being fixed', () => {
        const m = new Map<string, number>();
        m.set('a', 1);
        m.set('b', 2);
        m.set('a', 3);
        expect([...m.keys()], 'documenting the JS behaviour this module works around').toEqual(['a', 'b']);
    });

    it('preserves the value it stamps', () => {
        const m = new Map<string, number>();
        stampKey(m, 'a', 7);
        stampKey(m, 'a', 9);
        expect(m.get('a')).toBe(9);
        expect(m.size).toBe(1);
    });
});

describe('pruneStampMap evicts by TTL', () => {
    it('drops entries older than the TTL and keeps the live ones', () => {
        const m = new Map<string, number>();
        stampKey(m, 'old-1', 0);
        stampKey(m, 'old-2', 100);
        stampKey(m, 'live', 5_000);
        pruneStampMap(m, TTL, MAX, 5_100);
        expect([...m.keys()]).toEqual(['live']);
    });

    it('a REPEATEDLY re-stamped key does not stall the sweep', () => {
        // THE regression this module exists for. One key hammered while others age
        // out.
        const m = new Map<string, number>();
        stampKey(m, 'hot', 0);
        for (let i = 1; i <= 50; i++) stampKey(m, `cold-${i}`, i);
        for (let t = 100; t <= 5_000; t += 100) stampKey(m, 'hot', t);

        pruneStampMap(m, TTL, MAX, 5_100);

        expect([...m.keys()], 'every cold key aged out; only the hot one survives').toEqual(['hot']);
    });

    it('the same case with a plain set() would NOT collect — the property is real', () => {
        // Guard the guard: without stampKey the identical sequence leaves the cold
        // keys behind, so the test above is measuring something.
        const m = new Map<string, number>();
        m.set('hot', 0);
        for (let i = 1; i <= 50; i++) m.set(`cold-${i}`, i);
        for (let t = 100; t <= 5_000; t += 100) m.set('hot', t);

        pruneStampMap(m, TTL, MAX, 5_100);

        expect(m.size, 'the sweep breaks on the hot key at position 0').toBeGreaterThan(1);
    });

    it('stops at the first live entry rather than walking the whole map', () => {
        const m = new Map<string, number>();
        stampKey(m, 'dead', 0);
        stampKey(m, 'live', 5_000);
        stampKey(m, 'also-dead-but-behind-a-live-one', 4_000);
        pruneStampMap(m, TTL, MAX, 5_100);
        // The early exit is deliberate: the next write sweeps again, and the size cap
        // is the backstop. Documented so nobody "fixes" it into a full walk.
        expect([...m.keys()]).toEqual(['live', 'also-dead-but-behind-a-live-one']);
    });
});

describe('pruneStampMap evicts by size', () => {
    it('trims oldest-first down to the cap', () => {
        const m = new Map<string, number>();
        for (let i = 0; i < 10; i++) stampKey(m, `k-${i}`, 9_000 + i);
        pruneStampMap(m, TTL, 4, 9_010);
        expect(m.size).toBe(4);
        expect([...m.keys()], 'the four most recent survive').toEqual(['k-6', 'k-7', 'k-8', 'k-9']);
    });

    it('is the backstop for a burst that never ages out', () => {
        const m = new Map<string, number>();
        for (let i = 0; i < 1_000; i++) stampKey(m, `k-${i}`, 10_000);
        pruneStampMap(m, TTL, MAX, 10_000);
        expect(m.size).toBe(MAX);
    });

    it('leaves a map under the cap alone', () => {
        const m = new Map<string, number>();
        stampKey(m, 'a', 10_000);
        pruneStampMap(m, TTL, MAX, 10_000);
        expect(m.size).toBe(1);
    });
});
