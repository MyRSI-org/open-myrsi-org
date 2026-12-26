import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';

// =============================================================================
// The performance pass, the record: opening a member's record reads in dependency order. The REAL
// `personnel_record` handler (api/query.ts, admission included) over the evaluating fake, a round trip at a time
// (tests/helpers/statementWaves.ts), in the org of tests/fixtures/personnelRecordWavesWorld.ts.
//
//   - Every read after the subject needs only the stripped subject and the viewer, so it goes out in the subject's next round
//     trip: the sections, the away line and onboarding, the member's own reputation, the conduct links' first read and the
//     member's note links. The module switches (org config) ride beside the subject read, once the viewer is admitted.
//   - The conduct links read their steps together (judgments, Disputes, findings; then the cases and the heard Disputes'
//     judgments; then the bench). The onboarding ticks ride the track's statement. Counts ride their rows.
//   - Nothing else changes: every answer, for every viewer kind and every section that fails, equals the answer the record
//     gave at 9049a20 over the same world (tests/fixtures/personnelRecordWaves.recorded.json, recorded there with this world
//     and this handler), warm and cold; a refused caller sends no section statement; the subject read comes first.
// =============================================================================

type Fake = import('./helpers/fakePostgrest').FakePostgrest;
type Opened = import('./fixtures/personnelRecordWavesWorld').Opened;
const h = vi.hoisted(() => ({ fake: null as unknown as Fake, platformBanned: new Set<string>(), logs: [] as unknown[][] }));

// A platform-banned caller (the held list, answered here), and every log line an open writes (the refusals compare them).
vi.mock('../lib/db/platformBanList.js', () => ({
    platformBanned: async (discordId: string | null | undefined) => !!discordId && h.platformBanned.has(discordId),
    forgetPlatformBans: () => undefined,
}));
vi.mock('../lib/log.js', () => {
    const mk = (): Record<string, unknown> => ({
        debug: (...a: unknown[]) => { h.logs.push(['debug', ...a]); },
        info: (...a: unknown[]) => { h.logs.push(['info', ...a]); },
        warn: (...a: unknown[]) => { h.logs.push(['warn', ...a]); },
        error: (...a: unknown[]) => { h.logs.push(['error', ...a]); },
        child: () => mk(),
    });
    return { log: mk(), refreshLogLevel: () => undefined };
});

vi.mock('../lib/installation.js', async (real) => ({ ...(await real<typeof import('../lib/installation.js')>()), THE_ORG_ID: '11111111-1111-4111-8111-111111111111' }));
vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const { worldFrom } = await import('./fixtures/personnelRecordWavesWorld');
    h.fake = makeFakePostgrest();
    const from = worldFrom(h.fake);
    return {
        ...(await importOriginal<object>()),
        supabase: {
            from,
            rpc: async () => ({ data: null, error: null }),
            channel: () => ({ httpSend: async () => ({ success: true }) }),
            removeChannel: () => undefined,
            auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } },
        },
    };
});

