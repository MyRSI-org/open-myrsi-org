// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
    COMMS_MOVE_ANSWERS, COMMS_MOVE_OUTCOMES, COMMS_VOICE_LIMITS, DEFAULT_PTT_KEY, LISTEN_ATTR, MOVE_ANSWERS_FOR, MOVE_TTL_MS, MOVE_UNDO_MS,
    NET_CALL_PIN_MS, NET_NAME_FALLBACK, VOICE_LEASE_RENEW_MS, VOICE_LEASE_TTL_MS,
    isCanonicalRoom, isMoveAnswerable, isMoveRoom, isPttKey, listenAttributes, listenOf, moveOutcome, moveStateAfterAnswer, netNameSnapshot,
    normaliseCallBody, normaliseMoveReason, parseCommsAnswerMoveResult, parseCommsBoardRead, parseCommsCallReach, parseCommsCallResult,
    parseMoveResults, parseVoiceInbox, parseVoiceLeaseResult, parseVoiceNets, sameLeaseSet, voiceLeaseSetOf,
} from '../lib/commsVoice';
import { parseRoomRef, roomForChannel, roomForOperation, roomForRequest, roomForUnit, roomOfRef } from '../lib/commsNets';
import { parseRadioStatusRead } from '../lib/occupancy';
import type { BoardNet, CommsBoardRead, CommsMoveCard, NetCallCard, VoiceNet, VoiceNets } from '../types';

// =============================================================================
// The voice contracts' pure half (lib/commsVoice.ts), THE room parser (lib/commsNets.ts parseRoomRef) and the
// occupancy landing's `listening` (lib/occupancy.ts). Slices 2–4 code against these: the server writes what these
// accept, and the board and the dock land the server's answers through them. A landing guard is an allowlist rebuild:
// each test below hands it the contract (round trip, extra keys dropped) and then one break at a time (refused whole).
// =============================================================================

const OP_ID = '0f0f0f0f-0000-4000-8000-000000000001';
const OP_ROOM = roomForOperation(OP_ID);
const AT = '2026-10-03T08:00:00.000Z';
const LATER = '2026-10-03T08:10:00.000Z';
const ID1 = '9d7e2c1a-4b3f-4e8d-a6c5-1b2c3d4e5f60';
const ID2 = '7f1c2a9e-5b1d-4c7e-9a2b-6d8e1f4a7c3b';

// ── THE room parser ──────────────────────────────────────────────────────────────────────────────

describe('parseRoomRef — the one room parser, the minter\'s grammar', () => {
    const CASES: ReadonlyArray<readonly [unknown, unknown]> = [
        ['radio-tac-1', { kind: 'channel', id: 'tac-1' }],
        ['radio-Ops Center', { kind: 'channel', id: 'Ops Center' }],
        ['radio-op-radio-x', { kind: 'channel', id: 'op-radio-x' }],
        [`radio-${'c'.repeat(200)}`, { kind: 'channel', id: 'c'.repeat(200) }],
        [`radio-${'c'.repeat(201)}`, null],
        ['radio-unit-5', { kind: 'unit', id: 5 }],
        ['radio-unit-2147483647', { kind: 'unit', id: 2_147_483_647 }],
        ['radio-unit-2147483648', null],
        ['radio-unit-05', null],
        ['radio-unit-0', null],
        ['radio-unit--5', null],
        ['radio-unit-5x', null],
        ['radio-unit-x', null],
        ['radio-unit-', null],
        ['radio-req-SR-K3F9QZ', { kind: 'request', id: 'SR-K3F9QZ' }],
        ['radio-req-', null],
        [`radio-req-${'r'.repeat(201)}`, null],
        ['radio-', null],
        ['radio-a"b', null],
        ['radio-a\\b', null],
        ['radio-a\u0007b', null],
        ['radio-a\u007fb', null],
        [OP_ROOM, { kind: 'operation', id: OP_ID }],
        [OP_ROOM.toUpperCase().replace('OP-RADIO-', 'op-radio-'), { kind: 'operation', id: OP_ID }],
        ['op-radio-nope', null],
        ['op-radio-', null],
        ['OP-RADIO-' + OP_ID, null],
        ['livekit-tac-1', null],
        ['', null],
        [null, null],
        [42, null],
        [undefined, null],
    ];
    for (const [room, want] of CASES) {
        it(`${JSON.stringify(room)?.slice(0, 40)} → ${JSON.stringify(want)?.slice(0, 50)}`, () => {
            expect(parseRoomRef(room)).toEqual(want);
        });
    }

    it('roomOfRef inverts it on every canonical room; an upper-case operation uuid parses but is not canonical', () => {
        for (const room of [roomForChannel('tac-1'), roomForUnit(5), roomForRequest('SR-K3F9QZ'), OP_ROOM]) {
            const ref = parseRoomRef(room);
            expect(ref).not.toBeNull();
            if (ref) expect(roomOfRef(ref)).toBe(room);
        }
        const upper = `op-radio-${OP_ID.toUpperCase()}`;
        const ref = parseRoomRef(upper);
        expect(ref && roomOfRef(ref)).toBe(OP_ROOM);
        expect(isCanonicalRoom(upper)).toBe(false);
    });
});

