// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// An event's page, a Marketplace listing's page and an Academy course's page reach their triagers (lib/db/support/
// frameRelation.ts, frames.ts triagerFrameRule). Each is ONE record whose page draws nothing beyond its read but what every
// reader of it sees, the viewer's own, or what a permission or the reach shows (lib/support/screenReach.ts, the entries'
// evidence), so.
//   - an EVENT: recorded when the reporter reads it by the page's own rule (lib/db/events.ts eventReadableBy) and the page held
//     it drawn; shown to a triager who reads it by that rule NOW;
//   - a LISTING: recorded when it reaches this org (visibleListing, which takes no viewer) and the page held it drawn; shown
//     while it still reaches this org;
//   - a COURSE: recorded when the reporter reads it by the course read's gate (courseReadableBy) and the page held it drawn;
//     shown to a triager who reads it by that gate NOW.
// Never to a Client (by the system Client ROLE ID). The REAL filing, detail, lanes and escalation over the support fake; the
// event rule, the listing read and the course gate are each held to their own rule elsewhere (tests/eventReadableBy.test.ts,
// tests/academyCourseReadableBy.test.ts, tests/marketplace*.test.ts) and stood in for here by who may read what.
// =============================================================================

const h = vi.hoisted(() => ({
    /** event id -> the viewers the page's rule lets read it. */
    eventReaders: new Map<string, Set<number>>(),
    /** listing ids that reach this org now. */
    reaching: new Set<string>(),
    /** course id -> the viewers its gate lets read it. */
    courseReaders: new Map<string, Set<number>>(),
    fail: { event: false, listing: false, course: false },
    asked: [] as Array<{ id: unknown; perms: unknown }>,
}));

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/supportDb')).noticeMocks());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/supportDb')).holderMocks());
vi.mock('../lib/db/events', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/events')>()),
    eventReadableBy: async (_org: string, viewer: { id: number; permissions?: readonly string[] | null }, id: unknown) => {
        if (h.fail.event) throw new Error('Failed to read the event');
        h.asked.push({ id: viewer.id, perms: viewer.permissions });
        return typeof id === 'string' && (h.eventReaders.get(id)?.has(viewer.id) ?? false);
    },
}));
vi.mock('../lib/db/marketplace/reads/listing', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/db/marketplace/reads/listing')>();
    const { recordGone } = await import('../lib/db/marketplace/sides');
    return {
        ...real,
        visibleListing: async (org: string, id: unknown) => {
            if (h.fail.listing) throw new Error('Failed to read the listing');
            if (typeof id !== 'string' || !h.reaching.has(id)) throw recordGone(org, {});
            return { row: { id }, scope: 'own' };
        },
    };
});

vi.mock('../lib/db/academy/reads/courseGate', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/academy/reads/courseGate')>()),
    courseReadableBy: async (_org: string, viewer: { userId: number }, id: unknown) => {
        if (h.fail.course) throw new Error('the course read (XX000)');
        return typeof id === 'string' && (h.courseReaders.get(id)?.has(viewer.userId) ?? false);
    },
}));

const { resetSupportWorld, seedUser, seedObject, world, reports, ORG, CLIENT_ROLE } = await import('./fixtures/supportDb');
const { readSupportReport } = await import('../lib/db/support/detail');
const { readTriageLanes } = await import('../lib/db/support/queue');
const { fileSupportReport } = await import('../lib/db/support/file');
const { FRAME_WORDS } = await import('../lib/support/frames');
const { frameRelationRule } = await import('../lib/db/support/frameRelation');

type Viewer = { id: number; roleId: number; permissions: string[] };

const EVENT = 'f1000000-0000-4000-8000-000000000001';
const LISTING = 'f2000000-0000-4000-8000-000000000001';
const COURSE = 'f3000000-0000-4000-8000-000000000001';

