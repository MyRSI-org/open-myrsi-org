// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// 16.0.6: the Government clock's due probes cannot drift from the scans they gate.
//
// Each windows slice asks one limit-1 question per table before its scans: is any row due for any
// of my steps? An idle org then costs one read per table instead of one per scan. The probe may
// only skip work the scans would not have done, so:
//   A. the two renderings of a due predicate (filters on a scan, `and(...)` in the probe's `or`) pick
//      the same rows, judged by an independent evaluator (tests/helpers/fakePostgrest.ts's logic
//      tree) over every combination of the columns the predicates read; and the probe's rows are
//      exactly the union of the scans' rows;
//   B. the real slices build every scan from those definitions and the probe from exactly the
//      same set (a scan given a filter of its own, or a predicate left out of the probe, is red);
//   C. a probe that cannot be read is "unknown" and the scans run (fail toward work); a missing
//      org throws before any read.
// =============================================================================

type Row = Record<string, unknown>;
interface Rec { table: string; verb: string; select: string | null; filters: Array<[string, ...unknown[]]>; limit: number | null }

const h = vi.hoisted(() => ({
    from: null as unknown as (t: string) => unknown,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.from(t), rpc: async () => ({ data: null, error: { code: '42883', message: 'no' } }) },
    };
});

import { makeFakePostgrest } from './helpers/fakePostgrest';
import { applyDue, dueLogic, probeDue, type DuePredicate } from '../lib/db/government/dueProbe';
import { ELECTION_STEP_DUE, electionDuePredicates, tickElections, type ElectionDueStep } from '../lib/db/government/electionClock';
import { MOTION_STEP_DUE, motionDuePredicates, tickMotions } from '../lib/db/government/govClock';
import { CASE_STEP_DUE, caseDuePredicates, SANCTION_DUE_PREDICATES, tickJustice } from '../lib/db/government/justice/clock';
import { JUDGMENT_RETRY_DUE } from '../lib/db/government/justice/effects';
import { SETTLE_MOVED_DUE, SUBJECT_MOVED_WORDS } from '../lib/db/government/justice/settle';
import { COUNT_RESUME_SECONDS } from '../lib/governmentClock';
import type { GovTick } from '../lib/sweeps';

const ORG = '00000000-0000-4000-8000-000000000001';
const T0 = Date.parse('2026-09-23T12:17:00.000Z');
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = iso(T0);
const PAST = iso(T0 - 60 * MIN);
const FUTURE = iso(T0 + 60 * MIN);
/** The instants every `lte now` must judge: none, before, exactly now (inclusive), after. */
const WHEN = [null, PAST, NOW, FUTURE] as const;

/** Every combination of `cols`' values, as rows of this org (and, to prove the org scope, as many of another). */
function corpus(cols: Record<string, readonly unknown[]>): Row[] {
    let rows: Row[] = [{}];
    for (const [col, values] of Object.entries(cols)) rows = rows.flatMap((r) => values.map((v) => ({ ...r, [col]: v })));
    return rows.flatMap((r, i) => [
        { id: `a${i}`, organization_id: ORG, ...r },
        { id: `b${i}`, organization_id: 'another-org', ...r },
    ]);
}

interface Slice {
    name: string;
    table: string;
    predicates: readonly DuePredicate[];
    corpus: Row[];
}

const SLICES: Slice[] = [
    {
        name: 'elections',
        table: 'government_elections',
        predicates: electionDuePredicates(NOW),
        corpus: corpus({
            status: ['Draft', 'Candidacy', 'Voting', 'Counting', 'Counted', 'Certified'],
            flag_reason: [null, 'missed'],
            flag_told_at: [null, PAST],
            candidacy_start: WHEN,
            candidacy_end: WHEN,
            nominations_closed_at: [null, PAST],
            voting_start: WHEN,
            voting_end: [null, NOW, FUTURE],
            counting_started_at: [null, iso(T0 - COUNT_RESUME_SECONDS * 1000), iso(T0 - COUNT_RESUME_SECONDS * 1000 + 1)],
            certify_told_at: [null, PAST],
        }),
    },
    {
        name: 'motions',
        table: 'government_motions',
        predicates: motionDuePredicates(NOW),
        corpus: corpus({ status: ['Open', 'Voting', 'Passed'], flagged_at: [null, PAST], flag_told_at: [null, PAST], closes_at: WHEN }),
    },
    {
        name: 'cases',
        table: 'government_cases',
        predicates: caseDuePredicates(NOW),
        corpus: corpus({ state: ['hearing', 'decided', 'lapsed'], paused_at: [null, PAST], lapse_due_at: WHEN, turn_flagged_at: [null, PAST], turn_due_at: WHEN }),
    },
    {
        name: 'sanctions',
        table: 'sanction_actions',
        predicates: SANCTION_DUE_PREDICATES,
        corpus: corpus({
            source: ['judgment', 'hr_case', 'conduct'],
            state: ['due', 'owed', 'done', 'answered'],
            kind: [...Object.keys(SUBJECT_MOVED_WORDS), 'fine', 'suspension'],
        }),
    },
];

