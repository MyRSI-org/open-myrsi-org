import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import React from 'react';
import type { BoardNet, CommsBoardRead, User } from '../types';

// =============================================================================
// A Discord net's row on the comms board. Three answers.
//   - live: the linked members in each bound channel by member id (drawn as MemberChips) and "N not linked" as a count only, never a name
//     or a Discord id;
//   - Unavailable (no heartbeat inside 90 s, a state the worker is not seeing in, or our own read failing)
//   - off (the bot is off): nothing claimed; the net stays written down.
// Each viewer's hear rule cuts the Discord rows as it cuts LiveKit's: only the nets they were given as rows are read or counted.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as import('./helpers/discordVoiceDb').VoiceDb,
    heard: [] as BoardNet[],
    livekit: { configured: false } as Record<string, unknown>,
}));

vi.mock('../lib/db/notifications', () => ({ notify: async () => ({ recipientIds: [] }) }));
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const { makeVoiceDb } = await import('./helpers/discordVoiceDb');
    h.db = makeVoiceDb();
    return { ...actual, supabase: h.db.client };
});
vi.mock('../lib/db/commsHear', () => ({
    hearableNets: async () => ({ nets: h.heard, client: false, manager: true, meta: { cap: 200, returned: h.heard.length, saturated: false, oldestIncludedAt: null }, startRoom: null }),
}));
vi.mock('../lib/radio', () => ({ readLiveKitRooms: async () => h.livekit }));
vi.mock('../lib/carrierConfig', () => ({ noteCarrierState: () => undefined }));
vi.mock('../contexts/RadioContext', () => ({ useRadio: () => ({ nets: [], talkRoom: null, listenTo: vi.fn(), talkOn: vi.fn(), stopListening: vi.fn() }) }));
vi.mock('../components/shared/comms/AllStationsComposer', () => ({ default: () => null }));
vi.mock('../components/views/tools/StarCommsNetsPanel', () => ({ default: () => null }));
vi.mock('../components/shared/ui', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../components/shared/ui')>();
    return { ...actual, MemberChip: ({ userId }: { userId: number }) => <span data-testid="member-chip">{`member ${userId}`}</span> };
});

const { getCommsBoard } = await import('../lib/db/commsBoard');
const { parseCommsBoardRead } = await import('../lib/commsVoice');
const { boardRows, discordPlacesEveryone, discordPresenceOf } = await import('../components/views/operations/dispatch/commsBoardModel');
const { commsBoardView } = await import('../hooks/useCommsBoard');
const CommsBoard = (await import('../components/views/operations/dispatch/CommsBoard')).default;
const { writtenNet, standingNet, room } = await import('./fixtures/commsBoardFixture');

const ORG = '11111111-1111-4111-8111-111111111111';
const GUILD = '200000000000000002';
const NET_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NET_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NET_H = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const C1 = '400000000000000001';
const C2 = '400000000000000002';
const C3 = '400000000000000003';
const HANGAR = writtenNet(NET_A, 'discord_voice', 'Hangar Bay', { discordChannelId: C1 });
const RESCUE = writtenNet(NET_B, 'discord_voice', 'Rescue', { discordChannelId: C2 });
const COMMAND = standingNet('command', 'Command');
const u = (n: number) => `5000000000000000${String(n).padStart(2, '0')}`;
const NOW = Date.parse('2026-11-17T10:00:00.000Z');
const VIEWER = { id: 99, permissions: ['request:dispatch'] } as never;

