// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// 16.0.6: government_terms asks ONE cross-org question per 100 orgs before its first org (govClock.ts termsDueOrgs):
// which orgs hold a lapse, a warning or a departed holder. An org it answers "none" is not walked. So: A. each
// pre-read is a superset of its slice: over many seeded worlds, every org whose tickTerms records a lapse.
//      warns a term or closes a departed holder's seat is named (and the worlds hold orgs that are not); B. could
//      not tell is never "none": each of the four pre-reads failing, or coming back short (the server's cut),
//      answers nothing for its chunk, and those orgs are walked as before; a throw too; C. what an idle hour
//      costs, the real runner and slice against an in-memory PostgREST: 23 orgs with live lines, 5 of them seated,
//      nothing due: the watch read and 4 pre-reads (was 23 x 3 + 5 x 3 reads); D. with work due, the hour does
//      exactly what walking every org did: the same rows, writes, notices and releases; E. holder ids go 100 to a
//      read, every read is org-scoped to the chunk, and orgs go 100 to a chunk.
// =============================================================================

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
    from: null as unknown as (t: string) => unknown,
    notices: [] as Array<Record<string, unknown>>,
    releases: [] as Array<[string, string, unknown]>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return { ...actual, supabase: { from: (t: string) => h.from(t) }, broadcastToOrg: async () => undefined };
});
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/notifications')>();
    return { ...actual, notify: async (input: Record<string, unknown>) => { h.notices.push(input); return { recipientIds: [1], rows: 1 }; } };
});
vi.mock('../lib/db/government/notices', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/government/notices')>();
    return { ...actual, releaseBillVotesOf: async (org: string, ids: unknown) => { h.releases.push(['bill', org, ids]); } };
});
vi.mock('../lib/db/government/justice/bench', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/government/justice/bench')>();
    return { ...actual, releaseBenchSeatsOf: async (org: string, ids: unknown) => { h.releases.push(['bench', org, ids]); return []; } };
});
vi.mock('../lib/db/government/justice/settle', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/government/justice/settle')>();
    return { ...actual, settleSeatActionsOf: async (org: string, ids: unknown) => { h.releases.push(['settle', org, ids]); return 0; } };
});
vi.mock('../lib/db/government/internal', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/government/internal')>();
    return { ...actual, fanOutSeatChanges: async (org: string, changes: unknown) => { h.releases.push(['fanout', org, changes]); } };
});

import { makeFakePostgrest, type FakePostgrest } from './helpers/fakePostgrest';
import { termsDueOrgs, type TermsLine } from '../lib/db/government/govClock';
import { runGovernmentJob } from '../lib/db/sweeps/government';
import { GOVERNMENT_JOB_STEPS } from '../lib/db/sweeps/governmentJobs';

const T0 = Date.parse('2026-09-23T12:20:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = iso(T0);
const orgId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TERMS = GOVERNMENT_JOB_STEPS.government_terms;
const HOLDERS = 'government_position_holders';

beforeEach(() => { h.notices.length = 0; h.releases.length = 0; });

/** A deterministic generator (the same worlds every run). */
function rng(seed: number) {
    let x = seed >>> 0 || 1;
    return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 2 ** 32; };
}
const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];

interface World { fake: FakePostgrest; lines: TermsLine[] }

function emptyFake(): FakePostgrest {
    const fake = makeFakePostgrest();
    fake.logic = true;
    for (const t of ['government_clock', HOLDERS, 'government_positions', 'users', 'organization_bans', 'sweep_actions']) fake.tables[t] = [];
    h.from = (t) => fake.supabase.from(t);
    return fake;
}