const { cache } = await import('../lib/cache');
const { _resetOrgContextCache } = await import('../lib/context');
const { signToken } = await import('../lib/auth');
const { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder');
const { default: handler } = await import('../api/query');
const W = await import('./fixtures/personnelRecordWavesWorld');
const { waveOf, countOf } = await import('./helpers/statementWaves');
const { USER_SELECT_QUERY, RECORD_SUBJECT_ACCESS_SELECT } = await import('../lib/db/users');
const { timeBudget } = await import('./helpers/timeBudget');
const { meterOf } = await import('./helpers/egressMeter');
const { OPEN_HOLDINGS_ONLY } = await import('../lib/db/positionHoldings');

interface Recorded { status: number; body: unknown }
interface RecordedFile {
    answers: Record<string, Recorded>;
    /** A scenario recorded as another's answer with these top-level keys set and dropped. */
    patches: Record<string, { from: string; set: Record<string, unknown>; drop: string[] }>;
}
const RECORDED = JSON.parse(readFileSync(new URL('./fixtures/personnelRecordWaves.recorded.json', import.meta.url), 'utf8')) as RecordedFile;

function recordedAnswer(key: string): Recorded {
    const whole = RECORDED.answers[key];
    if (whole) return whole;
    const patch = RECORDED.patches[key];
    if (!patch) throw new Error(`no recorded answer for ${key}`);
    const from = RECORDED.answers[patch.from];
    const body = { ...(from.body as Record<string, unknown>), ...patch.set };
    for (const k of patch.drop) delete body[k];
    return { status: from.status, body };
}

/** The tables a record's sections read: none before the subject, none for a caller the record refuses. */
const SECTION_TABLES = [
    'member_record_events', 'user_hr_position_history', 'user_position_history_unified', 'member_profiles', 'service_requests',
    'request_responders', 'operations', 'operation_participants', 'clearance_history', 'release_notices', 'member_absences',
    'hr_onboarding_tracks', 'hr_onboarding_checklist_items', 'hr_onboarding_ticks', 'notifications', 'user_commendations',
    'conduct_records', 'government_judgments', 'government_cases', 'government_case_bench', 'hr_applications',
    'wiki_pages', 'wiki_page_links',
];

const scenario = (key: string) => {
    const s = W.SCENARIOS.find((x) => x.key === key);
    if (!s) throw new Error(`no scenario ${key}`);
    return s;
};

async function open(key: string, cold: boolean): Promise<Opened & { calls: Fake['calls'] }> {
    const s = scenario(key);
    W.seedWorld(h.fake, { member: [...MEMBER_DEFAULT_PERMS], dispatcher: [...DISPATCHER_DEFAULT_PERMS] }, { grants: s.grants });
    s.seed?.(h.fake.tables as Record<string, Array<Record<string, unknown>>>);
    const token = signToken({ userId: s.viewer, memberCreatedAt: W.SESSION_CREATED });
    cache.clear();
    _resetOrgContextCache();
    // Warm: the same open once before, so the org's caches hold what a busy server's do.
    if (!cold) await W.openRecord(handler as never, token, s.id);
    W.failWhere(s.fail ?? null);
    W.cutWhere(s.cut?.when ?? null, s.cut?.rows ?? 0);
    const from = h.fake.calls.length;
    const opened = await W.openRecord(handler as never, token, s.id);
    W.failWhere(null);
    W.cutWhere(null);
    return { ...opened, calls: h.fake.calls.slice(from) };
}

beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(W.NOW));
});
afterAll(() => { vi.useRealTimers(); });
afterEach(() => { W.failWhere(null); W.cutWhere(null); });

describe('the record answers exactly what it did, for every viewer and every failed section', () => {
    it.each(W.SCENARIOS.map((s) => [s.key]))('%s: warm and cold, the recorded answer', async (key) => {
        const want = recordedAnswer(key);
        for (const cold of [false, true]) {
            const got = await open(key, cold);
            expect({ status: got.status, body: got.body }).toEqual(want);
        }
    });
});

/**
 * Round trips and statements per open: [warm waves, warm statements, cold waves, cold statements]. `b1`: the same at af34684
 * (the subject read after the gates); `was`: at 9049a20. Cold, the state read's session read also starts beside the settings
 * read and the org lookup (api/query.ts handler): one round trip and one statement fewer again.
 */
const CEILINGS: Record<string, { now: [number, number, number, number]; b1: [number, number, number, number]; was: [number, number, number, number] }> = {
    staff: { now: [6, 24, 7, 28], b1: [7, 24, 9, 29], was: [12, 27, 15, 32] },
    self: { now: [6, 30, 7, 34], b1: [7, 30, 9, 35], was: [17, 37, 20, 42] },
    peer: { now: [3, 16, 5, 20], b1: [4, 16, 6, 21], was: [5, 21, 8, 26] },
    dispatcher: { now: [6, 21, 7, 25], b1: [7, 21, 9, 26], was: [11, 23, 14, 28] },
    staff_grants: { now: [7, 26, 8, 30], b1: [8, 26, 10, 31], was: [13, 29, 16, 34] },
    self_grants: { now: [7, 32, 8, 36], b1: [8, 32, 10, 37], was: [18, 39, 21, 44] },
};

