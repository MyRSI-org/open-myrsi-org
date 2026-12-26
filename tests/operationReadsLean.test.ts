import { describe, it, expect, vi, beforeEach } from 'vitest';
import { gzipSync } from 'node:zlib';

// =============================================================================
// Operation reads lean. Every operation_update sends each open list tab to the by-id row (`operation_detail`,
// getOperationById), and that row read OPS_SELECT: the list's select plus up to 500 log lines with their authors, which no
// list reader draws (the log is the detail page's, read through operation:get_details). The by-id row now reads the LIST's own
// select (OPERATION_BY_ID_SELECT), so the list and its realtime patch cannot drift (read-parity), and the verdict reads (the
// board's admission, an alert's read-back) share it. operation:get_details reads its answers, its deputies and its allies'
// profiles in the children's wave.
//
// Measured (tests/helpers/statementWaves.ts over tests/helpers/fakePostgrest.ts with the select projected; 40 on the roster,
// 300 log lines, the plan's fixture):
//   operation_detail: 300,740 B json (7,036 B gzip) -> 46,679 B (1,849 B gzip); 6 statements in 4 waves, unchanged
//   operation:get_details: 15 statements in 6 waves -> 15 in 4; its answer unchanged (the log is still the detail's)
//   operation:get_alert's operation read: getOperationById (6 statements, 4 waves, the 300 KB row) -> the verdict (2, 2)
// Mutation-proved: the by-id read back on the log select turns the bytes and the read-parity red; the answers read after
// the children turns the wave count red.
// =============================================================================

