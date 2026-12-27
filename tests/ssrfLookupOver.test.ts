import { describe, it, expect, vi } from 'vitest';

// =============================================================================
// A name lookup cannot be cancelled, so a request that ran out of time leaves its lookup running. `onLookup` says when that is over,
// for the caller that keeps to one at a time. The real safeShardFetch and the real node:https; only the resolver is this file's own.
// What the lookup finds is judged as ever.
// =============================================================================

const h = vi.hoisted(() => ({ waiting: [] as Array<(err: Error | null, found?: Array<{ address: string; family: number }>) => void> }));
vi.mock('node:dns', async (importOriginal) => {
    const real = await importOriginal<typeof import('node:dns')>();
    const lookup = (_name: string, _opts: unknown, cb: (typeof h.waiting)[number]) => { h.waiting.push(cb); };
    return { ...real, default: { ...real, lookup }, lookup };
});

import { safeShardFetch } from '../lib/ssrfGuard';

const settled = async (p: Promise<void>) => Promise.race([p.then(() => true), new Promise<boolean>((r) => { setTimeout(() => r(false), 20); })]);

describe('onLookup', () => {
    it('settles when the lookup is over, not when the caller has its answer', async () => {
        const over: Array<Promise<void>> = [];
        await expect(safeShardFetch('https://slow.example/', { timeoutMs: 40, deadlineMs: 40, onLookup: (p) => { over.push(p); } })).rejects.toThrow('timed out');
        expect([over.length, h.waiting.length]).toEqual([1, 1]);
        expect(await settled(over[0])).toBe(false);
        h.waiting.pop()!(new Error('nobody answered'));
        expect(await settled(over[0])).toBe(true);
    });

    it('changes nothing about what may be reached: a private address is refused, and the lookup counts as over', async () => {
        const over: Array<Promise<void>> = [];
        const asked = safeShardFetch('https://inside.example/', { timeoutMs: 2_000, onLookup: (p) => { over.push(p); } });
        await vi.waitFor(() => expect(h.waiting).toHaveLength(1));
        h.waiting.pop()!(null, [{ address: '10.0.0.5', family: 4 }]);
        await expect(asked).rejects.toThrow('private/reserved');
        expect(await settled(over[0])).toBe(true);
    });
});
