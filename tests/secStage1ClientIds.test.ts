import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The ids a client sends, as the database layer reads and writes them. Each writer runs against a PostgREST-shaped fake
// holding two orgs, A (the caller's) and B.
//   - another org's id and a missing id get the SAME answer (status and words: the one 404), and nothing of B's changes;
//   - a write answers success only when it matched a row of the caller's org, and nothing is signalled or notified otherwise;
//   - a child row's parent is checked against the parent narrower than the org (a phase in ITS operation, a position in its
//     operation), before anything is written;
//   - the hero card and link preview saves store only the keys they have.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
// A lead named is asked whether they hold the system Client role (assertNoClientResponders), which needs the org's Client role
// placed; this world holds no roles, so the read answers it (id 99: nobody here is on it).
vi.mock('../lib/db/common.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return { ...actual, getSystemRoles: async (org: string) => ({ ...(await actual.getSystemRoles(org)), client: { id: 99, name: 'Client' } }) };
});

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import {
    revokeCommendation, deleteUnitPost, updateHeroCardConfig, updateOpenGraphConfig,
    updateSecurityClearance, updateLimitingMarker, updateServiceType, deleteServiceType, updateAnnouncement, deleteAnnouncement,
    updateSpecializationTag, updateCommendation, deleteCommendation, updateExternalTool, reorderExternalTool, deleteExternalTool,
} from '../lib/db/system';
import { setLeadResponder, deleteServiceRequest, createAdHocServiceRequest, SERVICE_TYPE_UNKNOWN_WORDS } from '../lib/db/requests';
import { cancelMotion } from '../lib/db/government/legislation';
import {
    addScheduleEntry, updateScheduleEntry, addOperationTask, updateOperationTask, addCommandNode, updateCommandNode,
    PHASE_NOT_ON_OPERATION_WORDS, NODE_NOT_ON_OPERATION_WORDS,
} from '../lib/db/ops';
import { RECORD_GONE_WORDS } from '../lib/db/recordGone';
import { NOTICE_KINDS } from '../lib/orgNotices';
import { RenderableDenial } from '../lib/errors';
import { capturedRealtimeSignals, resetRealtimeCapture } from './helpers/realtimeCapture';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const OP_A = 'aaaaaaaa-00ae-4000-8111-000000000070';
const OP_A2 = 'aaaaaaaa-00ae-4000-8111-000000000071';
const OP_B = 'bbbbbbbb-00ae-4000-8111-000000000070';
const POST_A = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const POST_B = 'bbbbbbbb-0000-4000-8000-0000000000b1';
const POST_NONE = 'cccccccc-0000-4000-8000-0000000000c1';
const NOTICE_A = 'aaaaaaaa-0000-4000-8000-0000000000e1';
const NOTICE_B = 'bbbbbbbb-0000-4000-8000-0000000000e1';
const NOTICE_NONE = 'cccccccc-0000-4000-8000-0000000000e1';
const ADMIN_A = 11;
const MEMBER_A = 12;
const MEMBER_B = 21;
const MISSING = 987654;

