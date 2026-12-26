// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The Run tab asks operation:get_discord_channel every 15 s while the bot is on, and once otherwise. The handler answers cheaply
// first: an ally, and a viewer who may not Make one when the operation has no channel row (an org with no bot), get "none" from one
// narrow read and never the operation's full read. The full gate still runs before any channel is shown, and for the staff who may
// Make one.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const ALLY = '22222222-2222-4222-8222-222222222222';
const OP = '33333333-3333-4333-8333-333333333333';

const h = vi.hoisted(() => ({
    host: '11111111-1111-4111-8111-111111111111',
    hasChannel: false,
    special: false,
    hidden: false,
    missing: false,
    fullReads: 0,
    channelReads: 0,
}));

vi.mock('../lib/db', async () => {
    const { SecurityDenial } = await import('../lib/errors');
    return new Proxy({
    // As the real guard: no such operation (or another org's) is its not-found refusal.
    verifyOperationAccess: async (operationId: string, organizationId: string) => {
        if (h.missing) throw new SecurityDenial('Operation not found or access denied.', { auditEvent: 'authz.not_found.denied', fields: { organizationId, operationId } });
        return { hostOrgId: h.host };
    },
    // The verdict's head (the board's admission read), not the whole operation.
    operationVerdictOf: async () => { h.fullReads += 1; return h.hidden ? { verdict: 'none' } : { verdict: 'full', op: { id: '33333333-3333-4333-8333-333333333333', status: 'Active', isSpecial: h.special } }; },
} as Record<string, unknown>, {
    get(target, key) {
        if (typeof key !== 'string' || key === 'then') return undefined;
        if (key in target) return target[key];
        return async () => ({});
    },
    has: () => true,
});
});
vi.mock('../lib/commsBot/opChannels.js', () => ({
    // The row is the host org's: asked in another org (an ally's), there is none.
    readOpChannelRow: async (organizationId: string) => (h.hasChannel && organizationId === h.host
        ? { id: 'n1', name: 'IRON TIDE', discord_channel_id: '700000000000000021', discord_channel_ours: true } : null),
    readOpChannel: async () => {
        h.channelReads += 1;
        return h.hasChannel ? { channelId: '700000000000000021', joinHref: null, ours: true, inChannel: null, people: null, offerRemove: false, watched: true } : null;
    },
    opChannelMakeable: async () => true,
    makeOpChannel: vi.fn(), opChannelIdForEmbed: vi.fn(), opChannelName: vi.fn(), removeOpChannel: vi.fn(),
}));

const { operationActions } = await import('../api/actions/operations');
const read = (permissions: string[]) => (operationActions['operation:get_discord_channel'] as (p: unknown) => Promise<unknown>)({
    operationId: OP, organizationId: ORG, userId: 5, user: { id: 5, organizationId: ORG, permissions },
});

beforeEach(() => {
    h.host = ORG;
    h.hasChannel = false;
    h.special = false;
    h.hidden = false;
    h.missing = false;
    h.fullReads = 0;
    h.channelReads = 0;
});

describe('operation:get_discord_channel reads cheaply first', () => {
    it('no channel row and no Make: "none", with no operation read and no Discord read', async () => {
        expect(await read(['operations:view'])).toEqual({ channel: null });
        expect(h.fullReads).toBe(0);
        expect(h.channelReads).toBe(0);
    });

    it('an ally: "none" before anything else', async () => {
        h.host = ALLY;
        h.hasChannel = true;
        expect(await read(['operations:view'])).toEqual({ channel: null });
        expect(h.fullReads).toBe(0);
    });

    it('a channel to show: the operation\'s gate runs first, then the channel', async () => {
        h.hasChannel = true;
        expect(await read(['operations:view'])).toMatchObject({ channel: { channelId: '700000000000000021', watched: true } });
        expect(h.fullReads).toBe(1);
    });

    it('the staff who may Make one still get the gate and the offer', async () => {
        expect(await read(['operations:view', 'operations:manage'])).toEqual({ channel: null, makeable: true });
        expect(h.fullReads).toBe(1);
    });

    it('a PIN operation offers no channel, not even one whose removal failed, and no Make, to the roster or the staff', async () => {
        h.hasChannel = true;
        h.special = true;
        expect(await read(['operations:view'])).toEqual({ channel: null });
        expect(await read(['operations:view', 'operations:manage'])).toEqual({ channel: null });
        expect(h.fullReads).toBe(2);
        expect(h.channelReads).toBe(0);
    });

    it('an operation the viewer may not open answers as one with no channel, never telling a hidden operation with a channel apart', async () => {
        h.hidden = true;
        const without = await read(['operations:view']);
        h.hasChannel = true;
        expect(await read(['operations:view'])).toEqual(without);
        expect(without).toEqual({ channel: null });
        expect(h.channelReads).toBe(0);
    });
});

describe('An operation the viewer may not see answers as a missing one', () => {
    const refusalOf = (p: Promise<unknown>) => p.then((v) => ({ answered: v }), (e: unknown) => {
        const d = e as { message?: string; clientCode?: string; httpStatus?: number; auditEvent?: string };
        return { refused: { message: d.message, clientCode: d.clientCode, httpStatus: d.httpStatus, auditEvent: d.auditEvent } };
    });
    const STAFF = ['operations:view', 'operations:manage'];

    it(`the staff: hidden is the ONE 404 that missing and another org's get, with or without a channel`, async () => {
        h.missing = true;
        const missing = await refusalOf(read(STAFF));
        expect(missing).toEqual({ refused: { message: 'Operation not found or access denied.', clientCode: 'OP_NOT_FOUND', httpStatus: 404, auditEvent: 'authz.not_found.denied' } });
        h.missing = false;
        h.hidden = true;
        expect(await refusalOf(read(STAFF))).toEqual(missing);
        h.hasChannel = true;
        expect(await refusalOf(read(STAFF))).toEqual(missing);
        expect(h.channelReads).toBe(0);
    });

    it(`anyone else: missing, another org's, malformed and hidden (with or without a channel) are all "none"`, async () => {
        h.missing = true;
        expect(await read(['operations:view'])).toEqual({ channel: null });
        expect(await (operationActions['operation:get_discord_channel'] as (p: unknown) => Promise<unknown>)({
            operationId: 'not-an-op', organizationId: ORG, userId: 5, user: { id: 5, organizationId: ORG, permissions: ['operations:view'] },
        })).toEqual({ channel: null });
        h.missing = false;
        h.hidden = true;
        expect(await read(['operations:view'])).toEqual({ channel: null });
        h.hasChannel = true;
        expect(await read(['operations:view'])).toEqual({ channel: null });
        expect(h.channelReads).toBe(0);
    });

    it(`an ally's staff: a hidden joint operation is the ONE 404, a visible one "none"`, async () => {
        h.host = ALLY;
        expect(await read(STAFF)).toEqual({ channel: null });
        h.hidden = true;
        expect(await refusalOf(read(STAFF))).toMatchObject({ refused: { clientCode: 'OP_NOT_FOUND', httpStatus: 404 } });
    });
});
