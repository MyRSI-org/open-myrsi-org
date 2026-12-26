import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The week: every table and function the shell reads fails with a message quoting row words and the unit's id: no log line,
// audit record or answer holds them, the scope's unit, the window, the unit tree or a member id of the unit. A failure logs
// its kind (or part), its reason and a PostgREST code; the answer names only the kinds that did not answer. Each kind's lane
// adds its tables' failures here.
// =============================================================================

const h = vi.hoisted(() => ({
    fake: null as null | { client: { from: (t: string) => unknown } },
    logs: [] as unknown[],
    audits: [] as unknown[],
}));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    return {
        ...actual,
        supabase: { from: (t: string) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.from(t); } },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) { h.logs.push({ message, error }); throw new Error(message); } },
    };
});
vi.mock('../lib/log', () => {
    const mk = (): Record<string, unknown> => ({
        debug: (...a: unknown[]) => { h.logs.push(a); },
        info: (...a: unknown[]) => { h.logs.push(a); },
        warn: (...a: unknown[]) => { h.logs.push(a); },
        error: (...a: unknown[]) => { h.logs.push(a); },
        child: () => mk(),
    });
    return { log: mk(), refreshLogLevel: () => undefined };
});
vi.mock('../lib/audit', () => ({ securityAudit: (r: unknown) => { h.audits.push(r); }, auditLog: (r: unknown) => { h.audits.push(r); } }));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    isClientCaller: async () => false,
    placedClientRoleId: async () => 1,
    moduleSwitchOf: async () => true,
}));

import { runWeek } from '../lib/db/week/run';
import { liveGateMaps } from '../api/actions/search';
import { _resetSearchSlots } from '../lib/db/search/limits';
import { fixtureAdapter, recordingClient, registryOf, rowOf, VIEWERS, WINDOW, NOW, ORG } from './fixtures/weekWorld';

const SECRET = 'zebrafinch';
const UNIT_ID = '4471';
const UNIT_MEMBER = '10011';
const quoting = (code: string) => ({ code, message: `${SECRET} in unit ${UNIT_ID} for member ${UNIT_MEMBER} between ${WINDOW.from} and ${WINDOW.to}`, details: SECRET, hint: SECRET });

const serialised = (v: unknown): string => JSON.stringify(v, (_k, x) => (x instanceof Error ? { message: x.message, cause: (x as { cause?: unknown }).cause, code: (x as { code?: unknown }).code } : x));
/** No log, audit or answer holds the words, the unit or its member; no log or audit holds the window (the answer names it). */
function expectClean(...more: unknown[]) {
    const trails = [serialised(h.logs), serialised(h.audits)];
    for (const blob of [...trails, ...more.map(serialised)]) {
        expect(blob).not.toContain(SECRET);
        expect(blob).not.toContain(UNIT_ID);
        expect(blob).not.toContain(UNIT_MEMBER);
    }
    for (const blob of trails) {
        expect(blob).not.toContain(WINDOW.from);
        expect(blob).not.toContain(WINDOW.to);
    }
}

beforeEach(() => {
    h.logs = [];
    h.audits = [];
    _resetSearchSlots();
    // Every table fails, its message quoting the words, the unit and the window.
    h.fake = recordingClient(() => ({ data: null, error: quoting('42P01') }));
});

const run = async (scope: 'mine' | 'unit' | 'org', adapters = registryOf({}), also: Array<'owed' | 'free'> = []) => runWeek({
    organizationId: ORG, viewer: { ...VIEWERS.member, id: Number(UNIT_MEMBER) } as never, scope, window: WINDOW, zoneSource: 'utc', kinds: null, also,
    maps: await liveGateMaps(), nowMs: NOW, adapters,
});

describe('the shell\'s own reads, failing', () => {
    it('My unit unread: the call fails in words; no log or audit holds the unit, its members or the window', async () => {
        const e = await run('unit').then(() => null, (x: unknown) => x);
        expect(e).toMatchObject({ clientCode: 'WEEK_UNREADABLE' });
        expect(h.logs.length).toBeGreaterThan(0);
        expectClean(e);
        expect(serialised(h.logs)).toContain('42P01');
    });

    it('the owed tag and the declared week unread: both null, nothing says why but a code in the log', async () => {
        const answer = await run('mine', registryOf({}), ['owed', 'free']);
        expect(answer.owed).toBeNull();
        expect(answer.freeDays).toBeNull();
        expectClean(answer);
    });
});

