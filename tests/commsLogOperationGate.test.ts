// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// An operation's comms log line reaches only a reader the operation's own read gives it to.
//   - No operations:view, no operation line (SUBSET_REQUIRED_PERMISSION.operations, the comms board, the op net's floor); the org's
//     Operations switched off, no operation line for anyone (SUBSET_REQUIRED_FEATURE.operations has no bypass); a switch that cannot
//     be read fails the page. Withheld in the query, so the page's meta vouches.
//   - A PIN operation (is_special) and a draft (Planning) only to their staff, a live deputy and their roster
//     (lib/operations/projection.ts operationVerdict, read through operationsReaderOpens).
// Every line is written through the real writer (logComms), so the net names and operation ids are the ones it stores.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeVoiceDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));

const { getCommsLog, logComms, COMMS_LOG_UNREADABLE_WORDS } = await import('../lib/db/commsLog');
const { operationVerdict, operationViewerFlags } = await import('../lib/operations/projection');
const { OperationType } = await import('../types');
const { SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE } = await import('../api/query');
const { cache } = await import('../lib/cache');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OP_LIVE, M, R, DISPATCH, seedWorld, overlay } = W;

type Viewer = { id: number; organizationId: string; roleId: number; permissions: string[]; clearanceLevel?: { level: number } };
const viewer = (id: number, permissions: string[], over: Partial<Viewer> = {}): Viewer => ({ id, organizationId: ORG, roleId: R.member, permissions, ...over });
/** request:dispatch with operations:view, no operations:manage: reads every line of the org, less the operations it may not open. */
const dispatcher = viewer(M.dispatcher, DISPATCH, { roleId: R.dispatcher });
const lineKeys = async (v: Viewer) => (await getCommsLog(ORG, v)).lines.map((l) => `${l.kind}|${l.netName}|${l.operationId ?? '-'}`);
const naming = (keys: string[], opId: string, name: string) => keys.filter((k) => k.includes(opId) || k.includes(name));

const PIN = '88888888-8888-4888-8888-888888888888';
const DRAFT = '99999999-9999-4999-8999-999999999999';
const SCHED = '66666666-6666-4666-8666-666666666666';
const CH = '123456789012345671';

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    h.db.tables.comms_log = [];
    h.db.tables.comms_log_sessions = [];
    h.db.tables.comms_discord_voice = [];
});

