// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// My reports (`support_mine`, lib/db/support/mine.ts) and one report (`support_report`, lib/db/support/detail.ts)
// =============================================================================
// Only the reporter and the org's support:triage holders (never a Client as triager, by the role id) ever read a report;
// anyone else reads the ONE not found. A merged child reads its parent's state. Over tests/fixtures/supportDb.ts.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));

const { resetSupportWorld, seedUser, world, reports, ORG, OTHER_ORG, CLIENT_ROLE } = await import('./fixtures/supportDb');
const { fileSupportReport } = await import('../lib/db/support/file');
const { readMyReports, MY_REPORTS_PAGE } = await import('../lib/db/support/mine');
const { readSupportReport } = await import('../lib/db/support/detail');
const { decodeKeyset } = await import('../lib/intelReads');

const T0 = Date.parse('2026-11-08T12:00:00.000Z');
const ME = { id: 11, roleId: 2, permissions: [] as string[] };
const YOU = { id: 13, roleId: 2, permissions: [] as string[] };
const TRIAGER = { id: 14, roleId: 4, permissions: ['support:triage'] };
const CLIENT_TRIAGER = { id: 12, roleId: CLIENT_ROLE, permissions: ['support:triage'] };
const STRANGER = { id: 21, roleId: 2, permissions: ['support:triage'] };
const VIEWS = ['dispatch', 'requests', 'roster', 'operations', 'fleet', 'wiki'];

const at = (ms: number) => vi.setSystemTime(new Date(ms));
let tick = 0;
/** One report, 2 minutes after the last (so neither the hourly cap nor the double press is in play). */
async function file(who: { id: number; roleId: number; permissions: string[] }, words: string, org = ORG): Promise<string> {
    tick += 1;
    at(T0 + tick * 13 * 60_000);
    const r = await fileSupportReport(org, who, 'bug', { words, envelope: { screen: { view: VIEWS[tick % VIEWS.length] }, build: { version: '16.0.0' }, struck: [] } });
    return r.reportId;
}
const row = (id: string) => reports().find((r) => r.id === id) as Record<string, unknown>;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    tick = 0;
    at(T0);
    resetSupportWorld();
    for (const id of [11, 12, 13, 14]) seedUser({ id });
    seedUser({ id: 21, org: OTHER_ORG });
});
afterEach(() => { vi.useRealTimers(); });