describe('a kind, failing', () => {
    it('a reader that throws a message quoting its rows: the kind is failed, the answer names only the kind', async () => {
        const fail = Object.assign(new Error(`${SECRET} ${UNIT_ID}`), { code: '57014', details: SECRET });
        const answer = await run('org', registryOf({ operation: fixtureAdapter('operation', { fail }) }));
        expect(answer.groups).toEqual([{ kind: 'operation', state: 'failed', rows: [], more: false }]);
        expectClean(answer);
        expect(serialised(h.logs)).toContain('57014');
    });

    it('a row that cannot be sent whole is dropped and logged by kind and reason, never its words', async () => {
        const answer = await run('org', registryOf({
            operation: fixtureAdapter('operation', { rows: () => [rowOf('operation', 'x', '2026-11-24T10:00:00.000Z', { title: SECRET, link: `javascript:${SECRET}` })] }),
        }));
        expect(answer.groups[0]).toMatchObject({ kind: 'operation', state: 'partial', rows: [] });
        expectClean(answer);
    });
});

// ── Every table operation and event read, failing alone (tests/fixtures/weekOpsWorld.ts) ────────────────────
import { opsEventsWorld } from './fixtures/weekOpsWorld';

describe('operation and event: each table they read, failing with a message quoting its rows', () => {
    const failingOnly = (table: string) => {
        const world = opsEventsWorld();
        const failing = recordingClient(() => ({ data: null, error: quoting('42P01') }));
        return { client: { from: (t: string) => (t === table ? failing.client.from(t) : world.supabase.from(t)) } };
    };
    it.each([
        ['operation_participants', 'operation'], ['operation_grants', 'operation'], ['operation_slot_assignments', 'operation'],
        ['operations', 'operation'], ['operation_ship_slots', 'operation'],
        ['org_events', 'event'], ['org_event_answers', 'event'], ['users', 'event'], ['units', 'event'],
    ] as const)('%s: %s is failed, the other kind answers, and nothing holds the words', async (table, kind) => {
        h.fake = failingOnly(table);
        const answer = await runWeek({
            organizationId: ORG, viewer: VIEWERS.member as never, scope: 'mine', window: WINDOW, zoneSource: 'utc', kinds: ['operation', 'event'], also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        });
        expect(answer.groups.map((g) => [g.kind, g.state])).toEqual([['operation', kind === 'operation' ? 'failed' : 'server'], ['event', kind === 'event' ? 'failed' : 'server']]);
        expect(answer.groups.find((g) => g.kind === kind)).toEqual({ kind, state: 'failed', rows: [], more: false });
        expectClean(answer);
        expect(serialised(h.logs)).toContain('42P01');
    });
});

// ── Every table watch and shift read, failing alone (tests/fixtures/weekDutyWorld.ts) ───────────────────
import { dutyWorld, DUTY_VIEWERS } from './fixtures/weekDutyWorld';

describe('watch and shift: each table they read, failing with a message quoting its rows', () => {
    const failingOnly = (table: string) => {
        const world = dutyWorld();
        const failing = recordingClient(() => ({ data: null, error: quoting('57014') }));
        return { client: { from: (t: string) => (t === table ? failing.client.from(t) : world.supabase.from(t)) } };
    };
    it.each([
        ['settings', 'mine', ['watch', 'shift']], ['duty_watches', 'mine', ['watch']], ['duty_shifts', 'mine', ['shift']],
        ['settings', 'org', ['watch']], ['duty_watches', 'org', ['watch']], ['duty_watches', 'unit', ['watch']],
    ] as const)('%s in %s: %s failed, the other answers, and nothing holds the words', async (table, scope, failed) => {
        h.fake = failingOnly(table);
        const answer = await runWeek({
            organizationId: ORG, viewer: DUTY_VIEWERS.member as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['watch', 'shift'], also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        });
        const asked = scope === 'mine' ? ['watch', 'shift'] : ['watch'];
        expect(answer.groups.map((g) => [g.kind, g.state])).toEqual(asked.map((k) => [k, (failed as readonly string[]).includes(k) ? 'failed' : 'server']));
        for (const k of failed) expect(answer.groups.find((g) => g.kind === k)).toEqual({ kind: k, state: 'failed', rows: [], more: false });
        expectClean(answer);
        expect(serialised(h.logs)).toContain('57014');
    });
});

