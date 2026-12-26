// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';

// =============================================================================
// readDiscordSight (bot B's own rule: on, live or url_lost, a heartbeat inside 90 s) also carries the worker's last
// heartbeat, the status page's time for "We lost sight of Discord nets at 19:48". The bot off, or no heartbeat ever: null.
// =============================================================================

const h = vi.hoisted(() => ({ row: null as Record<string, unknown> | null, selected: '' }));
vi.mock('../lib/db/common', () => {
    const chain: Record<string, unknown> = {};
    chain.select = (cols: string) => { h.selected = cols; return chain; };
    chain.eq = () => chain;
    chain.maybeSingle = async () => ({ data: h.row, error: null });
    return { supabase: { from: () => chain } };
});
vi.mock('../lib/db/notifications', () => ({ notify: async () => undefined }));

const { readDiscordSight } = await import('../lib/db/commsDiscord');

const T0 = Date.parse('2026-11-21T19:48:00.000Z');
const ORG = '11111111-1111-4111-8111-111111111111';
const link = (over: Record<string, unknown>) => ({
    enabled: true, state: 'live', last_heartbeat_at: new Date(T0 - 120_000).toISOString(), guild_id: '300000000000000001', keep_op_channels: false, ...over,
});

describe("readDiscordSight carries the worker's last heartbeat", () => {
    it('a stale heartbeat is unseen and keeps its time; a fresh one is seen; the bot off or no heartbeat says null', async () => {
        h.row = link({});
        expect(await readDiscordSight(ORG, T0)).toMatchObject({ on: true, seen: false, heartbeatAt: new Date(T0 - 120_000).toISOString() });
        expect(h.selected).toContain('last_heartbeat_at');
        h.row = link({ last_heartbeat_at: new Date(T0 - 10_000).toISOString() });
        expect(await readDiscordSight(ORG, T0)).toMatchObject({ on: true, seen: true, heartbeatAt: new Date(T0 - 10_000).toISOString() });
        h.row = link({ enabled: false });
        expect(await readDiscordSight(ORG, T0)).toMatchObject({ on: false, seen: false, heartbeatAt: null });
        h.row = link({ last_heartbeat_at: null });
        expect(await readDiscordSight(ORG, T0)).toMatchObject({ on: true, seen: false, heartbeatAt: null });
        h.row = null;
        expect(await readDiscordSight(ORG, T0)).toMatchObject({ on: false, heartbeatAt: null });
    });
});
