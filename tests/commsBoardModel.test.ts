// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import type { CommsMoveResult, OrganizationalUnit, User } from '../types';
import {
    boardRows, busyNets, canCallNet, canMovePerson, chunkTargets, copyTextOf, groupOf, isLiveEmpty, ledUnitIdsOf, moveFailureLine,
    moveLines, movableOnRow, movingSentence, nameList, openHrefOf, outcomeLines, placesEveryone, presenceOf, rowCount, sublineOf, type BoardPowers,
} from '../components/views/operations/dispatch/commsBoardModel';
import { opNet, requestNet, room, standingNet, unitNet, writtenNet } from './fixtures/commsBoardFixture';

// =============================================================================
// The Dispatch comms board's pure half (components/views/operations/dispatch/commsBoardModel.ts)
// =============================================================================
//   - the groups (LiveKit / written down) and the LiveKit order.
//   - a row's second line, its carrier by product name, Open / Copy for a net MyRSI does not carry.
//   - who is on a row, from a reading only: LiveKit's count, the listening mark, the request's client; a
//     zero only from a LIVE reading, "Nobody on it" a live zero's alone.
//   - who may move whom and call all stations.
//   - an order's answer in its four sentences, and the whole-order refusal in the server's words.

const UUID = '6a1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const user = (id: number, name: string, unitId?: number): User => ({
    id, name, avatarUrl: '', rsiHandle: name.toLowerCase(), role: 'Member', isDuty: false, permissions: [], createdAt: '',
    ...(unitId !== undefined ? { unit: { id: unitId, name: `Unit ${unitId}` } } : {}),
} as unknown as User);
const ANN = user(1, 'Ann', 5);
const BOB = user(2, 'Bob', 6);
const CID = user(3, 'Cid', 5);
const byId = new Map([ANN, BOB, CID].map((u) => [String(u.id), u]));

const MANAGER: BoardPowers = { manager: true, ledUnitIds: [], viewerId: 99 };
const LEAD_OF_5: BoardPowers = { manager: false, ledUnitIds: [5], viewerId: 99 };
const MEMBER: BoardPowers = { manager: false, ledUnitIds: [], viewerId: 99 };

describe('groups and order', () => {
    it('LiveKit carries the LiveKit group; every other carrier is written down', () => {
        expect(groupOf(standingNet('command', 'Command'))).toBe('livekit');
        for (const c of ['discord_voice', 'teamspeak', 'in_game', 'starcomms', 'external', 'other'] as const) {
            expect(groupOf(writtenNet(UUID, c, 'X')), c).toBe('written');
        }
    });

    it('the LiveKit rows read standing, then requests, units, operations; inside a scope the server\'s order stands', () => {
        const nets = [
            unitNet(7, '2nd Recovery'), standingNet('command', 'Command'), opNet(UUID, 'OP THRESHER'),
            requestNet('SR-K3F9QZ', 'Rescue 1'), standingNet('ops', 'Ops'), writtenNet(UUID, 'in_game', 'Flight'),
            requestNet('SR-AAAAAA', 'Request SR-AAAAAA'),
        ];
        const { livekit, written } = boardRows(nets, null, byId);
        expect(livekit.map((r) => r.net.name)).toEqual(['Command', 'Ops', 'Rescue 1', 'Request SR-AAAAAA', '2nd Recovery', 'OP THRESHER']);
        expect(written.map((r) => r.net.name)).toEqual(['Flight']);
    });
});

