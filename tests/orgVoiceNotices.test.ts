import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// The system broadcast (`broadcast:alert`, lib/db/system.ts broadcastSystemAlert)
//   1. its bell row and push are `org_business` with NO voice: `voice: 'org'` / `emergency` belong
//      to the emergency message alone.
//   3. the body stays GENERIC — the raw message rides the settings fetch-back
//      (user:get_system_broadcast), never a row or a device;
//   4. the SAVE is checked.
//   5. a spine or audience failure is caught: the broadcast is already saved and signalled.
// =============================================================================

const h = vi.hoisted(() => ({
    notified: [] as Array<Record<string, unknown>>,
    notifyRejects: false,
    roles: [12, 13, 14] as number[] | Error,
    upsertError: null as { code: string; message: string } | null,
    upserts: [] as Array<{ organization_id: string; key: string; value: Record<string, unknown> }>,
    signals: [] as Array<{ channel: string; event: string; payload: unknown }>,
}));

vi.mock('../lib/db/notifications.js', () => ({
    notify: async (input: Record<string, unknown>) => {
        h.notified.push(input);
        if (h.notifyRejects) throw new Error('spine down');
        return { recipientIds: [], notificationIds: [] };
    },
}));
vi.mock('../lib/db/eam.js', () => ({
    eamAudienceRoles: async () => { if (h.roles instanceof Error) throw h.roles; return h.roles; },
}));
vi.mock('../lib/supabaseServer.js', () => {
    const builder: Record<string, unknown> = {};
    Object.assign(builder, {
        select: () => builder, insert: () => builder, update: () => builder, delete: () => builder,
        eq: () => builder, in: () => builder, is: () => builder, order: () => builder, limit: () => builder,
        upsert: (row: { organization_id: string; key: string; value: Record<string, unknown> }) => {
            h.upserts.push(row);
            return Promise.resolve({ data: null, error: h.upsertError });
        },
        single: async () => ({ data: null, error: null }),
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve: (v: { data: unknown[]; error: null }) => unknown) => resolve({ data: [], error: null }),
    });
    return {
        supabase: {
            from: () => builder,
            channel: (name: string) => ({ httpSend: async (event: string, payload: unknown) => { h.signals.push({ channel: name, event, payload }); return { success: true }; } }),
            removeChannel: () => undefined,
            rpc: async () => ({ data: null, error: null }),
        },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { broadcastSystemAlert, SYSTEM_BROADCAST_BODY, SYSTEM_BROADCAST_TITLE } from '../lib/db/system';

const ORG = 'org-1';
const SECRET = 'Rally at Port Olisar hangar 04 — bring the LAUNCH CODES';

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.signals.push(asSent(s)); });

beforeEach(() => {
    h.notified = []; h.notifyRejects = false; h.roles = [12, 13, 14]; h.upsertError = null; h.upserts = []; h.signals = [];
});

describe('broadcastSystemAlert — off the emergency floor, away from Clients', () => {
    it('the raw message never reaches the row or the push; the settings fetch-back keeps it', async () => {
        await broadcastSystemAlert(SECRET, ORG);
        expect(h.notified).toHaveLength(1);
        const n = h.notified[0];
        expect(n.organizationId).toBe(ORG);
        expect(n.title).toBe(SYSTEM_BROADCAST_TITLE);
        expect(n.body).toBe(SYSTEM_BROADCAST_BODY);
        expect(JSON.stringify(n)).not.toMatch(/Olisar|LAUNCH CODES/);
        const stored = h.upserts.find((u) => u.key === 'system_broadcast');
        expect(stored?.organization_id).toBe(ORG);
        expect(stored?.value.message).toBe(SECRET);
    });

    it('org_business with NO voice, the broadcast id as its subject, fyi', async () => {
        await broadcastSystemAlert(SECRET, ORG);
        const n = h.notified[0];
        const stored = h.upserts.find((u) => u.key === 'system_broadcast');
        expect(n.category).toBe('org_business');
        expect(n.voice).toBeUndefined();
        expect(n.kind).toBe('fyi');
        expect(n.source).toBe('broadcast');
        expect(n.sourceId).toBe(stored?.value.id);
        expect(n.link).toBe('dashboard');
        // Never the emergency message's ring (the service worker keys its alarm on data.type 'eam').
        expect(JSON.stringify(n.push)).not.toMatch(/"eam/);
    });

    it('reaches the receive set by role id, never `{ all }`', async () => {
        await broadcastSystemAlert(SECRET, ORG);
        expect(h.notified[0].to).toEqual({ roles: [12, 13, 14] });
    });

    it('nobody who receives: no notice at all', async () => {
        h.roles = [];
        await broadcastSystemAlert(SECRET, ORG);
        expect(h.notified).toEqual([]);
        expect(h.signals.map((s) => s.event)).toEqual(['system_broadcast_update']);
    });

    it('a failed save throws before anything is signalled or told', async () => {
        h.upsertError = { code: 'PGRST000', message: 'down' };
        await expect(broadcastSystemAlert(SECRET, ORG)).rejects.toThrow('Failed to save the broadcast');
        expect(h.signals).toEqual([]);
        expect(h.notified).toEqual([]);
    });

    it('a spine failure or an unreadable audience is caught — the broadcast is already saved and signalled', async () => {
        h.notifyRejects = true;
        await expect(broadcastSystemAlert(SECRET, ORG)).resolves.toBeUndefined();
        h.roles = new Error("Couldn't work out who gets it. Nothing was sent.");
        await expect(broadcastSystemAlert(SECRET, ORG)).resolves.toBeUndefined();
        expect(h.signals.filter((s) => s.event === 'system_broadcast_update')).toHaveLength(2);
    });

    it('still refuses to run without an org (unchanged)', async () => {
        await expect(broadcastSystemAlert(SECRET, undefined)).rejects.toThrow(/organizationId is required/);
        expect(h.notified).toHaveLength(0);
        expect(h.upserts).toHaveLength(0);
    });
});
