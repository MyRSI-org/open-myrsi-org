// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeCommsDb, Row } from './fixtures/commsNetsDb';

// =============================================================================
// The net writers (lib/db/comms.ts), run for real against a constraint-true fake of the
// service client (tests/fixtures/commsNetsDb.ts: 011's CHECKs, full UNIQUEs, FKs with their
// cascades, unknown columns refused, atomic statements). What each block pins.
//   - create: a LiveKit net's channel row is written FIRST under a slug the SERVER mints (never a
//     client's; never a minter tag), then its overlay; a written carrier is one overlay row;
//   - update: one owner per fact (a LiveKit name → radio_channels, a unit's name is the unit's),
//     the carrier never changes, a net is adopted on its first edit, every key resolved in-org;
//   - reorder: the order PERSISTS in each net's own store (the drag used to drop sort_order).
//   - delete: refused 409 NET_IN_USE, with counts and the way out, while it is the start net or
//     a unit links to it; otherwise the overlay and rules cascade with the channel.
//   - access: a foreign unit / role, or a permission no role can hold, refuses the list BEFORE any
//     write; the diff deletes first, so a half failure leaves the list narrower, never wider.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeCommsDb }));

// The Discord binding's own rules (the guild, one channel to a net, the note) are tests/commsNetBinding.test.ts's: here every channel binds.
vi.mock('../lib/commsBot/bindings.js', () => ({
    assertChannelBindable: async () => undefined,
    readBindingBefore: async () => null,
    syncBindingNote: async () => undefined,
    dropBindingNote: async () => undefined,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeCommsDb } = await import('./fixtures/commsNetsDb');
    h.db = makeCommsDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import {
    createStandingNet, updateNet, reorderStandingNets, deleteStandingNet, setNetAccess, listNetsForEditor, checkStartNet,
    COMMS_ACCESS_RULES_MAX, STALE_LIST_WORDS, NOT_ORG_NET_WORDS, START_NET_IN_USE_WORDS,
} from '../lib/db/comms';
import { RenderableDenial, SecurityDenial } from '../lib/errors';
import { DB_SECRET_TEXT } from './fixtures/commsNetsDb';
import { accessRuleKey } from '../lib/commsNets';
import type { CommsAccessRule } from '../types';

/** The base a save names: the rule keys of the list its editor loaded. */
const keysOf = (rules: CommsAccessRule[]): string[] => rules.map(accessRuleKey);

const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';
const OTHER = 'bbbbbbbb-0000-4000-8000-00000000000b';
const ACTOR = 7;
const OTHER_NET = 'dddddddd-0000-4000-8000-0000000000dd';

function seed(): void {
    h.db.reset();
    h.db.tables.users = [{ id: ACTOR, organization_id: ORG }, { id: 70, organization_id: OTHER }];
    h.db.tables.radio_channels = [
        { id: 'dispatch', organization_id: ORG, name: 'Dispatch', type: 'voice', color: '#38bdf8', sort_order: 10 },
        { id: 'tac-1', organization_id: ORG, name: 'Tac 1', type: 'public', color: '#38bdf8', sort_order: 20 },
        // Every org is seeded a `dispatch` channel: the slug repeats across orgs.
        { id: 'dispatch', organization_id: OTHER, name: 'Their Dispatch', type: 'voice', color: '#38bdf8', sort_order: 10 },
        { id: 'secret', organization_id: OTHER, name: 'Secret', type: 'voice', color: '#38bdf8', sort_order: 20 },
    ];
    h.db.tables.units = [
        { id: 3, organization_id: ORG, name: '2nd Squad', sort_order: 1, has_radio_channel: true, linked_channel_id: null },
        { id: 4, organization_id: ORG, name: 'Logistics', sort_order: 2, has_radio_channel: false, linked_channel_id: null },
        { id: 9, organization_id: OTHER, name: 'Their Squad', sort_order: 1, has_radio_channel: true, linked_channel_id: null },
    ];
    h.db.tables.roles = [{ id: 11, organization_id: ORG, name: 'Officer' }, { id: 12, organization_id: OTHER, name: 'Theirs' }];
    h.db.tables.permissions = [{ id: 1, name: 'radio:manage' }, { id: 2, name: 'operations:view' }, { id: 3, name: 'user:manage:self' }];
    h.db.tables.settings = [{ organization_id: ORG, key: 'radioConfig', value: { channelName: 'dispatch', apiSecret: 'enc:SECRET-VALUE' } }];
    h.db.tables.service_requests = [];
    h.db.tables.comms_nets = [
        // OTHER's written net (a TeamSpeak net) and its overlay on the shared `dispatch` slug.
        { id: OTHER_NET, organization_id: OTHER, scope: 'standing', carrier: 'teamspeak', name: 'Their TS', sort_order: 5, channel_slug: null, unit_id: null, request_id: null, operation_id: null },
        { id: 'eeeeeeee-0000-4000-8000-0000000000ee', organization_id: OTHER, scope: 'standing', carrier: 'livekit', channel_slug: 'dispatch', name: null, purpose: 'THEIR-PURPOSE', sort_order: 0, unit_id: null, request_id: null, operation_id: null },
    ];
    h.db.tables.comms_net_access = [];
}

beforeEach(seed);

const writes = (table?: string) => h.db.writes(table);
const rows = (table: string, org = ORG): Row[] => (h.db.tables[table] ?? []).filter(r => r.organization_id === org);
const events = () => h.db.emits.map(e => `${e.channel}:${e.event}`);

async function refusal(p: Promise<unknown>): Promise<Error> {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
}

describe('createStandingNet — LiveKit: the channel first, under a slug the server mints', () => {
    it('writes radio_channels THEN the overlay, neutral, placed last, and says so on both channels', async () => {
        const out = await createStandingNet(ORG, ACTOR, { name: 'Tac 2', carrier: 'livekit', purpose: 'Second tactical', frequency: '121.5' });
        expect(out).toEqual({ key: 'channel:tac-2', channelSlug: 'tac-2', detailsSaved: true });

        const w = writes();
        const channelAt = w.findIndex(c => c.table === 'radio_channels' && c.verb === 'insert');
        const overlayAt = w.findIndex(c => c.table === 'comms_nets' && c.verb === 'insert');
        expect(channelAt).toBeGreaterThanOrEqual(0);
        expect(overlayAt).toBeGreaterThan(channelAt);

        const ch = rows('radio_channels').find(r => r.id === 'tac-2');
        expect(ch).toMatchObject({ name: 'Tac 2', color: '#94a3b8', type: 'voice', sort_order: 30 });
        const overlay = rows('comms_nets').find(r => r.channel_slug === 'tac-2');
        expect(overlay).toMatchObject({ scope: 'standing', carrier: 'livekit', name: null, purpose: 'Second tactical', frequency: '121.5', created_by: ACTOR });

        expect(events()).toEqual([`db-changes-${ORG}:reference_update`, `db-staff-${ORG}:comms_update`]);
        expect(h.db.emits[1].payload).toEqual({ netKey: 'channel:tac-2' });
    });

    it('writes no overlay when the net carries nothing the channel cannot hold', async () => {
        await createStandingNet(ORG, ACTOR, { name: 'Tac 3', carrier: 'livekit' });
        expect(writes('comms_nets')).toEqual([]);
        expect(rows('radio_channels').map(r => r.id)).toContain('tac-3');
    });

    it.each([
        ['Unit 5', 'ch-unit-5'],
        ['req-SR-K3F9QZ', 'ch-req-sr-k3f9qz'],
        ['net', 'ch-net'],
        ['Dispatch', 'dispatch-2'],
        ['!!!', 'channel'],
    ])('a net named %j gets the slug %j — never a minter tag, never a taken slug', async (name, slug) => {
        const out = await createStandingNet(ORG, ACTOR, { name, carrier: 'livekit' });
        expect(out.channelSlug).toBe(slug);
        expect(out.channelSlug).not.toMatch(/^(unit|req|net)-/);
    });

    it('ignores a slug or id the client sends: the room is always the server\'s', async () => {
        const out = await createStandingNet(ORG, ACTOR, { name: 'Ops', carrier: 'livekit', id: 'unit-3', slug: 'req-x', channelSlug: 'secret' } as never);
        expect(out.channelSlug).toBe('ops');
        expect(rows('radio_channels').map(r => r.id)).not.toContain('unit-3');
    });

    it('a slug taken between the read and the write (23505) takes the next suffix, once', async () => {
        h.db.failNext.push({ table: 'radio_channels', verb: 'insert', error: { code: '23505', message: 'dup' } });
        const out = await createStandingNet(ORG, ACTOR, { name: 'Tac 2', carrier: 'livekit' });
        expect(out.channelSlug).toBe('tac-2-2');
    });

    it('two such races in a row refuse in words, and write nothing', async () => {
        h.db.failNext.push({ table: 'radio_channels', verb: 'insert', error: { code: '23505', message: 'dup' } });
        h.db.failNext.push({ table: 'radio_channels', verb: 'insert', error: { code: '23505', message: 'dup' } });
        const e = await refusal(createStandingNet(ORG, ACTOR, { name: 'Tac 2', carrier: 'livekit' }));
        expect(e.message).toBe('Two nets with that name were made at once. Try again.');
        expect(rows('radio_channels').map(r => r.id)).not.toContain('tac-2');
    });

    it('if the overlay fails after the channel is made, the create SUCCEEDS with detailsSaved: false — nothing invites a retry that would make a second net', async () => {
        h.db.failNext.push({ table: 'comms_nets', verb: 'insert' });
        const out = await createStandingNet(ORG, ACTOR, { name: 'Tac 4', carrier: 'livekit', purpose: 'x' });
        expect(out).toEqual({ key: 'channel:tac-4', channelSlug: 'tac-4', detailsSaved: false });
        expect(JSON.stringify(out)).not.toContain('DB-TEXT');
        expect(rows('radio_channels').filter(r => r.name === 'Tac 4').map(r => r.id)).toEqual(['tac-4']);
        expect(rows('comms_nets').filter(r => r.channel_slug === 'tac-4')).toEqual([]);
        expect(events()).toEqual([`db-changes-${ORG}:reference_update`, `db-staff-${ORG}:comms_update`]);
        // The client's follow-up is an EDIT of the net it was handed, never a second create.
        await updateNet(ORG, ACTOR, out.key, { purpose: 'x' });
        expect(rows('radio_channels').filter(r => r.name === 'Tac 4')).toHaveLength(1);
        expect(rows('comms_nets').find(r => r.channel_slug === 'tac-4')).toMatchObject({ purpose: 'x' });
    });

    it('a LiveKit net refuses an address, port or link, before anything is written', async () => {
        for (const extra of [{ address: 'ts.example.com' }, { port: 9987 }, { url: 'https://example.com' }]) {
            const e = await refusal(createStandingNet(ORG, ACTOR, { name: 'Tac 5', carrier: 'livekit', ...extra }));
            expect(e.message).toBe('A LiveKit net has no address, port or link.');
        }
        expect(writes()).toEqual([]);
    });
});

describe('createStandingNet — a written carrier is one overlay row', () => {
    it('a TeamSpeak net: its name, address, port and a sanitized link; no channel row; no reference_update', async () => {
        const out = await createStandingNet(ORG, ACTOR, {
            name: '  Ops TS  ', carrier: 'teamspeak', address: 'ts.example.com', port: '9987', url: ' https://ts.example.com/join ',
            discordChannelId: '123456789012345678',
        });
        expect(out.key).toMatch(/^net:[0-9a-f-]{36}$/);
        expect(out.channelSlug).toBeNull();
        expect(writes('radio_channels')).toEqual([]);
        const net = rows('comms_nets').find(r => `net:${r.id}` === out.key);
        expect(net).toMatchObject({
            scope: 'standing', carrier: 'teamspeak', name: 'Ops TS', address: 'ts.example.com', port: 9987,
            url: 'https://ts.example.com/join', discord_channel_id: '123456789012345678', channel_slug: null, created_by: ACTOR,
        });
        expect(events()).toEqual([`db-staff-${ORG}:comms_update`]);
    });

    it.each([
        [{ name: '' }, 'Give the net a name.'],
        [{ name: 'x'.repeat(61) }, 'Keep the name to 60 characters.'],
        [{ name: 'bad\u0007name' }, 'The name has a character that can\'t be saved.'],
        [{ carrier: 'carrier_pigeon' }, 'Pick the carrier the net runs on.'],
        [{ carrier: undefined }, 'Pick the carrier the net runs on.'],
        [{ purpose: 'p'.repeat(141) }, 'Keep the purpose to 140 characters.'],
        [{ frequency: 'f'.repeat(33) }, 'Keep the frequency to 32 characters.'],
        [{ port: 70000 }, 'The port must be a whole number from 1 to 65535.'],
        [{ port: 1.5 }, 'The port must be a whole number from 1 to 65535.'],
        [{ url: 'http://example.com' }, 'The link must be a public https:// or discord:// address.'],
        [{ url: 'https://192.168.0.1/x' }, 'The link must be a public https:// or discord:// address.'],
        [{ url: 'javascript:alert(1)' }, 'The link must be a public https:// or discord:// address.'],
        [{ discordChannelId: '12345' }, 'A Discord channel id is 17 to 20 digits.'],
        [{ address: 'two words' }, 'The address can\'t contain spaces.'],
    ])('refuses %j before any write', async (over, message) => {
        const e = await refusal(createStandingNet(ORG, ACTOR, { name: 'Ops TS', carrier: 'teamspeak', ...over }));
        expect(e.message).toBe(message);
        expect(writes()).toEqual([]);
    });

    it('fails closed with no org', async () => {
        await expect(createStandingNet('', ACTOR, { name: 'x', carrier: 'livekit' })).rejects.toThrow('createStandingNet: organizationId is required');
        expect(h.db.calls).toEqual([]);
    });
});

describe('updateNet — one owner per fact, the carrier fixed, every key in the org', () => {
    it('renames a LiveKit net in radio_channels, in THIS org only, and touches no overlay', async () => {
        await updateNet(ORG, ACTOR, 'channel:dispatch', { name: 'Main' });
        expect(h.db.tables.radio_channels.find(r => r.organization_id === ORG && r.id === 'dispatch')?.name).toBe('Main');
        expect(h.db.tables.radio_channels.find(r => r.organization_id === OTHER && r.id === 'dispatch')?.name).toBe('Their Dispatch');
        expect(writes('comms_nets')).toEqual([]);
        expect(events()).toEqual([`db-changes-${ORG}:reference_update`, `db-staff-${ORG}:comms_update`]);
    });

    it('adopts a LiveKit net on its first edit and updates the same row after', async () => {
        await updateNet(ORG, ACTOR, 'channel:tac-1', { purpose: 'Tactical', callsign: 'TANGO' });
        await updateNet(ORG, ACTOR, 'channel:tac-1', { purpose: 'Tactical two', callsign: null });
        const overlays = rows('comms_nets').filter(r => r.channel_slug === 'tac-1');
        expect(overlays).toHaveLength(1);
        expect(overlays[0]).toMatchObject({ scope: 'standing', carrier: 'livekit', purpose: 'Tactical two', callsign: null, created_by: ACTOR, name: null });
        // The org's overlay never became OTHER's, which shares the slug `dispatch`, not `tac-1`.
        expect(rows('comms_nets', OTHER)).toHaveLength(2);
        // Only a name reaches radio_channels.
        expect(writes('radio_channels')).toEqual([]);
        expect(events().filter(e => e.endsWith('reference_update'))).toEqual([]);
    });

    it('two first edits at once meet on the unique channel key: one overlay row', async () => {
        await Promise.all([
            updateNet(ORG, ACTOR, 'channel:tac-1', { purpose: 'A' }),
            updateNet(ORG, ACTOR, 'channel:tac-1', { frequency: '1' }),
        ]);
        // Both tried to adopt (the race really ran); the loser's 23505 turned into an update.
        expect(writes('comms_nets').map(c => c.verb)).toEqual(['insert', 'insert', 'update']);
        const overlays = rows('comms_nets').filter(r => r.channel_slug === 'tac-1');
        expect(overlays).toHaveLength(1);
        expect(overlays[0]).toMatchObject({ purpose: 'A', frequency: '1' });
    });

    it.each([
        [{ carrier: 'teamspeak' }, 'A net\'s carrier can\'t be changed. Make a new net on the other carrier instead.'],
        [{ carrier: 'livekit', purpose: 'x' }, 'A net\'s carrier can\'t be changed. Make a new net on the other carrier instead.'],
        [{ scope: 'unit' }, 'A net can\'t move to another scope. Make a new net instead.'],
    ])('refuses %j — nothing is written', async (patch, message) => {
        const e = await refusal(updateNet(ORG, ACTOR, 'channel:tac-1', patch));
        expect(e.message).toBe(message);
        expect(writes()).toEqual([]);
    });

    it('a written net\'s carrier cannot be changed either, and its name and fields land on its own row', async () => {
        const { key } = await createStandingNet(ORG, ACTOR, { name: 'Ops TS', carrier: 'teamspeak' });
        h.db.calls = [];
        await expect(updateNet(ORG, ACTOR, key, { carrier: 'mumble' })).rejects.toThrow(/carrier can't be changed/);
        expect(writes()).toEqual([]);
        await updateNet(ORG, ACTOR, key, { name: 'Ops TeamSpeak', address: 'ts2.example.com', port: 10011 });
        const net = rows('comms_nets').find(r => `net:${r.id}` === key);
        expect(net).toMatchObject({ carrier: 'teamspeak', name: 'Ops TeamSpeak', address: 'ts2.example.com', port: 10011 });
    });

    it('a unit net takes its purpose on its overlay; its name is the unit\'s', async () => {
        await updateNet(ORG, ACTOR, 'unit:3', { purpose: 'Squad chatter' });
        expect(rows('comms_nets').find(r => r.unit_id === 3)).toMatchObject({ scope: 'unit', carrier: 'livekit', purpose: 'Squad chatter', channel_slug: null });
        const e = await refusal(updateNet(ORG, ACTOR, 'unit:3', { name: 'Renamed' }));
        expect(e.message).toBe('A unit net takes its unit\'s name. Rename the unit to rename its net.');
        expect(h.db.tables.units.find(r => r.id === 3)?.name).toBe('2nd Squad');
    });

    it('a unit whose net is switched off is refused in words', async () => {
        const e = await refusal(updateNet(ORG, ACTOR, 'unit:4', { purpose: 'x' }));
        expect(e.message).toBe('This unit\'s net is switched off. Turn it on in the unit editor first.');
        expect(writes()).toEqual([]);
    });

    it.each([
        ['channel:secret', 'channel'],
        ['unit:9', 'unit'],
        [`net:${OTHER_NET}`, 'net'],
    ])('another org\'s %s is refused as a cross-org denial, with nothing written', async (key, kind) => {
        const e = await refusal(updateNet(ORG, ACTOR, key, { purpose: 'mine now' }));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect((e as SecurityDenial).auditEvent).toBe('authz.cross_org.denied');
        expect((e as SecurityDenial).auditFields).toMatchObject({ organizationId: ORG, netKind: kind });
        expect(JSON.stringify((e as SecurityDenial).auditFields)).not.toContain('secret');
        expect(writes()).toEqual([]);
    });

    it.each([['garbage'], ['channel:'], ['unit:0'], ['unit:01'], ['net:not-a-uuid'], [42], [null]])('a malformed key %j is refused before any read', async (key) => {
        await expect(updateNet(ORG, ACTOR, key, { purpose: 'x' })).rejects.toThrow('That net was not found.');
        expect(h.db.calls).toEqual([]);
    });

    it('a request net row is never edited here', async () => {
        h.db.tables.service_requests = [{ id: 'SR-K3F9QZ', organization_id: ORG, status: 'Accepted', client_id: 5 }];
        h.db.tables.comms_nets.push({ id: 'ffffffff-0000-4000-8000-0000000000ff', organization_id: ORG, scope: 'request', carrier: 'livekit', request_id: 'SR-K3F9QZ', name: 'Request SR-K3F9QZ', sort_order: 0, channel_slug: null, unit_id: null, operation_id: null });
        const e = await refusal(updateNet(ORG, ACTOR, 'net:ffffffff-0000-4000-8000-0000000000ff', { purpose: 'x' }));
        expect(e.message).toBe('Only standing and unit nets are edited here.');
        expect(writes()).toEqual([]);
    });
});

describe('reorderStandingNets — the order persists, in each net\'s own store', () => {
    it('writes (i+1)*10 to radio_channels for LiveKit nets and to comms_nets for the rest, and the editor reads it back', async () => {
        const { key: ts } = await createStandingNet(ORG, ACTOR, { name: 'Ops TS', carrier: 'teamspeak' });
        await reorderStandingNets(ORG, ['channel:tac-1', ts, 'channel:dispatch']);
        expect(h.db.tables.radio_channels.find(r => r.organization_id === ORG && r.id === 'tac-1')?.sort_order).toBe(10);
        expect(h.db.tables.radio_channels.find(r => r.organization_id === ORG && r.id === 'dispatch')?.sort_order).toBe(30);
        expect(rows('comms_nets').find(r => `net:${r.id}` === ts)?.sort_order).toBe(20);
        // OTHER's same-slug channel keeps its order.
        expect(h.db.tables.radio_channels.find(r => r.organization_id === OTHER && r.id === 'dispatch')?.sort_order).toBe(10);
        const listed = await listNetsForEditor(ORG);
        expect(listed.nets.filter(n => n.scope === 'standing').map(n => n.key)).toEqual(['channel:tac-1', ts, 'channel:dispatch']);
    });

    it('a key from another org refuses the whole reorder before any write', async () => {
        h.db.calls = [];
        const e = await refusal(reorderStandingNets(ORG, ['channel:tac-1', 'channel:secret', 'channel:dispatch']));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(writes()).toEqual([]);
        const e2 = await refusal(reorderStandingNets(ORG, ['channel:tac-1', `net:${OTHER_NET}`]));
        expect(e2).toBeInstanceOf(SecurityDenial);
        expect(writes()).toEqual([]);
    });

    it.each([
        [[], 'Nothing to reorder.'],
        ['channel:tac-1', 'Nothing to reorder.'],
        [['unit:3'], 'Unit nets follow the unit order. Reorder them in the unit editor.'],
        [['channel:tac-1', 'channel:tac-1'], 'A net appears twice in the new order.'],
        [['channel:tac-1', 'nonsense'], 'That net was not found.'],
    ])('refuses %j in words, with nothing written', async (keys, message) => {
        await expect(reorderStandingNets(ORG, keys)).rejects.toThrow(message);
        expect(writes()).toEqual([]);
    });
});

describe('deleteStandingNet — refused while in use, otherwise the channel and all it carried', () => {
    it('the start net is refused 409 NET_IN_USE, with its counts and the editor\'s own words, and nothing is deleted', async () => {
        const e = await refusal(deleteStandingNet(ORG, 'channel:dispatch'));
        expect(e).toBeInstanceOf(RenderableDenial);
        const d = e as RenderableDenial;
        expect(d.httpStatus).toBe(409);
        expect(d.clientCode).toBe('NET_IN_USE');
        // The counts the editor words its reader's way out from (the 409 body spreads them).
        expect(d.clientData).toEqual({ startNet: true, linkedUnits: 0 });
        expect(d.message).toBe('People start on this net. Make another LiveKit net the start net first.');
        expect(d.message).toBe(START_NET_IN_USE_WORDS);
        expect(d.auditFields).toEqual({ organizationId: ORG, startNet: true, linkedUnits: 0 });
        expect(writes()).toEqual([]);
    });

    it('a net units link to is refused with the count and a way out anyone can follow (Admin console › Structure › Units); the start net AND links say both', async () => {
        h.db.tables.units.push(
            { id: 5, organization_id: ORG, name: 'A', sort_order: 3, has_radio_channel: true, linked_channel_id: 'tac-1' },
            { id: 6, organization_id: ORG, name: 'B', sort_order: 4, has_radio_channel: true, linked_channel_id: 'tac-1' },
            // Another org's unit linking a same-named slug is not this org's dependency.
            { id: 10, organization_id: OTHER, name: 'C', sort_order: 1, has_radio_channel: true, linked_channel_id: 'dispatch' },
        );
        const e = await refusal(deleteStandingNet(ORG, 'channel:tac-1'));
        expect((e as RenderableDenial).clientData).toEqual({ startNet: false, linkedUnits: 2 });
        expect(e.message).toBe('2 units use this as their unit net. Someone who manages units can unlink them in Admin console › Structure › Units.');

        h.db.tables.units.push({ id: 8, organization_id: ORG, name: 'Wolfpack Delta', sort_order: 5, has_radio_channel: true, linked_channel_id: 'dispatch' });
        const both = await refusal(deleteStandingNet(ORG, 'channel:dispatch'));
        expect((both as RenderableDenial).clientData).toEqual({ startNet: true, linkedUnits: 1 });
        expect(both.message).toBe('People start on this net. Make another LiveKit net the start net first. A unit uses this as its unit net. Someone who manages units can unlink it in Admin console › Structure › Units.');
        // No unit's name rides on the refusal: the counts are all it carries.
        expect(JSON.stringify([(both as RenderableDenial).clientData, both.message])).not.toContain('Wolfpack');
        expect(writes()).toEqual([]);
    });

    it('fails closed when the link count cannot be read', async () => {
        h.db.failNext.push({ table: 'units', verb: 'select' });
        await expect(deleteStandingNet(ORG, 'channel:tac-1')).rejects.toThrow('Failed to read the net');
        expect(writes()).toEqual([]);
    });

    it('a free LiveKit net goes with its overlay and rules (FK cascade); the same slug in another org stays', async () => {
        await updateNet(ORG, ACTOR, 'channel:tac-1', { purpose: 'x' });
        await setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', [{ preset: 'everyone' }], []);
        h.db.tables.radio_channels.push({ id: 'tac-1', organization_id: OTHER, name: 'Their Tac', sort_order: 30 });
        h.db.emits = [];
        await deleteStandingNet(ORG, 'channel:tac-1');
        expect(rows('radio_channels').map(r => r.id)).toEqual(['dispatch']);
        expect(rows('comms_nets').filter(r => r.channel_slug === 'tac-1')).toEqual([]);
        expect(rows('comms_net_access')).toEqual([]);
        expect(rows('radio_channels', OTHER).map(r => r.id).sort()).toEqual(['dispatch', 'secret', 'tac-1']);
        expect(events()).toEqual([`db-changes-${ORG}:reference_update`, `db-staff-${ORG}:comms_update`]);
    });

    it('a written net is one row; another org\'s is refused; a unit is never deleted here', async () => {
        const { key } = await createStandingNet(ORG, ACTOR, { name: 'Ops TS', carrier: 'teamspeak' });
        await deleteStandingNet(ORG, key);
        expect(rows('comms_nets').filter(r => r.scope === 'standing' && r.carrier === 'teamspeak')).toEqual([]);
        h.db.calls = [];
        expect(await refusal(deleteStandingNet(ORG, `net:${OTHER_NET}`))).toBeInstanceOf(SecurityDenial);
        expect(await refusal(deleteStandingNet(ORG, 'channel:secret'))).toBeInstanceOf(SecurityDenial);
        await expect(deleteStandingNet(ORG, 'unit:3')).rejects.toThrow('A unit\'s net is switched off in the unit editor, not deleted here.');
        expect(writes()).toEqual([]);
        expect(rows('comms_nets', OTHER)).toHaveLength(2);
    });
});

describe('setNetAccess — advisory lists, every subject checked before any write', () => {
    it('adopts the net and records the list; the editor reads it back under the right mode', async () => {
        const out = await setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', [
            { preset: 'on_duty' }, { preset: 'unit', unitId: 3 }, { preset: 'permission', permission: 'operations:view' }, { preset: 'role', roleId: 11 },
        ], []);
        expect(out).toEqual({ key: 'channel:tac-1', count: 4 });
        const net = (await listNetsForEditor(ORG)).nets.find(n => n.key === 'channel:tac-1');
        expect(net?.access.hear).toEqual([
            { preset: 'on_duty' }, { preset: 'unit', unitId: 3 }, { preset: 'permission', permission: 'operations:view' }, { preset: 'role', roleId: 11 },
        ]);
        expect(net?.access.speak).toEqual([]);
        expect(rows('comms_net_access').every(r => r.created_by === ACTOR && r.mode === 'hear')).toBe(true);
    });

    it.each([
        [[{ preset: 'unit', unitId: 9 }], SecurityDenial, 'A unit in that list is not in this organization.'],
        [[{ preset: 'role', roleId: 12 }], SecurityDenial, 'A role in that list is not in this organization.'],
        [[{ preset: 'permission', permission: 'made:up' }], SecurityDenial, 'Pick a permission a role can hold.'],
        [[{ preset: 'permission', permission: 'user:manage:self' }], SecurityDenial, 'Pick a permission a role can hold.'],
    ])('refuses %j before ANY write — not even the adoption', async (rules, cls, message) => {
        const e = await refusal(setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', rules, []));
        expect(e).toBeInstanceOf(cls);
        expect(e.message).toBe(message);
        expect(writes()).toEqual([]);
    });

    it.each([
        [[{ preset: 'everyone', unitId: 3 }]],
        [[{ preset: 'unit' }]],
        [[{ preset: 'permission', permission: 'NOT A PERM' }]],
        [[{ preset: 'officers' }]],
        [['everyone']],
    ])('a malformed rule %j is refused in words', async (rules) => {
        await expect(setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', rules, [])).rejects.toThrow('That rule isn\'t one of the five presets.');
        expect(writes()).toEqual([]);
    });

    it('refuses a bad mode, a non-list and an over-long list', async () => {
        await expect(setNetAccess(ORG, ACTOR, 'channel:tac-1', 'shout', [], [])).rejects.toThrow('Pick hear or speak.');
        await expect(setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', { preset: 'everyone' }, [])).rejects.toThrow('Send the list as a list of rules.');
        const many = Array.from({ length: COMMS_ACCESS_RULES_MAX + 1 }, () => ({ preset: 'everyone' }));
        await expect(setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', many, [])).rejects.toThrow(`Keep a list to ${COMMS_ACCESS_RULES_MAX} rules.`);
        expect(writes()).toEqual([]);
    });

    it('is a diff: the removed rules are deleted FIRST, the kept one keeps its row, the added one is inserted', async () => {
        const first: CommsAccessRule[] = [{ preset: 'everyone' }, { preset: 'unit', unitId: 3 }];
        await setNetAccess(ORG, ACTOR, 'unit:3', 'speak', first, []);
        const keptId = rows('comms_net_access').find(r => r.preset === 'unit')?.id;
        h.db.calls = [];
        await setNetAccess(ORG, ACTOR, 'unit:3', 'speak', [{ preset: 'unit', unitId: 3 }, { preset: 'role', roleId: 11 }], keysOf(first));
        const w = writes('comms_net_access');
        expect(w.map(c => c.verb)).toEqual(['delete', 'insert']);
        const now = rows('comms_net_access');
        expect(now.map(r => r.preset).sort()).toEqual(['role', 'unit']);
        expect(now.find(r => r.preset === 'unit')?.id).toBe(keptId);
    });

    it('a failure between the delete and the insert leaves the list NARROWER than both, never wider', async () => {
        const first: CommsAccessRule[] = [{ preset: 'everyone' }, { preset: 'unit', unitId: 3 }];
        await setNetAccess(ORG, ACTOR, 'unit:3', 'hear', first, []);
        h.db.failNext.push({ table: 'comms_net_access', verb: 'insert' });
        await expect(setNetAccess(ORG, ACTOR, 'unit:3', 'hear', [{ preset: 'unit', unitId: 3 }, { preset: 'on_duty' }], keysOf(first))).rejects.toThrow('Failed to save the list');
        expect(rows('comms_net_access').map(r => r.preset)).toEqual(['unit']);
    });

    it('the hear and speak lists are separate', async () => {
        await setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', [{ preset: 'everyone' }], []);
        await setNetAccess(ORG, ACTOR, 'channel:tac-1', 'speak', [{ preset: 'role', roleId: 11 }], []);
        await setNetAccess(ORG, ACTOR, 'channel:tac-1', 'speak', [], keysOf([{ preset: 'role', roleId: 11 }]));
        const net = (await listNetsForEditor(ORG)).nets.find(n => n.key === 'channel:tac-1');
        expect(net?.access).toEqual({ hear: [{ preset: 'everyone' }], speak: [] });
    });

    it('the same rule twice is one row', async () => {
        await setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', [{ preset: 'everyone' }, { preset: 'everyone' }], []);
        expect(rows('comms_net_access')).toHaveLength(1);
    });

    it('a raw database error never reaches the caller', async () => {
        h.db.failNext.push({ table: 'comms_net_access', verb: 'select' });
        const e = await refusal(setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', [], []));
        expect(e.message).toBe('Failed to read the list');
        expect(e.message).not.toContain(DB_SECRET_TEXT);
    });
});

// =============================================================================
// The review's server items; whole lists, a save that names its base, the unusable legacy channel,
// the start net's check, and a create that never invites a duplicate.
// =============================================================================

const everyone: CommsAccessRule = { preset: 'everyone' };
const onDuty: CommsAccessRule = { preset: 'on_duty' };
const squad: CommsAccessRule = { preset: 'unit', unitId: 3 };
const officers: CommsAccessRule = { preset: 'role', roleId: 11 };

/** `n` units of this org with their radio OFF (so none is a net), ids from `from`: rule subjects. */
function seedSubjectUnits(from: number, n: number): CommsAccessRule[] {
    const out: CommsAccessRule[] = [];
    for (let i = 0; i < n; i++) {
        h.db.tables.units.push({ id: from + i, organization_id: ORG, name: `Subject ${from + i}`, sort_order: 100 + i, has_radio_channel: false, linked_channel_id: null });
        out.push({ preset: 'unit', unitId: from + i });
    }
    return out;
}

/** A written (TeamSpeak) standing net of this org, stored directly, with its id. */
function seedWrittenNet(i: number): string {
    const id = `abcd0000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    h.db.tables.comms_nets.push({ id, organization_id: ORG, scope: 'standing', carrier: 'teamspeak', name: `Net ${String(i).padStart(3, '0')}`, sort_order: 100 + i, channel_slug: null, unit_id: null, request_id: null, operation_id: null });
    return id;
}

let ruleSerial = 90_000;
function seedRules(netId: string, mode: 'hear' | 'speak', rules: CommsAccessRule[]): void {
    for (const r of rules) {
        h.db.tables.comms_net_access.push({
            id: ++ruleSerial, organization_id: ORG, net_id: netId, mode, preset: r.preset,
            unit_id: r.unitId ?? null, permission: r.permission ?? null, role_id: r.roleId ?? null, created_by: null,
        });
    }
}

describe('setNetAccess — a save names the list it loaded; a stale one is refused 409 STALE_LIST before any write', () => {
    it('a list changed since the editor loaded it is refused in words, with nothing written and nothing emitted', async () => {
        await setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', [everyone, squad], []);
        const before = JSON.stringify(rows('comms_net_access'));
        h.db.calls = [];
        h.db.emits = [];
        // Manager B opened the list before A saved it: B's base is the empty list.
        const e = await refusal(setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', [onDuty], []));
        expect(e).toBeInstanceOf(RenderableDenial);
        const d = e as RenderableDenial;
        expect([d.httpStatus, d.clientCode, d.message]).toEqual([409, 'STALE_LIST', STALE_LIST_WORDS]);
        expect(STALE_LIST_WORDS).toBe('Someone changed this list while you had it open. Reload it and try again.');
        expect(d.auditFields).toEqual({ organizationId: ORG });
        expect(writes()).toEqual([]);
        expect(h.db.emits).toEqual([]);
        expect(JSON.stringify(rows('comms_net_access'))).toBe(before);
    });

    it.each([
        ['a base missing a stored rule', [everyone]],
        ['a base naming a rule that is not stored', [everyone, squad, onDuty]],
        ['a base with one rule swapped', [everyone, officers]],
    ])('%s is stale', async (_label, base) => {
        await setNetAccess(ORG, ACTOR, 'unit:3', 'speak', [everyone, squad], []);
        h.db.calls = [];
        const e = await refusal(setNetAccess(ORG, ACTOR, 'unit:3', 'speak', [], keysOf(base)));
        expect((e as RenderableDenial).clientCode).toBe('STALE_LIST');
        expect(writes()).toEqual([]);
        expect(rows('comms_net_access').map(r => r.preset).sort()).toEqual(['everyone', 'unit']);
    });

    it('the base that matches saves, in any order; the other mode\'s list is not part of it', async () => {
        await setNetAccess(ORG, ACTOR, 'unit:3', 'speak', [everyone, squad, officers], []);
        await setNetAccess(ORG, ACTOR, 'unit:3', 'hear', [onDuty], []);
        await setNetAccess(ORG, ACTOR, 'unit:3', 'speak', [onDuty], keysOf([officers, everyone, squad]));
        const net = (await listNetsForEditor(ORG)).nets.find(n => n.key === 'unit:3');
        expect(net?.access).toEqual({ hear: [onDuty], speak: [onDuty] });
    });

    it('two managers who loaded the same list: the first save lands, the second is refused — no merge past the cap', async () => {
        const subjects = seedSubjectUnits(100, 2 * COMMS_ACCESS_RULES_MAX);
        const a = subjects.slice(0, COMMS_ACCESS_RULES_MAX);
        const b = subjects.slice(COMMS_ACCESS_RULES_MAX);
        await setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', a, []);
        const e = await refusal(setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', b, []));
        expect((e as RenderableDenial).clientCode).toBe('STALE_LIST');
        expect(rows('comms_net_access')).toHaveLength(COMMS_ACCESS_RULES_MAX);
        expect(rows('comms_net_access').map(r => r.unit_id)).toEqual(a.map(r => r.unitId));
    });

    it('a net with no list yet, saved from a base that names rules, is refused before the adoption is written', async () => {
        const e = await refusal(setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', [onDuty], keysOf([everyone])));
        expect((e as RenderableDenial).clientCode).toBe('STALE_LIST');
        expect(writes()).toEqual([]);
        expect(rows('comms_nets').filter(r => r.channel_slug === 'tac-1')).toEqual([]);
    });

    it('a rule another save inserted between the read and the insert (23505) is STALE_LIST too, never a raw failure', async () => {
        h.db.failNext.push({ table: 'comms_net_access', verb: 'insert', error: { code: '23505', message: 'duplicate key value violates unique constraint' } });
        const e = await refusal(setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', [everyone], []));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect([(e as RenderableDenial).clientCode, e.message]).toEqual(['STALE_LIST', STALE_LIST_WORDS]);
    });

    it('a net another save adopted first (with a rule) is read again after the adoption: stale, and nothing of this save lands', async () => {
        const client = h.db.client as { from: (t: string) => Record<string, unknown> };
        const realFrom = client.from;
        let raced = false;
        client.from = (t: string) => {
            const b = realFrom(t);
            if (t === 'comms_nets') {
                const realInsert = b.insert as (r: unknown) => unknown;
                b.insert = (r: unknown) => {
                    // Manager A's save lands first: it adopts tac-1 and records "everyone".
                    if (!raced) {
                        raced = true;
                        h.db.tables.comms_nets.push({ id: 'abab0000-0000-4000-8000-00000000000a', organization_id: ORG, scope: 'standing', carrier: 'livekit', channel_slug: 'tac-1', name: null, sort_order: 0, unit_id: null, request_id: null, operation_id: null });
                        seedRules('abab0000-0000-4000-8000-00000000000a', 'hear', [everyone]);
                    }
                    return realInsert(r);
                };
            }
            return b;
        };
        try {
            const e = await refusal(setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', [onDuty], []));
            expect(raced).toBe(true);
            expect((e as RenderableDenial).clientCode).toBe('STALE_LIST');
        } finally {
            client.from = realFrom;
        }
        expect(rows('comms_net_access').map(r => r.preset)).toEqual(['everyone']);
    });

    it.each([
        ['no base at all', undefined],
        ['a base that is not a list', 'everyone|||'],
        ['a base holding a non-string', ['everyone|||', 5]],
        ['a base far too long', Array.from({ length: 1001 }, (_, i) => `unit|${i}||`)],
    ])('%s is refused in words before anything is read', async (_label, base) => {
        await expect(setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', [everyone], base)).rejects.toThrow('Reload the list and try again.');
        expect(h.db.calls).toEqual([]);
    });
});

describe('listNetsForEditor — every list whole, for the listed nets only; the meta counts nets, never rules', () => {
    it('12 nets with full lists (1,200 rules) come back WHOLE, paged past a max-rows below the page size', async () => {
        const subjects = seedSubjectUnits(100, COMMS_ACCESS_RULES_MAX);
        const ids = Array.from({ length: 12 }, (_, i) => seedWrittenNet(i));
        for (const id of ids) {
            seedRules(id, 'hear', subjects);
            seedRules(id, 'speak', [...subjects].reverse());
        }
        expect(h.db.tables.comms_net_access).toHaveLength(1200);
        h.db.maxRows = 300;
        const out = await listNetsForEditor(ORG);
        for (const id of ids) {
            const net = out.nets.find(n => n.key === `net:${id}`);
            expect(net?.access.hear, id).toEqual(subjects);
            expect(net?.access.speak, id).toEqual([...subjects].reverse());
        }
        // Nets, never rules: 2 channels, 1 unit net, 12 overlay rows.
        expect(out.meta).toEqual({ cap: 1000, returned: 12, saturated: false, oldestIncludedAt: null });
    });

    it('asks only for the listed nets\' rules, at most 100 net ids a read; a switched-off unit\'s rules are never read', async () => {
        const ids = Array.from({ length: 150 }, (_, i) => seedWrittenNet(i));
        for (const id of ids) seedRules(id, 'hear', [everyone]);
        const offUnitNet = 'abab0000-0000-4000-8000-000000000004';
        h.db.tables.comms_nets.push({ id: offUnitNet, organization_id: ORG, scope: 'unit', carrier: 'livekit', unit_id: 4, name: null, sort_order: 0, channel_slug: null, request_id: null, operation_id: null });
        seedRules(offUnitNet, 'hear', [onDuty]);
        const out = await listNetsForEditor(ORG);
        for (const id of ids) expect(out.nets.find(n => n.key === `net:${id}`)?.access.hear, id).toEqual([everyone]);
        const ruleReads = h.db.calls.filter(c => c.table === 'comms_net_access');
        const asked = new Set<string>();
        for (const c of ruleReads) {
            expect(c.filters).toContainEqual(['eq', 'organization_id', ORG]);
            const inList = c.filters.find(f => f[0] === 'in' && f[1] === 'net_id');
            const netIds = (inList?.[2] ?? []) as string[];
            expect(netIds.length).toBeGreaterThan(0);
            expect(netIds.length).toBeLessThanOrEqual(100);
            for (const n of netIds) asked.add(n);
            if (!c.head) expect(c.range, 'a page is bounded').not.toBeNull();
        }
        expect([...asked].sort()).toEqual([...ids].sort());
        expect(asked.has(offUnitNet)).toBe(false);
    });

    it('a rules read that fails fails the editor read — never a list shown short', async () => {
        const id = seedWrittenNet(1);
        seedRules(id, 'hear', [everyone]);
        h.db.failNext.push({ table: 'comms_net_access', verb: 'select' });
        const e = await refusal(listNetsForEditor(ORG));
        expect(e.message).toBe('Failed to read the nets');
        expect(e.message).not.toContain(DB_SECRET_TEXT);
    });

    it('with no overlay no rule is read at all', async () => {
        h.db.tables.comms_nets = [];
        await listNetsForEditor(ORG);
        expect(h.db.calls.filter(c => c.table === 'comms_net_access')).toEqual([]);
    });
});

describe('listNetsForEditor — permissionChoices: what the "A permission" preset offers is what a save takes', () => {
    // The catalogue as a clone can hold it; lower-case words joined by colons, at most 64).
    const CATALOGUE: Row[] = [
        { id: 1, name: 'radio:manage' },
        { id: 2, name: 'operations:view' },
        { id: 3, name: 'user:manage:self' },
        { id: 4, name: 'wiki:view' },
        { id: 5, name: 'Admin:Access' },
        { id: 6, name: 'nocolon' },
        { id: 7, name: `admin:${'x'.repeat(60)}` },
        { id: 8, name: 'admin:access' },
        { id: 9, name: 'request:set_lead' },
    ];
    const OFFERED = ['admin:access', 'operations:view', 'radio:manage', 'request:set_lead', 'wiki:view'];

    beforeEach(() => { h.db.tables.permissions = CATALOGUE.map(r => ({ ...r })); });

    it('the catalogue\'s names in the rule\'s shape, never user:manage:self, sorted, names only', async () => {
        const out = await listNetsForEditor(ORG);
        expect(out.permissionChoices).toEqual(OFFERED);
        expect(Object.keys(out).sort()).toEqual(['meta', 'nets', 'permissionChoices']);
    });

    it('every name offered is one a save takes, and no name a save refuses is offered — one rule, both sides', async () => {
        const offered = new Set((await listNetsForEditor(ORG)).permissionChoices);
        // Every catalogue row, plus a well-shaped name the catalogue does not hold.
        for (const name of [...CATALOGUE.map(r => String(r.name)), 'fleet:view']) {
            seed();
            h.db.tables.permissions = CATALOGUE.map(r => ({ ...r }));
            let taken = true;
            try {
                await setNetAccess(ORG, ACTOR, 'channel:tac-1', 'hear', [{ preset: 'permission', permission: name }], []);
            } catch {
                taken = false;
            }
            expect(taken, name).toBe(offered.has(name));
        }
    });

    it('the catalogue is read once, bounded at 1,000, names only (the catalogue is global: no org column exists)', async () => {
        await listNetsForEditor(ORG);
        const reads = h.db.calls.filter(c => c.table === 'permissions');
        expect(reads).toHaveLength(1);
        expect(reads[0]).toMatchObject({ verb: 'select', columns: 'name', limit: 1000, filters: [], head: false });
    });

    it('a catalogue read that fails fails the editor read — never an empty picker that hides the preset', async () => {
        h.db.failNext.push({ table: 'permissions', verb: 'select' });
        const e = await refusal(listNetsForEditor(ORG));
        expect(e.message).toBe('Failed to read the nets');
        expect(e.message).not.toContain(DB_SECRET_TEXT);
    });

    it('an empty catalogue offers nothing (and the read still succeeds)', async () => {
        h.db.tables.permissions = [];
        expect((await listNetsForEditor(ORG)).permissionChoices).toEqual([]);
    });
});

describe('an unusable legacy channel (unit-… / req-…): listed, flagged, deletable, never edited', () => {
    beforeEach(() => {
        h.db.tables.radio_channels.push(
            { id: 'unit-1', organization_id: ORG, name: 'Unit 1', type: 'public', color: '#38bdf8', sort_order: 30 },
            { id: 'req-desk', organization_id: ORG, name: 'Req desk', type: 'public', color: '#38bdf8', sort_order: 40 },
            { id: 'unit-1', organization_id: OTHER, name: 'Their Unit 1', type: 'public', color: '#38bdf8', sort_order: 30 },
        );
    });

    it('is listed as a standing net flagged unusable, with nothing of an overlay', async () => {
        const out = await listNetsForEditor(ORG);
        expect(out.nets.filter(n => n.scope === 'standing').map(n => n.key)).toEqual(['channel:dispatch', 'channel:tac-1', 'channel:unit-1', 'channel:req-desk']);
        expect(out.nets.find(n => n.key === 'channel:unit-1')).toEqual({
            key: 'channel:unit-1', scope: 'standing', carrier: 'livekit', name: 'Unit 1', legacyName: null,
            purpose: null, frequency: null, callsign: null, address: null, port: null, url: null, discordChannelId: null,
            sortOrder: 30, isStartNet: false, channelSlug: 'unit-1', unusable: true, access: { hear: [], speak: [] },
        });
        // A usable net carries no flag.
        expect(out.nets.find(n => n.key === 'channel:tac-1')).not.toHaveProperty('unusable');
        expect(JSON.stringify(out)).not.toContain('Their Unit 1');
    });

    it('can be deleted — the radio_channels row, in this org only — and says so on both channels', async () => {
        await deleteStandingNet(ORG, 'channel:unit-1');
        await deleteStandingNet(ORG, 'channel:req-desk');
        expect(rows('radio_channels').map(r => r.id)).toEqual(['dispatch', 'tac-1']);
        expect(rows('radio_channels', OTHER).map(r => r.id)).toContain('unit-1');
        expect(events()).toEqual([
            `db-changes-${ORG}:reference_update`, `db-staff-${ORG}:comms_update`,
            `db-changes-${ORG}:reference_update`, `db-staff-${ORG}:comms_update`,
        ]);
        expect(h.db.emits[1].payload).toEqual({ netKey: 'channel:unit-1' });
    });

    it('NET_IN_USE still applies: the start net, or a unit linking to it', async () => {
        h.db.tables.settings = [{ organization_id: ORG, key: 'radioConfig', value: { channelName: 'unit-1' } }];
        h.db.tables.units.push({ id: 5, organization_id: ORG, name: 'A', sort_order: 3, has_radio_channel: true, linked_channel_id: 'req-desk' });
        const start = await refusal(deleteStandingNet(ORG, 'channel:unit-1'));
        expect([(start as RenderableDenial).clientCode, (start as RenderableDenial).clientData]).toEqual(['NET_IN_USE', { startNet: true, linkedUnits: 0 }]);
        const linked = await refusal(deleteStandingNet(ORG, 'channel:req-desk'));
        expect([(linked as RenderableDenial).clientCode, (linked as RenderableDenial).clientData]).toEqual(['NET_IN_USE', { startNet: false, linkedUnits: 1 }]);
        expect(linked.message).toBe('A unit uses this as its unit net. Someone who manages units can unlink it in Admin console › Structure › Units.');
        expect(writes()).toEqual([]);
    });

    it('another org\'s channel of that id is a cross-org denial; a key with nothing after it is not a net', async () => {
        h.db.tables.radio_channels = h.db.tables.radio_channels.filter(r => !(r.organization_id === ORG && r.id === 'unit-1'));
        expect(await refusal(deleteStandingNet(ORG, 'channel:unit-1'))).toBeInstanceOf(SecurityDenial);
        await expect(deleteStandingNet(ORG, 'channel:')).rejects.toThrow('That net was not found.');
        expect(writes()).toEqual([]);
    });

    it('is reordered with the rest (the editor sends every standing key)', async () => {
        await reorderStandingNets(ORG, ['channel:req-desk', 'channel:tac-1', 'channel:unit-1', 'channel:dispatch']);
        const order = Object.fromEntries(rows('radio_channels').map(r => [r.id, r.sort_order]));
        expect(order).toEqual({ 'req-desk': 10, 'tac-1': 20, 'unit-1': 30, dispatch: 40 });
    });

    it('takes no edit and no list, in words, with nothing written', async () => {
        await expect(updateNet(ORG, ACTOR, 'channel:unit-1', { name: 'Renamed' })).rejects.toThrow('This net can only be deleted: its id reads as a unit or request room. Make a new net instead.');
        await expect(updateNet(ORG, ACTOR, 'channel:req-desk', { purpose: 'x' })).rejects.toThrow('This net can only be deleted: its id reads as a unit or request room. Make a new net instead.');
        await expect(setNetAccess(ORG, ACTOR, 'channel:unit-1', 'hear', [everyone], [])).rejects.toThrow('This net can only be deleted: its id reads as a unit or request room. Make a new net instead.');
        await expect(updateNet(ORG, ACTOR, 'channel:bad"quote', { purpose: 'x' })).rejects.toThrow('This net can only be deleted: its id has a character a net can\'t use. Make a new net instead.');
        expect(writes()).toEqual([]);
    });
});

describe('checkStartNet — admin:update_radio_config\'s start net is one of this org\'s usable nets, or none', () => {
    it('this org\'s channel is kept; empty and null clear it', async () => {
        await expect(checkStartNet(ORG, 'tac-1')).resolves.toBe('tac-1');
        await expect(checkStartNet(ORG, '')).resolves.toBe('');
        await expect(checkStartNet(ORG, null)).resolves.toBeNull();
    });

    it.each([
        ['another org\'s channel id', 'secret'],
        ['no channel at all', 'nowhere'],
        ['a unit room', 'unit-3'],
        ['a non-string', 42],
        ['an object', { id: 'tac-1' }],
    ])('%s is refused as not one of this org\'s nets', async (_label, value) => {
        const e = await refusal(checkStartNet(ORG, value));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e.message).toBe(NOT_ORG_NET_WORDS);
        expect(NOT_ORG_NET_WORDS).toBe('That net isn\'t one of this org\'s nets.');
        expect((e as SecurityDenial).auditFields).toEqual({ fn: 'checkStartNet', organizationId: ORG });
    });

    it('this org\'s unusable legacy channel is refused in its own words', async () => {
        h.db.tables.radio_channels.push({ id: 'unit-1', organization_id: ORG, name: 'Unit 1', type: 'public', color: '#38bdf8', sort_order: 30 });
        await expect(checkStartNet(ORG, 'unit-1')).rejects.toThrow('That net can\'t be used, so nobody can start on it. Pick another.');
    });

    it('fails closed with no org', async () => {
        await expect(checkStartNet('', 'tac-1')).rejects.toThrow('checkStartNet: organizationId is required');
        expect(h.db.calls).toEqual([]);
    });
});