function seed(link: Record<string, unknown> | null) {
    h.db.tables.comms_discord_links = link === null ? [] : [{ organization_id: ORG, enabled: true, state: 'live', guild_id: GUILD, last_heartbeat_at: new Date(NOW - 30_000).toISOString(), ...link }];
    h.db.tables.comms_discord_voice = [
        { organization_id: ORG, discord_user_id: u(1), channel_id: C1, net_id: NET_A, user_id: 5 },
        { organization_id: ORG, discord_user_id: u(2), channel_id: C1, net_id: NET_A, user_id: null },
        { organization_id: ORG, discord_user_id: u(3), channel_id: C1, net_id: NET_A, user_id: null },
        { organization_id: ORG, discord_user_id: u(4), channel_id: C2, net_id: NET_B, user_id: 7 },
        // A net this viewer was not given as a row (another viewer's hear rule).
        { organization_id: ORG, discord_user_id: u(5), channel_id: C3, net_id: NET_H, user_id: 11 },
    ];
    h.db.calls.length = 0;
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.heard = [COMMAND, HANGAR, RESCUE];
    h.livekit = { configured: false };
    seed({});
});
afterEach(() => { vi.useRealTimers(); cleanup(); });

const voiceReads = () => h.db.calls.filter((c) => c.table === 'comms_discord_voice').length;

describe('the server answers one of three ways', () => {
    it('live: each bound net\'s linked members by id and the rest as a count, never a Discord id', async () => {
        const read = await getCommsBoard(ORG, VIEWER);
        expect(read.discord).toEqual({
            configured: true, source: 'live', asOf: new Date(NOW).toISOString(),
            nets: [
                { netKey: `net:${NET_A}`, joinHref: `https://discord.com/channels/${GUILD}/${C1}`, userIds: [5], notLinked: 2 },
                { netKey: `net:${NET_B}`, joinHref: `https://discord.com/channels/${GUILD}/${C2}`, userIds: [7], notLinked: 0 },
            ],
        });
        const wire = JSON.stringify(read);
        for (let n = 1; n <= 5; n++) expect(wire).not.toContain(u(n));
    });

    it('the hear rule cuts it: a net the viewer was not given is neither read nor counted', async () => {
        h.heard = [COMMAND, RESCUE];
        const read = await getCommsBoard(ORG, VIEWER);
        expect(read.discord).toMatchObject({ source: 'live', nets: [{ netKey: `net:${NET_B}`, userIds: [7], notLinked: 0 }] });
        // Only the rows of the nets this viewer was given are read at all.
        expect(h.db.calls.filter((c) => c.table === 'comms_discord_voice').map((c) => c.rows)).toEqual([1]);
        expect(JSON.stringify(read)).not.toContain('"userIds":[5]');
        expect(JSON.stringify(read.discord)).not.toContain(NET_H);
    });

    it('a Discord net with no channel bound carries no reading while the worker sees: never a live "Nobody on it"', async () => {
        h.heard = [COMMAND, HANGAR, writtenNet(NET_H, 'discord_voice', 'Unbound', { discordChannelId: null })];
        const read = await getCommsBoard(ORG, VIEWER);
        expect(read.discord).toMatchObject({ source: 'live' });
        expect(JSON.stringify(read.discord)).not.toContain(NET_H);
        const view = parseCommsBoardRead(JSON.parse(JSON.stringify(read)));
        expect(view).not.toBeNull();
    });

    it('url_lost still sees (it stops the commands, not the socket)', async () => {
        seed({ state: 'url_lost' });
        expect((await getCommsBoard(ORG, VIEWER)).discord).toMatchObject({ source: 'live' });
    });

    it('unavailable: a heartbeat older than 90 s, none, or a state the worker is not seeing in; no count, no people, no voice row read', async () => {
        for (const link of [
            { last_heartbeat_at: new Date(NOW - 91_000).toISOString() },
            { last_heartbeat_at: null },
            { state: 'unavailable' },
            { state: 'connecting' },
            { state: 'token_rejected' },
        ]) {
            seed(link);
            const read = await getCommsBoard(ORG, VIEWER);
            expect(read.discord).toEqual({
                configured: true, source: 'unavailable', checkedAt: new Date(NOW).toISOString(), reason: 'lost',
                nets: [
                    { netKey: `net:${NET_A}`, joinHref: `https://discord.com/channels/${GUILD}/${C1}` },
                    { netKey: `net:${NET_B}`, joinHref: `https://discord.com/channels/${GUILD}/${C2}` },
                ],
            });
            expect(voiceReads()).toBe(0);
        }
    });

    it('our own read failing is unavailable too, never a guess', async () => {
        h.db.failing.add('comms_discord_links');
        expect((await getCommsBoard(ORG, VIEWER)).discord).toMatchObject({ source: 'unavailable', reason: 'unread' });
        seed({});
        h.db.failing.add('comms_discord_voice');
        const read = await getCommsBoard(ORG, VIEWER);
        expect(read.discord).toMatchObject({ source: 'unavailable', reason: 'unread' });
        expect(JSON.stringify(read.discord)).not.toContain('userIds');
    });

    it('off, or never turned on: nothing is claimed and nothing is read', async () => {
        for (const link of [{ enabled: false }, null]) {
            seed(link);
            expect((await getCommsBoard(ORG, VIEWER)).discord).toEqual({ configured: false });
            expect(voiceReads()).toBe(0);
        }
    });

    it('a board with no Discord net reads nothing of Discord at all', async () => {
        h.heard = [COMMAND];
        expect((await getCommsBoard(ORG, VIEWER)).discord).toEqual({ configured: false });
        expect(h.db.calls).toEqual([]);
    });

    it('LiveKit\'s answer is untouched while Discord is unavailable', async () => {
        h.livekit = { configured: true, source: 'live', asOf: new Date(NOW).toISOString(), rooms: [{ name: 'radio-command' }], occupancy: async () => [room('radio-command', [2], ['Okonkwo'])] };
        seed({ state: 'unavailable' });
        const read = await getCommsBoard(ORG, VIEWER);
        expect(read.livekit).toMatchObject({ configured: true, source: 'live', activeChannels: [{ roomName: 'radio-command', participantCount: 1 }] });
        expect(read.discord).toMatchObject({ source: 'unavailable' });
    });
});