// ── rooms a lease, a move or a call may name ─────────────────────────────────────────────────────

describe('isCanonicalRoom / isMoveRoom', () => {
    it('a canonical room of each kind; an operation\'s is never a move target', () => {
        for (const room of ['radio-tac-1', 'radio-unit-5', 'radio-req-SR-K3F9QZ']) {
            expect([isCanonicalRoom(room), isMoveRoom(room)], room).toEqual([true, true]);
        }
        expect([isCanonicalRoom(OP_ROOM), isMoveRoom(OP_ROOM)]).toEqual([true, false]);
    });

    it('refuses what the minter does not make, a non-canonical spelling and a non-string', () => {
        for (const room of ['radio-unit-05', `op-radio-${OP_ID.toUpperCase()}`, 'radio-', 'tac-1', '', null, 7, ['radio-tac-1']]) {
            expect([isCanonicalRoom(room), isMoveRoom(room)], JSON.stringify(room)).toEqual([false, false]);
        }
    });

    it('holds 016\'s 250-character bound (the longest room the minter makes is 210)', () => {
        expect(COMMS_VOICE_LIMITS.roomMax).toBe(250);
        expect(isCanonicalRoom(roomForRequest('r'.repeat(200)))).toBe(true);
        expect(roomForRequest('r'.repeat(200))).toHaveLength(210);
    });
});

// ── a directive ──────────────────────────────────────────────────────────────────────────────────

describe('moveOutcome — \'s three honest outcomes', () => {
    it('on voice and on duty: moved; on voice, off duty: asked; not on voice: invited (duty or not)', () => {
        expect(moveOutcome({ onVoice: true, onDuty: true })).toBe('moved');
        expect(moveOutcome({ onVoice: true, onDuty: false })).toBe('asked');
        expect(moveOutcome({ onVoice: false, onDuty: true })).toBe('invited');
        expect(moveOutcome({ onVoice: false, onDuty: false })).toBe('invited');
    });

    it('anything but a true is not on voice / not on duty (a missing reading never moves someone)', () => {
        const loose = (v: unknown) => v as boolean;
        expect(moveOutcome({ onVoice: loose(1), onDuty: loose('yes') })).toBe('invited');
        expect(moveOutcome({ onVoice: true, onDuty: loose(undefined) })).toBe('asked');
    });

    it('each outcome lives as long as the plan says: 2, 10 and 30 minutes; undo 3 s; a call 2 h; a lease 75 s renewed every 30 s', () => {
        expect(MOVE_TTL_MS).toEqual({ moved: 120_000, asked: 600_000, invited: 1_800_000 });
        expect([MOVE_UNDO_MS, NET_CALL_PIN_MS, VOICE_LEASE_TTL_MS, VOICE_LEASE_RENEW_MS]).toEqual([3_000, 7_200_000, 75_000, 30_000]);
        expect(VOICE_LEASE_RENEW_MS * 2).toBeLessThan(VOICE_LEASE_TTL_MS);
    });
});

