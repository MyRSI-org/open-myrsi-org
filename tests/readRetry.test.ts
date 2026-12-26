import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createReadLedger, createReadRetries, isRetryableRead, readRetryDelayMs, retryAfterMsOf,
    READ_RETRIES_IN_A_ROW, READ_RETRY_AFTER_MAX_MS, READ_RETRY_EARLY_EVERY_MS, READ_RETRY_MAX_MS, READ_RETRY_MIN_MS,
    type ReadOwed, type ReadRetryAsk, type ReadRetryVerdict,
} from '../lib/readRetry';
import { createDistinctQueue, createTrailingCooldown } from '../lib/realtimeCooldown';

// The retry of a signal's read that failed, its bounds one by one. The wiring (which reads, the stream, the generation
// guard, the cooldown) is tests/signalReadRetry.test.tsx, through the real providers.

/** A hand clock: timers fire in order as it moves. */
function clock() {
    let t = 0;
    let seq = 0;
    const due = new Map<number, { at: number; fn: () => void }>();
    return {
        now: () => t,
        schedule: ((fn: () => void, ms: number) => { const id = ++seq; due.set(id, { at: t + ms, fn }); return id; }) as unknown as (fn: () => void, ms: number) => ReturnType<typeof setTimeout>,
        cancel: ((id: number) => { due.delete(id); }) as unknown as (t: ReturnType<typeof setTimeout>) => void,
        waiting: () => due.size,
        advance(ms: number) {
            const end = t + ms;
            for (;;) {
                const next = [...due.entries()].filter(([, d]) => d.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
                if (!next) break;
                due.delete(next[0]);
                t = next[1].at;
                next[1].fn();
            }
            t = end;
        },
    };
}

const failure = (status?: number, more: object = {}) => Object.assign(new Error('read'), status === undefined ? {} : { status }, more);

describe('what is asked again', () => {
    it.each([429, 408, 500, 502, 503, 504])('%i is a failure', (status) => {
        expect(isRetryableRead(failure(status))).toBe(true);
    });
    it('so is a read with no status (the network, an answer that would not parse)', () => {
        expect(isRetryableRead(new TypeError('Failed to fetch'))).toBe(true);
    });
    it.each([400, 401, 403, 404, 409, 410, 413])('%i is an answer, never asked again', (status) => {
        expect(isRetryableRead(failure(status))).toBe(false);
    });
    it('a closed platform is an answer, though it is a 503', () => {
        expect(isRetryableRead(failure(503, { closed: true }))).toBe(false);
    });
});

describe('when it is asked again', () => {
    it('2 to 6 seconds, spread across the whole of it', () => {
        expect(readRetryDelayMs(failure(503), () => 0)).toBe(READ_RETRY_MIN_MS);
        expect(readRetryDelayMs(failure(503), () => 1)).toBe(READ_RETRY_MAX_MS);
        expect([READ_RETRY_MIN_MS, READ_RETRY_MAX_MS]).toEqual([2_000, 6_000]);
    });
    it('never before the Retry-After, and the spread is on top of it', () => {
        expect(readRetryDelayMs(failure(429, { retryAfterMs: 30_000 }), () => 0)).toBe(30_000);
        expect(readRetryDelayMs(failure(429, { retryAfterMs: 30_000 }), () => 1)).toBe(34_000);
    });
    it('a Retry-After past 60 s waits 60 s; one under the floor leaves the floor', () => {
        expect(READ_RETRY_AFTER_MAX_MS).toBe(60_000);
        expect(readRetryDelayMs(failure(429, { retryAfterMs: 900_000 }), () => 0)).toBe(60_000);
        expect(readRetryDelayMs(failure(429, { retryAfterMs: 500 }), () => 0)).toBe(READ_RETRY_MIN_MS);
    });
    it('Retry-After is read in seconds; a date, a word or none is no wait', () => {
        const of = (v: string | null) => retryAfterMsOf({ headers: { get: () => v } });
        expect(of('17')).toBe(17_000);
        for (const v of [null, '', 'soon', '-3', 'Wed, 21 Oct 2026 07:28:00 GMT']) expect(of(v)).toBe(0);
        expect(retryAfterMsOf({})).toBe(0);
    });
});

describe('one retry a key, at most two in a row', () => {
    let c: ReturnType<typeof clock>;
    let verdict: ReadRetryVerdict;
    let owed: ReadOwed;
    let runs: string[];
    let early: boolean[];
    const make = () => createReadRetries(() => 0.5, c.schedule, c.cancel, c.now);
    const ask = (name = 'read', more: Partial<ReadRetryAsk> = {}): ReadRetryAsk => ({
        verdict: () => verdict, owed: () => owed, own: true, fresh: false,
        run: (e) => { runs.push(name); early.push(e); return 0; },
        ...more,
    });
    beforeEach(() => { c = clock(); verdict = 'go'; owed = 'yes'; runs = []; early = []; });

    it('runs once, and not before its time', () => {
        const r = make();
        expect(r.failed('duty', failure(503), ask())).toBe(true);
        c.advance(3_999);
        expect(runs).toEqual([]);
        c.advance(1);
        expect(runs).toEqual(['read']);
        c.advance(600_000);
        expect(runs).toEqual(['read']);
    });

    it('two in a row and then no more, however long after; a signal\'s own read that fails starts another row', () => {
        const r = make();
        for (let i = 0; i < READ_RETRIES_IN_A_ROW; i++) {
            expect(r.failed('duty', failure(503), ask())).toBe(true);
            c.advance(10_000);
        }
        expect(runs).toHaveLength(2);
        expect(r.failed('duty', failure(503), ask()), 'the second retry failed too').toBe(false);
        c.advance(600_000);
        expect(runs).toHaveLength(2);
        expect(r.failed('duty', failure(503), ask()), 'a forced read or a patch is no signal\'s read').toBe(false);
        expect(r.failed('duty', failure(503), ask('read', { fresh: true })), 'a signal after it').toBe(true);
    });

    it('a read that lands ends the row', () => {
        const r = make();
        r.failed('duty', failure(503), ask()); c.advance(10_000);
        r.landed('duty');
        for (let i = 0; i < 2; i++) { expect(r.failed('duty', failure(503), ask())).toBe(true); c.advance(10_000); }
        expect(runs).toHaveLength(3);
    });

    it('failures closer together than the spread are one retry, which keeps its time', () => {
        const r = make();
        for (let i = 0; i < 7; i++) { r.failed('requests', failure(503), ask(`f${i}`, { own: false })); c.advance(1_000); }
        expect(runs, 'the first failure is at 0, its retry at 4 s').toEqual(['f3']);
    });

    it('a later Retry-After moves it out, never past 60 s from when it was armed', () => {
        const r = make();
        r.failed('requests', failure(503), ask('first'));
        c.advance(1_000);
        r.failed('requests', failure(429, { retryAfterMs: 20_000 }), ask('second'));
        expect(r.waiting()).toEqual(['requests']);
        c.advance(20_000);
        expect(runs, 'the second\'s Retry-After is not out').toEqual([]);
        c.advance(2_000);
        expect(runs).toEqual(['second']);
        runs = [];
        for (let i = 0; i < 12; i++) { r.failed('main', failure(503, { retryAfterMs: 30_000 }), ask('told', { own: false })); c.advance(5_000); }
        expect(runs).toEqual(['told']);
    });

    it('a shorter wait never brings it forward (a network failure behind a 50 s Retry-After)', () => {
        const r = make();
        r.failed('requests', failure(429, { retryAfterMs: 50_000 }), ask());
        c.advance(500);
        r.failed('requests', failure(), ask('patch', { own: false }));
        c.advance(51_000);
        expect(runs).toEqual([]);
        c.advance(500);
        expect(runs).toHaveLength(1);
    });

    it('a read of the key itself that failed since leaves it 2 s', () => {
        const r = make();
        r.failed('duty', failure(503), ask());
        c.advance(3_900);
        r.failed('duty', failure(503), ask());
        c.advance(1_999);
        expect(runs).toEqual([]);
        c.advance(1);
        expect(runs).toHaveLength(1);
    });

    it('keys are their own', () => {
        const r = make();
        r.failed('duty', failure(503), ask('duty'));
        r.failed('main', failure(503), ask('main'));
        c.advance(10_000);
        expect(runs.sort()).toEqual(['duty', 'main']);
    });

    it('an answer arms nothing', () => {
        const r = make();
        expect(r.failed('duty', failure(403), ask())).toBe(false);
        expect(c.waiting()).toBe(0);
    });

    it('no stream when it failed: none is armed', () => {
        const r = make();
        verdict = 'never';
        expect(r.failed('duty', failure(503), ask())).toBe(false);
        expect(c.waiting()).toBe(0);
    });

    // A hidden tab's failed read (hr, intel, fleet; not in the hot resync) is asked again once the tab is shown.
    it('a hidden tab when it failed: armed, nothing read while hidden, read once the tab is shown', () => {
        const r = make();
        verdict = 'wait';
        expect(r.failed('hr', failure(503), ask('hr'))).toBe(true);
        c.advance(120_000);
        expect(runs).toEqual([]);
        verdict = 'go';
        c.advance(READ_RETRY_MAX_MS);
        expect(runs).toEqual(['hr']);
    });

    it('the stream gone when it falls due: dropped, the recovery reads', () => {
        const r = make();
        r.failed('duty', failure(503), ask());
        verdict = 'never';
        c.advance(600_000);
        expect(runs).toEqual([]);
        expect(c.waiting()).toBe(0);
    });

    it('the tab hidden when it falls due: nothing is read until it is shown, then it is', () => {
        const r = make();
        r.failed('duty', failure(503), ask());
        verdict = 'wait';
        c.advance(120_000);
        expect(runs).toEqual([]);
        verdict = 'go';
        c.advance(READ_RETRY_MAX_MS);
        expect(runs).toEqual(['read']);
    });

    it('a newer read of the key landed: dropped', () => {
        const r = make();
        r.failed('duty', failure(503), ask());
        owed = 'no';
        c.advance(600_000);
        expect(runs).toEqual([]);
        expect(c.waiting()).toBe(0);
    });

    it('a newer read is on its way: it waits and asks again, for that read may fail too', () => {
        const r = make();
        r.failed('duty', failure(503), ask());
        owed = 'out';
        c.advance(20_000);
        expect(runs).toEqual([]);
        owed = 'yes';
        c.advance(READ_RETRY_MAX_MS);
        expect(runs).toEqual(['read']);
    });

    it('where the key\'s cooldown says not yet it waits as long as it says: nothing is run, and nothing is spent', () => {
        const r = make();
        let left = 7_000;
        const held = ask('read', { run: (e) => { const ms = left; left = 0; if (ms === 0) { runs.push('read'); early.push(e); } return ms; } });
        r.failed('duty', failure(503), held);
        c.advance(4_000 + 6_999);
        expect(runs).toEqual([]);
        c.advance(1);
        expect(runs).toHaveLength(1);
        for (let i = 0; i < 2; i++) { r.failed('duty', failure(503), ask()); c.advance(10_000); }
        expect(runs, 'two in a row, the wait none of them').toHaveLength(2);
    });

    it('a wait for the cooldown is a wait of its own: a Retry-After told since counts its 60 s from there', () => {
        const r = make();
        let left = 26_000;
        r.failed('duty', failure(503), ask('read', { run: () => { const ms = left; left = 0; if (ms === 0) runs.push('read'); return ms; } }));
        c.advance(25_000);      // asked at 4 s, told 26 s: due at 30 s
        r.failed('duty', failure(503, { retryAfterMs: 60_000 }), ask('told', { own: false }));
        c.advance(63_999 - 25_000);
        expect(runs).toEqual([]);
        c.advance(1);
        expect(runs).toEqual(['told']);
    });

    it('its own retry asks to run early once: not again till a read lands, or a minute on', () => {
        const r = make();
        r.failed('duty', failure(503), ask('1', { fresh: true })); c.advance(10_000);
        r.failed('duty', failure(503), ask('2', { fresh: true })); c.advance(10_000);
        expect(early).toEqual([true, false]);
        r.landed('duty');
        r.failed('duty', failure(503), ask('3', { fresh: true })); c.advance(10_000);
        r.failed('duty', failure(503), ask('4', { fresh: true })); c.advance(READ_RETRY_EARLY_EVERY_MS);
        r.failed('duty', failure(503), ask('5', { fresh: true })); c.advance(10_000);
        expect(early).toEqual([true, false, true, false, true]);
    });

    it('a patch\'s retry never asks to run early, unless the key\'s own read failed while it waited', () => {
        const r = make();
        r.failed('requests', failure(503), ask('patch', { own: false })); c.advance(10_000);
        r.landed('requests');
        r.failed('requests', failure(503), ask('patch', { own: false }));
        r.failed('requests', failure(503), ask('list', { own: true }));
        r.failed('requests', failure(503), ask('patch', { own: false })); c.advance(10_000);
        expect(early).toEqual([false, true]);
    });

    it('an answer neither arms nor moves one that waits', () => {
        const r = make();
        r.failed('duty', failure(503), ask());
        expect(r.failed('duty', failure(403), ask('refused'))).toBe(false);
        c.advance(4_000);
        expect(runs).toEqual(['read']);
    });

    it('a failure while the tab is hidden leaves the one that waits standing', () => {
        const r = make();
        r.failed('duty', failure(503), ask());
        verdict = 'wait';
        expect(r.failed('duty', failure(503), ask())).toBe(true);
        c.advance(30_000);
        verdict = 'go';
        c.advance(READ_RETRY_MAX_MS);
        expect(runs).toHaveLength(1);
    });

    it('dispose cancels what waits', () => {
        const r = make();
        r.failed('duty', failure(503), ask());
        r.dispose();
        expect(c.waiting()).toBe(0);
        c.advance(600_000);
        expect(runs).toEqual([]);
    });
});

describe('what a key still owes its signals (the ledger)', () => {
    it('nothing, until a signal\'s read has begun; then that read\'s answer, until one no older lands', () => {
        const l = createReadLedger();
        expect(l.owed('duty')).toBe('no');
        l.began('duty', 1, true);
        expect(l.owed('duty')).toBe('out');
        l.settled('duty', 1);
        expect(l.owed('duty')).toBe('yes');
        l.began('duty', 2, true);
        l.landed('duty', 2);
        expect(l.owed('duty')).toBe('no');
    });
    it('a forced read owes nothing of its own', () => {
        const l = createReadLedger();
        l.began('requests', 1, false); l.settled('requests', 1);
        expect(l.owed('requests')).toBe('no');
    });
    it('a newer read that only began answers nothing: owed while it is out, and after it fails', () => {
        const l = createReadLedger();
        l.began('requests', 1, true); l.settled('requests', 1);
        l.began('requests', 2, false);
        expect(l.owed('requests')).toBe('out');
        l.settled('requests', 2);
        expect(l.owed('requests')).toBe('yes');
    });
    it('an older read settling does not say the newest is in', () => {
        const l = createReadLedger();
        l.began('requests', 1, true);
        l.began('requests', 2, false);
        l.settled('requests', 1);
        expect(l.owed('requests')).toBe('out');
    });
    it('a patch is owed a list begun after it: one out since before it answers nothing', () => {
        const l = createReadLedger();
        l.began('requests', 1, true);
        expect(l.owe('requests', 2)).toBe('yes');
        l.landed('requests', 1);
        expect(l.owed('requests')).toBe('yes');
        l.began('requests', 2, false);
        expect(l.owe('requests', 2)).toBe('out');
        l.landed('requests', 2);
        expect(l.owe('requests', 2)).toBe('no');
        expect(l.owe('requests', 3), 'a patch begun after it').toBe('yes');
    });
    it('keys are their own', () => {
        const l = createReadLedger();
        l.began('duty', 1, true); l.settled('duty', 1);
        expect([l.owed('duty'), l.owed('main')]).toEqual(['yes', 'no']);
    });
});

describe('the cooldown\'s second try (again)', () => {
    const WINDOW = 10_000;
    const make = () => { const c = clock(); return { c, cd: createTrailingCooldown(WINDOW, c.schedule, c.cancel) }; };

    it('early, it is the next window\'s call: what follows coalesces until THAT window\'s end', () => {
        const { c, cd } = make();
        const ran: number[] = [];
        expect(cd.admit('duty', 0, () => ran.push(c.now()))).toBe(true);
        c.advance(4_000);
        expect(cd.again('duty', c.now(), true)).toBe(0);
        c.advance(1_000);
        expect(cd.admit('duty', c.now(), () => ran.push(c.now()))).toBe(false);
        c.advance(60_000);
        expect(ran).toEqual([20_000]);
    });
    it('a window borrowed from lends nothing: the next waits for the end of it', () => {
        const { c, cd } = make();
        cd.admit('duty', 0, () => undefined);
        c.advance(4_000);
        cd.again('duty', c.now(), true);
        c.advance(2_000);
        expect(cd.again('duty', c.now(), true)).toBe(14_000);
        c.advance(14_000);
        expect(cd.again('duty', c.now(), true), 'free').toBe(0);
        expect(cd.again('duty', c.now() + 1_000, true), 'and lends again').toBe(0);
    });
    it('not early, it waits for the window; a free window admits it and is spent', () => {
        const { c, cd } = make();
        cd.admit('requests', 0, () => undefined);
        c.advance(4_000);
        expect(cd.again('requests', c.now(), false)).toBe(6_000);
        c.advance(6_000);
        expect(cd.again('requests', c.now(), false)).toBe(0);
        expect(cd.admit('requests', c.now() + 1, () => undefined)).toBe(false);
        expect(cd.again('never read', c.now(), false)).toBe(0);
    });
    it('a trailing call owed is the retry: it waits for that one, early or not', () => {
        const { cd } = make();
        cd.admit('duty', 0, () => undefined);
        cd.admit('duty', 1_000, () => undefined);
        expect(cd.again('duty', 4_000, true)).toBe(6_000);
        expect(cd.again('duty', 10_000, false), 'due this moment').toBe(1);
    });
});

describe('the queue of distinct ids (the operation alerts\' relay)', () => {
    const make = (c: ReturnType<typeof clock>) => createDistinctQueue(10_000, 3, 20, c.now, c.schedule, c.cancel);

    it('three at once, the rest three a window, in their order', () => {
        const c = clock();
        const q = make(c);
        const seen: string[] = [];
        for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) q.push(id, () => seen.push(id));
        expect(seen).toEqual(['a', 'b', 'c']);
        c.advance(10_000);
        expect(seen).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
        c.advance(10_000);
        expect(seen).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
        c.advance(60_000);
        expect(c.waiting()).toBe(0);
    });

    it('an id is told once, waiting or told', () => {
        const c = clock();
        const q = make(c);
        const seen: string[] = [];
        for (const id of ['a', 'a', 'b', 'c', 'd', 'd', 'a']) q.push(id, () => seen.push(id));
        c.advance(60_000);
        q.push('d', () => seen.push('d'));
        c.advance(60_000);
        expect(seen).toEqual(['a', 'b', 'c', 'd']);
    });

    it('a window\'s allowance is not doubled by arriving as it turns', () => {
        const c = clock();
        const q = make(c);
        const seen: string[] = [];
        for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) q.push(id, () => seen.push(id));
        c.advance(10_000);
        for (const id of ['g', 'h', 'i', 'j']) q.push(id, () => seen.push(id));
        expect(seen).toHaveLength(6);
        c.advance(9_999);
        expect(seen).toHaveLength(6);
        c.advance(1);
        expect(seen).toHaveLength(9);
    });

    it('an alert that arrives behind waiting ones never passes them', () => {
        const c = clock();
        const q = make(c);
        const seen: string[] = [];
        for (const id of ['a', 'b', 'c', 'd']) q.push(id, () => seen.push(id));
        c.advance(10_000);
        q.push('e', () => seen.push('e'));
        expect(seen).toEqual(['a', 'b', 'c', 'd', 'e']);
    });

    it('20 wait at most: past it the oldest waiting leaves, the newest is kept', () => {
        const c = clock();
        const q = make(c);
        const seen: string[] = [];
        for (let i = 0; i < 40; i++) q.push(`a${i}`, () => seen.push(`a${i}`));
        c.advance(600_000);
        expect(seen).toHaveLength(23);
        expect(seen.slice(0, 4)).toEqual(['a0', 'a1', 'a2', 'a20']);
        expect(seen.at(-1)).toBe('a39');
    });

    it('dispose cancels what waits', () => {
        const c = clock();
        const q = make(c);
        const pass = vi.fn();
        for (let i = 0; i < 8; i++) q.push(`a${i}`, pass);
        q.dispose();
        c.advance(600_000);
        expect(pass).toHaveBeenCalledTimes(3);
    });
});