describe('the round trips an open costs (waves N, was M)', () => {
    it.each(Object.keys(CEILINGS).map((k) => [k]))('%s', async (key) => {
        const warm = await open(key, false);
        const cold = await open(key, true);
        const got = [warm.waves.length, warm.waves.flat().length, cold.waves.length, cold.waves.flat().length];
        expect(got).toEqual(CEILINGS[key].now);
    });

    it('the reads after the subject go out in its next round trip; the court\'s links take three more, nothing waits on the sections', async () => {
        const { waves } = await open('self', false);
        const subject = subjectWave(waves);
        // Every section's first read rides the wave after the subject's.
        for (const t of ['member_record_events', 'user_position_history_unified', 'member_profiles', 'service_requests', 'operations',
            'clearance_history', 'member_absences', 'hr_onboarding_tracks', 'hr_onboarding_checklist_items', 'user_commendations',
            'conduct_records', 'wiki_page_links']) {
            expect([t, waveOf(waves, t)]).toEqual([t, subject + 1]);
        }
        // The conduct links: the entries; the judgments, Disputes and findings together; the cases and the heard Disputes'
        // judgments together; the bench. The last round trip of the open.
        expect(waves.slice(subject + 2)).toEqual([
            ['government_cases', 'government_judgments', 'hr_applications', 'wiki_pages'],
            ['government_cases', 'government_judgments'],
            ['government_case_bench'],
        ]);
    });
});

/** The wave of the subject's read: the open's second users read (the first is the session's). */
function subjectWave(waves: string[][]): number {
    let seen = 0;
    for (let i = 0; i < waves.length; i++) {
        seen += waves[i].filter((t) => t === 'users').length;
        if (seen >= 2) return i;
    }
    return -1;
}

describe('the gates come first: nothing of a section is read before the subject, or for a caller the record refuses', () => {
    it.each(W.SCENARIOS.filter((s) => !s.fail && !s.cut && recordedAnswer(s.key).status === 200).map((s) => [s.key]))('%s: every section statement after the subject read', async (key) => {
        for (const cold of [false, true]) {
            const { waves } = await open(key, cold);
            const subject = subjectWave(waves);
            expect(subject).toBeGreaterThan(0);
            for (const t of SECTION_TABLES) {
                const first = waveOf(waves, t);
                if (first !== -1) expect([t, first > subject]).toEqual([t, true]);
            }
        }
    });

    it.each([['recruit', 403], ['client', 403], ['missing', 404], ['departed', 404], ['cross_org', 404]] as const)('%s (%i): no section statement, warm or cold', async (key, status) => {
        for (const cold of [false, true]) {
            const { status: got, waves } = await open(key, cold);
            expect(got).toBe(status);
            expect(waves.flat().filter((t: string) => SECTION_TABLES.includes(t))).toEqual([]);
            // The subject read rides beside the gates, so a refused caller's open sends it once (the owner's one wasted read) and
            // never awaits it; the ONE 404 is decided from that same read, never a second.
            expect(countOf(waves, 'users')).toBe(2);
        }
    });
});

describe('what each open sends', () => {
    const trackReads = (calls: Fake['calls']) => calls.filter((c) => c.table === 'hr_onboarding_tracks' && String(c.select).includes('hr_onboarding_ticks'));

    it('the onboarding track carries its ticks; the member reads the checklist beside it, a sponsor after it, anyone else never', async () => {
        const self = await open('self', false);
        expect(trackReads(self.calls)).toHaveLength(1);
        expect(countOf(self.waves, 'hr_onboarding_ticks')).toBe(0);
        expect(waveOf(self.waves, 'hr_onboarding_checklist_items')).toBe(waveOf(self.waves, 'hr_onboarding_tracks'));
        const staff = await open('staff', false);
        expect(waveOf(staff.waves, 'hr_onboarding_checklist_items')).toBe(waveOf(staff.waves, 'hr_onboarding_tracks') + 1);
        // The sponsor filter stays in SQL: a viewer who sponsors no one reads no track, and so no checklist.
        for (const key of ['peer', 'dispatcher']) {
            const { calls, waves } = await open(key, false);
            const [track] = trackReads(calls);
            expect(track.filters).toContainEqual(['eq', 'sponsor_user_id', scenario(key).viewer]);
            expect(track.returned).toBe(0);
            expect(countOf(waves, 'hr_onboarding_checklist_items')).toBe(0);
        }
    });

    it('the counts ride their rows: one requests statement where the rows are read, one statement per operations leg', async () => {
        // The member (not operations:manage): four legs, each one statement carrying its rows and its count (was eight).
        const self = await open('self', false);
        expect(countOf(self.waves, 'service_requests')).toBe(1);
        expect(countOf(self.waves, 'operations')).toBe(4);
        // An Admin (operations:manage): one leg, one statement (was two); one requests statement (was two).
        const staff = await open('staff', false);
        expect(countOf(staff.waves, 'service_requests')).toBe(1);
        expect(countOf(staff.waves, 'operations')).toBe(1);
    });

    it('a failed requests statement still reads the count on its own: the count stays, the rows say they could not be read', async () => {
        const { waves, body } = await open('self_request_rows_fail', false);
        expect(countOf(waves, 'service_requests')).toBe(2);
        expect((body as { counts: { requests: unknown } }).counts.requests).toEqual({ state: 'ok', data: 27 });
        expect((body as { requests: unknown }).requests).toEqual({ state: 'unavailable' });
    });

    it('the member\'s own total is one page when the first is short (no empty page after it)', async () => {
        const { waves } = await open('self', false);
        expect(countOf(waves, 'user_commendations')).toBe(1);
    });
});

