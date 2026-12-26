// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// The server half, over the 045 model in tests/fixtures/eamDb.ts and the REAL lib/db/eam.ts +
// api/actions/eam.ts.
//   - `reach`: absent or `org` is everyone, exactly as before (no p_wing sent); `wing` passes p_wing
//     and nothing else; anything else is a 400; a wing from an operation is a 400 in words;
//   - the wing is the sender's own unit and every unit under it, read off their own row: nobody
//     outside it, never a Client on it, never the departed or the banned in it;
//   - EA004 (no unit) and a wing's EA003 (nobody else in it) answer in words, nothing written;
//   - a wing head posts nothing to Discord (stored not_set, ping none) and its edits find no post;
//   - notify() over exactly the frozen ids, as for everyone;
//   - everyone and a wing never merge, either way; two wings never merge; the same wing does;
//   - the reach's wing side: null with no unit, counts only, the send's own figure, `unavailable`
//     (never 0) when it could not be counted, `live` only ever a thread of its own reach;
//   - the log and the stand-down targets carry the reach ("A former unit" once the unit is gone).
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as EamFakeDb, x: null as unknown as Harness }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeEamDb } = await import('./fixtures/eamDb');
    h.db = makeEamDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async () => {
    const { fakeNotify } = await import('./fixtures/eamHarness');
    return { notify: (input: never) => fakeNotify(h.x, input) };
});
vi.mock('../lib/discord.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/discord.js')>();
    return {
        ...actual,
        sendDiscordChannelMessage: async (channelId: string, payload: Record<string, unknown>) => {
            h.x.discordSends.push({ channelId, payload });
            return { messageId: '300000000000000001' };
        },
        editDiscordChannelMessage: async (channelId: string, messageId: string, payload: Record<string, unknown>) => {
            h.x.discordEdits.push({ channelId, messageId, payload });
            return { ok: true };
        },
        addMessageReactions: async () => undefined,
        listGuildChannels: async () => h.x.guildChannels,
    };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => 'bot-token' }));
vi.mock('../lib/db', async () => ({
    ...(await import('../lib/db/eam')),
    getOrgTenantUrl: async () => 'https://owls.myrsi.org',
    isModuleOn: async () => true,
    getOperationById: async () => { throw new Error('the operation must not be read for a wing'); },
}));

const { eamReach, sendEam, standDownEam, listEamLog, getEamDelivery, getLiveEamsFor, _resetEamNetCache, EAM_WORDS } = await import('../lib/db/eam');
const { eamActions } = await import('../api/actions/eam');
const { eamReachLimiter } = await import('../lib/authRateLimit');
const { BadRequest } = await import('../api/actions/badRequest');
const { RenderableDenial } = await import('../lib/errors');
const { freshHarness, seedOrg, heads, recipientsOf, rid } = await import('./fixtures/eamHarness');
const { ORG, member } = await import('./fixtures/eamDb');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-11-18T20:14:00.000Z');
const MIN = 60_000;
const KAEL = { id: 1, name: 'Kael' };
const ALPHA = 100;
const ALPHA_1 = 101;
const ALPHA_1A = 102;
const BRAVO = 200;
/** Kael's wing: Wren (Alpha), Ash (Alpha 1), Bo (Alpha 1a). Nobody else, whatever else they hold. */
const WING = [2, 3, 4];

/**
 * seedOrg's people (tests/fixtures/eamHarness.ts) placed in a tree: Alpha > Alpha 1 > Alpha 1a, Bravo
 * beside it, and a loop (300 <-> 301) nobody's wing may walk forever. Kael (the sender) sits in Alpha
 * with Clara (the Client role, drifted into the receive grant), Gone (departed) and Banned. Cy is in
 * Bravo, Dee in no unit, the rest of the receive set in no unit either.
 */