describe('a row\'s words', () => {
    it('the second line per scope, never a raw id, never "we do"', () => {
        expect(sublineOf(standingNet('command', 'Command', { purpose: 'Command net' }))).toBe('Standing · Command net');
        expect(sublineOf(standingNet('command', 'Command'))).toBe('Standing');
        expect(sublineOf(unitNet(7, '2nd Recovery', { legacyName: 'SQD-2ND' }))).toBe('Unit net · was SQD-2ND');
        expect(sublineOf(unitNet(7, '2nd Recovery'))).toBe('Unit net');
        expect(sublineOf(requestNet('SR-K3F9QZ', 'Rescue 1'))).toBe('Request SR-K3F9QZ · client and crew');
        // The name already says which request: the line does not say it twice.
        expect(sublineOf(requestNet('SR-K3F9QZ', 'Request SR-K3F9QZ'))).toBe('Request · client and crew');
        expect(sublineOf(opNet(UUID, 'OP THRESHER'))).toBe('Operation · Active');
        expect(sublineOf(writtenNet(UUID, 'in_game', 'Flight', { frequency: '122.8', callsign: 'DUSTOFF' }))).toBe('freq 122.8 · callsign DUSTOFF');
        expect(sublineOf(writtenNet(UUID, 'discord_voice', 'Hangar', { purpose: 'Hangar coordination' }))).toBe('Standing · Hangar coordination');
    });

    it('the carrier by its product name', () => {
        const { livekit, written } = boardRows([standingNet('a', 'A'), writtenNet(UUID, 'teamspeak', 'B')], null, byId);
        expect(livekit[0].carrierWord).toBe('LiveKit');
        expect(written[0].carrierWord).toBe('TeamSpeak');
    });

    it('Copy is the frequency, callsign and address; Open only where a link can be built (never Discord on the board)', () => {
        const ts = writtenNet(UUID, 'teamspeak', 'Wing', { address: 'ts.example.org', port: 9987 });
        expect(copyTextOf(ts)).toBe('ts.example.org:9987');
        expect(openHrefOf(ts)).toBe('ts3server://ts.example.org?port=9987');
        const radio = writtenNet(UUID, 'simple_radio', 'SRS', { frequency: '251.0', callsign: 'TOWER', address: 'srs.example.org' });
        expect(copyTextOf(radio)).toBe('freq 251.0 · callsign TOWER · srs.example.org');
        expect(openHrefOf(radio)).toBeNull();
        expect(openHrefOf(writtenNet(UUID, 'discord_voice', 'Hangar', { discordChannelId: '112233445566778899' }))).toBeNull();
        expect(openHrefOf(writtenNet(UUID, 'external', 'Web', { url: 'https://voice.example.org/room' }))).toBe('https://voice.example.org/room');
        expect(openHrefOf(writtenNet(UUID, 'external', 'Bad', { url: 'javascript:alert(1)' }))).toBeNull();
        expect(copyTextOf(writtenNet(UUID, 'other', 'Nothing'))).toBeNull();
    });
});