// =============================================================================
// The subject read starts beside the platform ban, the org ban and the acting-user read, and is awaited only past every
// gate.
// =============================================================================

/** The user_detail opens (the roster row the record's people read): a viewer, the member, and the world as it finds it. */
const USER_DETAIL: ReadonlyArray<{ key: string; viewer: number; id: number; seed?: (t: Record<string, Array<Record<string, unknown>>>) => void; fail?: (st: { table: string; select: string }) => boolean }> = [
    { key: 'staff', viewer: W.STAFF, id: W.SUBJECT },
    { key: 'self', viewer: W.SUBJECT, id: W.SUBJECT },
    { key: 'peer', viewer: W.PEER, id: W.SUBJECT },
    { key: 'client_self', viewer: W.CLIENT_USER, id: W.CLIENT_USER },
    { key: 'recruit', viewer: W.RECRUIT, id: W.SUBJECT },
    { key: 'client', viewer: W.CLIENT_USER, id: W.SUBJECT },
    { key: 'missing', viewer: W.STAFF, id: W.MISSING },
    { key: 'departed', viewer: W.STAFF, id: W.SUBJECT, seed: (t) => { t.users.find((u) => u.id === W.SUBJECT)!.deleted_at = '2026-12-01T00:00:00+00:00'; } },
    { key: 'away_unread', viewer: W.STAFF, id: W.SUBJECT, fail: (st) => st.table === 'member_absences' },
];
/** Each user_detail answer as af34684 gave it over this world (tests/fixtures/userDetailWaves.recorded.json, recorded there). */
const USER_DETAIL_RECORDED = JSON.parse(readFileSync(new URL('./fixtures/userDetailWaves.recorded.json', import.meta.url), 'utf8')) as Record<string, Recorded>;
/**
 * A member's unit is its id and name on every users read (lib/db/users.ts MEMBER_UNIT_EMBED); the rest of the unit was never
 * read off a member (User['unit'] is MemberUnit). So the recorded answer is compared with its unit narrowed to those two, and
 * nothing else of it changed. 16.0.7: nor is the job title sent, to anyone, the member themself included.
 */
function withMemberUnit(rec: Recorded): Recorded {
    const body = rec.body as { unit?: { id: number; name: string } | null; jobTitle?: unknown } | null;
    if (!body || typeof body !== 'object') return rec;
    const { jobTitle: _unsent, ...sent } = body;
    return { ...rec, body: body.unit ? { ...sent, unit: { id: body.unit.id, name: body.unit.name } } : sent };
}

/** A fresh world, with the caches as cold or warm as asked, and the token of `viewer`. */
function worldFor(viewer: number, seed?: (t: Record<string, Array<Record<string, unknown>>>) => void): string {
    W.seedWorld(h.fake, { member: [...MEMBER_DEFAULT_PERMS], dispatcher: [...DISPATCHER_DEFAULT_PERMS] });
    seed?.(h.fake.tables as Record<string, Array<Record<string, unknown>>>);
    cache.clear();
    _resetOrgContextCache();
    return signToken({ userId: viewer, memberCreatedAt: W.SESSION_CREATED });
}

async function openUserDetail(key: string, cold: boolean): Promise<Opened> {
    const s = USER_DETAIL.find((x) => x.key === key)!;
    const token = worldFor(s.viewer, s.seed);
    if (!cold) await W.openRecord(handler as never, token, s.id, 'user_detail');
    W.failWhere(s.fail ?? null);
    try {
        return await W.openRecord(handler as never, token, s.id, 'user_detail');
    } finally {
        W.failWhere(null);
    }
}

describe('user_detail answers exactly what it did', () => {
    it.each(USER_DETAIL.map((s) => [s.key]))('%s: warm and cold, the recorded answer', async (key) => {
        for (const cold of [false, true]) {
            const got = await openUserDetail(key, cold);
            expect({ status: got.status, body: got.body }).toEqual(withMemberUnit(USER_DETAIL_RECORDED[key]));
        }
    });
});