const seed = (): Record<string, Row[]> => ({
    organizations: [{ id: A, name: 'A', slug: 'a', features: {}, owner_id: null }, { id: B, name: 'B', slug: 'b', features: {}, owner_id: null }],
    users: [
        { id: ADMIN_A, organization_id: A, name: 'Admin A', role_id: 1, deleted_at: null },
        { id: MEMBER_A, organization_id: A, name: 'Member A', role_id: 1, deleted_at: null },
        { id: MEMBER_B, organization_id: B, name: 'Member B', role_id: 2, deleted_at: null },
    ],
    commendations: [{ id: 501, organization_id: A, name: 'Valour', reputation_value: 5 }, { id: 601, organization_id: B, name: 'Grit', reputation_value: 5 }],
    user_commendations: [
        { id: 1001, user_id: MEMBER_A, commendation_id: 501, reason: 'r', awarded_by: ADMIN_A },
        { id: 2001, user_id: MEMBER_B, commendation_id: 601, reason: 'r', awarded_by: MEMBER_B },
    ],
    units: [{ id: 71, organization_id: A, name: 'Unit A', leader_id: null }, { id: 81, organization_id: B, name: 'Unit B', leader_id: null }],
    unit_posts: [
        { id: POST_A, unit_id: 71, author_id: MEMBER_A, content: 'a' },
        { id: POST_B, unit_id: 81, author_id: MEMBER_B, content: 'b' },
    ],
    security_clearances: [{ id: 31, organization_id: A, name: 'A1', level: 1 }, { id: 41, organization_id: B, name: 'B1', level: 1 }],
    security_limiting_markers: [{ id: 32, organization_id: A, name: 'MA', code: 'MA' }, { id: 42, organization_id: B, name: 'MB', code: 'MB' }],
    service_types: [{ id: 33, organization_id: A, name: 'Medical' }, { id: 43, organization_id: B, name: 'Bounty' }],
    specialization_tags: [{ id: 34, organization_id: A, name: 'SA' }, { id: 44, organization_id: B, name: 'SB' }],
    external_tools: [{ id: 35, organization_id: A, title: 'TA', sort_order: 0 }, { id: 45, organization_id: B, title: 'TB', sort_order: 0 }],
    announcements: [{ id: NOTICE_A, organization_id: A, title: 'NA', body: 'x' }, { id: NOTICE_B, organization_id: B, title: 'NB', body: 'x' }],
    service_requests: [
        { id: 'SR-A', organization_id: A, client_id: MEMBER_A, service_type: 'Medical', status: 'Submitted', lead_responder_id: null },
        { id: 'SR-B', organization_id: B, client_id: MEMBER_B, service_type: 'Bounty', status: 'Submitted', lead_responder_id: null },
    ],
    government_motions: [
        { id: 36, organization_id: A, title: 'Open A', status: 'Open' },
        { id: 37, organization_id: A, title: 'Settled A', status: 'Cancelled' },
        { id: 46, organization_id: B, title: 'Open B', status: 'Open' },
    ],
    operations: [{ id: OP_A, organization_id: A }, { id: OP_A2, organization_id: A }, { id: OP_B, organization_id: B }],
    operation_phases: [{ id: 1101, operation_id: OP_A, name: 'P1' }, { id: 1102, operation_id: OP_A2, name: 'Other op' }, { id: 1201, operation_id: OP_B, name: 'B1' }],
    operation_command_nodes: [{ id: 1301, operation_id: OP_A, label: 'Lead' }, { id: 1302, operation_id: OP_A, label: 'Wing' }, { id: 1401, operation_id: OP_B, label: 'B lead' }],
    operation_schedule_entries: [{ id: 1501, operation_id: OP_A, label: 'Muster', phase_id: null }],
    operation_tasks: [{ id: 1601, operation_id: OP_A, title: 'Scout', phase_id: null }],
    settings: [],
    notifications: [],
    status_history: [],
});

beforeEach(() => {
    h.world = makeWorld(seed());
    resetRealtimeCapture();
});

type Answer = 'ok' | { status: number; words: string };
const answer = (p: Promise<unknown>): Promise<Answer> => p.then(() => 'ok' as const, (e: unknown) => ({
    status: e instanceof RenderableDenial ? e.httpStatus : 500,
    words: (e as Error).message,
}));
const GONE: Answer = { status: 404, words: RECORD_GONE_WORDS };
const row = (table: string, id: unknown) => (h.world.tables[table] ?? []).find((r) => String(r.id) === String(id));
const snapshot = (table: string, id: unknown) => JSON.stringify(row(table, id) ?? null);
const signals = () => capturedRealtimeSignals().length;
/** The table reads as it is until a delete on it is evaluated, which then finds nothing: another writer took the row first. */
const losesTheRace = (table: string) => {
    const rows = h.world.tables[table];
    Object.defineProperty(h.world.tables, table, {
        configurable: true,
        get: () => (h.world.requests.some((r) => r.table === table && r.calls.some((c) => c[0] === 'delete')) ? [] : rows),
        set: () => undefined,
    });
};