describe('the answers each outcome allows (016\'s comms_moves_state_fits_outcome)', () => {
    it('a move is kept or undone, never declined; an ask or an invite is joined or turned down, never undone', () => {
        expect(COMMS_MOVE_OUTCOMES.map((o) => COMMS_MOVE_ANSWERS.map((a) => moveStateAfterAnswer(o, a)))).toEqual([
            ['accepted', null, 'undone'],
            ['accepted', 'declined', null],
            ['accepted', 'declined', null],
        ]);
    });

    it('MOVE_ANSWERS_FOR offers exactly the answers moveStateAfterAnswer allows', () => {
        for (const o of COMMS_MOVE_OUTCOMES) {
            expect([...MOVE_ANSWERS_FOR[o]].sort(), o).toEqual(COMMS_MOVE_ANSWERS.filter((a) => moveStateAfterAnswer(o, a) !== null).sort());
        }
    });

    it('an answer that is not one of the three changes nothing', () => {
        expect(moveStateAfterAnswer('asked', 'withdraw' as never)).toBeNull();
    });

    it('isMoveAnswerable: open and not yet expired, nothing else', () => {
        const now = Date.parse(AT);
        expect(isMoveAnswerable({ state: 'open', expiresAt: LATER }, now)).toBe(true);
        expect(isMoveAnswerable({ state: 'open', expiresAt: AT }, now)).toBe(false);
        expect(isMoveAnswerable({ state: 'accepted', expiresAt: LATER }, now)).toBe(false);
        expect(isMoveAnswerable({ state: 'open', expiresAt: 'soon' }, now)).toBe(false);
    });
});

// ── the texts ────────────────────────────────────────────────────────────────────────────────────

describe('the texts: a reason and a call are the EAM composer\'s; a net name is a snapshot', () => {
    it('normaliseMoveReason: no reason is null; a reason is folded and trimmed; a hidden character or 141 is refused, never cut', () => {
        expect(normaliseMoveReason(undefined)).toEqual({ ok: true, reason: null });
        expect(normaliseMoveReason(' \n ')).toEqual({ ok: true, reason: null });
        expect(normaliseMoveReason('  Rescue\n needs\tyou. ')).toEqual({ ok: true, reason: 'Rescue needs you.' });
        expect(normaliseMoveReason('x'.repeat(141))).toEqual({ ok: false, refusal: 'too_long' });
        expect(normaliseMoveReason('a\u0007b')).toEqual({ ok: false, refusal: 'control' });
        expect(normaliseMoveReason(5)).toEqual({ ok: false, refusal: 'empty' });
    });

    it('normaliseCallBody: the same rule, and an empty call is refused', () => {
        expect(normaliseCallBody(' All stations:\nRTB. ')).toEqual({ ok: true, body: 'All stations: RTB.' });
        expect(normaliseCallBody('')).toEqual({ ok: false, refusal: 'empty' });
        expect(normaliseCallBody('\u{1F680}'.repeat(140))).toEqual({ ok: true, body: '\u{1F680}'.repeat(140) });
        expect(normaliseCallBody('\u{1F680}'.repeat(141))).toEqual({ ok: false, refusal: 'too_long' });
        expect(normaliseCallBody('RTB\u0085')).toEqual({ ok: false, refusal: 'control' });
    });

    it('netNameSnapshot: folded, trimmed, cut to 100 code points, never empty', () => {
        expect(netNameSnapshot('Rescue 1')).toBe('Rescue 1');
        expect(netNameSnapshot('  2nd\n\tRecovery\u0007 ')).toBe('2nd Recovery');
        expect(netNameSnapshot('n'.repeat(150))).toBe('n'.repeat(100));
        expect(netNameSnapshot(`${'n'.repeat(99)} tail`)).toBe('n'.repeat(99));
        expect([...netNameSnapshot('\u{1F680}'.repeat(150))]).toHaveLength(100);
        expect(netNameSnapshot('a\uD800b')).toBe('ab');
        for (const blank of ['', '   ', '\u0000\u0001', null, undefined, 12]) expect(netNameSnapshot(blank), JSON.stringify(blank)).toBe(NET_NAME_FALLBACK);
    });
});

// ── the lease set ────────────────────────────────────────────────────────────────────────────────