describe('support_mine: own rows only', () => {
    it("lists the viewer's reports, newest movement first, and nobody else's or another org's", async () => {
        const a = await file(ME, 'first');
        await file(YOU, 'yours');
        const b = await file(ME, 'second');
        await file(STRANGER, 'theirs', OTHER_ORG);
        // A row of another org under the same member id: the org scope, not the id, keeps it out.
        reports().push({ ...reports()[0], id: '0f000000-0000-4000-8000-000000000001', organization_id: OTHER_ORG, words: 'not here' });
        const page = await readMyReports(ORG, ME.id, { after: null });
        expect(page.supportMine.map((r) => r.id)).toEqual([b, a]);
        expect(page.supportMine.map((r) => r.words)).toEqual(['second', 'first']);
        expect(page.supportMineMeta).toMatchObject({ cap: MY_REPORTS_PAGE, returned: 2, saturated: false });
        expect(page.supportMineNext).toBeNull();
    });

    it('a row carries what the list draws and nothing of the envelope but the build', async () => {
        const id = await file(ME, 'x');
        const [r] = (await readMyReports(ORG, ME.id, { after: null })).supportMine;
        expect(r).toEqual({
            id, kind: 'bug', words: 'x', screen: row(id).screen, build: '16.0.0', state: 'with_org', stateWords: null, blocking: false,
            creditOk: false, merged: false, untouched: true, valveOpen: false, lastMovedAt: row(id).last_moved_at, createdAt: row(id).created_at, closedAt: null,
            closedBy: null, fixedIn: null, alreadyIn: false, namedOn: null, canAnswer: false, answered: false, hasFrame: false,
        });
    });

    it('The valve reads open only while the report is untouched and offered', async () => {
        const id = await file(ME, 'waiting');
        row(id).valve_offered_at = '2026-11-08T13:00:00.000Z';
        expect((await readMyReports(ORG, ME.id, { after: null })).supportMine[0]).toMatchObject({ untouched: true, valveOpen: true });
        expect(await readSupportReport(ORG, ME, id)).toMatchObject({ untouched: true, valveOpen: true });
        row(id).last_moved_at = '2026-11-08T14:00:00.000Z';
        expect((await readMyReports(ORG, ME.id, { after: null })).supportMine[0]).toMatchObject({ untouched: false, valveOpen: false });
        expect(await readSupportReport(ORG, ME, id)).toMatchObject({ untouched: false, valveOpen: false });
    });

    it('The valve stays shut to a reporter who has left or been deleted, as go_direct refuses them', async () => {
        const id = await file(ME, 'waiting');
        row(id).valve_offered_at = '2026-11-08T13:00:00.000Z';
        const me = world.tables.users.find((u) => u.organization_id === ORG && u.id === ME.id) as Record<string, unknown>;
        const valve = async () => ({
            mine: (await readMyReports(ORG, ME.id, { after: null })).supportMine[0].valveOpen,
            own: (await readSupportReport(ORG, ME, id))?.valveOpen,
            triage: (await readSupportReport(ORG, TRIAGER, id))?.valveOpen,
        });
        expect(await valve()).toEqual({ mine: true, own: true, triage: true });
        me.departed_at = '2026-11-08T15:00:00.000Z';
        expect(await valve()).toEqual({ mine: false, own: false, triage: false });
        me.departed_at = null;
        me.deleted_at = '2026-11-08T15:00:00.000Z';
        expect(await valve()).toEqual({ mine: false, own: false, triage: false });
        me.deleted_at = null;
        // Strict: a reporter read that fails is the subset's 500, never a quiet shut door.
        world.faults['users:select'] = { code: '08006', message: 'gone' };
        await expect(readMyReports(ORG, ME.id, { after: null })).rejects.toThrow(/the reporter/);
    });

    it('a report the org has moved is no longer untouched', async () => {
        const id = await file(ME, 'x');
        row(id).last_moved_at = new Date(T0 + 99 * 60 * 60_000).toISOString();
        expect((await readMyReports(ORG, ME.id, { after: null })).supportMine[0].untouched).toBe(false);
    });

    it('pages at 50 by last movement, the cursor reading the rest', async () => {
        for (let i = 0; i < MY_REPORTS_PAGE + 1; i++) await file(ME, `r${i}`);
        const first = await readMyReports(ORG, ME.id, { after: null });
        expect(first.supportMine).toHaveLength(MY_REPORTS_PAGE);
        expect(first.supportMineMeta.saturated).toBe(true);
        expect(decodeKeyset(first.supportMineNext)).toEqual({ at: first.supportMine[MY_REPORTS_PAGE - 1].lastMovedAt, id: first.supportMine[MY_REPORTS_PAGE - 1].id });
        const rest = await readMyReports(ORG, ME.id, { after: first.supportMineNext });
        expect(rest.supportMine.map((r) => r.words)).toEqual(['r0']);
    });

    it('a read that fails throws, never an empty list', async () => {
        await file(ME, 'x');
        world.faults['support_reports:select'] = { code: 'XX000', message: 'down' };
        await expect(readMyReports(ORG, ME.id, { after: null })).rejects.toThrow(/your reports/);
    });
});

