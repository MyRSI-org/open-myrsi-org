// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb, Row } from './fixtures/commsVoiceDb';

// =============================================================================
// Subset `comms_log`, lib/db/commsLog.ts getCommsLog over the constraint-true fake.
//   - three readers: comms:manage or request:dispatch read everything; a unit's lead their led units' nets and their own lines; anyone
//     else the lines naming them;
//   - an operation the reader cannot see is withheld IN THE QUERY (so the page's meta vouches), and a line whose operation is gone is
//     withheld from everyone; another org's lines never;
//   - a Client is refused by role id, even one whose role drifted into comms:manage;
//   - a failed read throws, never an empty day.
//   - pages of 100 under PostgREST's 1,000, keyset on (at, id): every line once, the meta honest.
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

const { getCommsLog, COMMS_LOG_UNREADABLE_WORDS } = await import('../lib/db/commsLog');
const { COMMS_LOG_PAGE } = await import('../lib/commsLogShapes');
const { SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_PERMISSION } = await import('../api/query');
const { cache } = await import('../lib/cache');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OTHER, OP_LIVE, OP_SECRET, M, R, STAFF, DISPATCH, COMMS, seedWorld } = W;

const GONE_OP = '55555555-5555-4555-8555-555555555555';
let serial = 0;
const at = (min: number) => new Date(Date.UTC(2026, 10, 20, 21, 0, 0) + min * 60_000).toISOString();
function line(over: Row): Row {
    serial += 1;
    return {
        id: `0000${String(serial).padStart(4, '0')}-0000-4000-8000-${String(serial).padStart(12, '0')}`,
        organization_id: ORG, at: at(serial), kind: 'joined', net_key: 'radio-ops', net_name: 'Ops', carrier: 'livekit', listen: 'talk',
        actor_id: null, subject_id: null, reached: null, words: null, request_id: null, operation_id: null, session_id: null, ...over,
    };
}

const viewer = (id: number, permissions: string[], over: Record<string, unknown> = {}) => ({ id, organizationId: ORG, roleId: R.member, permissions, ...over });
const ids = async (v: ReturnType<typeof viewer>, q = {}) => (await getCommsLog(ORG, v, q)).lines.map(l => l.netKey + ':' + (l.subjectId ?? l.actorId ?? '-'));

let L: Record<string, Row>;
beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    serial = 0;
    for (const op of h.db.tables.operations) op.active_start_time = op.status === 'Active' ? at(-600) : null;
    L = {
        own: line({ net_key: 'radio-ops', subject_id: M.offDuty }),
        unit10: line({ net_key: 'radio-unit-10', net_name: 'Rescue 1', subject_id: M.onDuty }),
        unit20: line({ net_key: 'radio-unit-20', net_name: '2nd Recovery', subject_id: M.unit20 }),
        secret: line({ net_key: `op-radio-${OP_SECRET}`, net_name: 'Op Blackbox', subject_id: M.offDuty, operation_id: OP_SECRET }),
        live: line({ net_key: `op-radio-${OP_LIVE}`, net_name: 'Op Nightfall', subject_id: M.offDuty, operation_id: OP_LIVE }),
        gone: line({ net_key: `op-radio-${GONE_OP}`, net_name: 'Op Gone', subject_id: M.offDuty, operation_id: null }),
        theirs: line({ organization_id: OTHER, net_key: 'radio-dispatch', net_name: 'Their Dispatch', subject_id: M.otherMember }),
        byLead: line({ kind: 'moved', net_key: 'radio-dispatch', net_name: 'Dispatch', actor_id: M.lead, subject_id: M.unit20, listen: null }),
        client: line({ kind: 'client_on', net_key: 'radio-req-SR-OPEN01', net_name: 'Request SR-OPEN01', request_id: 'SR-OPEN01', listen: null }),
    };
    h.db.tables.comms_log = Object.values(L);
});

describe('the subset\'s place in the maps', () => {
    it('is refused to a Client by role id and absent from the permission map (the reader decides, like voice_nets)', () => {
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('comms_log');
        expect(Object.keys(SUBSET_REQUIRED_PERMISSION)).not.toContain('comms_log');
    });
});