describe('voiceLeaseSetOf / sameLeaseSet — the dock\'s room set (radio:lease)', () => {
    it('one talk room and up to three listened ones; an empty set is "on no net"', () => {
        expect(voiceLeaseSetOf({ talk: 'radio-tac-1', monitors: ['radio-unit-5', OP_ROOM, 'radio-req-SR-1'] }))
            .toEqual({ talk: 'radio-tac-1', monitors: ['radio-unit-5', OP_ROOM, 'radio-req-SR-1'] });
        expect(voiceLeaseSetOf({ talk: null, monitors: ['radio-tac-1'] })).toEqual({ talk: null, monitors: ['radio-tac-1'] });
        expect(voiceLeaseSetOf({ talk: null, monitors: [], extra: 'dropped' })).toEqual({ talk: null, monitors: [] });
    });

    it('refuses a missing talk, a fourth listened net, a repeat, the talk room listened to, and any room the minter does not make', () => {
        const refused = [
            { monitors: [] },
            { talk: 'radio-tac-1', monitors: ['radio-a', 'radio-b', 'radio-c', 'radio-d'] },
            { talk: 'radio-tac-1', monitors: ['radio-a', 'radio-a'] },
            { talk: 'radio-tac-1', monitors: ['radio-tac-1'] },
            { talk: 'tac-1', monitors: [] },
            { talk: null, monitors: ['radio-unit-05'] },
            { talk: null, monitors: 'radio-tac-1' },
            { talk: `op-radio-${OP_ID.toUpperCase()}`, monitors: [] },
            null, [], 'radio-tac-1',
        ];
        for (const v of refused) expect(voiceLeaseSetOf(v), JSON.stringify(v)).toBeNull();
    });

    it('the same set in another order is a renewal; another talk room or another listened room is a change', () => {
        const a = { talk: 'radio-tac-1', monitors: ['radio-a', 'radio-b'] };
        expect(sameLeaseSet(a, { talk: 'radio-tac-1', monitors: ['radio-b', 'radio-a'] })).toBe(true);
        expect(sameLeaseSet(a, { talk: 'radio-a', monitors: ['radio-tac-1', 'radio-b'] })).toBe(false);
        expect(sameLeaseSet(a, { talk: 'radio-tac-1', monitors: ['radio-a', 'radio-c'] })).toBe(false);
        expect(sameLeaseSet(a, { talk: 'radio-tac-1', monitors: ['radio-a'] })).toBe(false);
    });

    it('a repeated room on either side never makes two different sets one', () => {
        // Same length, every room of one side found on the other: the old count-and-subset test called these the same.
        const two = { talk: null, monitors: ['radio-a', 'radio-b'] };
        const twice = { talk: null, monitors: ['radio-a', 'radio-a'] };
        expect(sameLeaseSet(two, twice)).toBe(false);
        expect(sameLeaseSet(twice, two)).toBe(false);
        // As sets they are still compared by what they hold, not how often.
        expect(sameLeaseSet(twice, { talk: null, monitors: ['radio-a'] })).toBe(true);
    });
});

// ── the listening mark and the push-to-talk key ──────────────────────────────────────────────────

describe('the listening mark and the push-to-talk key', () => {
    it('listenOf reads myrsi.listen when it is talk or monitor, and nothing else', () => {
        expect(LISTEN_ATTR).toBe('myrsi.listen');
        expect(listenOf(listenAttributes('monitor'))).toBe('monitor');
        expect(listenOf(listenAttributes('talk'))).toBe('talk');
        for (const a of [{ 'myrsi.listen': 'hidden' }, { listen: 'monitor' }, {}, null, 'monitor', ['monitor']]) expect(listenOf(a), JSON.stringify(a)).toBeNull();
    });

    it('a key is a KeyboardEvent.code; the default is the key the dock always used', () => {
        expect(DEFAULT_PTT_KEY).toBe('ControlRight');
        for (const k of ['ControlRight', 'KeyV', 'F13', 'Numpad0', 'Backquote']) expect(isPttKey(k), k).toBe(true);
        for (const k of ['A', '1Key', 'Control Right', 'Key-V', 'K'.repeat(25), '', null]) expect(isPttKey(k), String(k)).toBe(false);
    });
});

// ── the landing guards ───────────────────────────────────────────────────────────────────────────