// ── Every table they read, failing alone (tests/fixtures/weekGovWorld.ts) ──────────────────
import { govWorld, GOV_VIEWERS } from './fixtures/weekGovWorld';

describe('government and era: each table they read, failing with a message quoting its rows', () => {
    const failingOnly = (table: string) => {
        const world = govWorld();
        const failing = recordingClient(() => ({ data: null, error: quoting('57014') }));
        return { client: { from: (t: string) => (t === table ? failing.client.from(t) : world.supabase.from(t)) } };
    };
    it.each([
        ['government_elections', 'mine', 'partial'], ['notifications', 'mine', 'partial'], ['government_legislation', 'mine', 'partial'],
        ['government_motions', 'org', 'partial'], ['government_position_holders', 'org', 'partial'], ['government_legislation', 'org', 'partial'],
        ['org_eras', 'mine', 'server'], ['org_eras', 'org', 'server'],
    ] as const)('%s in %s: government %s, the era its own, and nothing holds the words', async (table, scope, government) => {
        h.fake = failingOnly(table);
        const answer = await runWeek({
            organizationId: ORG, viewer: GOV_VIEWERS.member as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['government', 'era'], also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        });
        expect(answer.groups.map((g) => [g.kind, g.state])).toEqual([['government', government], ['era', table === 'org_eras' ? 'failed' : 'server']]);
        if (table === 'org_eras') expect(answer.groups[1]).toEqual({ kind: 'era', state: 'failed', rows: [], more: false });
        expectClean(answer);
        expect(serialised(h.logs)).toContain('57014');
    });
});

// ── Every table they read, failing alone (tests/fixtures/weekBandBWorld.ts) ───────────────
import { bandBWorld, BANDB_VIEWERS } from './fixtures/weekBandBWorld';

describe('booking, loan and run: each table they read, failing with a message quoting its rows', () => {
    const failingOnly = (table: string) => {
        const world = bandBWorld();
        const failing = recordingClient(() => ({ data: null, error: quoting('57014') }));
        return { client: { from: (t: string) => (t === table ? failing.client.from(t) : world.supabase.from(t)) } };
    };
    it.each([
        ['user_ships', 'member', 'mine', [['booking', 'failed'], ['loan', 'failed'], ['run', 'server']]],
        ['fleet_bookings', 'member', 'mine', [['booking', 'failed'], ['loan', 'server'], ['run', 'server']]],
        ['fleet_loans', 'member', 'mine', [['booking', 'server'], ['loan', 'failed'], ['run', 'server']]],
        ['users', 'member', 'mine', [['booking', 'server'], ['loan', 'partial'], ['run', 'server']]],
        ['operations', 'member', 'mine', [['booking', 'server'], ['loan', 'server'], ['run', 'server']]],
        ['academy_enrollments', 'member', 'mine', [['booking', 'server'], ['loan', 'server'], ['run', 'failed']]],
        ['academy_session_instructors', 'sponsorProbation', 'mine', [['run', 'partial']]],
        ['academy_course_instructors', 'sponsorProbation', 'mine', [['run', 'partial']]],
        ['academy_sessions', 'admin', 'org', [['booking', 'server'], ['loan', 'server'], ['run', 'failed']]],
        ['academy_courses', 'admin', 'org', [['booking', 'server'], ['loan', 'server'], ['run', 'failed']]],
        ['fleet_bookings', 'admin', 'org', [['booking', 'failed'], ['loan', 'server'], ['run', 'server']]],
        ['fleet_loans', 'admin', 'org', [['booking', 'server'], ['loan', 'failed'], ['run', 'server']]],
        ['user_ships', 'admin', 'org', [['booking', 'failed'], ['loan', 'failed'], ['run', 'server']]],
        ['academy_sessions', 'member', 'org', [['run', 'failed']]],
    ] as const)('%s for the %s in %s: the kinds that did not answer said, and nothing holds the words', async (table, key, scope, want) => {
        h.fake = failingOnly(table);
        const answer = await runWeek({
            organizationId: ORG, viewer: BANDB_VIEWERS[key] as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['booking', 'loan', 'run'], also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        });
        expect(answer.groups.map((g) => [g.kind, g.state])).toEqual(want);
        for (const g of answer.groups) if (g.state === 'failed') expect(g).toEqual({ kind: g.kind, state: 'failed', rows: [], more: false });
        expectClean(answer);
        if (table !== 'operations') expect(serialised(h.logs)).toContain('57014');
    });
});