function seedWings(): void {
    seedOrg(h.db, T0);
    h.db.tables.units = [
        { id: ALPHA, organization_id: ORG, name: 'Alpha', parent_unit_id: null },
        { id: ALPHA_1, organization_id: ORG, name: 'Alpha 1', parent_unit_id: ALPHA },
        { id: ALPHA_1A, organization_id: ORG, name: 'Alpha 1a', parent_unit_id: ALPHA_1 },
        { id: BRAVO, organization_id: ORG, name: 'Bravo', parent_unit_id: null },
        { id: 300, organization_id: ORG, name: 'Loop A', parent_unit_id: 301 },
        { id: 301, organization_id: ORG, name: 'Loop B', parent_unit_id: 300 },
    ];
    const place: Record<number, number | null> = { 1: ALPHA, 2: ALPHA, 3: ALPHA_1, 4: ALPHA_1A, 5: BRAVO, 7: ALPHA, 8: ALPHA, 9: ALPHA, 11: 300, 13: 301 };
    for (const u of h.db.tables.users) u.unit_id = place[Number(u.id)] ?? null;
}

const send = (n: number, over: Record<string, unknown> = {}, sender = KAEL) =>
    sendEam(ORG, sender, { body: `Regroup on me ${n}.`, requestId: rid(n), pingTarget: 'here', ...over }, Date.now());

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    _resetEamNetCache();
    eamReachLimiter._reset();
    seedWings();
});
afterEach(() => { vi.useRealTimers(); });

describe('reach on the send', () => {
    it('wing: p_wing true, and the frozen rows are the sender\'s unit and every unit under it, nobody else', async () => {
        const r = await send(1, { reach: 'wing' });
        const call = h.db.rpcCalls.find((c) => c.fn === 'eam_send');
        expect(call?.args.p_wing).toBe(true);
        const [head] = heads(h.db);
        expect(head).toMatchObject({ reach: 'wing', reach_unit_id: ALPHA });
        expect(recipientsOf(h.db, head.id).map((x) => x.user_id)).toEqual([1, ...WING]);
        expect(r).toMatchObject({ merged: false, recipients: WING.length, overCap: 0 });
    });

    it('No p_wing is sent at all', async () => {
        await send(1);
        await send(2, { reach: 'org', body: 'Abort. Second.' });
        const calls = h.db.rpcCalls.filter((c) => c.fn === 'eam_send');
        expect(calls).toHaveLength(2);
        for (const c of calls) expect('p_wing' in c.args).toBe(false);
        expect(heads(h.db)[0]).toMatchObject({ reach: 'org', reach_unit_id: null });
        // Everyone: Bravo, no unit and the loop included.
        expect(recipientsOf(h.db, heads(h.db)[0].id).map((x) => x.user_id)).toEqual([1, 2, 3, 4, 5, 6, 10, 11, 13, 14, 15]);
    });

    it('anything but org or wing is a 400 with nothing sent', async () => {
        for (const reach of ['WING', 'unit', 7, true, { wing: true }]) {
            await expect(eamActions['broadcast:eam']({ organizationId: ORG, userId: 1, user: KAEL, body: 'Go.', requestId: rid(9), reach }))
                .rejects.toBeInstanceOf(BadRequest);
        }
        expect(h.db.rpcCalls.filter((c) => c.fn === 'eam_send')).toHaveLength(0);
    });

    it('a wing from an operation is a 400 in words, before the operation is read; nothing sent', async () => {
        const run = eamActions['broadcast:eam']({
            organizationId: ORG, userId: 1, user: KAEL, body: 'Go.', requestId: rid(9), reach: 'wing', operationId: '11111111-1111-4111-8111-111111111111',
        });
        await expect(run).rejects.toBeInstanceOf(BadRequest);
        await expect(run).rejects.toThrow(EAM_WORDS.wingFromOperation);
        expect(h.db.rpcCalls).toHaveLength(0);
    });

    it('through the action: a wing send reaches the wing (the handler passes reach on)', async () => {
        await eamActions['broadcast:eam']({ organizationId: ORG, userId: 1, user: KAEL, body: 'Go.', requestId: rid(9), reach: 'wing' });
        expect(recipientsOf(h.db, heads(h.db)[0].id).map((x) => x.user_id)).toEqual([1, ...WING]);
    });
});