const FACTS = { legacyName: null, purpose: null, frequency: null, callsign: null, address: null, port: null, url: null, discordChannelId: null };
const STANDING: VoiceNet = { key: 'channel:tac-1', scope: 'standing', carrier: 'livekit', room: 'radio-tac-1', name: 'Tac 1', ...FACTS, purpose: 'Fleet chatter' };
const WRITTEN: VoiceNet = {
    key: 'net:6f1c2a9e-5b1d-4c7e-9a2b-6d8e1f4a7c3b', scope: 'standing', carrier: 'teamspeak', room: null, name: 'TS Command', ...FACTS,
    callsign: 'ACTUAL', address: 'ts.example.org', port: 9987,
};
const UNIT: VoiceNet = { key: 'unit:5', scope: 'unit', carrier: 'livekit', room: 'radio-unit-5', name: '2nd Recovery', ...FACTS, legacyName: 'SQD-2ND', unitId: 5 };
const REQUEST: VoiceNet = { key: null, scope: 'request', carrier: 'livekit', room: 'radio-req-SR-K3F9QZ', name: 'Request SR-K3F9QZ', ...FACTS, requestId: 'SR-K3F9QZ' };
const NETS: VoiceNets = { nets: [STANDING, WRITTEN, UNIT, REQUEST], startRoom: 'radio-tac-1', leadsUnitIds: [5] };

describe('parseVoiceNets — subset voice_nets', () => {
    it('lands the contract as sent, and drops what is not in it', () => {
        expect(parseVoiceNets(NETS)).toEqual(NETS);
        expect(parseVoiceNets({ ...NETS, nets: [{ ...STANDING, secret: 'x', unitId: 9 }], startRoom: null, extra: 1 }))
            .toEqual({ nets: [STANDING], startRoom: null, leadsUnitIds: [5] });
        expect(parseVoiceNets({ ...NETS, leadsUnitIds: [5, 5, 7] })?.leadsUnitIds).toEqual([5, 7]);
        expect(parseVoiceNets({ nets: [], startRoom: null, leadsUnitIds: [] })).toEqual({ nets: [], startRoom: null, leadsUnitIds: [] });
    });

    const one = (net: unknown): unknown => ({ ...NETS, nets: [net], startRoom: null });
    const BREAKS: ReadonlyArray<readonly [string, unknown]> = [
        ['not an object', 'nets'],
        ['nets not a list', { ...NETS, nets: {} }],
        ['an operation net (the dock does not list them)', one({ ...STANDING, scope: 'operation', key: null, room: OP_ROOM })],
        ['an unknown carrier', one({ ...STANDING, carrier: 'zoom' })],
        // key: null where a key would refuse the same row for naming another net (each break shows its own rule).
        ['a LiveKit net with no room', one({ ...STANDING, key: null, room: null })],
        ['a written net with a room', one({ ...WRITTEN, key: null, room: 'radio-ts' })],
        ['a standing net on a unit\'s room', one({ ...STANDING, key: null, room: 'radio-unit-5' })],
        ['a room the minter does not make', one({ ...STANDING, key: null, room: 'tac-1' })],
        ['a unit net with no unit', one({ ...UNIT, unitId: undefined })],
        ['a unit net on another unit\'s room', one({ ...UNIT, unitId: 6 })],
        // A key names THIS net (roomForRef), and a unit's net is always LiveKit (011's comms_nets_binding).
        ['a channel key naming another channel', one({ ...STANDING, key: 'channel:other' })],
        ['a LiveKit channel keyed as a written net', one({ ...STANDING, key: 'net:6f1c2a9e-5b1d-4c7e-9a2b-6d8e1f4a7c3b' })],
        ['a written net keyed as a channel', one({ ...WRITTEN, key: 'channel:ts' })],
        ['a unit key naming another unit', one({ ...UNIT, key: 'unit:6' })],
        ['a unit net on no LiveKit room', one({ ...UNIT, key: null, carrier: 'discord_voice', room: null })],
        ['a request net with a key', one({ ...REQUEST, key: 'channel:x' })],
        ['a request net with no request', one({ ...REQUEST, requestId: undefined })],
        ['a request net on another request\'s room', one({ ...REQUEST, requestId: 'SR-OTHER' })],
        ['a blank name', one({ ...STANDING, name: '  ' })],
        ['a port out of range', one({ ...WRITTEN, port: 70_000 })],
        ['a malformed key', one({ ...STANDING, key: 'chan:tac-1' })],
        ['a fact that is not text', one({ ...STANDING, purpose: 7 })],
        ['two nets on one room', { ...NETS, nets: [STANDING, { ...STANDING, key: null, name: 'Tac 1 again' }] }],
        ['a start room that is not one of the nets', { ...NETS, startRoom: 'radio-elsewhere' }],
        ['no start room at all', { nets: NETS.nets, leadsUnitIds: [] }],
        ['a led unit that is not an id', { ...NETS, leadsUnitIds: [0] }],
        ['no led units', { nets: NETS.nets, startRoom: null }],
    ];
    for (const [what, v] of BREAKS) it(`refuses ${what}`, () => { expect(parseVoiceNets(v)).toBeNull(); });
});

