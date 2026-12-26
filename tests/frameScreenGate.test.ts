// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The picture's screen rule (lib/db/support/frames.ts, detail.ts, queue.ts)
// =============================================================================
// The REAL readers over the support fake and its private bucket. The reporter always gets a 15-minute signed URL. A triage
// holder gets one only when they can open the screen the picture was taken on (its view's permission and module, read through
// navManifest on the server); otherwise no URL is signed and none is sent, and the words say why. A Client is never a triager.
// The lanes carry whether THIS triager is shown a picture (the escalate tick) and never a URL or a thumbnail; an escalation sends
// a picture to the platform only where its triager is shown it. One rule for the three (frames.ts triagerFrameRule). Each picture
// here records the reporter's own reach (no permission, no clearance, no marker), which every triager holds, so the screen rule
// alone decides; the reach rule has its own file (tests/frameReachRule.test.ts).

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/supportDb')).noticeMocks());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/supportDb')).holderMocks());

const { resetSupportWorld, seedUser, seedObject, world, ORG, OTHER_ORG, CLIENT_ROLE } = await import('./fixtures/supportDb');
const { readSupportReport } = await import('../lib/db/support/detail');
const { readTriageLanes } = await import('../lib/db/support/queue');
const { FRAME_WORDS, FRAME_URL_TTL_SECONDS } = await import('../lib/support/frames');

const REPORTER = { id: 11, roleId: 2, permissions: [] as string[] };
/** A triager who opens Places (logistics-places, org:places:view: a uniform screen) and Intelligence. */
const OPENER = { id: 31, roleId: 2, permissions: ['support:triage', 'org:places:view', 'intel:view'] };
const TRIAGE_ONLY = { id: 32, roleId: 2, permissions: ['support:triage'] };
const CLIENT_TRIAGER = { id: 33, roleId: CLIENT_ROLE, permissions: ['support:triage', 'org:places:view'] };
const STRANGER = { id: 34, roleId: 2, permissions: ['org:places:view'] };

let n = 0;
function seedReport(over: Record<string, unknown> = {}): string {
    n += 1;
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const at = new Date().toISOString();
    world.tables.support_reports.push({
        id, organization_id: ORG, kind: 'bug', reporter_id: REPORTER.id, portal_user_id: null, screen: 'logistics-places', words: 'Refuse is greyed out',
        what_instead: null, blocking: false, envelope: { struck: [] }, frame_path: null, frame_bytes: null, frame_sent: false, frame_deleted_at: null,
        lane: 'app', state: 'with_org', state_words: null, credit_ok: false, fingerprint: 'bug:0000000000000001', witness_count: 1,
        merged_into: null, thread_id: null, origin: 'org', escalated_at: null, escalated_by: null, question: null, answer: null,
        answered_at: null, valve_offered_at: null, billing_kind: null, billing_invoices: [], checklist: null, last_moved_at: at, closed_at: null,
        created_at: at, ...over,
    });
    return id;
}
/** The reporter's reach as the claim records it (REPORTER holds no permission, no clearance, no marker). */
const REPORTER_REACH = { permissions: [] as string[], clearance: 0, markers: [] as number[] };
const framed = (screen: string, over: Record<string, unknown> = {}) => {
    const key = seedObject(`org/${ORG}/support/${REPORTER.id}-a${String(n + 1).padStart(7, '0')}-0000-4000-8000-000000000000.webp`);
    return { id: seedReport({ screen, frame_path: key, frame_bytes: 100_000, frame_reach: REPORTER_REACH, ...over }), key };
};
const leaks = (v: unknown, key: string) => JSON.stringify(v).includes('store.test') || JSON.stringify(v).includes(key);

beforeEach(() => {
    resetSupportWorld();
    n = 0;
    world.features = { intel: { enabled: true } };
    for (const u of [REPORTER, OPENER, TRIAGE_ONLY, STRANGER]) seedUser({ id: u.id, roleId: u.roleId });
    seedUser({ id: CLIENT_TRIAGER.id, roleName: 'Client' });
});

describe('the reporter', () => {
    it('always gets a 15-minute signed URL, whatever they can open now', async () => {
        const { id, key } = framed('logistics-places');
        const r = await readSupportReport(ORG, REPORTER, id);
        expect(r?.frame).toEqual({ state: 'shown', url: expect.stringContaining(key) });
        expect(world.signed).toEqual([{ key, ttl: FRAME_URL_TTL_SECONDS }]);
        expect(FRAME_URL_TTL_SECONDS).toBe(900);
    });

    it('a picture deleted after 90 days reads its words, no URL', async () => {
        const id = seedReport({ frame_path: null, frame_deleted_at: new Date().toISOString() });
        const r = await readSupportReport(ORG, REPORTER, id);
        expect(r?.frame).toEqual({ state: 'gone', words: FRAME_WORDS.gone });
        expect(world.signed).toEqual([]);
    });

    it('a report with no picture reads null', async () => {
        const id = seedReport();
        expect((await readSupportReport(ORG, REPORTER, id))?.frame).toBeNull();
    });
});