/** user_detail's round trips and statements: [warm waves, warm statements, cold waves, cold statements]; `was` at af34684. Cold
 * includes the state read's session read begun beside the settings read and the org lookup. */
const USER_DETAIL_CEILINGS: Record<string, { now: [number, number, number, number]; was: [number, number, number, number] }> = {
    staff: { now: [5, 7, 6, 10], was: [6, 7, 9, 11] },
    self: { now: [5, 7, 6, 10], was: [6, 7, 9, 11] },
    peer: { now: [3, 5, 4, 8], was: [4, 5, 6, 8] },
    // The ONE 404 (the confirming read every staff tab sends when a member is removed): no statement it did not send before.
    missing: { now: [3, 5, 4, 8], was: [4, 5, 6, 8] },
    departed: { now: [3, 5, 4, 8], was: [4, 5, 6, 8] },
};

describe('the round trips a user_detail costs (waves N, was M)', () => {
    it.each(Object.keys(USER_DETAIL_CEILINGS).map((k) => [k]))('%s', async (key) => {
        const warm = await openUserDetail(key, false);
        const cold = await openUserDetail(key, true);
        expect([warm.waves.length, warm.waves.flat().length, cold.waves.length, cold.waves.flat().length]).toEqual(USER_DETAIL_CEILINGS[key].now);
    });

    it('a user_detail 404 reads no away line: the log meter adds no statement to a path that did not send it', async () => {
        for (const key of ['missing', 'departed']) {
            for (const cold of [false, true]) {
                const { status, waves } = await openUserDetail(key, cold);
                expect(status).toBe(404);
                expect(countOf(waves, 'member_absences')).toBe(0);
            }
        }
    });

    it('the member\'s row rides beside the ban read, and the away line beside the row', async () => {
        const { waves } = await openUserDetail('staff', false);
        expect(waveOf(waves, 'organization_bans')).toBe(subjectWave(waves));
        expect(waveOf(waves, 'member_absences')).toBeLessThanOrEqual(subjectWave(waves) + 1);
    });
});

/** The subject's own read (never the session's lean one), and its callsign-less retry. */
const isSubjectSelect = (sel: string) => sel.includes('conductRecord:conduct_records') && sel.includes('profile:member_profiles');
const isSubjectRetry = (sel: string) => sel.includes('conductRecord:conduct_records') && !sel.includes('profile:member_profiles');
const subjectStatement = (st: { table: string; select: string }) => st.table === 'users' && isSubjectSelect(st.select);

/** The refused callers: who they are, how the world refuses them, and the status they are answered. */
const REFUSED: ReadonlyArray<{ kind: string; viewer: number; status: number; seed?: (t: Record<string, Array<Record<string, unknown>>>) => void }> = [
    { kind: 'platform-banned', viewer: W.STAFF, status: 401 },
    {
        kind: 'org-banned', viewer: W.STAFF, status: 403,
        seed: (t) => { t.organization_bans = [{ id: 7, organization_id: W.ORG, user_id: W.STAFF, discord_id: null, reason: 'Conduct', expires_at: null, banned_at: '2026-12-01T00:00:00+00:00', lifted_at: null }]; },
    },
    { kind: 'Client', viewer: W.CLIENT_USER, status: 403 },
    { kind: 'non-staff', viewer: W.RECRUIT, status: 403 },
];
const withoutSubject = (t: Record<string, Array<Record<string, unknown>>>) => { t.users = t.users.filter((u) => u.id !== W.SUBJECT); };
const ticks = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