describe('A. the scan and the probe read one definition the same way (an independent evaluator)', () => {
    for (const slice of SLICES) {
        it(`${slice.name}: each predicate as filters picks the rows its and(...) picks; the probe picks exactly their union`, async () => {
            const fake = makeFakePostgrest(Number.MAX_SAFE_INTEGER);
            fake.logic = true;
            fake.tables[slice.table] = slice.corpus;
            const idsOf = async (q: unknown) => {
                const { data, error } = (await (q as PromiseLike<{ data: Row[] | null; error: unknown }>));
                expect(error).toBeNull();
                return new Set((data ?? []).map((r) => String(r.id)));
            };
            const base = () => (fake.supabase.from(slice.table) as { select: (c: string) => { eq: (c: string, v: string) => unknown } }).select('id').eq('organization_id', ORG);
            const union = new Set<string>();
            for (const p of slice.predicates) {
                const asFilters = await idsOf(applyDue(base(), p));
                const asLogic = await idsOf((base() as { or: (f: string) => unknown }).or(dueLogic(p)));
                expect([...asFilters].sort()).toEqual([...asLogic].sort());
                // A predicate that matches nothing in every combination would make its scan dead: each one bites.
                expect(asFilters.size).toBeGreaterThan(0);
                for (const id of asFilters) union.add(id);
            }
            const probe = await idsOf((base() as { or: (f: string) => unknown }).or(slice.predicates.map(dueLogic).join(',')));
            expect([...probe].sort()).toEqual([...union].sort());
            // Never another org's row, and never every row: an idle org exists in the corpus.
            expect([...probe].every((id) => id.startsWith('a'))).toBe(true);
            expect(probe.size).toBeLessThan(slice.corpus.length / 2);
        });
    }

    it('openVoting carries votingOpensAt\'s rule in SQL: a parked Candidacy election (voting ahead) is not due', async () => {
        const fake = makeFakePostgrest();
        fake.logic = true;
        const e = (id: string, over: Row) => ({ id, organization_id: ORG, status: 'Candidacy', flag_reason: null, nominations_closed_at: PAST, candidacy_end: PAST, voting_start: null, ...over });
        fake.tables.government_elections = [
            e('parked', { voting_start: FUTURE }),
            e('due-start', { voting_start: NOW }),
            e('no-start', {}),
            e('end-ahead', { candidacy_end: FUTURE, voting_start: PAST }),
        ];
        const q = applyDue((fake.supabase.from('government_elections') as { select: (c: string) => unknown }).select('id'), ELECTION_STEP_DUE.openVoting(NOW));
        const { data } = await (q as PromiseLike<{ data: Row[] }>);
        expect(data.map((r) => r.id).sort()).toEqual(['due-start', 'no-start']);
    });

    it('every value is quoted in the probe, so no value can close its term', () => {
        const odd: DuePredicate = [{ col: 'status', op: 'eq', val: 'a"),or(id.gt.0' }, { col: 'kind', op: 'in', val: ['x,y', 'z'] }];
        expect(dueLogic(odd)).toBe('and(status.eq."a\\"),or(id.gt.0",kind.in.("x,y","z"))');
        expect(() => dueLogic([])).toThrow();
    });
});

// ---------------------------------------------------------------------------
// B. The real slices: every scan is one definition put on as filters, the probe is all of them.
// ---------------------------------------------------------------------------