const CARD: CommsMoveCard = {
    id: ID1, outcome: 'asked', room: 'radio-rescue-1', netName: 'Rescue 1', actorName: 'Chen', fromRoom: 'radio-tac-1', reason: 'Rescue needs you.',
    createdAt: AT, expiresAt: LATER,
};
const PIN: NetCallCard = { id: ID2, room: OP_ROOM, netName: 'Op Thunder', senderName: 'Chen', body: 'All stations: RTB.', createdAt: AT, expiresAt: LATER };

describe('parseVoiceInbox — subset voice_inbox', () => {
    it('lands the contract as sent, and drops what is not in it', () => {
        expect(parseVoiceInbox({ moves: [CARD], calls: [PIN] })).toEqual({ moves: [CARD], calls: [PIN] });
        expect(parseVoiceInbox({ moves: [{ ...CARD, actorId: 4 }], calls: [{ ...PIN, reached: 9 }] })).toEqual({ moves: [CARD], calls: [PIN] });
        expect(parseVoiceInbox({ moves: [{ ...CARD, fromRoom: null, reason: null, outcome: 'invited' }], calls: [] })?.moves[0].outcome).toBe('invited');
    });

    const BREAKS: ReadonlyArray<readonly [string, unknown]> = [
        ['an order to an operation\'s net', { moves: [{ ...CARD, room: OP_ROOM }], calls: [] }],
        ['an outcome nobody wrote', { moves: [{ ...CARD, outcome: 'ordered' }], calls: [] }],
        ['a from-room the minter does not make', { moves: [{ ...CARD, fromRoom: 'tac-1' }], calls: [] }],
        ['an empty reason', { moves: [{ ...CARD, reason: '' }], calls: [] }],
        ['no actor name', { moves: [{ ...CARD, actorName: '' }], calls: [] }],
        ['a stamp that is not one', { moves: [{ ...CARD, expiresAt: 'soon' }], calls: [] }],
        ['an id that is not a uuid', { moves: [{ ...CARD, id: '42' }], calls: [] }],
        ['21 orders', { moves: Array.from({ length: 21 }, (_, i) => ({ ...CARD, id: `${ID1.slice(0, -2)}${String(i).padStart(2, '0')}` })), calls: [] }],
        ['one order twice', { moves: [CARD, { ...CARD, id: ID1.toUpperCase() }], calls: [] }],
        ['a call on a room the minter does not make', { moves: [], calls: [{ ...PIN, room: 'thunder' }] }],
        ['an empty call', { moves: [], calls: [{ ...PIN, body: ' ' }] }],
        ['no calls list', { moves: [] }],
    ];
    for (const [what, v] of BREAKS) it(`refuses ${what}`, () => { expect(parseVoiceInbox(v)).toBeNull(); });
});

const B_STANDING: BoardNet = { ...STANDING };
const B_REQUEST: BoardNet = { ...REQUEST, clientUserId: 9 };
const B_OP: BoardNet = { key: null, scope: 'operation', carrier: 'livekit', room: OP_ROOM, name: 'Op Thunder · LiveKit', ...FACTS, operationId: OP_ID, operationName: 'Op Thunder' };
const room = (roomName: string, participants: string[], extra: Record<string, unknown> = {}) => ({
    roomName, participantCount: participants.length, participants, participantNames: participants.map((p) => `n${p}`), participantsComplete: true, ...extra,
});
const BOARD: CommsBoardRead = {
    scope: 'all',
    nets: [B_STANDING, { ...WRITTEN }, { ...UNIT }, B_REQUEST, B_OP],
    netsMeta: { cap: 200, returned: 5, saturated: false, oldestIncludedAt: null },
    livekit: { configured: true, source: 'live', asOf: AT, activeChannels: [room('radio-tac-1', ['1', '2'], { listening: ['2'] }), room(OP_ROOM, ['3'])] },
    discord: { configured: false },
};