describe('the page lands only what allows', () => {
    const base = (discord: unknown) => ({ scope: 'all', nets: [COMMAND, HANGAR], netsMeta: null, livekit: { configured: false }, discord });

    it('an unavailable answer keeps no people or count, whatever was sent', () => {
        const parsed = parseCommsBoardRead(base({ configured: true, source: 'unavailable', checkedAt: new Date(NOW).toISOString(), reason: 'lost', nets: [{ netKey: `net:${NET_A}`, joinHref: null, userIds: [5], notLinked: 2 }] }));
        expect(parsed?.discord).toEqual({ configured: true, source: 'unavailable', checkedAt: new Date(NOW).toISOString(), reason: 'lost', nets: [{ netKey: `net:${NET_A}`, joinHref: null }] });
    });

    it('refuses a net that is not one of its Discord rows, a Discord id for a count, or a link that is not Discord\'s', () => {
        const live = (n: Record<string, unknown>) => base({ configured: true, source: 'live', asOf: new Date(NOW).toISOString(), nets: [n] });
        expect(parseCommsBoardRead(live({ netKey: `net:${NET_B}`, joinHref: null, userIds: [], notLinked: 0 }))).toBeNull();
        expect(parseCommsBoardRead(live({ netKey: 'channel:command', joinHref: null, userIds: [], notLinked: 0 }))).toBeNull();
        expect(parseCommsBoardRead(live({ netKey: `net:${NET_A}`, joinHref: null, userIds: [u(1)], notLinked: 0 }))).toBeNull();
        expect(parseCommsBoardRead(live({ netKey: `net:${NET_A}`, joinHref: 'https://evil.example/x', userIds: [], notLinked: 0 }))).toBeNull();
        expect(parseCommsBoardRead(live({ netKey: `net:${NET_A}`, joinHref: null, userIds: [5], notLinked: -1 }))).toBeNull();
    });
});