/** `orgs` orgs, each with a live line and 0 to 4 seats of every shape: ended, open-ended, lapsed, warned or not, near and far. */
function seededWorld(seed: number, orgs = 12): World {
    const r = rng(seed);
    const fake = emptyFake();
    const lines: TermsLine[] = [];
    let seatId = 0;
    let userId = 0;
    for (let n = 1; n <= orgs; n++) {
        const org = orgId(n);
        const firstWatchedAt = iso(T0 - pick(r, [40, 10, 2]) * DAY);
        lines.push({ organizationId: org, firstWatchedAt });
        fake.tables.government_clock.push({ organization_id: org, first_watched_at: firstWatchedAt, watching_since: iso(T0 - DAY), last_tick_at: iso(T0 - 5 * 60_000) });
        const seats = Math.floor(r() * 5);
        for (let k = 0; k < seats; k++) {
            const uid = ++userId;
            const ends = pick(r, [null, null, T0 - 3 * HOUR, T0 - 1000, T0, T0 + 1000, T0 + 3 * DAY, T0 + 14 * DAY, T0 + 14 * DAY + 1000, T0 + 40 * DAY]);
            fake.tables[HOLDERS].push({
                id: ++seatId, organization_id: org, user_id: uid, position_id: 1 + Math.floor(r() * 3), started_at: iso(T0 - 60 * DAY),
                ended_at: r() < 0.15 ? iso(T0 - 5 * DAY) : null, end_reason: null,
                term_ends_at: ends === null ? null : iso(ends),
                term_warned_at: r() < 0.5 ? null : iso(T0 - DAY),
            });
            fake.tables.users.push({ id: uid, organization_id: org, deleted_at: r() < 0.15 ? iso(T0 - 2 * DAY) : null });
            if (r() < 0.25) {
                fake.tables.organization_bans.push({
                    id: fake.tables.organization_bans.length + 1, organization_id: org, user_id: pick(r, [uid, uid, null]),
                    lifted_at: r() < 0.3 ? iso(T0 - DAY) : null, expires_at: r() < 0.3 ? iso(T0 + DAY) : null,
                    banned_at: iso(Date.parse(firstWatchedAt) + pick(r, [-DAY, -1, 0, 1, DAY])),
                });
            }
        }
    }
    return { fake, lines };
}

const clone = (tables: Record<string, Row[]>) => Object.fromEntries(Object.entries(tables).map(([t, rows]) => [t, rows.map((x) => ({ ...x }))]));

/** The terms hour, the real runner and slice; `preRead` false walks every org (the steps as they were). */
async function runHour(fake: FakePostgrest, orgs: readonly string[], preRead = true) {
    h.from = (t) => fake.supabase.from(t);
    const steps = preRead ? TERMS : TERMS.map(({ subject, run }) => ({ subject, run }));
    return runGovernmentJob('government_terms', { steps, now: new Date(T0), clock: Date.now, listOrgs: async () => [...orgs] });
}

/** What each org's walk did to its seats, by kind (the scans' own writes: the slice's truth). */
function workOf(fake: FakePostgrest): Record<'lapsed' | 'vacated' | 'warned', Set<string>> {
    const out = { lapsed: new Set<string>(), vacated: new Set<string>(), warned: new Set<string>() };
    for (const c of fake.calls) {
        if (c.table !== HOLDERS || c.op !== 'update' || c.returned === 0) continue;
        const org = c.filters.find((f) => f[0] === 'eq' && f[1] === 'organization_id')?.[2] as string;
        const set = c.filters.some((f) => f[0] === 'is' && f[1] === 'term_warned_at') ? out.warned
            : c.filters.some((f) => f[0] === 'lte' && f[1] === 'term_ends_at') ? out.lapsed : out.vacated;
        set.add(org);
    }
    return out;
}

// ── A ────────────────────────────────────────────────────────────────────────────────────────────