describe('An operation\'s lines only to a reader the operations read admits', () => {
    beforeEach(async () => {
        // A standing net's line beside the operation's: the reader keeps it whatever happens to the operation's.
        await logComms(ORG, { kind: 'joined', room: 'radio-dispatch', subjectId: M.onDuty, listen: 'talk' });
        await logComms(ORG, { kind: 'joined', room: `op-radio-${OP_LIVE}`, subjectId: M.onDuty, listen: 'talk' });
        // The op's Discord channel: its lines carry the operation's id too.
        h.db.tables.comms_nets.push(overlay({ id: 'c0c0c0c0-0000-4000-8000-00000000d1d2', organization_id: ORG, scope: 'operation', carrier: 'discord_voice', discord_channel_id: CH, operation_id: OP_LIVE, name: 'Op Nightfall' }));
        await logComms(ORG, { kind: 'joined', room: `discord-voice-${CH}`, subjectId: M.noUnit });
    });

    it('the gates it mirrors are the operations subset\'s own', () => {
        expect(SUBSET_REQUIRED_PERMISSION.operations).toBe('operations:view');
        expect(SUBSET_REQUIRED_FEATURE.operations).toBe('operations');
    });

    it('a comms manager whose role holds no operations:view reads every other line and no operation\'s, withheld in the query', async () => {
        const commsOfficer = viewer(M.commsOnly, ['user:manage:self', 'comms:manage'], { roleId: R.custom });
        const page = await getCommsLog(ORG, commsOfficer);
        expect(page.reader).toBe('all');
        const keys = page.lines.map((l) => `${l.kind}|${l.netName}|${l.operationId ?? '-'}`);
        expect(naming(keys, OP_LIVE, 'Nightfall')).toEqual([]);
        expect(keys).toEqual(['joined|Dispatch|-', 'net_opened|Dispatch|-']);
        // In SQL: the page's own read carries the filter, so its meta vouches.
        const read = h.db.calls.filter((c) => c.table === 'comms_log' && c.verb === 'select').at(-1)!;
        expect(read.filters).toContainEqual(['is', 'operation_id', null]);
        // operations:manage alone is not operations:view (no implication): still none.
        expect(naming(await lineKeys(viewer(M.commsOnly, ['user:manage:self', 'comms:manage', 'operations:manage'], { roleId: R.custom })), OP_LIVE, 'Nightfall')).toEqual([]);
        // The same reader with operations:view reads both of the operation's nets.
        const withView = await lineKeys(viewer(M.commsOnly, ['user:manage:self', 'comms:manage', 'operations:view'], { roleId: R.custom }));
        expect(naming(withView, OP_LIVE, 'Nightfall')).toHaveLength(4);
    });

    it('a member\'s own line on an operation\'s net is withheld from them too without operations:view', async () => {
        const own = await lineKeys(viewer(M.onDuty, ['user:manage:self']));
        expect(own).toEqual(['joined|Dispatch|-', 'net_opened|Dispatch|-']);
        expect(naming(await lineKeys(viewer(M.onDuty, ['user:manage:self', 'operations:view'])), OP_LIVE, 'Nightfall')).toHaveLength(2);
    });

    it('with the org\'s Operations switched off nobody reads an operation\'s line, operations:manage included', async () => {
        const manager = viewer(M.dispatcher, [...DISPATCH, 'operations:manage'], { roleId: R.dispatcher });
        expect(naming(await lineKeys(dispatcher), OP_LIVE, 'Nightfall')).toHaveLength(4);
        expect(naming(await lineKeys(manager), OP_LIVE, 'Nightfall')).toHaveLength(4);
        h.db.tables.organizations.find((o) => o.id === ORG)!.features = { operations: { enabled: false } };
        cache.clear();
        for (const v of [dispatcher, manager]) {
            const keys = await lineKeys(v);
            expect(naming(keys, OP_LIVE, 'Nightfall')).toEqual([]);
            expect(keys).toContain('joined|Dispatch|-');
        }
    });

    it('a switch that cannot be read fails the page, never a page short of lines', async () => {
        cache.clear();
        h.db.failNext.push({ table: 'organizations', verb: 'select' });
        await expect(getCommsLog(ORG, dispatcher)).rejects.toThrow(COMMS_LOG_UNREADABLE_WORDS);
    });
});