const OP_PERMS = ['operations:view', 'user:manage:self'];
const MKT_PERMS = ['marketplace:view', 'user:manage:self'];
const ACADEMY_PERMS = ['academy:view', 'user:manage:self'];
const E_REPORTER: Viewer = { id: 14, roleId: 2, permissions: OP_PERMS };
const M_REPORTER: Viewer = { id: 15, roleId: 2, permissions: MKT_PERMS };
const A_REPORTER: Viewer = { id: 16, roleId: 2, permissions: ACADEMY_PERMS };
/** Reads the event by its rule now (in its unit, say). */
const T_READS: Viewer = { id: 40, roleId: 2, permissions: ['support:triage', ...OP_PERMS, ...MKT_PERMS, ...ACADEMY_PERMS] };
/** Holds everything T_READS does, but the event's rule does not reach them (a unit's event they are not under). */
const T_NOT_UNDER: Viewer = { id: 41, roleId: 2, permissions: ['support:triage', ...OP_PERMS, ...MKT_PERMS, ...ACADEMY_PERMS] };

/** What the event's and the listing's page hold while their read is on screen. */
const HELD = { tie: 'reader', reads: [] };

const envelopeOn = (view: string) => ({ screen: { view, record: null }, build: { version: '16.0.0', deploy: 'd4a91f2' }, clicks: [], console: [], struck: [] });
let n = 0;
async function file(reporter: Viewer, view: string, record: unknown, drawn?: unknown): Promise<string> {
    n += 1;
    const key = seedObject(`org/${ORG}/support/${reporter.id}-f${String(n).padStart(7, '0')}-0000-4000-8000-000000000000.webp`);
    const r = await fileSupportReport(ORG, reporter, 'bug', {
        words: `It broke, case ${n}`, envelope: envelopeOn(view), frameKey: key, frameRecord: record, ...(drawn !== undefined ? { frameDrawn: drawn } : {}),
    });
    expect(r.frameWords).toBeUndefined();
    return r.reportId;
}
const row = (id: string) => reports().find((r) => r.id === id) as Record<string, unknown>;
const relationOn = (id: string) => (row(id).frame_reach as { relation?: unknown } | null)?.relation ?? null;

/** The three places the one rule decides, each answering whether one picture is shown. */
const SURFACES: ReadonlyArray<readonly [string, (viewer: Viewer, id: string) => Promise<boolean>]> = [
    ['support_report (the picture)', async (viewer, id) => {
        const frame = (await readSupportReport(ORG, viewer, id))?.frame;
        if (frame?.state === 'shown') return true;
        expect(frame).toEqual({ state: 'withheld', words: FRAME_WORDS.reach });
        return false;
    }],
    ["the lanes' hasFrame", async (viewer, id) => {
        const lane = row(id).lane as 'app' | 'ours';
        const r = (await readTriageLanes(ORG, { lane, after: null }, viewer)).supportTriage[lane]?.rows.find((x) => x.id === id);
        expect(r).toBeDefined();
        return r?.hasFrame === true;
    }],
];
const detail = SURFACES[0][1];

beforeEach(() => {
    resetSupportWorld();
    n = 0;
    h.eventReaders.clear();
    h.reaching.clear();
    h.fail.event = false;
    h.fail.listing = false;
    h.fail.course = false;
    h.courseReaders.clear();
    h.asked.length = 0;
    world.features = { operations: { enabled: true }, marketplace: { enabled: true }, academy: { enabled: true } };
    for (const u of [E_REPORTER, M_REPORTER, A_REPORTER, T_READS, T_NOT_UNDER]) seedUser({ id: u.id, roleId: u.roleId });
    h.courseReaders.set(COURSE, new Set([A_REPORTER.id, T_READS.id]));
    h.eventReaders.set(EVENT, new Set([E_REPORTER.id, T_READS.id]));
    h.reaching.add(LISTING);
});