describe('the board draws it', () => {
    const users = new Map<string, User>([['5', { id: 5, name: 'Chen', permissions: [] } as unknown as User]]);
    const PREFS = { timezone: 'UTC', dateFormat: 'de_24h' } as never;

    function draw(discord: CommsBoardRead['discord']) {
        const read = parseCommsBoardRead({ scope: 'all', nets: [COMMAND, HANGAR, RESCUE], netsMeta: null, livekit: { configured: true, source: 'live', asOf: new Date(NOW).toISOString(), activeChannels: [room('radio-command', [2], ['Okonkwo'])] }, discord })!;
        const view = commsBoardView({ status: 'answered', read, receivedAt: NOW } as never, NOW);
        const discordLive = view.kind === 'board' && view.discord.kind === 'reading' && view.discord.freshness === 'live';
        const rows = boardRows(read.nets, { live: true, activeChannels: read.livekit.configured && read.livekit.source === 'live' ? read.livekit.activeChannels : [] }, users, { read: read.discord, live: discordLive });
        render(<CommsBoard
            view={view} refreshing={false} onRefresh={() => undefined} rows={rows} rosterComplete powers={{ manager: true, ledUnitIds: [], viewerId: 99 }}
            showStarComms={false} prefs={PREFS} heldUserId={null} gesture={false} isTarget={() => false} dropAllowed={() => false} onMoveHere={() => undefined}
            onDropOnRow={() => undefined} onPersonGrab={() => undefined} onPersonDragStart={() => undefined} onPersonDragEnd={() => undefined}
            onMoveEveryone={() => undefined} paintsByRoom={new Map()}
        />);
        return rows;
    }

    it('live: the linked as member chips, "2 not linked" as words, the count, Open; no Discord id anywhere on the page', () => {
        draw({ configured: true, source: 'live', asOf: new Date(NOW).toISOString(), nets: [
            { netKey: `net:${NET_A}`, joinHref: `https://discord.com/channels/${GUILD}/${C1}`, userIds: [5], notLinked: 2 },
            { netKey: `net:${NET_B}`, joinHref: null, userIds: [], notLinked: 0 },
        ] });
        const group = screen.getByTestId('group-discord');
        const [hangar, rescue] = within(group).getAllByTestId('net-row');
        expect(within(hangar).getByTestId('member-chip').textContent).toBe('member 5');
        expect(within(hangar).getByTestId('discord-not-linked').textContent).toBe('2 not linked');
        expect(within(hangar).getByTestId('row-count').textContent).toBe('3');
        expect(within(hangar).getByTestId('net-open').getAttribute('href')).toBe(`https://discord.com/channels/${GUILD}/${C1}`);
        expect(within(rescue).getByTestId('nobody-on-it')).toBeTruthy();
        expect(within(rescue).queryByTestId('net-open')).toBeNull();
        expect(within(group).getByTestId('discord-freshness').textContent).toContain('3 on the nets');
        expect(screen.queryByTestId('group-written')).toBeNull();
        expect(document.body.textContent).not.toMatch(/[0-9]{17,20}/);
    });

    it('unavailable: \'s words with the time checked, no count and nobody on any Discord row, Open kept, LiveKit still live', () => {
        draw({ configured: true, source: 'unavailable', checkedAt: '2026-11-17T21:04:00.000Z', reason: 'lost', nets: [
            { netKey: `net:${NET_A}`, joinHref: `https://discord.com/channels/${GUILD}/${C1}` },
            { netKey: `net:${NET_B}`, joinHref: null },
        ] });
        const group = screen.getByTestId('group-discord');
        expect(within(group).getByTestId('discord-unavailable').textContent).toContain("We've lost our connection to Discord. Checked 21:04.");
        for (const row of within(group).getAllByTestId('net-row')) {
            expect(within(row).getByTestId('row-count').textContent).not.toMatch(/[0-9]/);
            expect(within(row).queryByTestId('member-chip')).toBeNull();
            expect(within(row).queryByTestId('discord-not-linked')).toBeNull();
            expect(within(row).queryByTestId('nobody-on-it')).toBeNull();
        }
        expect(within(group).getAllByTestId('net-open')).toHaveLength(1);
        expect(screen.getByTestId('group-livekit').querySelector('[data-carrier-unavailable]')).toBeNull();
    });

    it('off: the Discord nets stay written down, and no Discord group is drawn', () => {
        const rows = draw({ configured: false });
        expect(screen.queryByTestId('group-discord')).toBeNull();
        expect(rows.written.map((r) => r.net.name)).toEqual(['Hangar Bay', 'Rescue']);
        expect(within(screen.getByTestId('group-written')).getAllByTestId('net-row')).toHaveLength(2);
    });
});

