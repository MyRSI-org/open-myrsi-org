// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// One write's lines are numbered per net, never across the write. A dispatcher off a PIN operation reads Dispatch's lines of a
// write that also put the member on the PIN operation's net; the instants they read must be the ones they would read had the
// member come onto Dispatch alone, or the gap names a withheld line (searchNoOracle's byte-identical rule).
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

const { getCommsLog, logPresence } = await import('../lib/db/commsLog');
const { cache } = await import('../lib/cache');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, M, R, DISPATCH, seedWorld } = W;

const PIN = '88888888-8888-4888-8888-888888888888';
const AT = Date.parse('2026-11-20T21:00:00.000Z');
const dispatcher = { id: M.dispatcher, organizationId: ORG, roleId: R.dispatcher, permissions: DISPATCH };

const world = () => {
    seedWorld(h.db);
    cache.clear();
    h.db.tables.comms_log = [];
    h.db.tables.comms_log_sessions = [];
    h.db.tables.operations.push({ id: PIN, organization_id: ORG, name: 'Op Ghost Rider', status: 'Active', owner_id: null, clearance_level: 0, is_special: true, active_start_time: '2026-11-20T20:00:00.000Z' });
};

/** What the dispatcher reads of one dock write: Rho monitoring Dispatch, alone or while talking on the PIN operation's net. */
const readOf = async (alsoOnPin: boolean) => {
    world();
    const after = new Map<string, 'talk' | 'monitor'>(alsoOnPin ? [[`op-radio-${PIN}`, 'talk'], ['radio-dispatch', 'monitor']] : [['radio-dispatch', 'monitor']]);
    await logPresence(ORG, M.cleared, new Map(), after, 'left', AT);
    const page = await getCommsLog(ORG, dispatcher);
    return { page, written: (h.db.tables.comms_log ?? []).length };
};

beforeEach(world);

describe('one write\'s lines are numbered per net', () => {
    it('Dispatch\'s lines read the same instants whether or not the write also put the member on a PIN operation withheld from the reader', async () => {
        const withPin = await readOf(true);
        const alone = await readOf(false);
        // The write did carry the PIN operation's lines; the dispatcher reads none of them.
        expect(withPin.written).toBeGreaterThan(alone.written);
        expect(withPin.page.lines.every((l) => l.operationId === null)).toBe(true);
        const instants = (p: typeof alone.page) => p.lines.map((l) => `${l.kind}@${l.at}`).sort();
        expect(instants(withPin.page)).toEqual(instants(alone.page));
    });

    it('on one net the NET OPENED still comes before the JOINED that opened it', async () => {
        const { page } = await readOf(true);
        const opened = page.lines.find((l) => l.kind === 'net_opened')!;
        const joined = page.lines.find((l) => l.kind === 'joined')!;
        expect(Date.parse(joined.at)).toBeGreaterThan(Date.parse(opened.at));
    });
});
