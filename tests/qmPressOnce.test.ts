import { describe, it, expect, beforeEach } from 'vitest';
import { RenderableDenial } from '../lib/errors';
import { forgetPressesForTests, oncePerPress } from '../lib/db/qmPressOnce';

// One press, one issue (lib/db/qmPressOnce.ts): a held key sent with a changed kit waits for the first press. If the first kit
// went, the changed one is refused (409 PRESS_REUSED) and never runs; if it failed, the changed kit runs under the key once.

const KEY = 'press-key-0001';
const SCOPE = 'org-1:7';

function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

beforeEach(() => forgetPressesForTests());

describe('oncePerPress: a changed kit on a held key', () => {
    it('the first kit went: the changed kit is refused in words with PRESS_REUSED, 409, and never runs', async () => {
        const first = deferred<{ issuanceIds: number[] }>();
        const runs: string[] = [];
        const a = oncePerPress(SCOPE, KEY, { notes: null }, () => { runs.push('first'); return first.promise; });
        const b = oncePerPress(SCOPE, KEY, { notes: 'Back by Friday' }, async () => { runs.push('changed'); return { issuanceIds: [2] }; });
        let settled = false;
        void b.then(() => { settled = true; }, () => { settled = true; });
        await Promise.resolve();
        // It waits for the first press rather than answering before it knows whether the first kit went.
        expect(settled).toBe(false);
        first.resolve({ issuanceIds: [1] });
        await expect(a).resolves.toEqual({ issuanceIds: [1] });
        const refused = await b.then(() => null, (e: unknown) => e);
        expect(refused).toBeInstanceOf(RenderableDenial);
        expect((refused as RenderableDenial).clientCode).toBe('PRESS_REUSED');
        expect((refused as RenderableDenial).httpStatus).toBe(409);
        expect((refused as RenderableDenial).message).toBe('The kit as it was before the change was already issued with this press. Nothing more was issued.');
        expect(runs).toEqual(['first']);
    });

    it('the first kit failed: the changed kit runs under the key, once, and the same changed kit again gets its answer', async () => {
        const first = deferred<{ issuanceIds: number[] }>();
        const runs: string[] = [];
        const a = oncePerPress(SCOPE, KEY, { notes: null }, () => { runs.push('first'); return first.promise; });
        const b = oncePerPress(SCOPE, KEY, { notes: 'Back by Friday' }, async () => { runs.push('changed'); return { issuanceIds: [2] }; });
        first.reject(new Error('rolled back'));
        await expect(a).rejects.toThrow('rolled back');
        await expect(b).resolves.toEqual({ issuanceIds: [2] });
        await expect(oncePerPress(SCOPE, KEY, { notes: 'Back by Friday' }, async () => { runs.push('again'); return { issuanceIds: [3] }; }))
            .resolves.toEqual({ issuanceIds: [2] });
        expect(runs).toEqual(['first', 'changed']);
    });

    it('the same kit again gets the first answer and runs nothing more', async () => {
        const runs: string[] = [];
        await oncePerPress(SCOPE, KEY, { notes: null }, async () => { runs.push('first'); return { issuanceIds: [1] }; });
        await expect(oncePerPress(SCOPE, KEY, { notes: null }, async () => { runs.push('again'); return { issuanceIds: [9] }; }))
            .resolves.toEqual({ issuanceIds: [1] });
        expect(runs).toEqual(['first']);
    });
});
