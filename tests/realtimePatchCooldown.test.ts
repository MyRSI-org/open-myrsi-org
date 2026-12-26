import { describe, it, expect, vi } from 'vitest';
import { createTrailingCooldown, createWindowBudget } from '../lib/realtimeCooldown';
import { parentSubset, DETAIL_SUBSET_PARENT } from '../lib/detailSubsets';

/**
 * gatedPatch — the id-ful realtime path, 26 call sites and the dominant one —
 * never touched the trailing cooldown. Its only bound was patchEntityById's 250ms
 * dedupe keyed on `subject:id`, which a ROTATING id defeats entirely, so a forged
 * broadcast loop cost roughly one server read per message per connected member.
 *
 * These pin the primitives the new gate is built from; the gate's own wiring is
 * covered behaviourally in realtimeAmplification.test.tsx.
 */
const fakeClock = () => {
    const timers: Array<{ at: number; fn: () => void }> = [];
    let now = 1_000;
    return {
        now: () => now,
        schedule: ((fn: () => void, ms: number) => { timers.push({ at: now + ms, fn }); return timers.length as unknown as ReturnType<typeof setTimeout>; }),
        cancel: (() => {}) as (t: ReturnType<typeof setTimeout>) => void,
        advance(ms: number) {
            now += ms;
            for (const t of timers.splice(0).filter(t => t.at <= now)) t.fn();
        },
    };
};

describe('burst allowance', () => {
    it('defaults to one per window — the original behaviour, unchanged', () => {
        const c = fakeClock();
        const cd = createTrailingCooldown(1000, c.schedule, c.cancel);
        expect(cd.admit('k', 1000, () => {})).toBe(true);
        expect(cd.admit('k', 1100, () => {})).toBe(false);
    });

    it('admits `burst` calls inside one window, then suppresses', () => {
        const c = fakeClock();
        const cd = createTrailingCooldown(1000, c.schedule, c.cancel, { burst: 4 });
        for (let i = 0; i < 4; i++) {
            expect(cd.admit('k', 1000 + i, () => {}), `call ${i + 1} of the burst`).toBe(true);
        }
        expect(cd.admit('k', 1005, () => {}), 'the 5th must be suppressed').toBe(false);
    });

    it('COALESCES the suppressed calls into one trailing run, never drops them', () => {
        const c = fakeClock();
        const cd = createTrailingCooldown(1000, c.schedule, c.cancel, { burst: 2 });
        const ran: string[] = [];
        cd.admit('k', 1000, () => ran.push('a'));
        cd.admit('k', 1001, () => ran.push('b'));
        cd.admit('k', 1002, () => ran.push('c'));
        cd.admit('k', 1003, () => ran.push('d'));
        expect(ran, 'suppressed calls do not run immediately').toEqual([]);
        c.advance(1000);
        expect(ran, 'exactly one trailing run, carrying the FRESHEST arguments').toEqual(['d']);
    });

    it('a steady flood cannot ratchet past one trailing run per window', () => {
        const c = fakeClock();
        const cd = createTrailingCooldown(1000, c.schedule, c.cancel, { burst: 1 });
        let runs = 0;
        cd.admit('k', 1000, () => { runs++; });          // admitted immediately
        for (let t = 1001; t < 2000; t++) cd.admit('k', t, () => { runs++; });
        c.advance(1000);
        expect(runs, 'one trailing run for the whole window').toBe(1);
    });

    it('keys are independent — one hot bundle does not starve another', () => {
        const c = fakeClock();
        const cd = createTrailingCooldown(1000, c.schedule, c.cancel, { burst: 1 });
        expect(cd.admit('a', 1000, () => {})).toBe(true);
        expect(cd.admit('b', 1000, () => {})).toBe(true);
    });
});