describe('withdrawing an award and deleting a unit post: another org\'s id reads as missing', () => {
    it('an award: B\'s id, a missing id and a numeric string get the one 404; B\'s award stays; A\'s own is withdrawn', async () => {
        const foreign = await answer(revokeCommendation(2001, A, ADMIN_A));
        const missing = await answer(revokeCommendation(MISSING, A, ADMIN_A));
        const asString = await answer(revokeCommendation('2001' as unknown as number, A, ADMIN_A));
        expect(foreign).toEqual(GONE);
        expect(missing).toEqual(foreign);
        expect(asString).toEqual(foreign);
        expect(row('user_commendations', 2001)).toBeDefined();
        expect(signals()).toBe(0);
        expect(await answer(revokeCommendation(1001, A, ADMIN_A))).toBe('ok');
        expect(row('user_commendations', 1001)).toBeUndefined();
    });

    it('an award withdrawn twice: the second answers the one 404, never a success', async () => {
        expect(await answer(revokeCommendation(1001, A, ADMIN_A))).toBe('ok');
        expect(await answer(revokeCommendation(1001, A, ADMIN_A))).toEqual(GONE);
    });

    it('an award id is a positive integer and nothing else: A\'s own sent as a string or in a list is the one 404, and stays', async () => {
        expect(await answer(revokeCommendation('1001' as unknown as number, A, ADMIN_A))).toEqual(GONE);
        expect(await answer(revokeCommendation([1001] as unknown as number, A, ADMIN_A))).toEqual(GONE);
        expect(row('user_commendations', 1001)).toBeDefined();
    });

    it('a withdraw or a post delete that lost the race (the row went between the read and the delete): the one 404, nothing signalled', async () => {
        losesTheRace('user_commendations');
        expect(await answer(revokeCommendation(1001, A, ADMIN_A))).toEqual(GONE);
        losesTheRace('unit_posts');
        expect(await answer(deleteUnitPost(POST_A, A, MEMBER_A, false))).toEqual(GONE);
        expect(signals()).toBe(0);
    });

    it('a post: B\'s, a missing one and a value that is not a uuid get the one 404, with no function name in the words; A\'s own is deleted', async () => {
        const foreign = await answer(deleteUnitPost(POST_B, A, ADMIN_A, true));
        expect(foreign).toEqual(GONE);
        expect(await answer(deleteUnitPost(POST_NONE, A, ADMIN_A, true))).toEqual(foreign);
        expect(await answer(deleteUnitPost('1' as string, A, ADMIN_A, true))).toEqual(foreign);
        expect(await answer(deleteUnitPost([POST_B] as unknown as string, A, ADMIN_A, true))).toEqual(foreign);
        expect(row('unit_posts', POST_B)).toBeDefined();
        expect(await answer(deleteUnitPost(POST_A, A, MEMBER_A, false))).toBe('ok');
        expect(row('unit_posts', POST_A)).toBeUndefined();
    });
});

describe('the hero card and link preview saves store only their own keys (LOW 3)', () => {
    it('the hero card: a key it does not have (B\'s page ids among them) is not stored', async () => {
        await updateHeroCardConfig({ title: 'Hello', subtitle: 'There', featuredPageIds: ['bbbbbbbb-0000-4000-8000-000000000f01'], extra: { x: 1 } }, A);
        const stored = h.world.tables.settings.find((s) => s.organization_id === A && s.key === 'heroCardConfig')!.value as Record<string, unknown>;
        expect(Object.keys(stored).sort()).toEqual(['backgroundImageUrl', 'discordUrl', 'organizationUrl', 'subtitle', 'title']);
        expect(stored.title).toBe('Hello');
    });

    it('a text key sent as something other than text is left out', async () => {
        await updateHeroCardConfig({ title: ['x'], subtitle: { y: 1 } }, A);
        const stored = h.world.tables.settings.find((s) => s.organization_id === A && s.key === 'heroCardConfig')!.value as Record<string, unknown>;
        expect(stored.title).toBeUndefined();
        expect(stored.subtitle).toBeUndefined();
    });

    it('the link preview: its own keys kept (keywords and the card size among them), any other dropped', async () => {
        await updateOpenGraphConfig({ title: 'T', description: 'D', keywords: 'k', twitterCard: 'summary', featuredPageIds: ['x'], startHerePageId: 'y' }, A);
        const stored = h.world.tables.settings.find((s) => s.organization_id === A && s.key === 'openGraphConfig')!.value as Record<string, unknown>;
        expect(stored).toMatchObject({ title: 'T', description: 'D', keywords: 'k', twitterCard: 'summary' });
        expect(stored.featuredPageIds).toBeUndefined();
        expect(stored.startHerePageId).toBeUndefined();
    });
});