describe('who the Discord rows place, for the unit cards', () => {
    const users = new Map<string, User>([['5', { id: 5, name: 'Chen', permissions: [] } as unknown as User]]);
    const nets = [COMMAND, HANGAR, RESCUE];
    const liveRead = { configured: true as const, source: 'live' as const, asOf: new Date(NOW).toISOString(), nets: [
        { netKey: `net:${NET_A}` as const, joinHref: null, userIds: [5, 12], notLinked: 1 },
        { netKey: `net:${NET_B}` as const, joinHref: null, userIds: [], notLinked: 0 },
    ] };

    it('live: each linked member on the net they are in, on the roster or not; every Discord net read, so the claim may stand', () => {
        const { discord } = boardRows(nets, null, users, { read: liveRead, live: true });
        expect([...discordPresenceOf(discord)]).toEqual([[5, 'Hangar Bay'], [12, 'Hangar Bay']]);
        expect(discordPlacesEveryone(discord)).toBe(true);
    });

    it('as of its time, or unavailable: nobody placed and no claim; no Discord rows adds nothing', () => {
        const asOf = boardRows(nets, null, users, { read: liveRead, live: false }).discord;
        expect(discordPresenceOf(asOf).size).toBe(0);
        expect(discordPlacesEveryone(asOf)).toBe(false);
        const down = boardRows(nets, null, users, { read: { configured: true, source: 'unavailable', checkedAt: new Date(NOW).toISOString(), reason: 'lost', nets: [] }, live: false }).discord;
        expect(down).toHaveLength(2);
        expect(discordPresenceOf(down).size).toBe(0);
        expect(discordPlacesEveryone(down)).toBe(false);
        expect(discordPlacesEveryone(boardRows(nets, null, users, { read: { configured: false }, live: false }).discord)).toBe(true);
    });
});