describe('a triage holder', () => {
    it('who can open the screen gets the URL', async () => {
        const { id, key } = framed('logistics-places');
        const r = await readSupportReport(ORG, OPENER, id);
        expect(r?.readAs).toBe('triage');
        expect(r?.frame).toEqual({ state: 'shown', url: expect.stringContaining(key) });
    });

    it('without the screen\'s permission gets no signed URL and no thumbnail: the words say why', async () => {
        const { id, key } = framed('logistics-places');
        const r = await readSupportReport(ORG, TRIAGE_ONLY, id);
        expect(r?.readAs).toBe('triage');
        expect(r?.frame).toEqual({ state: 'withheld', words: FRAME_WORDS.withheld });
        expect(world.signed).toEqual([]);
        expect(leaks(r, key)).toBe(false);
    });

    it('with the permission but the screen\'s module switched off gets no URL', async () => {
        world.features = { intel: { enabled: false } };
        const { id, key } = framed('intel');
        const r = await readSupportReport(ORG, OPENER, id);
        expect(r?.frame).toEqual({ state: 'withheld', words: FRAME_WORDS.withheld });
        expect(leaks(r, key)).toBe(false);
    });

    it('a switch read that fails counts as every module off', async () => {
        world.featuresFail = true;
        const { id } = framed('intel');
        expect((await readSupportReport(ORG, OPENER, id))?.frame).toEqual({ state: 'withheld', words: FRAME_WORDS.withheld });
    });

    it('a picture whose screen is not known is withheld', async () => {
        const { id } = framed('logistics-places', { screen: null });
        expect((await readSupportReport(ORG, OPENER, id))?.frame).toEqual({ state: 'withheld', words: FRAME_WORDS.withheld });
    });

    // A screen every member opens shows each its own (Search lists what the REPORTER may read; Home draws their widgets), so
    // opening it proves nothing: the picture is the reporter's alone, whatever the triager holds. So is a key no build names.
    it.each(['search', 'me', 'dashboard', 'requests', 'request-detail', 'help', 'profile', 'retired-view-key'])(
        "a picture of %s, a screen each member sees their own, is the reporter's alone",
        async (screen) => {
            const { id, key } = framed(screen);
            for (const viewer of [OPENER, TRIAGE_ONLY]) {
                const r = await readSupportReport(ORG, viewer, id);
                expect(r?.frame).toEqual({ state: 'withheld', words: FRAME_WORDS.ownScreen });
                expect(leaks(r, key)).toBe(false);
            }
            expect(world.signed).toEqual([]);
            expect((await readSupportReport(ORG, REPORTER, id))?.frame).toEqual({ state: 'shown', url: expect.stringContaining(key) });
        },
    );

    // A gate every triager passes is not the ALWAYS function alone: Finances opens on finance:view OR not a Client (a triager
    // is never one), the Q-Record and the Logistics hub for any member while Quartermaster is on, and the Admin console's home
    // with any one console page (Member reports is one, on support:triage) while the report names no page. Each shows a
    // member their own and more by their permissions, so its picture is the reporter's alone, even to a holder of every one.
    const HOLDS_ALL = { id: 35, roleId: 2, permissions: ['support:triage', 'finance:view', 'finance:manage', 'qm:view', 'qm:manage', 'admin:access', 'user:manage', 'warehouse:view'] };
    it.each(['admin', 'finances', 'quartermaster-record', 'logistics'])(
        "a picture of %s, a screen every triager opens while it shows each member their own, is the reporter's alone",
        async (screen) => {
            world.features = { finances: { enabled: true }, quartermaster: { enabled: true }, logistics: { enabled: true }, warehouse: { enabled: true } };
            seedUser({ id: HOLDS_ALL.id, roleId: HOLDS_ALL.roleId });
            const { id, key } = framed(screen);
            for (const viewer of [TRIAGE_ONLY, OPENER, HOLDS_ALL]) {
                const r = await readSupportReport(ORG, viewer, id);
                expect(r?.frame).toEqual({ state: 'withheld', words: FRAME_WORDS.ownScreen });
                expect(leaks(r, key)).toBe(false);
            }
            expect(world.signed).toEqual([]);
            expect((await readSupportReport(ORG, REPORTER, id))?.frame).toEqual({ state: 'shown', url: expect.stringContaining(key) });
        },
    );

    // A member's record opens under the roster's gate (user:toggle_duty, the member baseline), but what it shows follows finer
    // permissions the gate cannot see (notes, conduct, clearance, the training record): its picture is the reporter's alone, to
    // a holder of every one of them too.
    const RECORD_KEEPER = { id: 37, roleId: 2, permissions: ['support:triage', 'user:toggle_duty', 'user:view:roster', 'user:manage', 'admin:user:manage_clearance', 'hr:view'] };
    it("a picture of a member's record is the reporter's alone, whatever the triager holds", async () => {
        seedUser({ id: RECORD_KEEPER.id, roleId: RECORD_KEEPER.roleId });
        const { id, key } = framed('member-record');
        for (const viewer of [TRIAGE_ONLY, OPENER, RECORD_KEEPER]) {
            const r = await readSupportReport(ORG, viewer, id);
            expect(r?.frame).toEqual({ state: 'withheld', words: FRAME_WORDS.ownScreen });
            expect(leaks(r, key)).toBe(false);
        }
        expect(world.signed).toEqual([]);
        expect((await readSupportReport(ORG, REPORTER, id))?.frame).toEqual({ state: 'shown', url: expect.stringContaining(key) });
    });

    it('control: a screen a permission opens still shows to its holder (the Warehouse on warehouse:view)', async () => {
        world.features = { warehouse: { enabled: true }, logistics: { enabled: true } };
        const holder = { id: 36, roleId: 2, permissions: ['support:triage', 'warehouse:view'] };
        seedUser({ id: holder.id, roleId: holder.roleId });
        const { id, key } = framed('warehouse');
        expect((await readSupportReport(ORG, holder, id))?.frame).toEqual({ state: 'shown', url: expect.stringContaining(key) });
        expect((await readSupportReport(ORG, TRIAGE_ONLY, id))?.frame).toEqual({ state: 'withheld', words: FRAME_WORDS.withheld });
    });
});