describe('defer — suppression that still owes a reconcile', () => {
    it('runs the coalesced callback without admitting anything', () => {
        const c = fakeClock();
        const cd = createTrailingCooldown(1000, c.schedule, c.cancel, { burst: 4 });
        const ran: string[] = [];
        cd.defer('k', 1000, () => ran.push('deferred'));
        expect(ran).toEqual([]);
        c.advance(1000);
        expect(ran).toEqual(['deferred']);
    });

    it('opens a SPENT window, so the next admit is suppressed too', () => {
        // Otherwise a globally-refused patch would leave a fresh window behind and
        // the very next call would be admitted immediately.
        const c = fakeClock();
        const cd = createTrailingCooldown(1000, c.schedule, c.cancel, { burst: 1 });
        cd.defer('k', 1000, () => {});
        expect(cd.admit('k', 1001, () => {})).toBe(false);
    });

    it('overwrites the pending callback rather than queueing many', () => {
        const c = fakeClock();
        const cd = createTrailingCooldown(1000, c.schedule, c.cancel, { burst: 1 });
        const ran: string[] = [];
        cd.defer('k', 1000, () => ran.push('first'));
        cd.defer('k', 1001, () => ran.push('second'));
        c.advance(1000);
        expect(ran).toEqual(['second']);
    });

    it('dispose cancels a deferred trailing call', () => {
        const c = fakeClock();
        const cancel = vi.fn();
        const cd = createTrailingCooldown(1000, c.schedule, cancel);
        cd.defer('k', 1000, () => {});
        expect(cd.pending()).toEqual(['k']);
        cd.dispose();
        expect(cancel).toHaveBeenCalled();
        expect(cd.pending()).toEqual([]);
    });
});

describe('global window budget', () => {
    it('admits up to max per window, then refuses', () => {
        const b = createWindowBudget(1000, 3);
        expect([b.take(1000), b.take(1001), b.take(1002)]).toEqual([true, true, true]);
        expect(b.take(1003)).toBe(false);
    });

    it('opens a fresh window once the old one elapses', () => {
        const b = createWindowBudget(1000, 1);
        expect(b.take(1000)).toBe(true);
        expect(b.take(1500)).toBe(false);
        expect(b.take(2000)).toBe(true);
    });

    it('reset clears the window — a remount starts clean', () => {
        const b = createWindowBudget(1000, 1);
        b.take(1000);
        expect(b.take(1001)).toBe(false);
        b.reset();
        expect(b.take(1001)).toBe(true);
    });

    it('is a GLOBAL bound: one caller cannot escape it by varying its key', () => {
        // The whole point. The per-key cooldown alone would let a flood rotating
        // across domains open one window per domain.
        const b = createWindowBudget(1000, 2);
        expect(b.take(1000)).toBe(true);
        expect(b.take(1000)).toBe(true);
        expect(b.take(1000)).toBe(false);
    });
});

describe('the cooldown key is the parent BUNDLE, not the detail subset', () => {
    it('collapses every detail slice onto its bundle', () => {
        // Keying on the detail subset would let a flood claim one budget per
        // HR/warehouse/QM slice and multiply the ceiling by the slice count.
        expect(parentSubset('hr_applications')).toBe('hr');
        expect(parentSubset('hr_interviews')).toBe('hr');
        expect(parentSubset('warehouse_stock')).toBe('warehouse');
        expect(parentSubset('treasury_ledger')).toBe('finances');
        expect(parentSubset('qm_issuance')).toBe('qm_issuances');
    });

    it('leaves a subset that is already a bundle alone', () => {
        expect(parentSubset('operations')).toBe('operations');
        expect(parentSubset('main')).toBe('main');
    });

    it('every mapped parent is itself a bundle, never another detail subset', () => {
        // A two-hop mapping would key the cooldown on something that is still not a
        // fetchDataSubset branch, and the coalesced refetch would fall through to
        // getInitialState() — a full boot bundle per suppressed patch.
        for (const [detail, parent] of Object.entries(DETAIL_SUBSET_PARENT)) {
            expect(DETAIL_SUBSET_PARENT[parent], `${detail} -> ${parent} must be terminal`).toBeUndefined();
        }
    });
});
