// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';

// =============================================================================
// support_triage, Member reports' three lanes (lib/db/support/queue.ts)
// =============================================================================
// The REAL reader over the support fake: each lane its own open reports of the org (never billing, escalated, closed, merged or
// another org's), oldest first, 50 a page under the 1,000 cut with a ListMeta, own-org witnesses folded onto the root, the help
// answer flag, and the console line rebuilt through the envelope's allowlist. A failed read throws. The gates are
// tests/supportSubsets.test.ts's.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));

const { resetSupportWorld, seedUser, world, ORG, OTHER_ORG } = await import('./fixtures/supportDb');
const { readTriageLanes, TRIAGE_PAGE } = await import('../lib/db/support/queue');
const { HELP_ANSWER_ENTRIES } = await import('../lib/help/answerIds');

type Row = Record<string, unknown>;
const T0 = Date.parse('2026-11-09T12:00:00.000Z');
let tick = 0;
function seedReport(over: Row = {}): Row {
    const at = new Date(T0 - 86_400_000 + (tick++) * 1000).toISOString();
    const row: Row = {
        id: randomUUID(), organization_id: ORG, kind: 'bug', reporter_id: 11, portal_user_id: null, screen: 'fleet', words: 'It broke',
        what_instead: null, blocking: false, envelope: null, frame_path: null, lane: 'app', state: 'with_org', state_words: null,
        witness_count: 1, merged_into: null, escalated_at: null, valve_offered_at: null, billing_kind: null, last_moved_at: at, created_at: at, ...over,
    };
    world.tables.support_reports.push(row);
    return row;
}
const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

beforeEach(() => { resetSupportWorld(); tick = 0; });

describe('the three lanes', () => {
    it('each lane holds its open reports of the org only, oldest first', async () => {
        const app1 = seedReport();
        const ours = seedReport({ lane: 'ours' });
        const ask = seedReport({ kind: 'ask', lane: 'ask', what_instead: 'A spreadsheet' });
        const app2 = seedReport();
        seedReport({ state: 'with_platform', escalated_at: new Date(T0).toISOString() });
        seedReport({ state: 'answered', state_words: 'Done' });
        seedReport({ merged_into: app1.id });
        seedReport({ organization_id: OTHER_ORG, reporter_id: 41 });
        seedReport({ kind: 'billing', reporter_id: null, portal_user_id: randomUUID(), billing_kind: 'charge', lane: null });
        const { supportTriage } = await readTriageLanes(ORG, { lane: null, after: null }, { id: 31, permissions: ['support:triage'] });
        expect(ids(supportTriage.app!.rows)).toEqual([app1.id, app2.id]);
        expect(ids(supportTriage.ours!.rows)).toEqual([ours.id]);
        expect(ids(supportTriage.ask!.rows)).toEqual([ask.id]);
        expect(supportTriage.ask!.rows[0]).toMatchObject({ kind: 'ask', whatInstead: 'A spreadsheet' });
        expect(supportTriage.app!.meta).toMatchObject({ cap: TRIAGE_PAGE, returned: 2, saturated: false });
    });

    it('own-org witnesses: the presses and the members of every report merged into the root', async () => {
        const root = seedReport({ witness_count: 2 });
        seedReport({ merged_into: root.id, reporter_id: 13, witness_count: 1 });
        seedReport({ merged_into: root.id, reporter_id: 11, witness_count: 3 });
        const [row] = (await readTriageLanes(ORG, { lane: 'app', after: null }, { id: 31, permissions: ['support:triage'] })).supportTriage.app!.rows;
        expect(row).toMatchObject({ witnesses: 6, witnessMembers: 2, witnessIds: [11, 13], mergedCount: 2 });
    });

    it('flags a help answer for the screen, and draws the newest console line through the allowlist', async () => {
        const screen = HELP_ANSWER_ENTRIES[0].screens[0];
        // The line goes to a triager the reporter's recorded reach covers (tests/supportEnvelopeReach.test.ts holds the rule).
        seedUser({ id: 31 });
        seedReport({ screen, envelope: { console: ['first', 'GET /api/x 403 for ops@example.org'] }, frame_reach: { permissions: ['support:triage'], clearance: 0, markers: [] } });
        seedReport({ screen: null });
        const rows = (await readTriageLanes(ORG, { lane: 'app', after: null }, { id: 31, permissions: ['support:triage'] })).supportTriage.app!.rows;
        expect(rows[0].helpAnswerId).toBe(HELP_ANSWER_ENTRIES[0].id);
        expect(rows[1].helpAnswerId).toBeNull();
        expect(rows[0].consoleLine).toContain('GET /api/x 403');
        expect(rows[0].consoleLine).not.toContain('ops@example.org');
        expect(rows[1].consoleLine).toBeNull();
    });

    it('pages at 50 by (created_at, id): the next page from the cursor, nothing twice, nothing missed', async () => {
        const all = Array.from({ length: TRIAGE_PAGE + 3 }, () => seedReport());
        const first = (await readTriageLanes(ORG, { lane: 'app', after: null }, { id: 31, permissions: ['support:triage'] })).supportTriage.app!;
        expect(first.rows).toHaveLength(TRIAGE_PAGE);
        expect(first.meta.saturated).toBe(true);
        expect(first.next).not.toBeNull();
        const second = (await readTriageLanes(ORG, { lane: 'app', after: first.next }, { id: 31, permissions: ['support:triage'] })).supportTriage.app!;
        expect([...ids(first.rows), ...ids(second.rows)]).toEqual(ids(all as Array<{ id: string }>));
        expect(second.next).toBeNull();
    });

    it('a failed read throws (never an empty lane); a cursor without its lane is refused', async () => {
        seedReport();
        world.faults['support_reports:select'] = { code: '08006', message: 'gone' };
        await expect(readTriageLanes(ORG, { lane: 'app', after: null }, { id: 31, permissions: ['support:triage'] })).rejects.toThrow();
        await expect(readTriageLanes(ORG, { lane: null, after: 'abc' }, { id: 31, permissions: ['support:triage'] })).rejects.toThrow();
    });
});

