import { describe, it, expect, vi, afterEach } from 'vitest';
import { capturedRealtimeSignals, routeRealtimeSignals } from './helpers/realtimeCapture';

// The suite's one signal catcher is the DEFAULT. This file mocks nothing of its own: tests/setup.ts alone replaces the
// transport (lib/db/realtimePublish.ts), so the real broadcastToOrg's signal lands in the sink, in today's shape plus
// `private`, and nothing reaches the network. Undo the setup mock and the real transport runs: fetch is called and the
// sink stays empty. Undo setup's fetch guard and a Realtime request leaves for the stub URL.

const ORG = '0b0e0000-0000-4000-8000-0000000000a1';

afterEach(() => {
    routeRealtimeSignals(null);
    vi.restoreAllMocks();
});

describe('the shared signal catcher (tests/setup.ts)', () => {
    it('catches a base and a staff signal from the real broadcastToOrg, and nothing reaches fetch', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        const { broadcastToOrg } = await import('../lib/db/common');
        await broadcastToOrg(ORG, 'request_delete', { requestId: 'r1' });
        await broadcastToOrg(ORG, 'hr_update', { id: 'a1' });
        expect(capturedRealtimeSignals()).toEqual([
            { channel: `db-changes-${ORG}`, event: 'request_delete', payload: { requestId: 'r1' } },
            { channel: `db-staff-${ORG}`, event: 'hr_update', payload: { id: 'a1' } },
        ]);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('starts every test empty, holds a fixture org id, and routes each signal to a suite\'s own record', async () => {
        expect(capturedRealtimeSignals()).toEqual([]);
        const mine: Array<{ channel: string; event: string }> = [];
        routeRealtimeSignals((s) => mine.push({ channel: s.channel, event: s.event }));
        const { broadcastToOrg } = await import('../lib/db/common');
        await broadcastToOrg('org-1', 'duty_update', { part: 'board' });
        expect(mine).toEqual([{ channel: 'db-changes-org-1', event: 'duty_update' }]);
        expect(capturedRealtimeSignals()).toHaveLength(1);
    });

    it('refuses a request to the Realtime endpoint before the network', async () => {
        await expect(fetch(`${process.env.SUPABASE_URL}/realtime/v1/api/broadcast`, { method: 'POST', body: '{}' }))
            .rejects.toThrow('tests: the Realtime network is closed');
    });

    it('keeps catching after the module registry is reset', async () => {
        vi.resetModules();
        const { broadcastToOrg } = await import('../lib/db/common');
        await broadcastToOrg(ORG, 'hr_update', { id: 'o1' });
        expect(capturedRealtimeSignals()).toEqual([
            { channel: `db-staff-${ORG}`, event: 'hr_update', payload: { id: 'o1' } },
        ]);
    });
});
