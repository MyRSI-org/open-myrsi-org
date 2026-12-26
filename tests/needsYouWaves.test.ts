// @vitest-environment node
// people_needs_you's reads, a wave at a time: the planner's measuring world (tests/fixtures/needsYouWorld.ts seedWaveWorld)
// over tests/helpers/fakePostgrest.ts, each round trip one wave (tests/helpers/statementWaves.ts), for an HR lead and a plain
// member, under the chain and the direct recusal scope, at 2 and 10 owed rows per kind, with the system roles cached as a warm
// process holds them. Pinned for each: the statements, the waves, the widest wave, and the org-wide `units` and `settings`
// reads, each beside what main (9049a20) took over the same world. The widest wave stays under the 50 sockets the process
// holds to PostgREST (lib/supabaseServer.ts, `connections: 50`) whatever the owed work: on main the per-row recusal check sent
// 110 statements in one wave at 10 owed per kind. The case bands start once the scope is read, not after the owed band. The
// owed rows' judgement reads the recusal of every case not about the viewer, reached or not, as readCaseAccess does case by
// case (so it refuses where that refused): for the member that is one more round of the recusal inputs than reading only the
// cases they reach, in the same waves. The answers themselves: tests/needsYouAnswers.test.ts; under a failed read:
// tests/needsYouFailClosed.test.ts.
import { describe, it, expect, vi } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest }));

vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const { heldFrom } = await import('./helpers/statementWaves');
    h.fake = makeFakePostgrest();
    return { ...(await importOriginal<object>()), supabase: { from: heldFrom((t: string) => h.fake.supabase.from(t)), rpc: async () => ({ data: null, error: null }) } };
});

const { cache } = await import('../lib/cache');
const { inWaves, countOf } = await import('./helpers/statementWaves');
const { readNeedsYou } = await import('../lib/db/peopleOpsReads/needsYou');
const W = await import('./fixtures/needsYouWorld');

/** The sockets one process holds to PostgREST (lib/supabaseServer.ts). */
const SOCKETS = 50;

interface Measured { statements: number; waves: number; peak: number; units: number; settings: number; caseBandsAt: number | null }

async function measure(viewer: number, perms: readonly string[], owed: number, scope: 'chain' | 'direct'): Promise<Measured> {
    cache.clear();
    W.seedWaveWorld(h.fake, owed, scope);
    const actor = { userId: viewer, permissions: [...perms] };
    await readNeedsYou(W.ORG, actor, W.NOW); // the system roles, cached as a warm process holds them
    h.fake.calls.length = 0;
    // Where each wave starts in the fake's calls (each wave answers at least one statement, so the marks rise).
    const starts: number[] = [];
    const { answer, waves } = await inWaves(() => readNeedsYou(W.ORG, actor, W.NOW), () => {
        if (starts[starts.length - 1] !== h.fake.calls.length) starts.push(h.fake.calls.length);
        return false;
    });
    expect(answer.owed.rows.length).toBeGreaterThan(0);
    // The case bands' first statement: the read of the cases the viewer owns, or nobody does (1-based wave).
    const band = h.fake.calls.findIndex((c) => c.table === 'hr_applications' && c.filters.some((f) => f[1] === 'assigned_recruiter_id'));
    const caseBandsAt = band < 0 ? null : starts.filter((s) => s <= band).length;
    return {
        statements: waves.flat().length, waves: waves.length, peak: Math.max(...waves.map((w) => w.length)),
        units: countOf(waves, 'units'), settings: countOf(waves, 'settings'), caseBandsAt,
    };
}

/** Now, and (`was`) main at 9049a20 over the same world. */
const PINS: Record<string, { now: Measured; was: Measured }> = {
    'lead/chain/2': { now: { statements: 63, waves: 6, peak: 16, units: 5, settings: 4, caseBandsAt: 2 }, was: { statements: 111, waves: 23, peak: 22, units: 9, settings: 8, caseBandsAt: 20 } },
    'member/chain/2': { now: { statements: 34, waves: 6, peak: 9, units: 3, settings: 2, caseBandsAt: null }, was: { statements: 68, waves: 14, peak: 22, units: 6, settings: 5, caseBandsAt: null } },
    'lead/chain/10': { now: { statements: 74, waves: 9, peak: 16, units: 6, settings: 5, caseBandsAt: 2 }, was: { statements: 322, waves: 27, peak: 110, units: 26, settings: 25, caseBandsAt: 20 } },
    'member/chain/10': { now: { statements: 34, waves: 6, peak: 9, units: 3, settings: 2, caseBandsAt: null }, was: { statements: 244, waves: 14, peak: 110, units: 22, settings: 21, caseBandsAt: null } },
    'lead/direct/2': { now: { statements: 71, waves: 7, peak: 16, units: 5, settings: 4, caseBandsAt: 2 }, was: { statements: 127, waves: 25, peak: 22, units: 9, settings: 8, caseBandsAt: 21 } },
    'member/direct/2': { now: { statements: 38, waves: 7, peak: 9, units: 3, settings: 2, caseBandsAt: null }, was: { statements: 78, waves: 15, peak: 22, units: 6, settings: 5, caseBandsAt: null } },
    'lead/direct/10': { now: { statements: 84, waves: 11, peak: 16, units: 6, settings: 5, caseBandsAt: 2 }, was: { statements: 372, waves: 30, peak: 110, units: 26, settings: 25, caseBandsAt: 21 } },
    'member/direct/10': { now: { statements: 38, waves: 7, peak: 9, units: 3, settings: 2, caseBandsAt: null }, was: { statements: 286, waves: 15, peak: 110, units: 22, settings: 21, caseBandsAt: null } },
};

describe('people_needs_you a wave at a time', () => {
    for (const scope of ['chain', 'direct'] as const) {
        for (const owed of [2, 10]) {
            for (const [who, id, perms] of [['lead', W.WAVE_LEAD, W.WAVE_LEAD_PERMS], ['member', W.WAVE_MEMBER, W.WAVE_MEMBER_PERMS]] as const) {
                const key = `${who}/${scope}/${owed}`;
                const pin = PINS[key];
                it(`${key}: statements ${pin.now.statements} (was ${pin.was.statements}), waves ${pin.now.waves} (was ${pin.was.waves}), widest ${pin.now.peak} (was ${pin.was.peak})`, async () => {
                    const m = await measure(id, perms, owed, scope);
                    expect(m).toEqual(pin.now);
                    expect(m.peak).toBeLessThan(SOCKETS);
                });
            }
        }
    }

    it('the statements barely grow with the owed work, where they grew with every row', () => {
        for (const who of ['lead', 'member']) {
            for (const scope of ['chain', 'direct']) {
                const grew = PINS[`${who}/${scope}/10`].now.statements - PINS[`${who}/${scope}/2`].now.statements;
                const grewWas = PINS[`${who}/${scope}/10`].was.statements - PINS[`${who}/${scope}/2`].was.statements;
                expect(grew).toBeLessThanOrEqual(15);
                expect(grewWas).toBeGreaterThan(150);
            }
        }
    });

    it("the lead's page at 2 owed per kind takes at most 7 waves, the case bands from at the latest", () => {
        for (const scope of ['chain', 'direct']) {
            expect(PINS[`lead/${scope}/2`].now.waves).toBeLessThanOrEqual(7);
            expect(PINS[`lead/${scope}/2`].now.caseBandsAt).toBeLessThanOrEqual(3);
        }
    });
});