describe('who a wing never reaches', () => {
    it('a Client on the unit: the Client role id is never handed in, and no row, bell or push reaches them', async () => {
        await send(1, { reach: 'wing' });
        const call = h.db.rpcCalls.find((c) => c.fn === 'eam_send');
        expect(call?.args.p_role_ids).not.toContain(11);
        const rows = recipientsOf(h.db, heads(h.db)[0].id).map((x) => x.user_id);
        expect(rows).not.toContain(7);
        expect(h.x.notified.flatMap((n) => n.recipientIds)).not.toContain(7);
    });

    it('Bravo, no unit, the departed and the banned in the unit: nobody outside the wing hears it', async () => {
        await send(1, { reach: 'wing' });
        const notified = h.x.notified.flatMap((n) => n.input.to && 'users' in n.input.to ? n.input.to.users : []);
        expect([...notified].sort((a, b) => a - b)).toEqual(WING);
        for (const outside of [5, 6, 8, 9, 10, 11, 13, 14, 15]) expect(notified).not.toContain(outside);
    });

    it('notify() is the everyone path over the frozen ids: fyi, emergency, the org voice, the sender excluded', async () => {
        await send(1, { reach: 'wing' });
        expect(h.x.notified).toHaveLength(1);
        expect(h.x.notified[0].input).toMatchObject({ kind: 'fyi', category: 'emergency', voice: 'org', source: 'eam', excludeUserIds: [1] });
        expect(h.x.notified[0].recipientIds).toEqual(WING);
    });
});

describe('refusals in words', () => {
    it('EA004: a sender in no unit is told so, and nothing is written', async () => {
        h.db.tables.users.find((u) => u.id === 1)!.unit_id = null;
        const run = send(1, { reach: 'wing' });
        await expect(run).rejects.toBeInstanceOf(RenderableDenial);
        await expect(run).rejects.toThrow(EAM_WORDS.noWing);
        expect(heads(h.db)).toHaveLength(0);
        expect(h.x.notified).toHaveLength(0);
    });

    it('EA003 on a wing: nobody else in it is told in the wing\'s words, nothing written', async () => {
        h.db.tables.users.push(member(16, 13, 'Lone', { unit_id: 400 }));
        h.db.tables.units.push({ id: 400, organization_id: ORG, name: 'Charlie', parent_unit_id: null });
        const run = send(1, { reach: 'wing' }, { id: 16, name: 'Lone' });
        await expect(run).rejects.toThrow(EAM_WORDS.noWingAudience);
        expect(heads(h.db)).toHaveLength(0);
        // Everyone's EA003 keeps its own words.
        expect(EAM_WORDS.noWingAudience).not.toBe(EAM_WORDS.noAudience);
    });
});

describe('Discord', () => {
    it('a wing head posts nothing: not_set with ping none stored, and the result says not_set', async () => {
        const r = await send(1, { reach: 'wing' });
        expect(h.x.discordSends).toHaveLength(0);
        expect(heads(h.db)[0]).toMatchObject({ discord_outcome: 'not_set', discord_ping: 'none', discord_message_id: null });
        expect(r.discord).toBe('not_set');
    });

    it('its update and its stand-down find no post: no edit and no follow-up', async () => {
        await send(1, { reach: 'wing' });
        vi.setSystemTime(T0 + MIN);
        const merged = await send(2, { reach: 'wing', body: 'Abort. Now.' });
        expect(merged.merged).toBe(true);
        await standDownEam(ORG, KAEL, { eamId: heads(h.db)[0].id, body: 'All clear.', requestId: rid(3) }, Date.now());
        expect(h.x.discordSends).toHaveLength(0);
        expect(h.x.discordEdits).toHaveLength(0);
    });

    it('an everyone head still posts (the control)', async () => {
        await send(1);
        expect(h.x.discordSends).toHaveLength(1);
    });
});