// Each row carries its own reporter's name and picture, read in the org for that page's reporters, so a Client reporter is named
// on their report while Clients stay off every roster; a deleted reporter carries nothing.
describe("the reporter's own display fields on their row", () => {
    it('a Client reporter is named on their report; a deleted reporter and another org\'s member are not', async () => {
        const { seedUser } = await import('./fixtures/supportDb');
        seedUser({ id: 11, roleName: 'Client' });
        Object.assign(world.tables.users[world.tables.users.length - 1], { name: 'sparrow_rsi', display_name: 'Sparrow', avatar_url: 'https://cdn.example/a.png' });
        seedUser({ id: 12, deletedAt: new Date(T0).toISOString() });
        Object.assign(world.tables.users[world.tables.users.length - 1], { name: 'Gone' });
        seedUser({ id: 13, org: OTHER_ORG });
        Object.assign(world.tables.users[world.tables.users.length - 1], { name: 'Elsewhere' });
        const client = seedReport({ reporter_id: 11 });
        const gone = seedReport({ reporter_id: 12 });
        const { supportTriage } = await readTriageLanes(ORG, { lane: 'app', after: null }, { id: 31, permissions: ['support:triage'] });
        const byId = new Map(supportTriage.app!.rows.map((r) => [r.id, r]));
        expect(byId.get(client.id as string)?.reporter).toEqual({ id: 11, name: 'Sparrow', avatarUrl: 'https://cdn.example/a.png' });
        expect(byId.get(gone.id as string)?.reporter).toBeNull();
        const usersRead = world.calls.find((c) => c.table === 'users' && c.verb === 'select');
        expect(usersRead?.filters).toEqual(expect.arrayContaining([`organization_id=eq.${ORG}`, 'id=in.(11,12)']));
    });
});