describe('a refused caller: the answer never waits on, holds or varies with the member\'s read', () => {
    const cases = (['personnel_record', 'user_detail'] as const).flatMap((subset) => REFUSED.map((r) => [subset, r.kind] as const));

    it.each(cases)('%s, the %s caller: the same status, bytes and log lines with and without the member', async (subset, kind) => {
        const r = REFUSED.find((x) => x.kind === kind)!;
        const discord = `99887766554433${r.viewer}`;
        if (kind === 'platform-banned') h.platformBanned.add(discord);
        try {
            const answers: Array<{ status: number; bytes: string; logs: string }> = [];
            for (const seed of [r.seed, (t: Record<string, Array<Record<string, unknown>>>) => { r.seed?.(t); withoutSubject(t); }]) {
                const token = worldFor(r.viewer, seed);
                h.logs = [];
                const got = await W.openDirect(handler as never, token, W.SUBJECT, subset);
                await ticks();
                answers.push({ ...got, logs: JSON.stringify(h.logs) });
            }
            expect(answers[0].status).toBe(r.status);
            expect(answers[1]).toEqual(answers[0]);
            // Nothing of the member is in it.
            expect(answers[0].bytes).not.toContain('Name 20');
        } finally {
            h.platformBanned.delete(discord);
        }
    });

    it.each(cases)('%s, the %s caller: answered while the member\'s read is still out, and its failure later is nobody\'s', async (subset, kind) => {
        const r = REFUSED.find((x) => x.kind === kind)!;
        const discord = `99887766554433${r.viewer}`;
        if (kind === 'platform-banned') h.platformBanned.add(discord);
        const unhandled: unknown[] = [];
        const onUnhandled = (e: unknown) => { unhandled.push(e); };
        process.on('unhandledRejection', onUnhandled);
        try {
            const token = worldFor(r.viewer, r.seed);
            const want = await W.openDirect(handler as never, token, W.SUBJECT, subset);
            const again = worldFor(r.viewer, r.seed);
            const hold = W.holdWhere(subjectStatement);
            h.logs = [];
            const got = await Promise.race([
                W.openDirect(handler as never, again, W.SUBJECT, subset),
                new Promise<'waited'>((done) => { setTimeout(() => done('waited'), timeBudget(2_000)); }),
            ]);
            // The read was sent (beside the gates) and is held; the refusal came back without it, the same bytes.
            expect(hold.sent()).toBe(1);
            expect(got).toEqual(want);
            const logged = h.logs.length;
            hold.reject(new Error('the connection dropped'));
            await ticks(10);
            expect(unhandled).toEqual([]);
            expect(h.logs.length).toBe(logged);
        } finally {
            W.holdWhere(null);
            process.off('unhandledRejection', onUnhandled);
            h.platformBanned.delete(discord);
        }
    });

    it('an admitted caller waits for that same read: one subject statement, held until it answers', async () => {
        const token = worldFor(W.STAFF);
        const hold = W.holdWhere(subjectStatement);
        try {
            const opened = W.openDirect(handler as never, token, W.SUBJECT, 'personnel_record');
            const got = await Promise.race([opened, new Promise<'waited'>((done) => { setTimeout(() => done('waited'), timeBudget(500)); })]);
            expect(got).toBe('waited');
            expect(hold.sent()).toBe(1);
            hold.reject(new Error('the connection dropped'));
            expect((await opened).status).toBe(500);
        } finally {
            W.holdWhere(null);
        }
    });
});

/** The member_profiles relation missing: the subject's embedded select answers what PostgREST does. */
const PROFILE_RELATION_MISSING = { code: 'PGRST200', message: "Could not find a relationship between 'users' and 'member_profiles' in the schema cache" };
const profileLine = (l: unknown[]) => typeof l[1] === 'string' && l[1].startsWith('member_profiles is unreachable');

describe('member_profiles missing: a refused caller still sends the one subject statement, never its retry', () => {
    // Refused callers first: the relation's note is written once per process, and only an admitted caller may write it.
    const cases = (['personnel_record', 'user_detail'] as const).flatMap((subset) => REFUSED.map((r) => [subset, r.kind] as const));
    it.each(cases)('%s, the %s caller: the session read and the subject statement, no retry, no line', async (subset, kind) => {
        const r = REFUSED.find((x) => x.kind === kind)!;
        const discord = `99887766554433${r.viewer}`;
        if (kind === 'platform-banned') h.platformBanned.add(discord);
        try {
            const token = worldFor(r.viewer, r.seed);
            // Every users statement sent, by its select: the session's read, the subject's, and any retry.
            const sent: string[] = [];
            W.failWhere((st) => {
                if (st.table === 'users') sent.push(st.select);
                return subjectStatement(st);
            }, PROFILE_RELATION_MISSING);
            h.logs = [];
            const { status } = await W.openDirect(handler as never, token, W.SUBJECT, subset);
            await ticks(10);
            expect(status).toBe(r.status);
            expect(sent.filter(isSubjectSelect)).toHaveLength(1);
            expect(sent).toHaveLength(2);
            expect(h.logs.filter(profileLine)).toEqual([]);
        } finally {
            W.failWhere(null);
            h.platformBanned.delete(discord);
        }
    });

    it.each(['personnel_record', 'user_detail'] as const)('%s, staff: the retry runs once admitted, and the member is read without the callsign', async (subset) => {
        const token = worldFor(W.STAFF);
        const sent: string[] = [];
        W.failWhere((st) => {
            if (st.table === 'users') sent.push(st.select);
            return subjectStatement(st);
        }, PROFILE_RELATION_MISSING);
        try {
            const { status, bytes } = await W.openDirect(handler as never, token, W.SUBJECT, subset);
            expect(status).toBe(200);
            expect(bytes).toContain('Name 20');
            // The subject's statement once, then its retry without the embed.
            expect(sent.filter(isSubjectSelect)).toHaveLength(1);
            expect(sent.filter(isSubjectRetry)).toHaveLength(1);
        } finally {
            W.failWhere(null);
        }
    });
});