describe('never crossed', () => {
    it('a wing message, then everyone inside ten minutes: a new message that rings everyone', async () => {
        await send(1, { reach: 'wing' });
        vi.setSystemTime(T0 + 2 * MIN);
        const r = await send(2, { body: 'Abort. Everyone.' });
        expect(r.merged).toBe(false);
        expect(heads(h.db)).toHaveLength(2);
        expect(heads(h.db)[1]).toMatchObject({ reach: 'org' });
    });

    it('everyone, then a wing inside ten minutes: a new wing message', async () => {
        await send(1);
        vi.setSystemTime(T0 + 2 * MIN);
        const r = await send(2, { reach: 'wing', body: 'Abort. Wing.' });
        expect(r.merged).toBe(false);
        expect(heads(h.db).map((x) => x.reach)).toEqual(['org', 'wing']);
    });

    it('two wings never merge; the same wing does', async () => {
        h.db.tables.users.push(member(16, 13, 'Bravo Lead', { unit_id: BRAVO }));
        await send(1, { reach: 'wing' });
        vi.setSystemTime(T0 + MIN);
        const bravo = await send(2, { reach: 'wing', body: 'Bravo regroup.' }, { id: 16, name: 'Bravo Lead' });
        expect(bravo.merged).toBe(false);
        vi.setSystemTime(T0 + 2 * MIN);
        // Wren, in Alpha, sends on Alpha's wing: it updates Kael's.
        const same = await send(3, { reach: 'wing', body: 'Alpha update.' }, { id: 2, name: 'Wren' });
        expect(same.merged).toBe(true);
        expect(same.eamId).toBe(heads(h.db)[0].id);
    });
});

describe('the reach, wing side', () => {
    it('null for a sender in no unit (nothing offered)', async () => {
        h.db.tables.users.find((u) => u.id === 1)!.unit_id = null;
        const r = await eamReach(ORG, KAEL);
        expect(r.wing).toBeNull();
    });

    it('ready: counts only, the unit by name, and the very figure a wing send writes', async () => {
        const r = await eamReach(ORG, KAEL);
        expect(r.wing).toMatchObject({ state: 'ready', unitName: 'Alpha', recipients: WING.length, overCap: 0, live: null });
        const json = JSON.stringify(r.wing);
        for (const name of ['Wren', 'Ash', 'Bo', 'Clara']) expect(json).not.toContain(name);
        const sent = await send(1, { reach: 'wing' });
        expect(sent.recipients).toBe(r.wing && r.wing.state === 'ready' ? r.wing.recipients : -1);
        // Push people within the wing only (Wren holds two devices, Ash one; Clara's never counts).
        expect(r.wing).toMatchObject({ push: { people: 2, devices: 3 } });
    });

    it('a failed wing count is unavailable with the unit\'s name, never 0; everyone\'s side still answers', async () => {
        const real = h.db.client.rpc;
        h.db.client.rpc = async (fn, args) => (fn === 'eam_reach_counts' && args.p_wing === true
            ? { data: null, error: { code: 'XX000', message: 'boom' } }
            : real(fn, args));
        try {
            const r = await eamReach(ORG, KAEL);
            expect(r.wing).toEqual({ state: 'unavailable', unitName: 'Alpha', live: null });
            expect(r.recipients).toBe(10);
        } finally {
            h.db.client.rpc = real;
        }
    });

    it('uncounted, the wing still names the thread a wing send would update; with that read failed too, nothing is said', async () => {
        const sent = await send(1, { reach: 'wing' });
        vi.setSystemTime(T0 + MIN);
        const real = h.db.client.rpc;
        h.db.client.rpc = async (fn, args) => (fn === 'eam_reach_counts' && args.p_wing === true
            ? { data: null, error: { code: 'XX000', message: 'boom' } }
            : real(fn, args));
        try {
            const r = await eamReach(ORG, KAEL);
            expect(r.wing).toMatchObject({ state: 'unavailable', unitName: 'Alpha', live: { eamId: sent.eamId } });
            h.db.fail = (c) => (c.table === 'eam_messages' && c.preds.some((p) => p.col === 'reach_unit_id') ? { code: 'XX000', message: 'boom' } : null);
            const blind = await eamReach(ORG, KAEL);
            expect(blind.wing).toEqual({ state: 'unavailable', unitName: 'Alpha' });
            expect(blind.recipients).toBe(10);
        } finally {
            h.db.client.rpc = real;
        }
    });

    it('the unit\'s name unread, its id known: uncounted, and still the thread a wing send would update', async () => {
        const first = await send(1, { reach: 'wing' });
        vi.setSystemTime(T0 + MIN);
        h.db.fail = (c) => (c.table === 'units' ? { code: 'XX000', message: 'boom' } : null);
        const r = await eamReach(ORG, KAEL);
        h.db.fail = () => null;
        expect(r.wing).toMatchObject({ state: 'unavailable', unitName: null, live: { eamId: first.eamId } });
        // ... which is what the server does with it: the send merges into that thread, so the composer must say so.
        expect(await send(2, { reach: 'wing', body: 'Second.' })).toMatchObject({ merged: true, eamId: first.eamId });
    });

    it('a sender\'s unit that could not be read is unavailable, never null (null would hide a real wing)', async () => {
        h.db.fail = (c) => (c.table === 'users' && c.verb === 'select' && JSON.stringify(c).includes('unit_id') ? { code: 'XX000', message: 'boom' } : null);
        const r = await eamReach(ORG, KAEL);
        expect(r.wing).toEqual({ state: 'unavailable', unitName: null });
    });

    it('live is only ever a thread of its own reach: a wing thread is the wing\'s, never everyone\'s, and back', async () => {
        await send(1, { reach: 'wing' });
        vi.setSystemTime(T0 + MIN);
        let r = await eamReach(ORG, KAEL);
        expect(r.live).toBeNull();
        expect(r.wing && r.wing.state === 'ready' ? r.wing.live?.eamId : 'none').toBe(heads(h.db)[0].id);
        await send(2, { body: 'Abort. Everyone.' });
        vi.setSystemTime(T0 + 2 * MIN);
        r = await eamReach(ORG, KAEL);
        expect(r.live?.eamId).toBe(heads(h.db)[1].id);
        expect(r.wing && r.wing.state === 'ready' ? r.wing.live?.eamId : 'none').toBe(heads(h.db)[0].id);
    });

    it('another wing\'s thread is never this wing\'s live', async () => {
        h.db.tables.users.push(member(16, 13, 'Bravo Lead', { unit_id: BRAVO }));
        await send(1, { reach: 'wing' }, { id: 16, name: 'Bravo Lead' });
        vi.setSystemTime(T0 + MIN);
        const r = await eamReach(ORG, KAEL);
        expect(r.wing && r.wing.state === 'ready' ? r.wing.live : 'none').toBeNull();
        expect(r.live).toBeNull();
    });
});