describe('A. each pre-read is a superset of its slice', () => {
    it('over 60 seeded worlds: every org whose walk lapses, warns or vacates is named; orgs with nothing are named "none"', async () => {
        const seen = { lapsed: 0, vacated: 0, warned: 0, none: 0 };
        for (let seed = 1; seed <= 60; seed++) {
            const world = seededWorld(seed);
            const tables = clone(world.fake.tables);
            const answer = await termsDueOrgs(world.lines, NOW);
            expect(answer.size, `seed ${seed}`).toBe(world.lines.length);

            const walk = emptyFake();
            walk.tables = clone(tables);
            await runHour(walk, world.lines.map((l) => l.organizationId), false);
            const work = workOf(walk);
            for (const kind of ['lapsed', 'vacated', 'warned'] as const) {
                for (const org of work[kind]) expect(answer.get(org), `seed ${seed}: ${kind} in ${org}`).toBe(true);
                seen[kind] += work[kind].size;
            }
            seen.none += [...answer.values()].filter((v) => !v).length;
        }
        // The worlds hold every kind of work, and orgs with none.
        expect(seen.lapsed).toBeGreaterThan(10);
        expect(seen.vacated).toBeGreaterThan(10);
        expect(seen.warned).toBeGreaterThan(10);
        expect(seen.none).toBeGreaterThan(10);
    });

    it('a ban placed before the org\'s own line keeps the holder seated, even when another org in the chunk has an earlier line', async () => {
        const fake = emptyFake();
        const lines: TermsLine[] = [{ organizationId: orgId(1), firstWatchedAt: iso(T0 - 40 * DAY) }, { organizationId: orgId(2), firstWatchedAt: iso(T0 - 2 * DAY) }];
        fake.tables[HOLDERS].push(
            { id: 1, organization_id: orgId(1), user_id: 1, position_id: 1, started_at: iso(T0 - 60 * DAY), ended_at: null, term_ends_at: null, term_warned_at: null },
            { id: 2, organization_id: orgId(2), user_id: 2, position_id: 1, started_at: iso(T0 - 60 * DAY), ended_at: null, term_ends_at: null, term_warned_at: null },
        );
        fake.tables.users.push({ id: 1, organization_id: orgId(1), deleted_at: null }, { id: 2, organization_id: orgId(2), deleted_at: null });
        // Org 2's holder was banned for good 10 days ago: after org 1's line, before org 2's own.
        fake.tables.organization_bans.push({ id: 1, organization_id: orgId(2), user_id: 2, lifted_at: null, expires_at: null, banned_at: iso(T0 - 10 * DAY) });
        expect(Object.fromEntries(await termsDueOrgs(lines, NOW))).toEqual({ [orgId(1)]: false, [orgId(2)]: false });
        // Banned after org 2's line: named.
        fake.tables.organization_bans[0].banned_at = iso(T0 - DAY);
        expect((await termsDueOrgs(lines, NOW)).get(orgId(2))).toBe(true);
    });
});

// ── B ────────────────────────────────────────────────────────────────────────────────────────────

/** Two orgs, each seated, nothing due: the pre-reads answer "none" for both, in 4 statements. */
function quietWorld(): World {
    const fake = emptyFake();
    const lines = [1, 2].map((n) => ({ organizationId: orgId(n), firstWatchedAt: iso(T0 - 40 * DAY) }));
    for (const n of [1, 2]) {
        fake.tables[HOLDERS].push({ id: n, organization_id: orgId(n), user_id: n, position_id: 1, started_at: iso(T0 - 60 * DAY), ended_at: null, term_ends_at: iso(T0 + 40 * DAY), term_warned_at: null });
        fake.tables.users.push({ id: n, organization_id: orgId(n), deleted_at: null });
        fake.tables.government_clock.push({ organization_id: orgId(n), first_watched_at: iso(T0 - 40 * DAY), watching_since: iso(T0 - DAY), last_tick_at: iso(T0 - 5 * 60_000) });
    }
    return { fake, lines };
}