describe('a merged child reads its parent\'s state', () => {
    it("the parent's state, words and close, never its id or words; a chain to its root", async () => {
        const root = await file(YOU, 'the one the org answered');
        const middle = await file(TRIAGER, 'merged first');
        const mine = await file(ME, 'my words');
        Object.assign(row(root), { state: 'answered', state_words: 'Known, fixed in the next build', closed_at: '2026-11-08T20:00:00.000Z' });
        Object.assign(row(middle), { merged_into: root, state: 'with_org' });
        Object.assign(row(mine), { merged_into: middle });
        const [r] = (await readMyReports(ORG, ME.id, { after: null })).supportMine;
        expect(r).toMatchObject({ id: mine, words: 'my words', state: 'answered', stateWords: 'Known, fixed in the next build', closedAt: '2026-11-08T20:00:00.000Z', merged: true, untouched: false });
        expect(JSON.stringify(r)).not.toContain(root);
        expect(JSON.stringify(r)).not.toContain('the one the org answered');
        const detail = await readSupportReport(ORG, ME, mine);
        expect(detail).toMatchObject({ state: 'answered', stateWords: 'Known, fixed in the next build', merged: true });
    });

    it("a parent outside the org is never read: the child keeps its own state", async () => {
        const theirs = await file(STRANGER, 'theirs', OTHER_ORG);
        Object.assign(row(theirs), { state: 'answered', state_words: 'Their words' });
        const mine = await file(ME, 'mine');
        Object.assign(row(mine), { merged_into: theirs });
        const [r] = (await readMyReports(ORG, ME.id, { after: null })).supportMine;
        expect(r).toMatchObject({ state: 'with_org', stateWords: null, merged: true });
    });
});

describe('support_report: the reporter, or a triage holder who is not a Client; anyone else the one not found', () => {
    it('the reporter reads their own, without the triage fields', async () => {
        const id = await file(ME, 'x');
        const d = await readSupportReport(ORG, ME, id);
        expect(d).toMatchObject({ id, words: 'x', readAs: 'reporter', state: 'with_org' });
        expect(d?.triage).toBeUndefined();
    });

    it("another member's id answers not found", async () => {
        const id = await file(ME, 'x');
        expect(await readSupportReport(ORG, YOU, id)).toBeNull();
    });

    it('a triage holder reads it with the reporter, lane and witness count', async () => {
        const id = await file(ME, 'x');
        expect(await readSupportReport(ORG, TRIAGER, id)).toMatchObject({ readAs: 'triage', triage: { reporterId: 11, lane: row(id).lane, witnessCount: 1 } });
    });

    it('a Client holding support:triage is refused by the role id; a Client role that cannot be placed refuses too', async () => {
        const id = await file(ME, 'x');
        expect(await readSupportReport(ORG, CLIENT_TRIAGER, id)).toBeNull();
        world.clientRole.set(ORG, null);
        expect(await readSupportReport(ORG, TRIAGER, id)).toBeNull();
    });

    it("another org's id is not there, even to its own triage holder", async () => {
        const theirs = await file(STRANGER, 'theirs', OTHER_ORG);
        expect(await readSupportReport(ORG, TRIAGER, theirs)).toBeNull();
        expect(await readSupportReport(OTHER_ORG, STRANGER, theirs)).toMatchObject({ id: theirs });
    });

    it('a billing ask is never read here', async () => {
        const id = await file(ME, 'x');
        Object.assign(row(id), { kind: 'billing' });
        expect(await readSupportReport(ORG, TRIAGER, id)).toBeNull();
        expect((await readMyReports(ORG, ME.id, { after: null })).supportMine).toEqual([]);
    });

    it('the envelope leaves rebuilt: a key that is not one of the nine lines never rides out', async () => {
        const id = await file(ME, 'x');
        row(id).envelope = { ...(row(id).envelope as object), secret: 'k', role: { name: 'Responder', onDuty: true, clearance: null, token: 'z' } };
        const d = await readSupportReport(ORG, ME, id);
        expect(JSON.stringify(d?.envelope)).not.toMatch(/secret|token/);
        expect(d?.envelope?.role).toEqual({ name: 'Responder', clearance: null, onDuty: true });
    });
});