describe('the reach on the record', () => {
    it('the log, the delivery and the stand-down targets say Wing: {unit}; everyone says org', async () => {
        await send(1);
        vi.setSystemTime(T0 + 20 * MIN);
        await send(2, { reach: 'wing', body: 'Wing only.' });
        const page = await listEamLog(ORG, null, Date.now());
        expect(page.entries.map((e) => e.reach)).toEqual([{ kind: 'wing', unitName: 'Alpha' }, { kind: 'org' }]);
        const r = await eamReach(ORG, KAEL);
        expect(r.standDown.map((t) => t.reach)).toEqual([{ kind: 'wing', unitName: 'Alpha' }, { kind: 'org' }]);
        const d = await getEamDelivery(ORG, { id: 1, roleId: 13, permissions: ['admin:broadcast:eam'] } as never, String(heads(h.db)[1].id), null, Date.now());
        expect(d?.eam.reach).toEqual({ kind: 'wing', unitName: 'Alpha' });
    });

    it('"A former unit" once the unit is gone (the FK emptied the id; the head stays a wing\'s)', async () => {
        await send(1, { reach: 'wing' });
        h.db.tables.units = h.db.tables.units.filter((u) => u.id !== ALPHA);
        heads(h.db)[0].reach_unit_id = null;
        const page = await listEamLog(ORG, null, Date.now());
        expect(page.entries[0].reach).toEqual({ kind: 'wing', unitName: 'A former unit' });
    });

    it('a recipient\'s live thread carries only the reach kind (no unit), for the composer\'s merge line', async () => {
        await send(1, { reach: 'wing' });
        const live = await getLiveEamsFor(ORG, { id: 2, roleId: 12, permissions: ['user:receive:eam'] } as never, Date.now());
        expect(live).toHaveLength(1);
        expect(live[0].reach).toBe('wing');
        expect(JSON.stringify(live[0])).not.toContain('Alpha');
    });
});