/** A recording client: the probe answers one row (so every scan runs), every scan answers none (so no record moves). */
function recorder(): { calls: Rec[]; from: (t: string) => unknown } {
    const calls: Rec[] = [];
    const from = (table: string) => {
        const rec: Rec = { table, verb: 'select', select: null, filters: [], limit: null };
        const isProbe = () => rec.select === 'id' && rec.limit === 1 && rec.filters.some(([m, a]) => m === 'or' && String(a).startsWith('and('));
        const b: Record<string, unknown> = {};
        const filter = (m: string) => (...args: unknown[]) => { rec.filters.push([m, ...args]); return b; };
        for (const m of ['eq', 'in', 'is', 'not', 'lte', 'lt', 'gt', 'gte', 'neq', 'or']) b[m] = filter(m);
        b.select = (c?: string) => { if (rec.verb === 'select') rec.select = c ?? null; return b; };
        b.update = () => { rec.verb = 'update'; return b; };
        b.order = () => b;
        b.limit = (n: number) => { rec.limit = n; return b; };
        b.maybeSingle = () => { calls.push(rec); return Promise.resolve({ data: null, error: null }); };
        b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => {
            calls.push(rec);
            return Promise.resolve({ data: isProbe() ? [{ id: 'due' }] : [], error: null }).then(ok, ko);
        };
        return b;
    };
    return { calls, from };
}

/** A predicate as the recorder sees it put on a scan (settled, so the recorder keeps its filters). */
async function filtersOf(p: DuePredicate): Promise<Array<[string, ...unknown[]]>> {
    const r = recorder();
    await (applyDue(r.from('t'), p) as unknown as PromiseLike<unknown>);
    return r.calls[0].filters;
}

const tick = (): GovTick => ({
    organizationId: ORG, job: 'government_windows', nowIso: NOW, watchingSince: iso(T0 - 24 * 60 * MIN), firstWatchedAt: iso(T0 - 90 * 24 * 60 * MIN),
    deadlineMs: Date.now() + 60_000, log: () => undefined,
});

const withoutOrg = (f: Array<[string, ...unknown[]]>) => f.filter(([m, c, v]) => !(m === 'eq' && c === 'organization_id' && v === ORG));
const key = (f: Array<[string, ...unknown[]]>) => JSON.stringify(f);

describe('B. each slice builds its scans and its probe from the same definitions', () => {
    let rec: ReturnType<typeof recorder>;
    beforeEach(() => {
        rec = recorder();
        h.from = rec.from;
    });

    const check = async (table: string, predicates: readonly DuePredicate[]) => {
        const calls = rec.calls.filter((c) => c.table === table && c.verb === 'select');
        const [probe, ...scans] = calls;
        // The probe first, org-scoped, id only, one row, the OR of every predicate in order.
        expect(probe.select).toBe('id');
        expect(probe.limit).toBe(1);
        expect(probe.filters).toEqual([['eq', 'organization_id', ORG], ['or', predicates.map(dueLogic).join(',')]]);
        // Then one scan per predicate, in order, each org-scoped and holding exactly its predicate's filters.
        expect(scans.map((s) => s.filters.some(([m, c, v]) => m === 'eq' && c === 'organization_id' && v === ORG))).toEqual(predicates.map(() => true));
        const expected = await Promise.all(predicates.map(filtersOf));
        expect(scans.map((s) => key(withoutOrg(s.filters)))).toEqual(expected.map(key));
    };

    it('elections: one probe of the seven predicates, then the seven scans built from them', async () => {
        await tickElections(tick());
        const steps: ElectionDueStep[] = ['openCandidacy', 'closeNominations', 'openVoting', 'closePolls', 'resumeCounts', 'tellFlags', 'tellCounts'];
        expect(electionDuePredicates(NOW)).toEqual(steps.map((s) => ELECTION_STEP_DUE[s](NOW)));
        await check('government_elections', electionDuePredicates(NOW));
    });

    it('motions: one probe of the two predicates, then the two scans built from them', async () => {
        await tickMotions(tick());
        expect(motionDuePredicates(NOW)).toEqual([MOTION_STEP_DUE.close(NOW), MOTION_STEP_DUE.tellFlags()]);
        await check('government_motions', motionDuePredicates(NOW));
    });

    it('the court: a cases probe before the lapse and late-turn scans, a sanction_actions probe before the retry and the settle', async () => {
        await tickJustice(tick());
        expect(caseDuePredicates(NOW)).toEqual([CASE_STEP_DUE.lapse(NOW), CASE_STEP_DUE.lateTurn(NOW)]);
        expect(SANCTION_DUE_PREDICATES).toEqual([JUDGMENT_RETRY_DUE, SETTLE_MOVED_DUE]);
        await check('government_cases', caseDuePredicates(NOW));
        await check('sanction_actions', SANCTION_DUE_PREDICATES);
        // The sanction probe is asked after the case steps (a lapse's undo rows are retried in the same tick).
        const order = rec.calls.filter((c) => c.verb === 'select').map((c) => c.table);
        expect(order.lastIndexOf('government_cases')).toBeLessThan(order.indexOf('sanction_actions'));
    });
});