describe('who is on a row', () => {
    const nets = [standingNet('command', 'Command'), unitNet(7, '2nd Recovery'), requestNet('SR-K3F9QZ', 'Rescue 1', 3)];
    const rooms = [
        room('radio-command', ['1', '2', 'guest-9'], ['Ann', 'Bob', '']),
        room('radio-req-SR-K3F9QZ', ['3'], ['Cid'], { listening: ['3'] }),
    ];

    it('no reading: every LiveKit row is unknown — a dash, never 0, never "Nobody on it"', () => {
        const { livekit } = boardRows(nets, null, byId);
        for (const r of livekit) {
            expect(r.occupancy).toEqual({ kind: 'unknown' });
            expect(rowCount(r.occupancy)).toBeNull();
            expect(isLiveEmpty(r.occupancy)).toBe(false);
        }
        expect(busyNets(livekit)).toBe(0);
    });

    it('a live reading: LiveKit\'s count, the roster\'s people, LiveKit\'s name otherwise; a room it does not list is a live zero', () => {
        const { livekit } = boardRows(nets, { live: true, activeChannels: rooms }, byId);
        const [command, rescue, unit] = livekit;
        expect(rowCount(command.occupancy)).toBe(3);
        expect(command.occupancy).toMatchObject({ kind: 'reading', live: true });
        const people = command.occupancy?.kind === 'reading' ? command.occupancy.people : [];
        expect(people.map((p) => [p.user?.name ?? null, p.name])).toEqual([['Ann', 'Ann'], ['Bob', 'Bob'], [null, 'Unnamed']]);
        expect(rowCount(unit.occupancy)).toBe(0);
        expect(isLiveEmpty(unit.occupancy)).toBe(true);
        // The listening mark is the token's, and the request's client is tagged.
        const cid = rescue.occupancy?.kind === 'reading' ? rescue.occupancy.people[0] : null;
        expect(cid).toMatchObject({ listening: true, client: true });
        expect(busyNets(livekit)).toBe(2);
    });

    it('A live room whose list was not read and whose count LiveKit gave none of is a dash, never "Nobody on it"', () => {
        const unread = { ...room('radio-command', [], []), participantCount: 0, participantsComplete: false };
        const { livekit } = boardRows(nets, { live: true, activeChannels: [unread] }, byId);
        expect(livekit[0].occupancy).toEqual({ kind: 'unknown' });
        expect(rowCount(livekit[0].occupancy)).toBeNull();
        expect(isLiveEmpty(livekit[0].occupancy)).toBe(false);
        // LiveKit's own count on a list it could not read still shows.
        const counted = boardRows(nets, { live: true, activeChannels: [{ ...unread, participantCount: 2 }] }, byId).livekit[0];
        expect(rowCount(counted.occupancy)).toBe(2);
    });

    it('an as-of reading keeps its people and counts, but a zero is a dash, never "Nobody on it"', () => {
        const { livekit } = boardRows(nets, { live: false, activeChannels: rooms }, byId);
        expect(rowCount(livekit[0].occupancy)).toBe(3);
        expect(rowCount(livekit[2].occupancy)).toBeNull();
        expect(isLiveEmpty(livekit[2].occupancy)).toBe(false);
    });

    it('a room without listening marks marks nobody (never a guess)', () => {
        const { livekit } = boardRows(nets, { live: true, activeChannels: [room('radio-command', ['1'], ['Ann'])] }, byId);
        const people = livekit[0].occupancy?.kind === 'reading' ? livekit[0].occupancy.people : [];
        expect(people[0].listening).toBe(false);
    });

    it('where each member is: the room they talk on first, a room only listened to after', () => {
        const where = presenceOf([
            room('radio-command', ['1'], ['Ann'], { listening: ['1'] }),
            room('radio-ops', ['1', '2'], ['Ann', 'Bob']),
        ]);
        expect(where.get('1')).toEqual(['radio-ops', 'radio-command']);
        expect(where.get('2')).toEqual(['radio-ops']);
    });

    it('a written-down net claims nothing about who is on it, and takes no move', () => {
        const { written } = boardRows([writtenNet(UUID, 'in_game', 'Flight')], { live: true, activeChannels: [] }, byId);
        expect(written[0].occupancy).toBeNull();
        expect(written[0].takesMoves).toBe(false);
    });

    it('an operation\'s net takes no move; every other LiveKit net does', () => {
        const { livekit } = boardRows([...nets, opNet(UUID, 'OP')], null, byId);
        expect(livekit.map((r) => [r.net.name, r.takesMoves])).toEqual([
            ['Command', true], ['Rescue 1', true], ['2nd Recovery', true], ['OP', false],
        ]);
    });
});

describe('"Not on these nets" needs every room read', () => {
    it('true of a reading with every list; false as soon as one room could not be listed', () => {
        expect(placesEveryone([room('radio-command', ['1'], ['Ann'])])).toBe(true);
        expect(placesEveryone([])).toBe(true);
        expect(placesEveryone([room('radio-command', ['1'], ['Ann']), { ...room('radio-ops', [], []), participantCount: 3, participantsComplete: false }])).toBe(false);
    });
});

