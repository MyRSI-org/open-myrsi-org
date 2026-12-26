// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb, Row } from './fixtures/commsVoiceDb';

// =============================================================================
// The comms log keeps 90 days. platform_daily's pruneCommsRecords removes lines older than 90 days by `at` and CLOSED sessions
// opened that long ago, one count per org; a session still open is never removed; an operation's record (operation_comms_record) is
// never touched, so its lines outlive the log in the debrief.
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

const { pruneCommsRecords } = await import('../lib/db/sweeps/retention');
const { COMMS_LOG_RETENTION_DAYS } = await import('../lib/commsLogShapes');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OTHER, OP_LIVE, M, isoIn, seedWorld } = W;

const DAY = 86_400_000;
const rows = (t: string): Row[] => h.db.tables[t] ?? [];
let n = 0;
const id = (p: string) => { n += 1; return `${p}0000-0000-4000-8000-${String(n).padStart(12, '0')}`; };

beforeEach(() => {
    seedWorld(h.db);
    n = 0;
    const old = isoIn(-91 * DAY);
    const young = isoIn(-89 * DAY);
    const S_OLD_CLOSED = id('5e55');
    const S_OLD_OPEN = id('5e55');
    h.db.tables.comms_log_sessions = [
        { id: S_OLD_CLOSED, organization_id: ORG, net_key: 'radio-ops', opened_at: old, closed_at: isoIn(-90.5 * DAY), last_line_at: old, discord_channel_id: null, discord_message_id: null, mirrored_through_at: null, mirrored_through_id: null, mirror_claimed_until: null },
        { id: S_OLD_OPEN, organization_id: ORG, net_key: 'radio-dispatch', opened_at: old, closed_at: null, last_line_at: isoIn(-1000), discord_channel_id: null, discord_message_id: null, mirrored_through_at: null, mirrored_through_id: null, mirror_claimed_until: null },
    ];
    const line = (org: string, when: string, over: Row = {}): Row => ({
        id: id('109e'), organization_id: org, at: when, kind: 'joined', net_key: 'radio-ops', net_name: 'Ops', carrier: 'livekit', listen: 'talk',
        actor_id: null, subject_id: null, reached: null, words: null, request_id: null, operation_id: null, session_id: null, ...over,
    });
    h.db.tables.comms_log = [
        line(ORG, old, { session_id: S_OLD_CLOSED, subject_id: M.onDuty }),
        line(ORG, old, { net_key: `op-radio-${OP_LIVE}`, operation_id: OP_LIVE, subject_id: M.onDuty }),
        line(OTHER, old, { subject_id: M.otherMember }),
        line(ORG, young, { subject_id: M.offDuty }),
    ];
    h.db.tables.operation_comms_record = [{
        source_line_id: h.db.tables.comms_log[1].id, organization_id: ORG, operation_id: OP_LIVE, at: old, kind: 'joined',
        net_name: 'Op Nightfall', actor_id: null, subject_id: M.onDuty, reached: null, words: null,
    }];
});

describe('the comms log after 90 days', () => {
    it('removes lines past 90 days and closed sessions opened that long ago, one count per org; the young line and an open session stay', async () => {
        expect(COMMS_LOG_RETENTION_DAYS).toBe(90);
        const out = await pruneCommsRecords(90);
        expect(out.logLines.total).toBe(3);
        expect(out.logLines.byOrg).toEqual({ [ORG]: 2, [OTHER]: 1 });
        expect(rows('comms_log').map(r => r.subject_id)).toEqual([M.offDuty]);
        expect(out.logSessions.total).toBe(1);
        expect(rows('comms_log_sessions').map(r => r.net_key)).toEqual(['radio-dispatch']);
    });

    it('the operation\'s record survives, its line gone from the log', async () => {
        await pruneCommsRecords(90);
        expect(rows('comms_log').some(r => r.operation_id === OP_LIVE)).toBe(false);
        expect(rows('operation_comms_record')).toHaveLength(1);
        expect(h.db.writes('operation_comms_record')).toEqual([]);
    });

    it('a failed read removes nothing and never throws', async () => {
        h.db.failNext.push({ table: 'comms_log', verb: 'select' });
        const out = await pruneCommsRecords(90);
        expect(out.logLines.total).toBe(0);
        expect(rows('comms_log')).toHaveLength(4);
    });
});