describe('C. an idle answer skips, a failed probe works as before, a missing org throws', () => {
    it('idle: each slice sends its probe alone', async () => {
        const fake = makeFakePostgrest();
        fake.logic = true;
        for (const s of SLICES) fake.tables[s.table] = [];
        h.from = (t) => fake.supabase.from(t);
        await expect(tickElections(tick())).resolves.toEqual({ changed: false });
        await expect(tickMotions(tick())).resolves.toEqual({ changed: false });
        await expect(tickJustice(tick())).resolves.toEqual({ changed: false });
        const per = (t: string) => fake.calls.filter((c) => c.table === t).length;
        // Before: 7 election scans, 2 motion scans, 2 case scans and 2 sanction scans an idle org-tick (13). After: 4.
        expect(SLICES.map((s) => [s.table, per(s.table)])).toEqual(SLICES.map((s) => [s.table, 1]));
    });

    it('a probe that cannot be read answers unknown, and the slice scans as before', async () => {
        const fake = makeFakePostgrest();
        fake.logic = true;
        for (const s of SLICES) {
            fake.tables[s.table] = [];
            fake.failOn(s.table, 1);
        }
        h.from = (t) => fake.supabase.from(t);
        await expect(probeDue('government_motions', ORG, motionDuePredicates(NOW))).resolves.toBe('unknown');
        fake.reset();
        fake.logic = true;
        for (const s of SLICES) {
            fake.tables[s.table] = [];
            fake.failOn(s.table, 1);
        }
        await tickElections(tick());
        await tickMotions(tick());
        await tickJustice(tick());
        const per = (t: string) => fake.calls.filter((c) => c.table === t).length;
        expect([per('government_elections'), per('government_motions'), per('government_cases'), per('sanction_actions')]).toEqual([1 + 7, 1 + 2, 1 + 2, 1 + 2]);
    });

    it('a probe answered with no list (no error, no rows array) is unknown, never "none"', async () => {
        const answer = (data: unknown) => () => {
            const b: Record<string, unknown> = {};
            for (const m of ['select', 'eq', 'or', 'limit']) b[m] = () => b;
            b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve({ data, error: null }).then(ok, ko);
            return b;
        };
        h.from = answer(null);
        await expect(probeDue('government_motions', ORG, motionDuePredicates(NOW))).resolves.toBe('unknown');
        h.from = answer({ id: 'x' });
        await expect(probeDue('government_motions', ORG, motionDuePredicates(NOW))).resolves.toBe('unknown');
        h.from = answer([]);
        await expect(probeDue('government_motions', ORG, motionDuePredicates(NOW))).resolves.toBe('idle');
    });

    it('a probe that throws is unknown too; no org throws before any read', async () => {
        h.from = () => { throw new Error('socket hang up'); };
        await expect(probeDue('government_cases', ORG, caseDuePredicates(NOW))).resolves.toBe('unknown');
        let reads = 0;
        h.from = () => { reads += 1; throw new Error('unreachable'); };
        await expect(probeDue('government_cases', '', caseDuePredicates(NOW))).rejects.toThrow('organizationId is required');
        await expect(probeDue('government_cases', ORG, [])).rejects.toThrow();
        expect(reads).toBe(0);
    });
});
