// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// Help and feedback, the drawn pieces left (2/2): the reporter's credit after filing, the line a credited report is named on,
// and My reports' "you've voiced N things". Over tests/fixtures/supportDb.ts.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));

const { resetSupportWorld, seedUser, world, reports, events, ORG, OTHER_ORG } = await import('./fixtures/supportDb');
const { supportActions } = await import('../api/actions/support');
const { fullPermissionMap, CLIENT_DENIED_ACTIONS } = await import('../api/services');
const { readMyReports } = await import('../lib/db/support/mine');
const { MY_VOICED_SHOWN } = await import('../lib/support/myReports');
const { encodeKeyset } = await import('../lib/intelReads');

const T0 = Date.parse('2026-11-22T12:00:00.000Z');
let n = 0;
const uuid = (p: string) => `${p}0000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

function thread(o: { kind?: 'fault' | 'ask'; state?: string; title?: string | null; build?: string | null; line?: string | null } = {}): string {
    const id = uuid('7');
    world.tables.support_threads.push({
        id, kind: o.kind ?? 'fault', fingerprint: null, title: o.title === undefined ? 'Recurring op draws twice' : o.title,
        state: o.state ?? 'reproduced', fixed_in_build: o.build ?? null, release_line: o.line ?? null, roadmap_item_id: null, size: null,
        votable: true, blocking: false, org_count: 1, voice_orgs: 0, voice_members: 0, help_answer_id: null,
        created_at: new Date(T0 - 86_400_000).toISOString(), updated_at: new Date(T0).toISOString(),
    });
    return id;
}
function report(o: { reporter?: number; org?: string; kind?: 'bug' | 'ask'; state?: string; threadId?: string | null; credit?: boolean } = {}): string {
    const id = uuid('8');
    const at = new Date(T0 - 3_600_000 + n).toISOString();
    reports().push({
        id, organization_id: o.org ?? ORG, kind: o.kind ?? 'bug', reporter_id: o.reporter ?? 11, portal_user_id: null, screen: 'dispatch', words: `Words ${n}`,
        what_instead: null, blocking: false, envelope: { struck: [] }, frame_sent: false, lane: o.kind === 'ask' ? 'ask' : 'app', state: o.state ?? 'with_org',
        state_words: null, credit_ok: o.credit === true, fingerprint: null, witness_count: 1, merged_into: null, thread_id: o.threadId ?? null, origin: 'org',
        escalated_at: null, escalated_by: null, question: null, answer: null, answered_at: null, valve_offered_at: null, billing_kind: null,
        billing_invoices: [], checklist: null, last_moved_at: at, closed_at: null, created_at: at,
    });
    return id;
}
const voiceRow = (userId: number, threadId: string, ms: number, org = ORG) =>
    world.tables.support_voices.push({ organization_id: org, user_id: userId, thread_id: threadId, month: '2026-11-01', created_at: new Date(ms).toISOString() });

const rowOf = (id: string) => reports().find((r) => r.id === id) as Record<string, unknown>;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(T0));
    n = 0;
    resetSupportWorld();
    for (const id of [11, 12, 13]) seedUser({ id });
    seedUser({ id: 21, org: OTHER_ORG });
});
afterEach(() => { vi.useRealTimers(); });


describe('My reports: the line a credited report is named on', () => {
    it('names the line of a credited report whose fix or ship names one, and nothing otherwise', async () => {
        const fixedWithLine = thread({ state: 'fixed', build: '16.0.1', line: 'open-reports' });
        const fixedNoLine = thread({ state: 'fixed', build: '16.0.1', line: 'Fixed in the build after next' });
        const shipped = thread({ kind: 'ask', state: 'shipped', line: 'Open-Reports' });
        const a = report({ state: 'fixed', threadId: fixedWithLine, credit: true });
        const b = report({ state: 'fixed', threadId: fixedWithLine, credit: false });
        const c = report({ state: 'fixed', threadId: fixedNoLine, credit: true });
        const d = report({ kind: 'ask', state: 'shipped', threadId: shipped, credit: true });
        const page = await readMyReports(ORG, 11, { after: null });
        const of = (id: string) => page.supportMine.find((r) => r.id === id);
        expect(of(a)?.namedOn).toBe('open-reports');
        expect(of(a)?.fixedIn).toBe('16.0.1');
        expect(of(b)?.namedOn).toBeNull();
        expect(of(c)?.namedOn).toBeNull();
        expect(of(d)?.namedOn).toBe('open-reports');
        expect(of(d)?.fixedIn).toBeNull();
    });
});

describe("My reports: what the member backed (26s, \"you've voiced N things\")", () => {
    it('counts and lists their own voices with each card\'s state, newest first, and nobody else\'s', async () => {
        const fault = thread({ state: 'fixed', build: '16.0.2', title: 'Recurring op draws twice' });
        const ask = thread({ kind: 'ask', state: 'on_roadmap', title: 'Minimum stock levels' });
        const other = thread({ kind: 'ask', state: 'considering', title: 'Someone else backed this' });
        voiceRow(11, fault, T0 - 2000);
        voiceRow(11, ask, T0 - 1000);
        voiceRow(13, other, T0);                 // another member here
        voiceRow(11, other, T0, OTHER_ORG);      // the same member id in another org
        const page = await readMyReports(ORG, 11, { after: null });
        expect(page.supportVoiced).toEqual({
            count: 2,
            items: [
                { threadId: ask, kind: 'ask', title: 'Minimum stock levels', state: 'on_roadmap', fixedIn: null },
                { threadId: fault, kind: 'fault', title: 'Recurring op draws twice', state: 'fixed', fixedIn: '16.0.2' },
            ],
        });
    });

    it('says none while they back nothing, and a voice taken back is gone', async () => {
        const ask = thread({ kind: 'ask', state: 'considering' });
        expect((await readMyReports(ORG, 11, { after: null })).supportVoiced).toEqual({ count: 0, items: [] });
        voiceRow(11, ask, T0);
        expect((await readMyReports(ORG, 11, { after: null })).supportVoiced?.count).toBe(1);
        world.tables.support_voices = [];
        expect((await readMyReports(ORG, 11, { after: null })).supportVoiced).toEqual({ count: 0, items: [] });
    });

    it('lists the newest it shows and counts every one; a later page carries none', async () => {
        for (let i = 0; i < MY_VOICED_SHOWN + 3; i++) voiceRow(11, thread({ kind: 'ask', state: 'on_roadmap', title: `Card ${i}` }), T0 - 10_000 + i);
        const page = await readMyReports(ORG, 11, { after: null });
        expect(page.supportVoiced?.count).toBe(MY_VOICED_SHOWN + 3);
        expect(page.supportVoiced?.items).toHaveLength(MY_VOICED_SHOWN);
        expect(page.supportVoiced?.items[0].title).toBe(`Card ${MY_VOICED_SHOWN + 2}`);
        const later = await readMyReports(ORG, 11, { after: encodeKeyset({ at: new Date(T0).toISOString(), id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }) });
        expect(later.supportVoiced).toBeNull();
    });

    it('throws rather than drop a voice whose card does not read', async () => {
        voiceRow(11, '70000000-0000-4000-8000-0000000000ff', T0);
        await expect(readMyReports(ORG, 11, { after: null })).rejects.toThrow(/a card you backed/);
    });
});