describe('nothing else starts it: an id either case refuses by shape, and every other subset', () => {
    it.each([
        ['personnel_record', '0', 400], ['personnel_record', '020', 400], ['personnel_record', '2147483648', 404],
        ['user_detail', '2147483648', 400], ['user_detail', '20abc', 400], ['personnel_history_page', '20', 400],
    ] as const)('%s?id=%s (%i to staff): the member is never read, admitted or refused', async (subset, id, status) => {
        for (const viewer of [W.STAFF, W.RECRUIT]) {
            const token = worldFor(viewer);
            const { status: got, waves } = await W.openRecord(handler as never, token, id, subset);
            if (viewer === W.STAFF) expect(got).toBe(status);
            // The session's read alone.
            expect(countOf(waves, 'users')).toBe(1);
        }
    });
});

// =============================================================================
// A Show more's access check reads the subject's id and role id under the record's own filters and role embed
// (getRecordSubjectAccessRow), never the user_detail select. The record keeps its own.
// =============================================================================

const OPS_CURSOR = { section: 'operations', before: '2026-09-27T00:00:00+00:00', before_id: '00000000-0000-4000-8000-00000000001a' };
const REQ_CURSOR = { section: 'requests', before: '2026-09-27T00:00:00+00:00', before_id: 'SR-000026' };
type Tables = Record<string, Array<Record<string, unknown>>>;
/** One Show more: who asks, whose history, which page, and the world as it finds it. */
const HISTORY_PAGES: ReadonlyArray<{ key: string; viewer: number; id: number; cursor: Record<string, string>; seed?: (t: Tables) => void }> = [
    { key: 'staff_ops', viewer: W.STAFF, id: W.SUBJECT, cursor: OPS_CURSOR },
    { key: 'staff_requests', viewer: W.STAFF, id: W.SUBJECT, cursor: REQ_CURSOR },
    { key: 'self_ops', viewer: W.SUBJECT, id: W.SUBJECT, cursor: OPS_CURSOR },
    { key: 'self_requests', viewer: W.SUBJECT, id: W.SUBJECT, cursor: REQ_CURSOR },
    { key: 'peer_ops', viewer: W.PEER, id: W.SUBJECT, cursor: OPS_CURSOR },
    { key: 'peer_requests', viewer: W.PEER, id: W.SUBJECT, cursor: REQ_CURSOR },
    { key: 'staff_empty_ops', viewer: W.STAFF, id: W.PEER, cursor: OPS_CURSOR },
    { key: 'recruit_ops', viewer: W.RECRUIT, id: W.SUBJECT, cursor: OPS_CURSOR },
    { key: 'recruit_self_requests', viewer: W.RECRUIT, id: W.RECRUIT, cursor: REQ_CURSOR },
    { key: 'client_ops', viewer: W.CLIENT_USER, id: W.SUBJECT, cursor: OPS_CURSOR },
    { key: 'missing_ops', viewer: W.STAFF, id: W.MISSING, cursor: OPS_CURSOR },
    { key: 'client_subject_requests', viewer: W.STAFF, id: W.CLIENT_USER, cursor: REQ_CURSOR },
    { key: 'departed_ops', viewer: W.STAFF, id: W.SUBJECT, cursor: OPS_CURSOR, seed: (t) => { t.users.find((u) => u.id === W.SUBJECT)!.deleted_at = '2026-12-01T00:00:00+00:00'; } },
    { key: 'cross_org_requests', viewer: W.STAFF, id: W.SUBJECT, cursor: REQ_CURSOR, seed: (t) => { t.users.find((u) => u.id === W.SUBJECT)!.organization_id = '22222222-2222-4222-8222-222222222222'; } },
];
/** Each page's answer as af34684 gave it over this world (tests/fixtures/personnelHistoryPage.recorded.json, recorded there). */
const HISTORY_RECORDED = JSON.parse(readFileSync(new URL('./fixtures/personnelHistoryPage.recorded.json', import.meta.url), 'utf8')) as Record<string, Recorded>;