describe('a Client, another member, another org', () => {
    it('a Client holding support:triage is never a triager: the report is not found and nothing is signed', async () => {
        const { id } = framed('logistics-places');
        expect(await readSupportReport(ORG, CLIENT_TRIAGER, id)).toBeNull();
        expect(world.signed).toEqual([]);
    });

    it('another member\'s report reads not found, its picture unsigned', async () => {
        const { id } = framed('logistics-places');
        expect(await readSupportReport(ORG, STRANGER, id)).toBeNull();
        expect(world.signed).toEqual([]);
    });

    it('a stored path of another org\'s is never signed: the reporter reads couldn\'t load', async () => {
        const foreign = seedObject(`org/${OTHER_ORG}/support/${REPORTER.id}-b0000000-0000-4000-8000-000000000000.webp`);
        const id = seedReport({ frame_path: foreign, frame_bytes: 10 });
        const r = await readSupportReport(ORG, REPORTER, id);
        expect(r?.frame).toEqual({ state: 'unavailable', words: FRAME_WORDS.unavailable });
        expect(world.signed).toEqual([]);
    });

    it('another org\'s report is not there', async () => {
        const { id } = framed('logistics-places');
        expect(await readSupportReport(OTHER_ORG, { ...OPENER }, id)).toBeNull();
    });
});

describe('the lanes', () => {
    it('carry hasFrame and never a URL, a path or a thumbnail', async () => {
        const { id, key } = framed('logistics-places');
        seedReport();
        const read = await readTriageLanes(ORG, { lane: null, after: null }, OPENER);
        const rows = read.supportTriage.app?.rows ?? [];
        expect(rows.find((r) => r.id === id)?.hasFrame).toBe(true);
        expect(rows.filter((r) => r.id !== id).every((r) => r.hasFrame === false)).toBe(true);
        expect(leaks(read, key)).toBe(false);
        expect(world.signed).toEqual([]);
    });

    // The escalate tick reads the picture's own rule: a triager who is not shown a picture is never offered to send it.
    it('hasFrame only where this triager is shown the picture: never a screen they cannot open, never one each member sees their own', async () => {
        const places = framed('logistics-places');
        const record = framed('member-record');
        const home = framed('dashboard');
        const tick = async (viewer: typeof OPENER) => {
            const rows = (await readTriageLanes(ORG, { lane: 'app', after: null }, viewer)).supportTriage.app?.rows ?? [];
            return Object.fromEntries(rows.map((r) => [r.id, r.hasFrame]));
        };
        expect(await tick(OPENER)).toEqual({ [places.id]: true, [record.id]: false, [home.id]: false });
        expect(await tick(TRIAGE_ONLY)).toEqual({ [places.id]: false, [record.id]: false, [home.id]: false });
        expect(world.signed).toEqual([]);
    });
});
