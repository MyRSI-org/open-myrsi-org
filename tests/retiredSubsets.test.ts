import { GONE_SUBSETS } from '../lib/link/gone';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// The read path for Intelligence, at the handler (api/query.ts handleState).
//   - RETIRED subsets (`warrants`, `warrant_detail`, `intel`, `bulletin_detail`) are answered in WORDS (410), after
//     authentication and BEFORE any gate, for every caller, a Client included: a stale tab is told, never served [] and
//     never a fall-through to the bundle; none of them stands in a gate map any more;
//   - every Intelligence read is Client-denied by the Client ROLE ID, behind its permission (intel:view; the queue
//     intel:verify; Sources and feeds intel:manage), behind the Intelligence switch, its query values shape-checked (a 400)
//     before a read, and a missing / foreign / unreadable thing is ONE 404 in the same words;
//   - the reader handed to every Intelligence reader is the caller as resolved (their clearance and caveats; intel:manage
//     alone bypasses, never admin:access; the board is request:dispatch / triage).

const h = vi.hoisted(() => ({
    ctx: null as any,
    decoded: null as any,
    user: null as any,
    intelOn: true,
    asked: [] as Array<{ fn: string; reader?: unknown; args?: unknown[] }>,
    answer: 'found' as 'found' | 'missing',
    getStateCalls: 0,
}));

function sbBuilder() {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'is', 'not', 'order', 'limit', 'gt', 'in', 'single', 'maybeSingle']) b[m] = () => b;
    b.then = (resolve: any) => resolve({ count: 1, data: { id: 4 }, error: null });
    return b;
}

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: () => new Date(0) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/maintenanceAdmin', () => ({ passesMaintenance: async () => false }));
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.roleId === 1,
    supabase: sbBuilder(),
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    findActiveBan: async () => null,
    getBanNotice: async () => null,
    getAllSettings: async () => ({}),
    getSystemRoles: async () => ({ client: { id: 1 }, admin: { id: 4 } }),
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isModuleOn: async (_oid: string, key: string) => (key === 'intel' ? h.intelOn : true),
    isGovernmentEnabled: async () => true,
    getState: async () => { h.getStateCalls++; return {}; },
}));