// ── interview, onboarding and milestone, every table they read failing alone ────────────────────────────────────
describe('interview, onboarding and milestone: each table they read, failing with a message quoting its rows', () => {
    const failingOnly = (table: string) => {
        const world = bandBWorld();
        const failing = recordingClient(() => ({ data: null, error: quoting('57014') }));
        return { client: { from: (t: string) => (t === table ? failing.client.from(t) : world.supabase.from(t)) } };
    };
    it.each([
        // Mine: the seats and the own applications are two parts; one unread is partial beside the other.
        ['hr_interviews', 'member', 'mine', [['interview', 'failed'], ['onboarding', 'server'], ['milestone', 'server']]],
        ['hr_interview_panel', 'member', 'mine', [['interview', 'partial'], ['onboarding', 'server'], ['milestone', 'server']]],
        ['hr_applications', 'member', 'mine', [['interview', 'partial'], ['onboarding', 'server'], ['milestone', 'server']]],
        ['hr_job_postings', 'member', 'mine', [['interview', 'partial'], ['onboarding', 'server'], ['milestone', 'server']]],
        ['hr_application_logs', 'member', 'mine', [['interview', 'partial'], ['onboarding', 'server'], ['milestone', 'server']]],
        ['hr_case_access', 'member', 'mine', [['interview', 'partial'], ['onboarding', 'server'], ['milestone', 'server']]],
        ['hr_onboarding_tracks', 'member', 'mine', [['interview', 'server'], ['onboarding', 'failed'], ['milestone', 'server']]],
        ['marketplace_contract_milestones', 'member', 'mine', [['interview', 'server'], ['onboarding', 'server'], ['milestone', 'failed']]],
        ['hr_onboarding_tracks', 'sponsorProbation', 'mine', [['interview', 'server'], ['onboarding', 'failed']]],
        // The org: one part each.
        ['hr_interviews', 'admin', 'org', [['interview', 'failed'], ['onboarding', 'server'], ['milestone', 'server']]],
        ['hr_applications', 'admin', 'org', [['interview', 'failed'], ['onboarding', 'server'], ['milestone', 'server']]],
        ['hr_onboarding_tracks', 'admin', 'org', [['interview', 'server'], ['onboarding', 'failed'], ['milestone', 'server']]],
        ['marketplace_contract_milestones', 'admin', 'org', [['interview', 'server'], ['onboarding', 'server'], ['milestone', 'failed']]],
        ['role_permissions', 'admin', 'org', [['interview', 'server'], ['onboarding', 'server'], ['milestone', 'failed']]],
    ] as const)('%s for the %s in %s: the kinds that did not answer said, and nothing holds the words', async (table, key, scope, want) => {
        h.fake = failingOnly(table);
        const answer = await runWeek({
            organizationId: ORG, viewer: BANDB_VIEWERS[key] as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['interview', 'onboarding', 'milestone'], also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        });
        expect(answer.groups.map((g) => [g.kind, g.state])).toEqual(want);
        for (const g of answer.groups) if (g.state === 'failed') expect(g).toEqual({ kind: g.kind, state: 'failed', rows: [], more: false });
        expectClean(answer);
        // The case-access and holder reads throw their own words without the code (lib/db/peopleOpsReads/access.ts, HolderLookupUnavailable).
        if (!['hr_application_logs', 'hr_case_access', 'role_permissions'].includes(table)) expect(serialised(h.logs)).toContain('57014');
    });
});