type Row = Record<string, unknown>;
type Fake = { supabase: { from(t: string): unknown }; tables: Record<string, Row[]>; project: boolean };
const h = vi.hoisted(() => ({ fake: null as null | Fake, selects: [] as Array<{ table: string; cols: string }> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { heldFrom } = await import('./helpers/statementWaves');
    const from = (table: string) => {
        const b = h.fake!.supabase.from(table) as Record<string, unknown>;
        const select = b.select as (c?: string, o?: unknown) => unknown;
        b.select = (cols?: string, opts?: unknown) => { h.selects.push({ table, cols: String(cols ?? '') }); return select(cols, opts); };
        return b;
    };
    return {
        supabase: { from: heldFrom(from), rpc: async () => ({ data: null, error: null }) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
const { inWaves, waveOf } = await import('./helpers/statementWaves');
const { getOperationById, getFullOperationDetails, operationBoardVerdict, getOperations, OPS_LIST_SELECT, OPERATION_BY_ID_SELECT } = await import('../lib/db/ops');

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const OP = 'd0000000-0000-4000-8000-000000000001';
const VIEWER = { id: 5, roleId: 3, organizationId: ORG, permissions: ['operations:view', 'operations:manage', 'request:dispatch'], clearanceLevel: { level: 3 }, limitingMarkers: [], rsiHandle: 'Me', name: 'Me' };
const NP = 40, NL = 300;
const AVATAR = 'https://cdn.discordapp.com/avatars/123456789012345678/abcdefabcdefabcdefabcdefabcdef12.png';
const user = (i: number) => ({ id: 100 + i, name: `Member Name ${i}`, avatar_url: AVATAR, role_id: 2, organization_id: ORG, rank: { name: 'Lieutenant', icon_url: 'https://example.org/ranks/lt.png' } });
const opRow = (): Row => ({
    id: OP, organization_id: ORG, name: 'Operation Hammerfall', type: 'Combat', description: 'Clear the outpost and hold it for four hours.', status: 'Active', is_special: false, tracks_uec: true, total_uec: 0, total_costs: 0, clearance_level: 0, is_training: false, owner_id: 5, is_joint: false, created_at: '2026-12-01T18:00:00Z', updated_at: '2026-12-01T18:00:00Z', scheduled_start: '2026-12-01T18:00:00Z', comms_plan: [], closed_spans: [], additional_location_texts: [], payout_mode: 'equal', situation: 'x'.repeat(400), roe: 'y'.repeat(200), commander_notes: 'z'.repeat(200),
    owner: { id: 5, name: 'Me', avatar_url: null }, limiting_markers: [], unit: null, location: null, allied_orgs: [], series: null,
    participants: Array.from({ length: NP }, (_, i) => ({ operation_id: OP, user_id: 100 + i, role_requested: 'Pilot', ship_utilized: 'Gladius', attendance_status: 'present', is_ready: true, joined_at: '2026-12-01T17:00:00Z', ship_id: 12, rsvp_status: 'yes', rsvp_at: '2026-11-30T17:00:00Z', user_ship_id: null, live_status: 'ok', payout_share_percent: null, payout_paid_at: null, payout_paid_by: null, user: user(i), ship: { id: 12, name: 'Gladius', image_url: 'https://example.org/ships/gladius.png' } })),
    log: Array.from({ length: NL }, (_, i) => ({ id: i + 1, operation_id: OP, entry_type: i % 5 === 0 ? 'ORDER' : 'STATUS_CHANGE', log_entry: `Member Name ${i % NP} set personal status to Engaged at grid ${i}`, author_id: 100 + (i % NP), uec_amount: null, created_at: `2026-12-01T18:${String(i % 60).padStart(2, '0')}:00Z`, cost_category: null, cost_description: null, section: 'command', author: { id: 100 + (i % NP), name: `Member Name ${i % NP}`, avatar_url: AVATAR } })),
});

function seed() {
    const f = makeFakePostgrest() as unknown as Fake;
    f.project = true;
    f.tables.roles = ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 1, organization_id: ORG, name, is_system: true }));
    f.tables.organizations = [{ id: ORG, features: { operations: { enabled: true }, alliances: { enabled: true } } }];
    f.tables.operations = [opRow()];
    for (const t of ['operation_participants', 'operation_grants', 'operation_ship_slots', 'operation_slot_assignments', 'operation_intents', 'operation_allied_orgs', 'operation_limiting_markers', 'operation_series', 'operation_phases', 'operation_schedule_entries', 'operation_tasks', 'operation_command_nodes', 'operation_board_elements', 'operation_logistics', 'operation_aar_entries', 'operation_locations', 'org_alliances', 'alliance_terms', 'operation_deputies', 'operation_guests', 'wiki_pages', 'settings', 'users', 'permissions', 'role_permissions']) f.tables[t] ??= [];
    h.fake = f;
}

beforeEach(() => { seed(); h.selects = []; });

async function measure(run: () => Promise<unknown>) {
    await run();
    const { waves, answer } = await inWaves(run);
    const json = JSON.stringify(answer);
    return { answer: answer as Row | null, waves, statements: waves.flat().length, json: json.length, gzip: gzipSync(json).length };
}

describe('operation_detail: the by-id row reads the list select (read-parity), no log', () => {
    it('the by-id read and the list send the same select, and it embeds no log', async () => {
        // The list select and the viewer's own run grant beside each row, nothing else.
        expect(OPERATION_BY_ID_SELECT.startsWith(OPS_LIST_SELECT)).toBe(true);
        expect(OPERATION_BY_ID_SELECT.slice(OPS_LIST_SELECT.length).replace(/\s+/g, '')).toBe(',my_run:operation_grants(operation_id)');
        expect(OPERATION_BY_ID_SELECT).not.toMatch(/operation_log_entries/);
        await getOperationById(OP, VIEWER as never);
        const byId = h.selects.filter((s) => s.table === 'operations').map((s) => s.cols);
        h.selects = [];
        await getOperations(VIEWER as never);
        const list = h.selects.filter((s) => s.table === 'operations').map((s) => s.cols);
        expect(byId[0]).toBe(OPERATION_BY_ID_SELECT);
        expect(list).toContain(OPERATION_BY_ID_SELECT);
    });

    it('bytes: about 47 KB, not 300 KB, at 40 on the roster and 300 log lines; the row is still whole', async () => {
        const read = await measure(() => getOperationById(OP, VIEWER as never));
        expect(read.json).toBeLessThan(50_000);
        expect(read.answer?.log).toEqual([]);
        expect((read.answer?.participants as unknown[]).length).toBe(NP);
        expect(read.statements).toBeLessThanOrEqual(6);
        expect(read.waves.length).toBeLessThanOrEqual(4);
    });
});

describe('operation:get_details reads the log and its independent parts in one wave', () => {
    it('the answers, the deputies and the children share a wave: 6 waves to 4, the log still the detail\'s', async () => {
        const read = await measure(() => getFullOperationDetails(OP, ORG, VIEWER as never));
        const children = waveOf(read.waves, 'operation_phases');
        expect(children).toBeGreaterThan(0);
        expect(waveOf(read.waves, 'operation_intents')).toBe(children);
        // operation_grants is read twice: the viewer's flags before the verdict, the deputies in the children's wave.
        expect(read.waves[children]).toContain('operation_grants');
        expect(read.waves.length).toBe(4);
        expect((read.answer?.log as unknown[]).length).toBe(NL);
    });
});

describe('the verdict reads (board admission, an alert read back) on the same lean select', () => {
    it('one statement, the by-id select, against the by-id row\'s decoration', async () => {
        const verdict = await measure(() => operationBoardVerdict(OP, VIEWER as never));
        expect(verdict.answer).toBe('full');
        // The viewer's run grant rides the row: 1 statement, was 2 on e28651d (the grant read after the row).
        expect(verdict.statements).toBe(1);
        h.selects = [];
        await operationBoardVerdict(OP, VIEWER as never);
        expect(h.selects.filter((s) => s.table === 'operations').map((s) => s.cols)).toEqual([OPERATION_BY_ID_SELECT]);
    });
});

describe('operation_detail: who the guests are is read beside the decoration', () => {
    // A member off the staff (so the books preset is read for them) on an Active operation, warm (measure runs it once first).
    // 7 statements in 3 waves, was 8 in 5 on e28651d.
    const MEMBER = { ...VIEWER, id: 6, permissions: ['operations:view'] };
    it('the guests\' first reads ride the decoration\'s wave; the answer is the list\'s row', async () => {
        const read = await measure(() => getOperationById(OP, MEMBER as never));
        expect([read.statements, read.waves.length]).toEqual([7, 3]);
        expect(waveOf(read.waves, 'operation_grants')).toBe(-1);
        const decoration = waveOf(read.waves, 'operation_ship_slots');
        expect(waveOf(read.waves, 'roles')).toBe(decoration);
        expect(waveOf(read.waves, 'users')).toBe(decoration);
        const listed = (await getOperations(MEMBER as never)).find((o) => o.id === OP);
        // A roster member's mini user stamps its createdAt at mapping time: left out of the comparison.
        const stable = (v: unknown) => JSON.parse(JSON.stringify(v, (k, x) => (k === 'createdAt' ? undefined : x)));
        expect(stable(read.answer)).toEqual(stable(listed));
    });
});

describe('the order\'s and the debrief\'s long texts are the detail\'s alone', () => {
    const MOVED = ['roe', 'commander_notes', 'aar_summary', 'aar_lessons_learned'];
    const MOVED_KEYS = ['roe', 'commanderNotes', 'aarSummary', 'aarLessonsLearned'];
    const PAGE = 'e0000000-0000-4000-8000-0000000000aa';
    const MEMBER = { ...VIEWER, id: 6, permissions: ['operations:view'] };
    const cols = (select: string) => select.split(/[\s,()]+/);
    // The org's only links sit in the ROE and the debrief's summary.
    const linkedOnlyThere = () => {
        const row = h.fake!.tables.operations[0];
        row.roe = `Hold fire. See [[page:${PAGE}|Rules]]`;
        row.aar_summary = `Went well. See [[page:${PAGE}|Rules]]`;
        row.aar_lessons_learned = 'Bring more medpens.';
    };

    it('the row\'s select names none of the four and keeps closed_spans; the detail\'s names all four', async () => {
        for (const c of MOVED) expect(cols(OPS_LIST_SELECT), c).not.toContain(c);
        expect(cols(OPS_LIST_SELECT)).toContain('closed_spans');
        await getFullOperationDetails(OP, ORG, VIEWER as never);
        const detail = h.selects.find((s) => s.table === 'operations')!.cols;
        for (const c of MOVED) expect(cols(detail), c).toContain(c);
    });

    it('the by-id row and the list carry none of them; the detail carries each, with the links of the two that hold any', async () => {
        linkedOnlyThere();
        const byId = (await getOperationById(OP, MEMBER as never)) as unknown as Row;
        const listed = (await getOperations(MEMBER as never)).find((o) => o.id === OP) as unknown as Row;
        for (const k of MOVED_KEYS) {
            expect(byId[k], k).toBeUndefined();
            expect(listed[k], k).toBeUndefined();
        }
        expect(byId.closedSpans).toEqual([]);
        const detail = (await getFullOperationDetails(OP, ORG, MEMBER as never)) as unknown as Row & { textLinks?: Record<string, unknown> };
        expect(detail.roe).toMatch(/^Hold fire\. See \[\[/);
        expect(detail.aarSummary).toMatch(/^Went well\. See \[\[/);
        expect(detail.aarLessonsLearned).toBe('Bring more medpens.');
        expect(Object.keys(detail.textLinks ?? {}).sort()).toEqual(['aarSummary', 'roe']);
    });

    it('statements where those are the only links: the by-id read 7 in 3 (was 10 in 5 on e28651d), the list 9 in 3 (was 12 in 4), no link read', async () => {
        linkedOnlyThere();
        const byId = await measure(() => getOperationById(OP, MEMBER as never));
        expect([byId.statements, byId.waves.length]).toEqual([7, 3]);
        expect(waveOf(byId.waves, 'wiki_page_links')).toBe(-1);
        const list = await measure(() => getOperations(MEMBER as never));
        expect([list.statements, list.waves.length]).toEqual([9, 3]);
        expect(waveOf(list.waves, 'wiki_page_links')).toBe(-1);
    });
});