describe("an event's page: the page's own read rule, for the triager now", () => {
    it('the filing records the event the reporter reads, from the page that held it drawn', async () => {
        const id = await file(E_REPORTER, 'event-detail', EVENT, HELD);
        expect(relationOn(id)).toEqual({ kind: 'event', id: EVENT });
        expect(h.asked[0]).toEqual({ id: E_REPORTER.id, perms: OP_PERMS });
    });
    it.each(SURFACES)('%s: shown to a triager the rule reaches now, withheld from one it does not', async (_name, shown) => {
        expect(await shown(T_NOT_UNDER, await file(E_REPORTER, 'event-detail', EVENT, HELD))).toBe(false);
        expect(await shown(T_READS, await file(E_REPORTER, 'event-detail', EVENT, HELD))).toBe(true);
    });
    it('judged now: a triager the rule stopped reaching since (moved out of the unit) is withheld it', async () => {
        const id = await file(E_REPORTER, 'event-detail', EVENT, HELD);
        expect(await detail(T_READS, id)).toBe(true);
        h.eventReaders.set(EVENT, new Set([E_REPORTER.id]));
        expect(await detail(T_READS, id)).toBe(false);
    });
    it('nothing recorded when the reporter does not read it now: withheld from every triager', async () => {
        h.eventReaders.set(EVENT, new Set([T_READS.id]));
        const id = await file(E_REPORTER, 'event-detail', EVENT, HELD);
        expect(relationOn(id)).toBeNull();
        expect(await detail(T_READS, id)).toBe(false);
    });
    it('nothing recorded from a page that held no value (loading, a miss) or held it with a link field or a partner list open', async () => {
        for (const drawn of [undefined, { tie: 'reader', links: true }, { tie: 'reader', reads: [], partner: true }, { tie: 'roster', reads: [] }, { tie: 'reader' }]) {
            const id = await file(E_REPORTER, 'event-detail', EVENT, drawn);
            expect(relationOn(id), JSON.stringify(drawn)).toBeNull();
            expect(await detail(T_READS, id)).toBe(false);
        }
    });
    it('an id that is not an event id records nothing', async () => {
        const id = await file(E_REPORTER, 'event-detail', 'not-an-event', HELD);
        expect(relationOn(id)).toBeNull();
    });
    it('a recorded event that does not fit its shape is no relation: withheld', async () => {
        const id = await file(E_REPORTER, 'event-detail', EVENT, HELD);
        (relationOn(id) as Record<string, unknown>).id = 'not-a-uuid';
        h.eventReaders.set('not-a-uuid', new Set([T_READS.id]));
        expect(await detail(T_READS, id)).toBe(false);
    });
    it('a recorded relation of another kind is not an event\'s: withheld', async () => {
        const id = await file(E_REPORTER, 'event-detail', EVENT, HELD);
        (relationOn(id) as Record<string, unknown>).kind = 'listing';
        h.reaching.add(EVENT);
        expect(await detail(T_READS, id)).toBe(false);
    });
    it('a read that fails now is "couldn\'t load"; one that fails at filing records nothing', async () => {
        const id = await file(E_REPORTER, 'event-detail', EVENT, HELD);
        h.fail.event = true;
        expect((await readSupportReport(ORG, T_READS, id))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
        const failed = await file(E_REPORTER, 'event-detail', EVENT, HELD);
        expect(relationOn(failed)).toBeNull();
    });
});

describe("a listing's page: the listing reaching this org now", () => {
    it('the filing records the listing that reaches the org, from the page that held it drawn', async () => {
        const id = await file(M_REPORTER, 'marketplace', LISTING, HELD);
        expect(relationOn(id)).toEqual({ kind: 'listing', id: LISTING });
    });
    it.each(SURFACES)('%s: shown while it still reaches the org, withheld once it does not', async (_name, shown) => {
        const before = await file(M_REPORTER, 'marketplace', LISTING, HELD);
        const after = await file(M_REPORTER, 'marketplace', LISTING, HELD);
        expect(await shown(T_READS, before)).toBe(true);
        h.reaching.delete(LISTING);
        expect(await shown(T_READS, after)).toBe(false);
    });
    it('nothing recorded when it does not reach the org, or from a page that held no value', async () => {
        const noValue = await file(M_REPORTER, 'marketplace', LISTING);
        expect(relationOn(noValue)).toBeNull();
        expect(await detail(T_READS, noValue)).toBe(false);
        const linkOpen = await file(M_REPORTER, 'marketplace', LISTING, { tie: 'reader', links: true });
        expect(relationOn(linkOpen)).toBeNull();
        h.reaching.delete(LISTING);
        const gone = await file(M_REPORTER, 'marketplace', LISTING, HELD);
        expect(relationOn(gone)).toBeNull();
    });
    it('a read that fails now is "couldn\'t load"; one that fails at filing records nothing', async () => {
        const id = await file(M_REPORTER, 'marketplace', LISTING, HELD);
        h.fail.listing = true;
        expect((await readSupportReport(ORG, T_READS, id))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
        const failed = await file(M_REPORTER, 'marketplace', LISTING, HELD);
        expect(relationOn(failed)).toBeNull();
    });
});

describe("a course's page: the course read's gate, for the triager now", () => {
    it('the filing records the course the reporter reads, from the page that held it drawn', async () => {
        const id = await file(A_REPORTER, 'academy', COURSE, HELD);
        expect(relationOn(id)).toEqual({ kind: 'course', id: COURSE });
    });
    it.each(SURFACES)('%s: shown to a triager the gate admits now, withheld from one it does not; judged now', async (_name, shown) => {
        expect(await shown(T_NOT_UNDER, await file(A_REPORTER, 'academy', COURSE, HELD))).toBe(false);
        const id = await file(A_REPORTER, 'academy', COURSE, HELD);
        const later = await file(A_REPORTER, 'academy', COURSE, HELD);
        expect(await shown(T_READS, id)).toBe(true);
        // Taken back to a draft since: no longer theirs to read.
        h.courseReaders.set(COURSE, new Set([A_REPORTER.id]));
        expect(await shown(T_READS, later)).toBe(false);
    });
    it('nothing recorded when the reporter does not read it now, or from a page that held no value (the workspace, the 404)', async () => {
        h.courseReaders.set(COURSE, new Set([T_READS.id]));
        const unread = await file(A_REPORTER, 'academy', COURSE, HELD);
        expect(relationOn(unread)).toBeNull();
        expect(await detail(T_READS, unread)).toBe(false);
        h.courseReaders.set(COURSE, new Set([A_REPORTER.id, T_READS.id]));
        for (const drawn of [undefined, { tie: 'reader', links: true }, { tie: 'reader', reads: [], partner: true }]) {
            const id = await file(A_REPORTER, 'academy', COURSE, drawn);
            expect(relationOn(id), JSON.stringify(drawn)).toBeNull();
            expect(await detail(T_READS, id)).toBe(false);
        }
    });
    it('a read that fails now is "couldn\'t load"; one that fails at filing records nothing', async () => {
        const id = await file(A_REPORTER, 'academy', COURSE, HELD);
        h.fail.course = true;
        expect((await readSupportReport(ORG, T_READS, id))?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
        const failed = await file(A_REPORTER, 'academy', COURSE, HELD);
        expect(relationOn(failed)).toBeNull();
    });
});

describe('never to a Client, by the system Client ROLE ID (the relation rule itself, below the surfaces\' own refusal)', () => {
    const HELD_NOW = { clearance: 0, markers: new Set<number>() };
    it('an event the Client role would read, and a listing reaching the org: withheld from the Client role, shown to a member', async () => {
        const client = { id: T_READS.id, roleId: CLIENT_ROLE, permissions: T_READS.permissions };
        for (const [kind, reach] of [['event', { relation: { kind: 'event', id: EVENT } }], ['listing', { relation: { kind: 'listing', id: LISTING } }], ['course', { relation: { kind: 'course', id: COURSE } }]] as const) {
            expect(await frameRelationRule(ORG, client)(kind, reach, HELD_NOW), kind).toBe('relation');
            expect(await frameRelationRule(ORG, T_READS)(kind, reach, HELD_NOW), kind).toBe('shown');
        }
    });
    it('an org whose Client role cannot be placed shows neither', async () => {
        world.clientRole.delete(ORG);
        expect(await frameRelationRule(ORG, T_READS)('event', { relation: { kind: 'event', id: EVENT } }, HELD_NOW)).toBe('relation');
        expect(await frameRelationRule(ORG, T_READS)('listing', { relation: { kind: 'listing', id: LISTING } }, HELD_NOW)).toBe('relation');
        expect(await frameRelationRule(ORG, T_READS)('course', { relation: { kind: 'course', id: COURSE } }, HELD_NOW)).toBe('relation');
    });
});