const record = (fn: string) => (...args: unknown[]) => {
    h.asked.push({ fn, reader: args[1], args });
    return h.answer === 'missing' ? null : { found: fn };
};
vi.mock('../lib/db/intel/reads/index', () => ({
    readIntelIndex: async (...a: unknown[]) => { record('readIntelIndex')(...a); return { intelIndex: [], intelIndexMeta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, intelIndexNext: null, intelIndexCounts: {}, intelIndexFigures: {}, intelIndexAbove: 0 }; },
}));
vi.mock('../lib/db/intel/reads/subject', () => ({
    readSubjectFile: async (...a: unknown[]) => record('readSubjectFile')(...a),
    readPeek: async (...a: unknown[]) => record('readPeek')(...a),
    readSubjectSightFor: async (...a: unknown[]) => record('readSubjectSightFor')(...a),
}));
vi.mock('../lib/db/intel/reads/records', () => ({
    readSubjectRecordsPage: async (...a: unknown[]) => { record('readSubjectRecordsPage')(...a); return { rows: [], meta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }; },
    readRecord: async (...a: unknown[]) => record('readRecord')(...a),
    readQueuePage: async (...a: unknown[]) => { record('readQueuePage')(...a); return { rows: [], meta: { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }; },
    readQueueCount: async (...a: unknown[]) => { record('readQueueCount')(...a); return 4; },
    readMyWaitingQuestions: async (...a: unknown[]) => { record('readMyWaitingQuestions')(...a); return { questions: [], cut: false }; },
    readMyReportsPage: async (...a: unknown[]) => { record('readMyReportsPage')(...a); return { rows: [], meta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }; },
}));
vi.mock('../lib/db/intel/reads/advisories', () => ({
    readAdvisoriesPage: async (...a: unknown[]) => { record('readAdvisoriesPage')(...a); return { rows: [], meta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }; },
    readAdvisoryNotes: async (...a: unknown[]) => record('readAdvisoryNotes')(...a),
    readAdvisoriesCount: async () => 7,
}));
vi.mock('../lib/db/intel/reads/bulletins', () => ({
    readBulletinsPage: async (...a: unknown[]) => { record('readBulletinsPage')(...a); return { rows: [], meta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }; },
}));
vi.mock('../lib/db/intel/reads/tasks', () => ({
    readTasksPage: async (...a: unknown[]) => { record('readTasksPage')(...a); return { rows: [], meta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }; },
    countOpenTasks: async () => 2,
}));
vi.mock('../lib/db/intel/reads/sources', () => ({
    readSources: async (...a: unknown[]) => { record('readSources')(...a); return { rows: [], meta: { cap: 500, returned: 0, saturated: false, oldestIncludedAt: null } }; },
    readFeeds: async (...a: unknown[]) => { record('readFeeds')(...a); return { rows: [], meta: { cap: 200, returned: 0, saturated: false, oldestIncludedAt: null } }; },
}));
vi.mock('../lib/db/intel/reads/watch', () => ({
    readWatchBoard: async (...a: unknown[]) => { record('readWatchBoard')(...a); return { watching: [], needsYou: null }; },
}));

import handler, {
    RETIRED_SUBSETS, INTEL_SUBSETS, SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE, SUBSET_DENIED_TO_CLIENTS,
} from '../api/query';
import { INTEL_GONE_WORDS, RETIRED_INTEL_SUBSET_WORDS } from '../lib/intelReads';
import { PEOPLE_OPS_RETIRED_SUBSET_WORDS } from '../lib/peopleOps';
import { ACADEMY_RETIRED_WORDS } from '../lib/academy';
import { ALLIANCES_RETIRED_WORDS } from '../lib/alliances';

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    return res;
}
const TENANT = { type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth-id', slug: 'lyra' };
const member = (permissions: string[], over: Record<string, unknown> = {}) => ({ id: 6, organizationId: 'org-1', roleId: 2, role: 'Member', permissions, auth_user_id: 'u6', ...over });
const CLIENT = { id: 5, organizationId: 'org-1', roleId: 1, role: 'Client', permissions: ['intel:view', 'intel:verify', 'intel:manage'], auth_user_id: 'u5' };
const UUID = '5ab1ec70-0000-4000-8000-000000000c01';

async function read(user: any, query: Record<string, unknown>) {
    h.ctx = TENANT; h.decoded = { userId: user.id }; h.user = user;
    const res = mockRes();
    await handler({ method: 'GET', query: { target: 'state', ...query }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => {
    h.intelOn = true; h.asked = []; h.answer = 'found'; h.getStateCalls = 0;
});

describe('the retired subsets answer in words, before any gate, for everyone', () => {
    const CASES: Array<[string, string]> = [
        ['warrants', RETIRED_INTEL_SUBSET_WORDS.advisory],
        ['warrant_detail', RETIRED_INTEL_SUBSET_WORDS.advisory],
        ['intel', RETIRED_INTEL_SUBSET_WORDS.intel],
        ['bulletin_detail', RETIRED_INTEL_SUBSET_WORDS.intel],
        // No application rides hr_update by id, so its by-id patch read went with the signal.
        ['hr_application_detail', PEOPLE_OPS_RETIRED_SUBSET_WORDS],
        // No interview rides hr_update by id; Reschedule reads the sheet, the case file people_interviews?case=.
        ['hr_interview_detail', PEOPLE_OPS_RETIRED_SUBSET_WORDS],
        // The v15 Academy member bundle (Learning, the Catalogue and me › Learning read their own subsets).
        ['academy_my', ACADEMY_RETIRED_WORDS],
        // The v15 Academy staff bundle (the shell's count reads academy_courses, Learners enrolled the course's staff side).
        ['academy', ACADEMY_RETIRED_WORDS],
        // The v15 Alliances bundle and its by-id patch reads (the board, the inbox and the records read instead).
        ['alliances', ALLIANCES_RETIRED_WORDS],
        ['alliance_detail', ALLIANCES_RETIRED_WORDS],
        ['alliance_note_detail', ALLIANCES_RETIRED_WORDS],
        ['alliance_health_detail', ALLIANCES_RETIRED_WORDS],
        ['alliance_conversations', ALLIANCES_RETIRED_WORDS],
    ];

    it('academy_my: 410 in its words to the members it used to serve (academy:view, a Learning Manager), nothing read', async () => {
        for (const who of [member(['academy:view']), member(['academy:view', 'academy:instruct', 'academy:manage']), { ...CLIENT, permissions: ['academy:view'] }]) {
            const res = await read(who, { subset: 'academy_my' });
            expect(res.statusCode).toBe(410);
            expect(res.body).toEqual({ code: 'SUBSET_RETIRED', message: ACADEMY_RETIRED_WORDS });
        }
        expect(h.getStateCalls).toBe(0);
        expect(SUBSET_DENIED_TO_CLIENTS).not.toContain('academy_my');
    });

    it('academy: 410 in its words to the staff it used to serve (an instructor, a Learning Manager) and a Client, nothing read', async () => {
        for (const who of [member(['academy:view', 'academy:instruct']), member(['academy:view', 'academy:instruct', 'academy:manage']), { ...CLIENT, permissions: ['academy:instruct'] }]) {
            const res = await read(who, { subset: 'academy' });
            expect(res.statusCode).toBe(410);
            expect(res.body).toEqual({ code: 'SUBSET_RETIRED', message: ACADEMY_RETIRED_WORDS });
        }
        expect(h.getStateCalls).toBe(0);
        expect(SUBSET_DENIED_TO_CLIENTS).not.toContain('academy');
    });

    it.each(CASES)('%s → 410 in words for a Client, a member without the permission, and a full member', async (subset, words) => {
        for (const who of [CLIENT, member([]), member(['intel:view', 'warrant:view', 'intel:manage'])]) {
            const res = await read(who, { subset, id: UUID });
            expect(res.statusCode).toBe(410);
            expect(res.body).toEqual({ code: 'SUBSET_RETIRED', message: words });
        }
        expect(h.getStateCalls).toBe(0);
        expect(h.asked).toEqual([]);
    });

    it('…even with the module switched off (the stale tab is told, not refused as "off")', async () => {
        h.intelOn = false;
        const res = await read(member(['intel:view']), { subset: 'intel' });
        expect(res.statusCode).toBe(410);
    });

    it('none of them stands in a gate map (no route back to a read)', () => {
        expect(Object.keys(RETIRED_SUBSETS).filter((s) => GONE_SUBSETS[s] === undefined).sort()).toEqual([
            'academy', 'academy_my', 'alliance_conversations', 'alliance_detail', 'alliance_health_detail', 'alliance_note_detail', 'alliances',
            'bulletin_detail', 'hr_application_detail', 'hr_interview_detail', 'intel', 'warrant_detail', 'warrants',
        ]);
        for (const s of Object.keys(RETIRED_SUBSETS)) {
            expect(SUBSET_REQUIRED_PERMISSION[s], s).toBeUndefined();
            expect(SUBSET_REQUIRED_FEATURE[s], s).toBeUndefined();
        }
    });

    it('the words carry no em dash and say what to do', () => {
        for (const [s, w] of Object.entries(RETIRED_SUBSETS)) {
            expect(w).not.toMatch(/—/);
            if (GONE_SUBSETS[s] === undefined) expect(w).toMatch(/Reload/);
        }
    });
});

describe('every Intelligence read: Client-denied, permission-gated, behind the switch', () => {
    it('all twenty are in the three maps', () => {
        expect(INTEL_SUBSETS).toHaveLength(20);
        for (const s of INTEL_SUBSETS) {
            expect(SUBSET_DENIED_TO_CLIENTS, s).toContain(s);
            expect(SUBSET_REQUIRED_FEATURE[s], s).toBe('intel');
            expect(SUBSET_REQUIRED_PERMISSION[s], s).toMatch(/^intel:(view|verify|manage|create)$/);
        }
        expect(SUBSET_REQUIRED_PERMISSION.intel_queue).toBe('intel:verify');
        expect(SUBSET_REQUIRED_PERMISSION.intel_queue_count).toBe('intel:verify');
        expect(SUBSET_REQUIRED_PERMISSION.intel_sources).toBe('intel:manage');
        expect(SUBSET_REQUIRED_PERMISSION.intel_feeds).toBe('intel:manage');
        // The filer's own waiting questions, for the filer who opens no file.
        expect(SUBSET_REQUIRED_PERMISSION.intel_my_questions).toBe('intel:create');
        // The same filer's own filed reports and what came of each.
        expect(SUBSET_REQUIRED_PERMISSION.intel_my_reports).toBe('intel:create');
        // Whether a plain feed key serves a bulletin, for whoever raises one.
        expect(SUBSET_REQUIRED_PERMISSION.intel_bulletin_key).toBe('intel:create');
        // A subject's Associates on the file's gate; the asks for eyes on the verifier's, as before.
        expect(SUBSET_REQUIRED_PERMISSION.intel_subject_associates).toBe('intel:view');
        expect(SUBSET_REQUIRED_PERMISSION.intel_eyes).toBe('intel:verify');
        // By place on the Index's own gate.
        expect(SUBSET_REQUIRED_PERMISSION.intel_places).toBe('intel:view');
        // Advisories read on intel:view: warrant:view retires.
        expect(SUBSET_REQUIRED_PERMISSION.intel_advisories).toBe('intel:view');
    });

    it.each([...INTEL_SUBSETS])('%s: a Client (by the ROLE ID, whatever it holds) is refused and no reader runs', async (subset) => {
        const res = await read(CLIENT, { subset, id: UUID });
        expect(res.statusCode).toBe(403);
        expect(h.asked).toEqual([]);
    });

    it.each([...INTEL_SUBSETS])('%s: the module off is a 403 in words, the reader never runs', async (subset) => {
        h.intelOn = false;
        const res = await read(member(['intel:view', 'intel:verify', 'intel:manage', 'intel:create']), { subset, id: UUID });
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This module is not enabled for this organization.');
        expect(h.asked).toEqual([]);
    });

    it('warrant:view alone reads no advisory any more; intel:view without intel:verify reads no queue', async () => {
        expect((await read(member(['warrant:view']), { subset: 'intel_advisories' })).statusCode).toBe(403);
        expect((await read(member(['intel:view']), { subset: 'intel_queue' })).statusCode).toBe(403);
        expect((await read(member(['intel:view', 'intel:verify']), { subset: 'intel_sources' })).statusCode).toBe(403);
        expect(h.asked).toEqual([]);
    });
});

describe('the values are checked before any read (a 400, never a silent empty)', () => {
    const V = member(['intel:view', 'intel:verify', 'intel:manage']);

    it.each([
        ['intel_subject', { id: 'not-a-uuid' }],
        ['intel_record', { id: '42' }],
        ['intel_subject_records', { id: UUID, before: 'garbage' }],
        ['intel_index', { word: 'grim' }],
        ['intel_index', { limit: '30' }],
        ['intel_index', { after: 'not-ours' }],
        ['intel_advisories', { state: 'claimed' }],
        ['intel_bulletins', { state: 'forever' }],
        ['intel_tasks', { state: 'maybe' }],
        ['intel_queue', { after: 'x' }],
        ['intel_index', { q: ['a', 'b'] }],
    ])('%s %j → 400', async (subset, q) => {
        const res = await read(V, { subset, ...q });
        expect(res.statusCode).toBe(400);
        expect(h.asked).toEqual([]);
    });

    it('CLEAR and TRUSTED are refused as filter words off the board, taken on it', async () => {
        expect((await read(member(['intel:view']), { subset: 'intel_index', word: 'trusted' })).statusCode).toBe(400);
        expect((await read(member(['intel:view', 'request:dispatch']), { subset: 'intel_index', word: 'trusted' })).statusCode).toBe(200);
    });
});

describe('ONE 404 in the same words, and the reader is the caller', () => {
    it.each([
        ['intel_subject', INTEL_GONE_WORDS.subject],
        ['intel_peek', INTEL_GONE_WORDS.subject],
        ['intel_subject_records', INTEL_GONE_WORDS.subject],
        ['intel_record', INTEL_GONE_WORDS.record],
        ['intel_advisory_notes', INTEL_GONE_WORDS.advisory],
    ])('%s: missing, foreign and unreadable are one 404', async (subset, words) => {
        h.answer = 'missing';
        const res = await read(member(['intel:view']), { subset, id: UUID });
        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({ message: words });
    });

    it('the reader is the caller as resolved: clearance, caveats, id; admin:access no bypass; intel:manage bypasses', async () => {
        await read(member(['intel:view', 'admin:access'], { clearanceLevel: { level: 3 }, limitingMarkers: [{ id: 2 }, { id: 9 }] }), { subset: 'intel_subject', id: UUID });
        await read(member(['intel:view', 'intel:manage']), { subset: 'intel_subject', id: UUID });
        expect(h.asked.map((a) => a.reader)).toEqual([
            { id: 6, level: 3, held: [2, 9], bypass: false, board: false },
            { id: 6, level: 0, held: [], bypass: true, board: false },
        ]);
    });

    it('a list answers its rows beside its own meta and cursor (the shared tail), the queue count exactly or null', async () => {
        const res = await read(member(['intel:view', 'intel:verify']), { subset: 'intel_advisories', state: 'all', q: 'Kestrel' });
        expect(res.statusCode).toBe(200);
        // The first page also carries the header's exact count (null when it could not be counted).
        expect(Object.keys(res.body).sort()).toEqual(['intelAdvisories', 'intelAdvisoriesCount', 'intelAdvisoriesMeta', 'intelAdvisoriesNext']);
        expect(res.body.intelAdvisoriesCount).toBe(7);
        const count = await read(member(['intel:view', 'intel:verify']), { subset: 'intel_queue_count' });
        expect(count.body).toEqual({ intelQueueCount: 4 });
    });
});