describe('three readers', () => {
    it('comms and dispatch read everything of their org, newest first, less what they cannot see', async () => {
        const page = await getCommsLog(ORG, viewer(M.dispatcher, DISPATCH));
        expect(page.reader).toBe('all');
        expect(page.lines.map(l => l.id)).toEqual([L.client, L.byLead, L.live, L.unit20, L.unit10, L.own].map(r => r.id));
        // A comms manager is the same reader.
        expect((await getCommsLog(ORG, viewer(M.commsOnly, COMMS))).reader).toBe('all');
    });

    it('a lead reads their led unit\'s net and the lines naming them, nothing else', async () => {
        const page = await getCommsLog(ORG, viewer(M.lead, STAFF, { roleId: R.custom }));
        expect(page.reader).toBe('lead');
        expect(page.lines.map(l => l.id)).toEqual([L.byLead.id, L.unit10.id]);
    });

    it('a member reads the lines naming them, an operation they cannot see withheld', async () => {
        const page = await getCommsLog(ORG, viewer(M.offDuty, STAFF));
        expect(page.reader).toBe('own');
        expect(page.lines.map(l => l.id)).toEqual([L.live.id, L.own.id]);
    });

    it('a cleared reader sees the classified operation\'s line; an operation that is gone stays withheld from everyone', async () => {
        const cleared = await ids(viewer(M.offDuty, STAFF, { clearanceLevel: { level: 5 } }));
        expect(cleared).toContain(`op-radio-${OP_SECRET}:${M.offDuty}`);
        const manager = await ids(viewer(M.dispatcher, [...DISPATCH, 'operations:manage']));
        expect(manager).toContain(`op-radio-${OP_SECRET}:${M.offDuty}`);
        expect([...cleared, ...manager].some(k => k.startsWith(`op-radio-${GONE_OP}`))).toBe(false);
    });

    it('the withheld operation is in the query itself, so the meta can vouch for the page', async () => {
        await getCommsLog(ORG, viewer(M.offDuty, STAFF));
        const read = h.db.calls.filter(c => c.table === 'comms_log' && c.verb === 'select').at(-1)!;
        expect(read.limit).toBe(COMMS_LOG_PAGE);
        expect(JSON.stringify(read)).toContain(OP_SECRET);
    });

    it('a Client is refused by role id, a drifted one with comms:manage too', async () => {
        await expect(getCommsLog(ORG, viewer(M.client, ['user:manage:self'], { roleId: R.client }))).rejects.toMatchObject({ name: 'SecurityDenial' });
        await expect(getCommsLog(ORG, viewer(M.driftedClient, ['comms:manage', 'request:dispatch'], { roleId: R.client }))).rejects.toMatchObject({ name: 'SecurityDenial' });
    });
});

describe('filters, pages and failures', () => {
    it('filters by net, member and day, each in the query', async () => {
        const v = viewer(M.dispatcher, DISPATCH);
        expect(await ids(v, { net: 'radio-unit-10' })).toEqual([`radio-unit-10:${M.onDuty}`]);
        expect((await getCommsLog(ORG, v, { member: M.lead })).lines.map(l => l.id)).toEqual([L.byLead.id]);
        expect((await getCommsLog(ORG, v, { since: at(2), until: at(4) })).lines.map(l => l.id)).toEqual([L.unit20.id, L.unit10.id]);
    });

    it('pages of 100 by (at, id), every line once, the meta honest at the end', async () => {
        h.db.tables.comms_log = Array.from({ length: 230 }, (_, i) => line({ net_key: 'radio-ops', subject_id: M.offDuty, at: at(100 + Math.floor(i / 3)) }));
        const v = viewer(M.dispatcher, DISPATCH);
        const seen: string[] = [];
        let before;
        const metas = [];
        for (let i = 0; i < 4; i++) {
            const page = await getCommsLog(ORG, v, before ? { before } : {});
            seen.push(...page.lines.map(l => l.id));
            metas.push(page.meta);
            if (!page.next) break;
            before = page.next;
        }
        expect(seen).toHaveLength(230);
        expect(new Set(seen).size).toBe(230);
        expect(metas.map(m => [m.returned, m.saturated])).toEqual([[100, true], [100, true], [30, false]]);
        expect(COMMS_LOG_PAGE).toBeLessThanOrEqual(1000);
    });

    it('a failed read is an error, never an empty day', async () => {
        h.db.failNext.push({ table: 'comms_log', verb: 'select' });
        await expect(getCommsLog(ORG, viewer(M.dispatcher, DISPATCH))).rejects.toThrow(COMMS_LOG_UNREADABLE_WORDS);
        h.db.failNext.push({ table: 'operations', verb: 'select' });
        await expect(getCommsLog(ORG, viewer(M.offDuty, STAFF))).rejects.toThrow(COMMS_LOG_UNREADABLE_WORDS);
        h.db.failNext.push({ table: 'units', verb: 'select' });
        await expect(getCommsLog(ORG, viewer(M.offDuty, STAFF))).rejects.toThrow(COMMS_LOG_UNREADABLE_WORDS);
    });
});