// A held member lands on a Discord row as on a LiveKit row, the order addressed to `discord-voice-<channel>` (the server moves them,
// invites them, or refuses, in the same outcome strip). Only a standing Discord voice net with a channel, and only while the worker is
// seen: anything else offers no Move, hidden, never greyed.
describe('a move lands on a Discord row', () => {
    const users = new Map<string, User>([['5', { id: 5, name: 'Chen', permissions: [] } as unknown as User]]);
    const PREFS = { timezone: 'UTC', dateFormat: 'de_24h' } as never;
    const live = (userIds: number[] = []) => ({ configured: true as const, source: 'live' as const, asOf: new Date(NOW).toISOString(), nets: [
        { netKey: `net:${NET_A}` as const, joinHref: null, userIds, notLinked: 0 },
        { netKey: `net:${NET_B}` as const, joinHref: null, userIds: [], notLinked: 0 },
    ] });

    it('the model: a standing Discord voice net with a channel takes moves at discord-voice-<channel> while seen; else none', async () => {
        const { onDiscordRoom } = await import('../components/views/operations/dispatch/commsBoardModel');
        const seen = boardRows([HANGAR, RESCUE], null, users, { read: live([5]), live: true }).discord;
        expect(seen.map((r) => [r.net.name, r.takesMoves, r.net.room])).toEqual([
            ['Hangar Bay', true, `discord-voice-${C1}`],
            ['Rescue', true, `discord-voice-${C2}`],
        ]);
        expect(onDiscordRoom(seen, `discord-voice-${C1}`, 5)).toBe(true);
        expect(onDiscordRoom(seen, `discord-voice-${C2}`, 5)).toBe(false);
        const down = boardRows([HANGAR], null, users, { read: { configured: true, source: 'unavailable', checkedAt: new Date(NOW).toISOString(), reason: 'lost', nets: [{ netKey: `net:${NET_A}`, joinHref: null }] }, live: false }).discord;
        expect(down.map((r) => [r.takesMoves, r.net.room])).toEqual([[false, null]]);
        const unit = boardRows([{ ...HANGAR, scope: 'unit', unitId: 4 }], null, users, { read: live(), live: true }).discord;
        expect(unit.map((r) => r.takesMoves)).toEqual([false]);
        const unbound = boardRows([{ ...HANGAR, discordChannelId: null }], null, users, { read: live(), live: true }).discord;
        expect(unbound.map((r) => r.takesMoves)).toEqual([false]);
    });

    it('the board: a held member offers Move here on a Discord row that takes moves, and the press is that row\'s order', () => {
        const read = parseCommsBoardRead({ scope: 'all', nets: [COMMAND, HANGAR, RESCUE], netsMeta: null, livekit: { configured: true, source: 'live', asOf: new Date(NOW).toISOString(), activeChannels: [] }, discord: live() })!;
        const view = commsBoardView({ status: 'answered', read, receivedAt: NOW } as never, NOW);
        const rows = boardRows(read.nets, { live: true, activeChannels: [] }, users, { read: read.discord, live: true });
        const onMoveHere = vi.fn();
        render(<CommsBoard
            view={view} refreshing={false} onRefresh={() => undefined} rows={rows} rosterComplete powers={{ manager: true, ledUnitIds: [], viewerId: 99 }}
            showStarComms={false} prefs={PREFS} heldUserId={5} gesture isTarget={(r) => r.takesMoves} dropAllowed={() => true} onMoveHere={onMoveHere}
            onDropOnRow={() => undefined} onPersonGrab={() => undefined} onPersonDragStart={() => undefined} onPersonDragEnd={() => undefined}
            onMoveEveryone={() => undefined} paintsByRoom={new Map()}
        />);
        const [hangar] = within(screen.getByTestId('group-discord')).getAllByTestId('net-row');
        within(hangar).getByTestId('move-here').click();
        expect(onMoveHere).toHaveBeenCalledWith(expect.objectContaining({ takesMoves: true, net: expect.objectContaining({ room: `discord-voice-${C1}` }) }));
    });

    it('the board: unavailable, no Move here on a Discord row even while a member is held', () => {
        const down = { configured: true as const, source: 'unavailable' as const, checkedAt: new Date(NOW).toISOString(), reason: 'lost' as const, nets: [{ netKey: `net:${NET_A}` as const, joinHref: null }] };
        const read = parseCommsBoardRead({ scope: 'all', nets: [COMMAND, HANGAR], netsMeta: null, livekit: { configured: true, source: 'live', asOf: new Date(NOW).toISOString(), activeChannels: [] }, discord: down })!;
        const view = commsBoardView({ status: 'answered', read, receivedAt: NOW } as never, NOW);
        const rows = boardRows(read.nets, { live: true, activeChannels: [] }, users, { read: read.discord, live: false });
        render(<CommsBoard
            view={view} refreshing={false} onRefresh={() => undefined} rows={rows} rosterComplete powers={{ manager: true, ledUnitIds: [], viewerId: 99 }}
            showStarComms={false} prefs={PREFS} heldUserId={5} gesture isTarget={() => true} dropAllowed={() => true} onMoveHere={() => undefined}
            onDropOnRow={() => undefined} onPersonGrab={() => undefined} onPersonDragStart={() => undefined} onPersonDragEnd={() => undefined}
            onMoveEveryone={() => undefined} paintsByRoom={new Map()}
        />);
        expect(within(screen.getByTestId('group-discord')).queryByTestId('move-here')).toBeNull();
    });
});