describe('parseCommsBoardRead — comms:board', () => {
    it('lands the contract as sent', () => {
        expect(parseCommsBoardRead(BOARD)).toEqual(BOARD);
        expect(parseCommsBoardRead({ ...BOARD, scope: 'hear', netsMeta: null })).toEqual({ ...BOARD, scope: 'hear', netsMeta: null });
    });

    it('counts only rooms that are rows here: a LiveKit room the rows do not list is dropped from the reading', () => {
        const extra = { ...BOARD, livekit: { ...BOARD.livekit, activeChannels: [...(BOARD.livekit as { activeChannels: unknown[] }).activeChannels, room('radio-hidden', ['8'])] } };
        expect(parseCommsBoardRead(extra)).toEqual(BOARD);
    });

    it('an unreadable or unconfigured LiveKit stays exactly that: rows, and no counts', () => {
        const unavailable = { configured: true, source: 'unavailable', checkedAt: AT, reason: 'unreachable' } as const;
        expect(parseCommsBoardRead({ ...BOARD, livekit: unavailable })?.livekit).toEqual(unavailable);
        expect(parseCommsBoardRead({ ...BOARD, livekit: { configured: false } })?.livekit).toEqual({ configured: false });
    });

    it('a malformed or missing list meta is null (not known complete), never a refusal', () => {
        expect(parseCommsBoardRead({ ...BOARD, netsMeta: { cap: 0 } })?.netsMeta).toBeNull();
        const { netsMeta: _drop, ...noMeta } = BOARD;
        expect(parseCommsBoardRead(noMeta)?.netsMeta).toBeNull();
    });

    const BREAKS: ReadonlyArray<readonly [string, unknown]> = [
        ['a scope nobody wrote', { ...BOARD, scope: 'everything' }],
        ['a LiveKit answer that is none of the three', { ...BOARD, livekit: { configured: true, source: 'live', asOf: AT } }],
        ['an operation row with a key', { ...BOARD, nets: [{ ...B_OP, key: 'net:6f1c2a9e-5b1d-4c7e-9a2b-6d8e1f4a7c3b' }] }],
        ['an operation row on another operation\'s room', { ...BOARD, nets: [{ ...B_OP, operationId: ID1 }] }],
        ['an operation row with no name', { ...BOARD, nets: [{ ...B_OP, operationName: '' }] }],
        ['a request row whose client is not an id', { ...BOARD, nets: [{ ...B_REQUEST, clientUserId: 'Chen' }] }],
        ['two rows on one room', { ...BOARD, nets: [B_STANDING, { ...B_STANDING, key: null }] }],
        ['a listening mark that is not a list', { ...BOARD, livekit: { ...BOARD.livekit, activeChannels: [room('radio-tac-1', ['1'], { listening: '1' })] } }],
        // The board's rows hold the same two rules as the dock's.
        ['a row whose key names another net', { ...BOARD, nets: [{ ...B_STANDING, key: 'channel:other' }] }],
        ['a unit row on no LiveKit room', { ...BOARD, nets: [{ ...UNIT, key: null, carrier: 'teamspeak', room: null }] }],
    ];
    for (const [what, v] of BREAKS) it(`refuses ${what}`, () => { expect(parseCommsBoardRead(v)).toBeNull(); });
});