describe('B. could not tell is never "none"', () => {
    it('answers "none" for a quiet chunk in four reads: the due terms, the live seats, the holders who left, their bans', async () => {
        const { fake, lines } = quietWorld();
        expect(Object.fromEntries(await termsDueOrgs(lines, NOW))).toEqual({ [orgId(1)]: false, [orgId(2)]: false });
        expect(fake.calls.map((c) => c.table)).toEqual([HOLDERS, HOLDERS, 'users', 'organization_bans']);
    });

    for (const [table, n, what] of [[HOLDERS, 1, 'the due terms'], [HOLDERS, 2, 'the live seats'], ['users', 1, 'the holders who left'], ['organization_bans', 1, 'the bans']] as const) {
        it(`${what} failing: the chunk answers nothing, and the hour walks both orgs`, async () => {
            const { fake, lines } = quietWorld();
            fake.failOn(table, n);
            expect((await termsDueOrgs(lines, NOW)).size).toBe(0);
            const again = quietWorld();
            again.fake.failOn(table, n);
            const s = await runHour(again.fake, lines.map((l) => l.organizationId));
            expect(s).toMatchObject({ ticked: 2, failed: 0 });
            // Each org walked: its lapse read, its seats' count, its seats, its holders' count, its bans' count, its warning read.
            const walkedOrgs = new Set(again.fake.calls.filter((c) => c.filters.some((f) => f[0] === 'eq' && f[1] === 'organization_id')).map((c) => c.filters.find((f) => f[0] === 'eq' && f[1] === 'organization_id')![2]));
            expect([...walkedOrgs].sort()).toEqual([orgId(1), orgId(2)]);
        });
    }

    it('a read the server cut short (fewer rows than its exact count) answers nothing for the chunk', async () => {
        const { fake, lines } = quietWorld();
        fake.maxRows = 1;   // two live seats, one row a response
        expect((await termsDueOrgs(lines, NOW)).size).toBe(0);
    });

    it('a pre-read that throws: the runner walks every org', async () => {
        const { fake, lines } = quietWorld();
        const steps = TERMS.map((s) => ({ ...s, dueOrgs: async () => { throw new Error('socket'); } }));
        const s = await runGovernmentJob('government_terms', { steps, now: new Date(T0), clock: Date.now, listOrgs: async () => lines.map((l) => l.organizationId) });
        expect(s).toMatchObject({ ticked: 2, failed: 0 });
        expect(fake.calls.filter((c) => c.filters.some((f) => f[0] === 'eq' && f[1] === 'organization_id' && f[2] === orgId(2)))).not.toHaveLength(0);
    });
});

// ── C ────────────────────────────────────────────────────────────────────────────────────────────

/** 23 orgs with live lines (the measured day's Government orgs), 5 of them seated, nothing due anywhere. */
function idleHour(): { fake: FakePostgrest; orgs: string[] } {
    const fake = emptyFake();
    const orgs = Array.from({ length: 23 }, (_, i) => orgId(i + 1));
    for (const [i, org] of orgs.entries()) {
        fake.tables.government_clock.push({ organization_id: org, first_watched_at: iso(T0 - 40 * DAY), watching_since: iso(T0 - DAY), last_tick_at: iso(T0 - 5 * 60_000) });
        if (i >= 5) continue;
        fake.tables[HOLDERS].push(
            { id: 2 * i + 1, organization_id: org, user_id: 2 * i + 1, position_id: 1, started_at: iso(T0 - 60 * DAY), ended_at: null, term_ends_at: iso(T0 + 40 * DAY), term_warned_at: null },
            // Already warned and not yet ended: not due.
            { id: 2 * i + 2, organization_id: org, user_id: 2 * i + 2, position_id: 2, started_at: iso(T0 - 60 * DAY), ended_at: null, term_ends_at: iso(T0 + 3 * DAY), term_warned_at: iso(T0 - DAY) },
        );
        fake.tables.users.push({ id: 2 * i + 1, organization_id: org, deleted_at: null }, { id: 2 * i + 2, organization_id: org, deleted_at: null });
    }
    return { fake, orgs };
}

describe('C. what an idle terms hour costs', () => {
    it('23 orgs with live lines, 5 seated, nothing due: the watch read and 4 pre-reads, 5 requests (was 1 + 23 x 3 + 5 x 3 = 85)', async () => {
        const { fake, orgs } = idleHour();
        const s = await runHour(fake, orgs);
        expect(s).toMatchObject({ ran: true, eligible: 23, ticked: 23, changed: 0, failed: 0, waiting: 0 });
        expect(fake.calls.map((c) => c.table)).toEqual(['government_clock', HOLDERS, HOLDERS, 'users', 'organization_bans']);
        expect(fake.calls.every((c) => c.op === 'select')).toBe(true);
    });

    it('the same hour walking every org (the path before, and the fallback): 85 requests', async () => {
        const { fake, orgs } = idleHour();
        await runHour(fake, orgs, false);
        expect(fake.calls).toHaveLength(1 + 23 * 3 + 5 * 3);
    });

    it('no org seated: the watch read and 2 pre-reads', async () => {
        const fake = emptyFake();
        const orgs = [orgId(1), orgId(2)];
        for (const org of orgs) fake.tables.government_clock.push({ organization_id: org, first_watched_at: iso(T0 - 40 * DAY), watching_since: iso(T0 - DAY), last_tick_at: iso(T0) });
        await runHour(fake, orgs);
        expect(fake.calls.map((c) => c.table)).toEqual(['government_clock', HOLDERS, HOLDERS]);
    });
});