describe('who may do what', () => {
    const units: OrganizationalUnit[] = [{ id: 5, name: 'Alpha', leaderId: 99 }, { id: 6, name: 'Bravo', leaderId: 7 }];

    it('the units the viewer leads', () => {
        expect(ledUnitIdsOf(units, 99)).toEqual([5]);
        expect(ledUnitIdsOf(units, 1)).toEqual([]);
        expect(ledUnitIdsOf(units, null)).toEqual([]);
    });

    it('a manager moves anyone but themselves; a lead their own unit\'s members; a member nobody', () => {
        expect(canMovePerson(BOB, MANAGER)).toBe(true);
        expect(canMovePerson(user(99, 'Me', 5), MANAGER)).toBe(false);
        expect(canMovePerson(ANN, LEAD_OF_5)).toBe(true);
        expect(canMovePerson(BOB, LEAD_OF_5)).toBe(false);
        expect(canMovePerson(user(4, 'Unitless'), LEAD_OF_5)).toBe(false);
        expect(canMovePerson(ANN, MEMBER)).toBe(false);
        expect(canMovePerson(null, MANAGER)).toBe(false);
    });

    it('all stations: a manager on any LiveKit net; a lead on their own unit\'s net only; nobody on a written one', () => {
        expect(canCallNet(standingNet('command', 'Command'), MANAGER)).toBe(true);
        expect(canCallNet(opNet(UUID, 'OP'), MANAGER)).toBe(true);
        expect(canCallNet(writtenNet(UUID, 'in_game', 'Flight'), MANAGER)).toBe(false);
        expect(canCallNet(unitNet(5, 'Alpha'), LEAD_OF_5)).toBe(true);
        expect(canCallNet(unitNet(6, 'Bravo'), LEAD_OF_5)).toBe(false);
        expect(canCallNet(standingNet('command', 'Command'), LEAD_OF_5)).toBe(false);
        expect(canCallNet(unitNet(5, 'Alpha'), MEMBER)).toBe(false);
    });

    it('"Move everyone here" names the members the viewer may move — never the viewer, never the request\'s client — from a reading only', () => {
        const net = requestNet('SR-K3F9QZ', 'Rescue 1', 3);
        const me = user(99, 'Me');
        const ids = new Map([...byId, ['99', me]]);
        const live = boardRows([net], { live: true, activeChannels: [room('radio-req-SR-K3F9QZ', ['1', '2', '3', '99', 'guest'], ['Ann', 'Bob', 'Cid', 'Me', 'G'])] }, ids);
        expect(movableOnRow(live.livekit[0], MANAGER).map((u) => u.name)).toEqual(['Ann', 'Bob']);
        expect(movableOnRow(live.livekit[0], LEAD_OF_5).map((u) => u.name)).toEqual(['Ann']);
        const none = boardRows([net], null, ids);
        expect(movableOnRow(none.livekit[0], MANAGER)).toEqual([]);
    });

    it('an order names at most 25: a longer list goes as several, in order', () => {
        const ids = Array.from({ length: 53 }, (_, i) => i + 1);
        const chunks = chunkTargets(ids);
        expect(chunks.map((c) => c.length)).toEqual([25, 25, 3]);
        expect(chunks.flat()).toEqual(ids);
    });
});