describe('parseMoveResults — comms:move, one result per target', () => {
    const MOVED = { targetUserId: 3, outcome: 'moved', moveId: ID1, expiresAt: LATER } as const;
    it('lands the outcomes and the refusals; a refusal carries no reason, whatever the server sent (no oracle)', () => {
        expect(parseMoveResults([MOVED, { targetUserId: 4, outcome: 'refused', reason: 'target_banned', words: 'x' }]))
            .toEqual([MOVED, { targetUserId: 4, outcome: 'refused' }]);
        // Refusals carry no order, so any number of them land beside one another.
        expect(parseMoveResults([{ targetUserId: 4, outcome: 'refused' }, { targetUserId: 5, outcome: 'refused' }, MOVED]))
            .toEqual([{ targetUserId: 4, outcome: 'refused' }, { targetUserId: 5, outcome: 'refused' }, MOVED]);
    });

    const BREAKS: ReadonlyArray<readonly [string, unknown]> = [
        ['no results', []],
        ['26 results', Array.from({ length: 26 }, (_, i) => ({ ...MOVED, targetUserId: i + 1, moveId: `${ID1.slice(0, -2)}${String(i).padStart(2, '0')}` }))],
        ['a target twice', [MOVED, { ...MOVED, moveId: ID2 }]],
        // One comms_moves row is one member's order, so two targets never share its id (whatever its case).
        ['one order on two targets', [MOVED, { ...MOVED, targetUserId: 4, outcome: 'asked', moveId: ID1.toUpperCase() }]],
        ['a target that is not an id', [{ ...MOVED, targetUserId: 0 }]],
        ['an outcome with no order', [{ targetUserId: 3, outcome: 'asked', expiresAt: LATER }]],
        ['an outcome nobody wrote', [{ ...MOVED, outcome: 'ordered' }]],
        ['not a list', MOVED],
    ];
    for (const [what, v] of BREAKS) it(`refuses ${what}`, () => { expect(parseMoveResults(v)).toBeNull(); });
});

describe('the small answers', () => {
    it('comms:call_reach, comms:call, radio:answer_move and radio:lease land their contract and nothing else', () => {
        expect(parseCommsCallReach({ onNet: 0 })).toEqual({ onNet: 0 });
        expect(parseCommsCallReach({ onNet: -1 })).toBeNull();
        expect(parseCommsCallResult({ callId: ID1, reached: 4, extra: true })).toEqual({ callId: ID1, reached: 4, discordChannelId: null, discordChannelName: null });
        expect(parseCommsCallResult({ callId: 'x', reached: 4 })).toBeNull();
        expect(parseCommsAnswerMoveResult({ state: 'undone' })).toEqual({ state: 'undone' });
        expect(parseCommsAnswerMoveResult({ state: 'open' })).toBeNull();
        expect(parseVoiceLeaseResult({ expiresAt: LATER })).toEqual({ expiresAt: LATER });
        expect(parseVoiceLeaseResult({ expiresAt: 'later' })).toBeNull();
        // The rooms it no longer holds, only when there are any; anything but room names is not the contract.
        expect(parseVoiceLeaseResult({ expiresAt: LATER, lost: ['radio-unit-10'] })).toEqual({ expiresAt: LATER, lost: ['radio-unit-10'] });
        expect(parseVoiceLeaseResult({ expiresAt: LATER, lost: ['lobby'] })).toBeNull();
        expect(parseVoiceLeaseResult({ expiresAt: LATER, lost: 'radio-unit-10' })).toBeNull();
    });
});

// ── the occupancy landing keeps `listening` ──────────────────────────────────────────────────────

describe('lib/occupancy.ts parseRadioStatusRead keeps the listening mark', () => {
    const read = (r: Record<string, unknown>) => ({ configured: true, source: 'live', asOf: AT, activeChannels: [r] });

    it('kept once per identity, and only for someone on the net', () => {
        const got = parseRadioStatusRead(read(room('radio-tac-1', ['1', '2', '3'], { listening: ['2', '2', '9', '3'] })));
        expect(got && got.configured && got.source === 'live' ? got.activeChannels[0].listening : 'refused').toEqual(['2', '3']);
    });

    it('absent stays absent (nobody drawn as listening on a guess); a room whose list was not read names nobody', () => {
        const absent = parseRadioStatusRead(read(room('radio-tac-1', ['1'])));
        expect(absent && absent.configured && absent.source === 'live' ? 'listening' in absent.activeChannels[0] : 'refused').toBe(false);
        const unread = parseRadioStatusRead(read({ ...room('radio-tac-1', []), participantCount: 4, participantsComplete: false, listening: ['2'] }));
        expect(unread && unread.configured && unread.source === 'live' ? unread.activeChannels[0].listening : 'refused').toEqual([]);
    });

    it('a mark that is not a list of strings refuses the whole answer', () => {
        expect(parseRadioStatusRead(read(room('radio-tac-1', ['1'], { listening: '1' })))).toBeNull();
        expect(parseRadioStatusRead(read(room('radio-tac-1', ['1'], { listening: [1] })))).toBeNull();
    });
});