describe('an operation is judged by \'s verdict, so a PIN operation and a draft stay with their own people', () => {
    const verdictOf = (op: { id: string; status: string; isSpecial: boolean }, v: Viewer) =>
        operationVerdict({ ...op, type: OperationType.PvE, organizationId: ORG, clearanceLevel: 0, limitingMarkers: [] }, v,
            operationViewerFlags({ organizationId: ORG }, v, { onRoster: false, liveRunGrant: false }));

    beforeEach(async () => {
        h.db.tables.operations.push(
            { id: PIN, organization_id: ORG, name: 'Op Ghost Rider', status: 'Active', owner_id: null, clearance_level: 0, is_special: true, active_start_time: '2026-11-20T20:00:00.000Z' },
            { id: DRAFT, organization_id: ORG, name: 'Op Quiet Harbour', status: 'Scheduled', owner_id: null, clearance_level: 0, is_special: false, active_start_time: null },
            { id: SCHED, organization_id: ORG, name: 'Op Long Watch', status: 'Scheduled', owner_id: null, clearance_level: 0, is_special: false, active_start_time: null },
        );
        // A cleared member on the PIN operation's net, and their call to all stations.
        await logComms(ORG, { kind: 'joined', room: `op-radio-${PIN}`, subjectId: M.cleared, listen: 'talk' });
        await logComms(ORG, { kind: 'all_stations', room: `op-radio-${PIN}`, actorId: M.cleared, reached: 3, words: 'Hit the depot at 2200.' });
        // Published, then unpublished to Planning: the channel and its row stay, and a member joins it.
        h.db.tables.comms_nets.push(overlay({ id: 'c0c0c0c0-0000-4000-8000-00000000d1d1', organization_id: ORG, scope: 'operation', carrier: 'discord_voice', discord_channel_id: CH, operation_id: DRAFT, name: 'Op Quiet Harbour' }));
        h.db.tables.operations.find((o) => o.id === DRAFT)!.status = 'Planning';
        await logComms(ORG, { kind: 'joined', room: `discord-voice-${CH}`, subjectId: M.onDuty });
        // A Scheduled operation nobody is hiding: its lines are read as before.
        await logComms(ORG, { kind: 'joined', room: `op-radio-${SCHED}`, subjectId: M.noUnit, listen: 'talk' });
    });

    it('a dispatcher off the PIN operation\'s roster reads none of its lines (its name, who was on it, the words)', async () => {
        expect(verdictOf({ id: PIN, status: 'Active', isSpecial: true }, dispatcher)).toBe('stub');
        const page = await getCommsLog(ORG, dispatcher);
        const keys = page.lines.map((l) => `${l.kind}|${l.netName}|${l.operationId ?? '-'}`);
        expect(naming(keys, PIN, 'Ghost Rider')).toEqual([]);
        expect(page.lines.some((l) => (l.words ?? '').includes('depot'))).toBe(false);
        // Withheld in the page's own query (the meta vouches), and the plain Scheduled operation still read.
        const read = h.db.calls.filter((c) => c.table === 'comms_log' && c.verb === 'select').at(-1)!;
        expect(JSON.stringify(read.ors)).toContain(PIN);
        expect(naming(keys, SCHED, 'Long Watch')).toHaveLength(2);
    });

    it('a dispatcher off the draft reads none of its channel\'s lines', async () => {
        expect(verdictOf({ id: DRAFT, status: 'Planning', isSpecial: false }, dispatcher)).toBe('hidden');
        expect(naming(await lineKeys(dispatcher), DRAFT, 'Quiet Harbour')).toEqual([]);
    });

    it('the operation\'s own people read them: its roster, a live deputy, its owner, operations:manage', async () => {
        h.db.tables.operation_participants.push({ operation_id: PIN, user_id: M.dispatcher, rsvp_status: 'Accepted', joined_at: '2026-11-20T19:00:00.000Z' });
        h.db.tables.operation_participants.push({ operation_id: DRAFT, user_id: M.dispatcher, rsvp_status: 'Accepted', joined_at: '2026-11-20T19:00:00.000Z' });
        const onRoster = await lineKeys(dispatcher);
        expect(naming(onRoster, PIN, 'Ghost Rider')).toHaveLength(3);
        expect(naming(onRoster, DRAFT, 'Quiet Harbour')).toHaveLength(2);
        // A live RUN deputy of the PIN operation (not on its roster).
        h.db.tables.operation_grants.push({ id: 1, organization_id: ORG, operation_id: PIN, user_id: M.lead, scope: 'run', granted_by: null, created_at: '2026-11-20T19:00:00.000Z' });
        const deputy = viewer(M.lead, DISPATCH, { roleId: R.custom });
        expect(naming(await lineKeys(deputy), PIN, 'Ghost Rider')).toHaveLength(3);
        expect(naming(await lineKeys(deputy), DRAFT, 'Quiet Harbour')).toEqual([]);
        // Its owner.
        h.db.tables.operations.find((o) => o.id === PIN)!.owner_id = M.adminAccess;
        expect(naming(await lineKeys(viewer(M.adminAccess, DISPATCH, { roleId: R.custom })), PIN, 'Ghost Rider')).toHaveLength(3);
        // operations:manage of the host org opens every one of them.
        const manager = await lineKeys(viewer(M.dispatcher, [...DISPATCH, 'operations:manage'], { roleId: R.dispatcher }));
        h.db.tables.operation_participants = [];
        expect(naming(manager, PIN, 'Ghost Rider')).toHaveLength(3);
        expect(naming(manager, DRAFT, 'Quiet Harbour')).toHaveLength(2);
    });

    it('a failed read of the reader\'s roster fails the page, never a page that might hold one', async () => {
        h.db.failNext.push({ table: 'operation_participants', verb: 'select' });
        await expect(getCommsLog(ORG, dispatcher)).rejects.toThrow(COMMS_LOG_UNREADABLE_WORDS);
    });
});