describe('edits and deletes answer success only for a row of this org (LOW 4, the 18 audit-only cells)', () => {
    const cases: Array<{ name: string; table: string; own: number | string; foreign: number | string; missing: number | string; run: (id: never) => Promise<unknown> }> = [
        { name: 'admin:update_clearance', table: 'security_clearances', own: 31, foreign: 41, missing: MISSING, run: (id) => updateSecurityClearance(id, 'N', 'D', A) },
        { name: 'admin:update_marker', table: 'security_limiting_markers', own: 32, foreign: 42, missing: MISSING, run: (id) => updateLimitingMarker(id, 'N', 'C', 'D', false, A) },
        { name: 'admin:update_service_type', table: 'service_types', own: 33, foreign: 43, missing: MISSING, run: (id) => updateServiceType({ id, name: 'N' }, A) },
        { name: 'admin:delete_service_type', table: 'service_types', own: 33, foreign: 43, missing: MISSING, run: (id) => deleteServiceType(id, A) },
        { name: 'admin:update_specialization', table: 'specialization_tags', own: 34, foreign: 44, missing: MISSING, run: (id) => updateSpecializationTag({ id, name: 'N' }, A) },
        { name: 'admin:update_commendation', table: 'commendations', own: 501, foreign: 601, missing: MISSING, run: (id) => updateCommendation({ id, name: 'N' }, A) },
        { name: 'admin:delete_commendation', table: 'commendations', own: 501, foreign: 601, missing: MISSING, run: (id) => deleteCommendation(id, A) },
        { name: 'admin:update_tool', table: 'external_tools', own: 35, foreign: 45, missing: MISSING, run: (id) => updateExternalTool({ id, title: 'N', audience: undefined }, A) },
        { name: 'admin:reorder_tool', table: 'external_tools', own: 35, foreign: 45, missing: MISSING, run: (id) => reorderExternalTool(id, 3, A) },
        { name: 'admin:delete_tool', table: 'external_tools', own: 35, foreign: 45, missing: MISSING, run: (id) => deleteExternalTool(id, A) },
        { name: 'admin:update_announcement', table: 'announcements', own: NOTICE_A, foreign: NOTICE_B, missing: NOTICE_NONE, run: (id) => updateAnnouncement({ id, title: 'N', body: 'b', type: NOTICE_KINDS[0].type, audience: ['Member'] as never }, A) },
        { name: 'admin:delete_announcement', table: 'announcements', own: NOTICE_A, foreign: NOTICE_B, missing: NOTICE_NONE, run: (id) => deleteAnnouncement(id, A) },
    ];
    for (const c of cases) {
        it(`${c.name}: B's id and a missing id get the one 404, nothing of B's changes and nothing is signalled; A's own is written`, async () => {
            if (c.table === 'commendations') h.world.tables.user_commendations = [];
            const before = snapshot(c.table, c.foreign);
            const foreign = await answer(c.run(c.foreign as never));
            const missing = await answer(c.run(c.missing as never));
            expect(foreign).toEqual(GONE);
            expect(missing).toEqual(foreign);
            expect(snapshot(c.table, c.foreign)).toBe(before);
            expect(signals()).toBe(0);
            expect(await answer(c.run(c.own as never))).toBe('ok');
            expect(signals()).toBeGreaterThan(0);
        });
    }
});

describe('requests (LOW 4 to 6)', () => {
    it('request:set_lead on B\'s request or a missing one: the one 404, no notice, no signal; on A\'s own it is set', async () => {
        const foreign = await answer(setLeadResponder('SR-B', MEMBER_A, ADMIN_A, A));
        expect(foreign).toEqual(GONE);
        expect(await answer(setLeadResponder('SR-NONE', MEMBER_A, ADMIN_A, A))).toEqual(foreign);
        expect(h.world.tables.notifications).toEqual([]);
        expect(signals()).toBe(0);
        expect(row('service_requests', 'SR-B')!.lead_responder_id).toBeNull();
        expect(await answer(setLeadResponder('SR-A', MEMBER_A, ADMIN_A, A))).toBe('ok');
        expect(row('service_requests', 'SR-A')!.lead_responder_id).toBe(MEMBER_A);
    });

    it('request:delete on B\'s request or a missing one: the one 404, B\'s stays, no delete signal', async () => {
        const foreign = await answer(deleteServiceRequest('SR-B', A));
        expect(foreign).toEqual(GONE);
        expect(await answer(deleteServiceRequest('SR-NONE', A))).toEqual(foreign);
        expect(row('service_requests', 'SR-B')).toBeDefined();
        expect(capturedRealtimeSignals().filter((s) => s.event === 'request_delete')).toEqual([]);
        expect(await answer(deleteServiceRequest('SR-A', A))).toBe('ok');
        expect(row('service_requests', 'SR-A')).toBeUndefined();
    });

    it('request:create_adhoc with B\'s service type, one no org has, or a list: refused alike, nothing filed', async () => {
        const file = (serviceType: unknown) => answer(createAdHocServiceRequest({ serviceType, location: 'L', description: 'D', urgency: 'Medium' } as never, ADMIN_A, A));
        const foreign = await file('Bounty');
        expect(foreign).toEqual({ status: 400, words: SERVICE_TYPE_UNKNOWN_WORDS });
        expect(await file('Nothing like it')).toEqual(foreign);
        expect(await file(['Medical'])).toEqual(foreign);
        expect(await file(undefined)).toEqual(foreign);
        expect(h.world.tables.service_requests.map((r) => r.id).sort()).toEqual(['SR-A', 'SR-B']);
    });
});