/** A warm Show more (the same page once before), its answer and what the database sent back for it. */
async function showMore(key: string): Promise<Opened & { meter: import('./helpers/egressMeter').EgressMeter; calls: Fake['calls'] }> {
    const s = HISTORY_PAGES.find((x) => x.key === key)!;
    const token = worldFor(s.viewer, s.seed);
    await W.openRecord(handler as never, token, s.id, 'personnel_history_page', s.cursor);
    const mark = h.fake.calls.length;
    const opened = await W.openRecord(handler as never, token, s.id, 'personnel_history_page', s.cursor);
    return { ...opened, meter: meterOf(h.fake, { from: mark }), calls: h.fake.calls.slice(mark) };
}
describe('the history page answers exactly what it did, for every viewer and every refusal', () => {
    it.each(HISTORY_PAGES.map((s) => [s.key]))('%s: the recorded answer', async (key) => {
        const got = await showMore(key);
        expect({ status: got.status, body: got.body }).toEqual(HISTORY_RECORDED[key]);
    });
});

/**
 * The bytes a Show more's users statements answer (the session's and the subject's): [body, gzip]; `was` at af34684. The same
 * statements.
 */
const HISTORY_USERS_BYTES: Record<string, { now: [number, number]; was: [number, number] }> = {
    staff_ops: { now: [5053, 1291], was: [10911, 2749] },
    self_requests: { now: [3042, 1037], was: [8860, 2491] },
    peer_ops: { now: [2957, 984], was: [8775, 2440] },
};

describe('the bytes a Show more costs (bytes N, was M)', () => {
    it.each(Object.keys(HISTORY_USERS_BYTES).map((k) => [k]))('%s', async (key) => {
        const { meter } = await showMore(key);
        expect([meter.tables.users.body, meter.tables.users.gzip]).toEqual(HISTORY_USERS_BYTES[key].now);
    });

    it('the subject is read once, narrow, under the record\'s own filters; nothing else of the member', async () => {
        const { calls } = await showMore('staff_ops');
        const subject = calls.filter((c) => c.table === 'users' && c.select !== undefined && !String(c.select).includes('role_permissions'));
        expect(subject).toHaveLength(1);
        expect(subject[0].select).toBe(RECORD_SUBJECT_ACCESS_SELECT);
        expect(subject[0].filters).toEqual(expect.arrayContaining([['eq', 'id', W.SUBJECT], ['eq', 'organization_id', W.ORG], ['is', 'deleted_at', null]]));
        // The page reads no clearance, notes or awards of the member: the row is its id and role (the role embed filters).
        expect(JSON.stringify(subject[0].rows)).toBe(JSON.stringify([{ id: W.SUBJECT, role_id: 2, role: { id: 2 } }]));
        // The record itself still reads the user_detail select.
        const record = await open('staff', false);
        expect(record.calls.some((c) => c.table === 'users' && isSubjectSelect(String(c.select)))).toBe(true);
    });

    it('the page\'s subject statement finds the rows the record\'s does: the same row filters, the same inner role embed', async () => {
        const page = (await showMore('staff_ops')).calls.filter((c) => c.table === 'users' && c.select === RECORD_SUBJECT_ACCESS_SELECT);
        const record = (await open('staff', false)).calls.filter((c) => c.table === 'users' && isSubjectSelect(String(c.select)));
        expect(page).toHaveLength(1);
        expect(record).toHaveLength(1);
        // The record's open-holdings filter is on its holdings embed (no row filter), which the page does not read.
        const rowFilters = (filters: unknown[]) => filters.filter((f) => !(Array.isArray(f) && f[1] === OPEN_HOLDINGS_ONLY));
        expect(rowFilters(page[0].filters)).toEqual(rowFilters(record[0].filters));
        expect(record[0].filters.length - rowFilters(record[0].filters).length).toBe(1);
        // Each names the one row-filtering embed, the role, inner.
        for (const select of [RECORD_SUBJECT_ACCESS_SELECT, USER_SELECT_QUERY, String(record[0].select)]) expect(select).toMatch(/(^|[\s,])role:roles!inner\(/);
    });
});
