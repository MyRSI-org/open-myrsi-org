// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// Off the net is off all stations, at once. The lease row is who an all-stations call reaches, so a cut member is not counted
// and gets no card the moment the row goes, whether LiveKit answered or not.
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
vi.mock('../lib/livekitRooms.js', async () => (await import('./fixtures/fakeLiveKitRooms')).fakeRooms);
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));

const { callReach, callNet } = await import('../lib/radio');
const { cutOffNets } = await import('../lib/commsCut');
const { commsCallLimiter, commsReachLimiter } = await import('../lib/authRateLimit');
const { cache } = await import('../lib/cache');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, M, seedWorld, seedLease } = W;

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    commsCallLimiter._reset?.();
    commsReachLimiter._reset?.();
    seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' });
    seedLease(h.db, M.offDuty, ORG, { talk: 'radio-unit-10' });
});

const recipients = (): unknown[] => h.db.tables.notifications.filter(n => n.source === 'comms_call').map(n => n.user_id);

describe('a cut member is not reached', () => {
    it('counted before, not after: the lead moves someone out of the unit, and calls the old net', async () => {
        expect(await callReach(ORG, M.lead, 'radio-unit-10')).toEqual({ onNet: 2 });
        h.db.tables.users.find(u => u.id === M.onDuty)!.unit_id = 20;
        await cutOffNets(ORG, M.onDuty, 'unit_move');
        expect(await callReach(ORG, M.lead, 'radio-unit-10')).toEqual({ onNet: 1 });
        const sent = await callNet(ORG, M.lead, 'radio-unit-10', 'All stations, check in.');
        expect(sent.reached).toBe(1);
        expect(recipients()).toEqual([M.offDuty]);
    });

    it('with LiveKit down too: the row went, so the reach is right at once', async () => {
        lk.down.add('org-key');
        h.db.tables.users.find(u => u.id === M.onDuty)!.unit_id = 20;
        const out = await cutOffNets(ORG, M.onDuty, 'unit_move');
        expect(out.unreached).toEqual(['radio-unit-10']);
        expect(await callReach(ORG, M.lead, 'radio-unit-10')).toEqual({ onNet: 1 });
    });
});
