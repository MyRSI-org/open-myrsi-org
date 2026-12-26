// drawBench: the bench is drawn at random from the eligible and recorded. Uniform: run over every answer an rng could
// give, each possible bench comes up equally often, and a seeded rng spreads its picks evenly. Too few eligible is
// NO_BENCH, never a smaller bench. Swap the Fisher-Yates step for a biased one and the exhaustive count goes red.
import { describe, it, expect } from 'vitest';
import { randomInt } from 'crypto';
import { drawBench, BENCH_SIZES, type DrawRng } from '../lib/justice';

/** Every sequence of answers an rng could give for drawing `size` from `n`: n · (n-1) · … answers in all. */
function* everyAnswer(n: number, size: number): Generator<number[]> {
    if (size === 0) { yield []; return; }
    for (let r = 0; r < n; r++) for (const rest of everyAnswer(n - 1, size - 1)) yield [r, ...rest];
}
/** An rng that gives the scripted answers, checking each range it is asked for. */
function scripted(answers: number[], n: number): DrawRng {
    let i = 0;
    return (m) => {
        expect(m).toBe(n - i);
        return answers[i++];
    };
}
/** mulberry32: a small seeded generator, so the statistical check is the same on every run. */
function seeded(seed: number): DrawRng {
    let a = seed >>> 0;
    return (n) => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
    };
}

describe('drawBench: uniform over the eligible', () => {
    it('over every rng answer, each bench of 3 from 6 comes up exactly as often (6 times of 120)', () => {
        const eligible = [31, 4, 15, 9, 26, 5];
        const counts = new Map<string, number>();
        let draws = 0;
        for (const answers of everyAnswer(6, 3)) {
            const d = drawBench(eligible, 3, scripted(answers, 6));
            if (!d.ok) throw new Error('drew nothing');
            expect(d.eligible).toEqual([4, 5, 9, 15, 26, 31]);
            expect(new Set(d.drawn).size).toBe(3);
            expect(d.drawn).toEqual([...d.drawn].sort((x, y) => x - y));
            for (const id of d.drawn) expect(eligible).toContain(id);
            counts.set(d.drawn.join(','), (counts.get(d.drawn.join(',')) ?? 0) + 1);
            draws++;
        }
        expect(draws).toBe(120);
        expect(counts.size).toBe(20);
        expect([...counts.values()].every((c) => c === 6)).toBe(true);
    });

    it('a Court bench of one: each eligible judge exactly once over every answer', () => {
        const seen = [...everyAnswer(5, BENCH_SIZES.court)].map((a) => {
            const d = drawBench([10, 20, 30, 40, 50], BENCH_SIZES.court, scripted(a, 5));
            return d.ok ? d.drawn[0] : -1;
        });
        expect(seen.sort((x, y) => x - y)).toEqual([10, 20, 30, 40, 50]);
    });

    it('a seeded rng spreads a Tribunal of 3 from 9 evenly (chi-square, 8 degrees of freedom, p > 0.001)', () => {
        const eligible = [2, 3, 5, 7, 11, 13, 17, 19, 23];
        const rng = seeded(20261017);
        const hits = new Map<number, number>(eligible.map((id) => [id, 0]));
        const runs = 18000;
        for (let i = 0; i < runs; i++) {
            const d = drawBench(eligible, BENCH_SIZES.tribunal, rng);
            if (!d.ok) throw new Error('drew nothing');
            for (const id of d.drawn) hits.set(id, (hits.get(id) ?? 0) + 1);
        }
        const expected = (runs * BENCH_SIZES.tribunal) / eligible.length;
        const chi = [...hits.values()].reduce((s, h) => s + ((h - expected) ** 2) / expected, 0);
        expect(chi).toBeLessThan(26.12);
    });

    it('works with crypto.randomInt, the rng the court uses', () => {
        const d = drawBench([8, 6, 7, 5, 3, 9], 3, (n) => randomInt(n));
        expect(d.ok && d.drawn.length).toBe(3);
    });
});

describe('drawBench: too few, and nothing mended', () => {
    it('fewer eligible than the bench needs is NO_BENCH, never a smaller bench, and draws nothing', () => {
        let asked = 0;
        const d = drawBench([4, 9], BENCH_SIZES.tribunal, () => { asked++; return 0; });
        expect(d).toEqual({ ok: false, code: 'NO_BENCH', eligibleCount: 2, needed: 3 });
        expect(asked).toBe(0);
        expect(drawBench([], BENCH_SIZES.court, () => 0)).toEqual({ ok: false, code: 'NO_BENCH', eligibleCount: 0, needed: 1 });
    });
    it('exactly enough seats everyone eligible', () => {
        expect(drawBench([9, 4, 7], 3, seeded(1))).toEqual({ ok: true, eligible: [4, 7, 9], drawn: [4, 7, 9] });
    });
    it('a repeated id, a bad id, a bad size or an rng out of range throws', () => {
        expect(() => drawBench([4, 4, 9, 10], 3, seeded(1))).toThrow();
        expect(() => drawBench([4, -1, 9, 10], 3, seeded(1))).toThrow();
        expect(() => drawBench([4, 1.5, 9, 10], 3, seeded(1))).toThrow();
        expect(() => drawBench([4, 5, 9, 10], 0, seeded(1))).toThrow();
        expect(() => drawBench([4, 5, 9, 10], 3, (n) => n)).toThrow();
        expect(() => drawBench([4, 5, 9, 10], 3, () => 0.5)).toThrow();
    });
});