describe('gov:cancel_motion (LOW 4)', () => {
    it('B\'s motion and a missing one: the one 404, B\'s stays open; A\'s settled one is "already settled"; A\'s open one is cancelled', async () => {
        const foreign = await answer(cancelMotion(46, A, ADMIN_A));
        expect(foreign).toEqual(GONE);
        expect(await answer(cancelMotion(MISSING, A, ADMIN_A))).toEqual(foreign);
        expect(row('government_motions', 46)!.status).toBe('Open');
        expect(await cancelMotion(37, A, ADMIN_A)).toBeNull();
        expect(await cancelMotion(36, A, ADMIN_A)).toMatchObject({ id: 36, status: 'Cancelled' });
    });
});

describe('a child row\'s parent is this operation\'s: the phase, and a command position\'s parent', () => {
    const PHASE_GONE: Answer = { status: 404, words: PHASE_NOT_ON_OPERATION_WORDS };
    const badPhases: Array<[string, unknown]> = [['B\'s phase', 1201], ['a phase of another of A\'s operations', 1102], ['a missing phase', MISSING], ['B\'s phase as a string', '1201'], ['B\'s phase in a list', [1201]]];
    const writers: Array<{ name: string; table: string; run: (phaseId: unknown) => Promise<unknown> }> = [
        { name: 'operation:add_schedule_entry', table: 'operation_schedule_entries', run: (phaseId) => addScheduleEntry(OP_A, { label: 'Muster', phaseId }) },
        { name: 'operation:update_schedule_entry', table: 'operation_schedule_entries', run: (phaseId) => updateScheduleEntry(1501, { phaseId }, OP_A, A) },
        { name: 'operation:add_task', table: 'operation_tasks', run: (phaseId) => addOperationTask(OP_A, { title: 'Scout', phaseId }) },
        { name: 'operation:update_task', table: 'operation_tasks', run: (phaseId) => updateOperationTask(1601, { phaseId }, OP_A, A) },
    ];
    for (const w of writers) {
        it(`${w.name}: every phase not of this operation gets the one answer and nothing is written; this operation's own is stored`, async () => {
            const before = JSON.stringify(h.world.tables[w.table]);
            for (const [, phaseId] of badPhases) expect(await answer(w.run(phaseId))).toEqual(PHASE_GONE);
            expect(JSON.stringify(h.world.tables[w.table])).toBe(before);
            expect(await answer(w.run(1101))).toBe('ok');
            expect(h.world.tables[w.table].some((r) => r.phase_id === 1101)).toBe(true);
            expect(await answer(w.run(null))).toBe('ok');
        });
    }

    it('a command position\'s parent: B\'s, a missing one and itself are refused alike; this operation\'s own is stored', async () => {
        const NODE_GONE: Answer = { status: 404, words: NODE_NOT_ON_OPERATION_WORDS };
        const before = JSON.stringify(h.world.tables.operation_command_nodes);
        expect(await answer(addCommandNode(OP_A, { label: 'X', parentId: 1401 }))).toEqual(NODE_GONE);
        expect(await answer(addCommandNode(OP_A, { label: 'X', parentId: MISSING }))).toEqual(NODE_GONE);
        expect(await answer(updateCommandNode(1302, { parentId: 1401 }, OP_A, A))).toEqual(NODE_GONE);
        expect(await answer(updateCommandNode(1302, { parentId: 1302 }, OP_A, A))).toEqual(NODE_GONE);
        expect(JSON.stringify(h.world.tables.operation_command_nodes)).toBe(before);
        expect(await answer(updateCommandNode(1302, { parentId: 1301 }, OP_A, A))).toBe('ok');
        expect(row('operation_command_nodes', 1302)!.parent_id).toBe(1301);
    });
});