describe('the words of a move', () => {
    const NAMES: Record<number, string> = { 1: 'Chen', 2: 'Adeyemi', 3: 'Okonkwo', 4: 'Voss', 5: 'Holt' };
    const nameOf = (id: number) => NAMES[id];
    const r = (targetUserId: number, outcome: CommsMoveResult['outcome']): CommsMoveResult => (outcome === 'refused'
        ? { targetUserId, outcome }
        : { targetUserId, outcome, moveId: '0f0f0f0f-0000-4000-8000-0000000000aa', expiresAt: '2026-10-03T12:00:00Z' });

    it('the four sentences, exactly, for one member', () => {
        expect(moveLines([r(1, 'moved')], nameOf, 'Rescue 1')).toEqual([{ outcome: 'moved', tone: 'ok', text: "Moved Chen to Rescue 1. They're on duty." }]);
        expect(moveLines([r(1, 'asked')], nameOf, 'Rescue 1')).toEqual([{ outcome: 'asked', tone: 'accent', text: "Asked Chen to join Rescue 1. They're off duty." }]);
        expect(moveLines([r(1, 'invited')], nameOf, 'Rescue 1')).toEqual([{ outcome: 'invited', tone: 'accent', text: "Invited Chen to Rescue 1. They're not on voice." }]);
        expect(moveLines([r(1, 'refused')], nameOf, 'Rescue 1')).toEqual([{ outcome: 'refused', tone: 'risk', text: "Chen can't join that net, so they were not moved." }]);
    });

    it('one order of many: a line per outcome, in the fixed order, the names listed', () => {
        const lines = moveLines([r(4, 'refused'), r(1, 'moved'), r(2, 'moved'), r(3, 'invited'), r(5, 'moved')], nameOf, 'Rescue 1');
        expect(lines.map((l) => l.text)).toEqual([
            "Moved Chen, Adeyemi and Holt to Rescue 1. They're on duty.",
            "Invited Okonkwo to Rescue 1. They're not on voice.",
            "Voss can't join that net, so they were not moved.",
        ]);
    });

    it('names: one, two, three, and the rest counted', () => {
        expect(nameList(['A'])).toBe('A');
        expect(nameList(['A', 'B'])).toBe('A and B');
        expect(nameList(['A', 'B', 'C'])).toBe('A, B and C');
        expect(nameList(['A', 'B', 'C', 'D', 'E'])).toBe('A, B and 3 more');
        expect(movingSentence(['Chen'], 'Rescue 1')).toBe('Moving Chen to Rescue 1');
    });

    it('a whole order refused: the server\'s words without the transport\'s ref; anything else says who and keeps its ref', () => {
        const refused = Object.assign(new Error("Members join an operation's net from the operation, so they were not moved. (ref: r-1)"), {
            code: 'MOVE_REFUSED', body: { message: "Members join an operation's net from the operation, so they were not moved." },
        });
        expect(moveFailureLine(['Chen'], refused)).toEqual({ outcome: 'failed', tone: 'risk', text: "Members join an operation's net from the operation, so they were not moved." });
        // MyRSI refused before acting (a 4xx without a rendered code): who was not moved, and the reference kept.
        expect(moveFailureLine(['Chen', 'Voss'], Object.assign(new Error('Insufficient permissions (ref: r-2)'), { status: 403 })).text).toBe('Chen and Voss were not moved. Insufficient permissions (ref: r-2)');
        expect(moveFailureLine(['Chen'], Object.assign(new Error('Boom'), { status: 400 })).text).toBe('Chen was not moved. Boom');
    });

    it('An order nobody answered (a transport failure, a gateway or a server error) may or may not have gone: it says so, and to check the board — never "not moved"', () => {
        const noAnswer = new TypeError('Failed to fetch');
        expect(moveFailureLine(['Chen'], noAnswer)).toEqual({
            outcome: 'unknown', tone: 'risk', text: "Couldn't reach MyRSI, so Chen may or may not have been moved. Check the board.",
        });
        const gateway = Object.assign(new Error('RPC action comms:move failed — HTTP 504'), { status: 504 });
        expect(moveFailureLine(['Chen', 'Voss'], gateway)).toEqual({ outcome: 'unknown', tone: 'risk', text: 'Chen and Voss may or may not have been moved. Check the board.' });
        const ours = Object.assign(new Error('Something went wrong. (ref: r-9)'), { status: 500, requestId: 'r-9' });
        expect(moveFailureLine(['Chen'], ours).text).toBe('Chen may or may not have been moved. Check the board. (ref: r-9)');
        for (const e of [noAnswer, gateway, ours]) expect(moveFailureLine(['Chen'], e).text).not.toMatch(/not moved/);
        // A refusal before anything was done (a 4xx answer) still says who was not moved, in its words.
        expect(moveFailureLine(['Chen'], Object.assign(new Error('Insufficient permissions'), { status: 403 })).text).toBe('Chen was not moved. Insufficient permissions');
        // Without a place to look (the dock: a wing lead may not open Dispatch), the same words and no pointer.
        expect(moveFailureLine(['Chen'], noAnswer, null)).toEqual({ outcome: 'unknown', tone: 'risk', text: "Couldn't reach MyRSI, so Chen may or may not have been moved." });
        expect(moveFailureLine(['Chen'], ours, null).text).toBe('Chen may or may not have been moved. (ref: r-9)');
        expect(moveFailureLine(['Chen'], Object.assign(new Error('Boom'), { status: 400 }), null).text).toBe('Chen was not moved. Boom');
    });

    it('an answer MyRSI sent that the page could not read is no refusal: who it was for and "reload", never "not moved"', () => {
        const unread = Object.assign(new Error('MyRSI sent an answer this page could not read. Reload the page.'), { code: 'ANSWER_UNREADABLE' });
        expect(moveFailureLine(['Chen', 'Voss'], unread)).toEqual({
            outcome: 'unread', tone: 'risk', text: 'Chen and Voss: MyRSI sent an answer this page could not read. Reload the page.',
        });
    });

    it("an order's strip says each sentence once, the answer's lines first", () => {
        const answered = moveLines([r(1, 'moved')], nameOf, 'Rescue 1');
        const same = { outcome: 'failed' as const, tone: 'risk' as const, text: 'You can move people only onto a net you can join.' };
        const other = { outcome: 'failed' as const, tone: 'risk' as const, text: 'Voss was not moved. Boom' };
        expect(outcomeLines(answered, [same, other, same]).map((l) => l.text)).toEqual([
            "Moved Chen to Rescue 1. They're on duty.", 'You can move people only onto a net you can join.', 'Voss was not moved. Boom',
        ]);
    });
});