// ── D ────────────────────────────────────────────────────────────────────────────────────────────

describe('D. with work due, the hour does exactly what walking every org did', () => {
    it('over 30 seeded worlds: the same rows, the same writes, the same notices and releases, the same summary', async () => {
        let acted = 0;
        for (let seed = 101; seed <= 130; seed++) {
            const world = seededWorld(seed, 16);
            const tables = clone(world.fake.tables);
            const orgs = world.lines.map((l) => l.organizationId);
            const run = async (preRead: boolean) => {
                const fake = emptyFake();
                fake.tables = clone(tables);
                h.notices.length = 0;
                h.releases.length = 0;
                const s = await runHour(fake, orgs, preRead);
                return { s, tables: fake.tables, writes: fake.calls.filter((c) => c.op !== 'select'), notices: [...h.notices], releases: [...h.releases] };
            };
            const before = await run(false);
            const after = await run(true);
            expect(after.s, `seed ${seed}`).toEqual(before.s);
            expect(after.tables, `seed ${seed}`).toEqual(before.tables);
            expect(after.writes, `seed ${seed}`).toEqual(before.writes);
            expect(after.notices, `seed ${seed}`).toEqual(before.notices);
            expect(after.releases, `seed ${seed}`).toEqual(before.releases);
            acted += before.writes.length;
        }
        expect(acted).toBeGreaterThan(30);
    });
});

// ── E ────────────────────────────────────────────────────────────────────────────────────────────

describe('E. the reads are org-scoped and chunked', () => {
    it('150 seated holders in one org: holder ids go 100 to a read, each read scoped to the chunk\'s orgs', async () => {
        const fake = emptyFake();
        const lines = [{ organizationId: orgId(1), firstWatchedAt: iso(T0 - 40 * DAY) }, { organizationId: orgId(2), firstWatchedAt: iso(T0 - 40 * DAY) }];
        for (let u = 1; u <= 150; u++) {
            fake.tables[HOLDERS].push({ id: u, organization_id: orgId(1), user_id: u, position_id: 1, started_at: iso(T0 - 60 * DAY), ended_at: null, term_ends_at: null, term_warned_at: null });
            fake.tables.users.push({ id: u, organization_id: orgId(1), deleted_at: u === 140 ? iso(T0 - DAY) : null });
        }
        // A row of another org (not in the chunk) with a due term: never read.
        fake.tables[HOLDERS].push({ id: 999, organization_id: orgId(9), user_id: 999, position_id: 1, started_at: iso(T0 - 60 * DAY), ended_at: null, term_ends_at: iso(T0 - DAY), term_warned_at: null });
        const answer = await termsDueOrgs(lines, NOW);
        expect(Object.fromEntries(answer)).toEqual({ [orgId(1)]: true, [orgId(2)]: false });
        expect(fake.calls.map((c) => c.table)).toEqual([HOLDERS, HOLDERS, 'users', 'organization_bans', 'users', 'organization_bans']);
        for (const c of fake.calls) expect(c.filters[0]).toEqual(['in', 'organization_id', [orgId(1), orgId(2)]]);
        const holderLists = fake.calls.filter((c) => c.table === 'users').map((c) => (c.filters.find((f) => f[0] === 'in' && f[1] === 'id')![2] as number[]).length);
        expect(holderLists).toEqual([100, 50]);
        expect(fake.calls.every((c) => c.returned < 1000)).toBe(true);
    });

    it('250 orgs: three chunks of at most 100, each answered on its own; a failed chunk costs only its own orgs', async () => {
        const fake = emptyFake();
        const lines = Array.from({ length: 250 }, (_, i) => ({ organizationId: orgId(i + 1), firstWatchedAt: iso(T0 - 40 * DAY) }));
        fake.failOn(HOLDERS, 3);   // the second chunk's first read
        const answer = await termsDueOrgs(lines, NOW);
        expect(fake.calls.filter((c) => c.table === HOLDERS).map((c) => (c.filters[0][2] as string[]).length)).toEqual([100, 100, 100, 50, 50]);
        expect(answer.size).toBe(150);
        expect(answer.has(orgId(150))).toBe(false);
        expect(answer.get(orgId(250))).toBe(false);
    });
});
