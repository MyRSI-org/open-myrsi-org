import { describe, it, expect } from 'vitest';
import {
    occupancyFreshness,
    voiceView,
    peopleOnTheNets,
    unavailableSentence,
    readStamp,
    parseRadioStatusRead,
    parseStarCommsStatusRead,
    parseStarCommsRosterRead,
    DISPATCH_POLL_MS,
    DISPATCH_STALE_MS,
    STAR_COMMS_STALE_MS,
    type VoiceCarrier,
    type VoiceClientFailure,
} from '../lib/occupancy';
import type { ActiveRoom, CarrierFailure, RadioStatusRead, StarCommsStatusRead } from '../types';

// =============================================================================
// lib/occupancy.ts — what a voice reading lets a screen claim
// =============================================================================
// Pinned here, pure (no React):
//   - live vs "as of" is decided by the age since THIS tab received the answer, against a
//     threshold handed in (Dispatch 15 s, console 45 s, Star Comms never live); the server's
//     `asOf` is only the time displayed, so a skewed clock on either side cannot flip it;
//   - an unavailable answer is never live and never "as of" — it carries no figures at
//     all, and the view built from it has no `read`.
//   - our own failed call is unavailable too, in MyRSI's words; a refusal (401/403) hides;
//   - the words name the carrier and carry no number;
//   - The landing guards accept exactly the three answers and rebuild them from an
//     allowlist; [] }` shape, a client-only code on the wire, a malformed room, a missing
//     occupancy; none of them reads as "empty" or as 0.

const AS_OF = '2026-09-25T20:11:00.000Z';
const T = Date.parse('2026-09-25T20:11:02.000Z');
const LIVE: RadioStatusRead = { configured: true, source: 'live', asOf: AS_OF, activeChannels: [] };
const REASONS: CarrierFailure[] = ['unreachable', 'refused', 'unreadable', 'address_refused', 'settings_unreadable', 'over_limit'];
const CLIENT: VoiceClientFailure[] = ['rpc_failed', 'rpc_unreadable'];
const down = (reason: CarrierFailure): RadioStatusRead => ({ configured: true, source: 'unavailable', checkedAt: AS_OF, reason });

describe('occupancyFreshness — the threshold is a prop, the age is this tab\'s', () => {
    it('is live up to and including staleAfterMs after receipt, and "as of" one millisecond later', () => {
        expect(occupancyFreshness(LIVE, { receivedAt: T, now: T, staleAfterMs: DISPATCH_STALE_MS })).toEqual({ state: 'live', at: AS_OF });
        expect(occupancyFreshness(LIVE, { receivedAt: T, now: T + DISPATCH_STALE_MS, staleAfterMs: DISPATCH_STALE_MS })).toEqual({ state: 'live', at: AS_OF });
        expect(occupancyFreshness(LIVE, { receivedAt: T, now: T + DISPATCH_STALE_MS + 1, staleAfterMs: DISPATCH_STALE_MS })).toEqual({ state: 'as-of', at: AS_OF });
        // Any caller's own threshold: live at 45 s, as of at 45.001 s.
        expect(occupancyFreshness(LIVE, { receivedAt: T, now: T + 45_000, staleAfterMs: 45_000 }).state).toBe('live');
        expect(occupancyFreshness(LIVE, { receivedAt: T, now: T + 45_001, staleAfterMs: 45_000 }).state).toBe('as-of');
    });

    it('ages from the receipt, never from asOf: a server clock hours behind is still live when just received', () => {
        const skewed: RadioStatusRead = { ...LIVE, asOf: '2026-09-25T14:00:00.000Z' };
        expect(occupancyFreshness(skewed, { receivedAt: T, now: T + 1_000, staleAfterMs: DISPATCH_STALE_MS })).toEqual({ state: 'live', at: skewed.asOf });
        // …and an asOf in the future does not keep an old receipt live.
        const ahead: RadioStatusRead = { ...LIVE, asOf: '2026-09-26T20:11:00.000Z' };
        expect(occupancyFreshness(ahead, { receivedAt: T, now: T + 60_000, staleAfterMs: DISPATCH_STALE_MS }).state).toBe('as-of');
    });

    it('the constants: three polls each, and Star Comms never live — not even at age 0', () => {
        expect(DISPATCH_STALE_MS).toBe(3 * DISPATCH_POLL_MS);
        expect(DISPATCH_STALE_MS).toBe(15_000);
        expect(STAR_COMMS_STALE_MS).toBeNull();
        const sc: StarCommsStatusRead = { configured: true, source: 'live', asOf: AS_OF, operationOpen: true, nets: [] };
        expect(occupancyFreshness(sc, { receivedAt: T, now: T, staleAfterMs: STAR_COMMS_STALE_MS })).toEqual({ state: 'as-of', at: AS_OF });
    });

    it('an unreadable receipt time is not live', () => {
        expect(occupancyFreshness(LIVE, { receivedAt: Number.NaN, now: T, staleAfterMs: DISPATCH_STALE_MS }).state).toBe('as-of');
    });

    it('unavailable is never live and never "as of", whatever the age or the threshold', () => {
        for (const reason of REASONS) {
            for (const staleAfterMs of [DISPATCH_STALE_MS, 45_000, STAR_COMMS_STALE_MS, Number.MAX_SAFE_INTEGER]) {
                for (const age of [0, 1, 60_000]) {
                    expect(occupancyFreshness(down(reason), { receivedAt: T, now: T + age, staleAfterMs }))
                        .toEqual({ state: 'unavailable', reason, checkedAt: AS_OF });
                }
            }
        }
    });

    it('not set up is its own answer', () => {
        expect(occupancyFreshness({ configured: false }, { receivedAt: T, now: T, staleAfterMs: DISPATCH_STALE_MS })).toEqual({ state: 'unconfigured' });
    });
});

describe('voiceView — the hook state as the screen sees it', () => {
    const opts = { carrier: 'livekit' as const, now: T, staleAfterMs: DISPATCH_STALE_MS };

    it('nothing yet is loading; a refusal is hidden', () => {
        expect(voiceView({ status: 'idle' }, opts)).toEqual({ kind: 'loading' });
        expect(voiceView({ status: 'denied' }, opts)).toEqual({ kind: 'hidden' });
    });

    it('our own failure is unavailable in MyRSI\'s words, with no figures', () => {
        expect(voiceView({ status: 'failed', failure: 'rpc_failed' }, opts))
            .toEqual({ kind: 'unavailable', code: 'rpc_failed', sentence: "Couldn't reach MyRSI. Retrying." });
        expect(voiceView({ status: 'failed', failure: 'rpc_unreadable' }, opts))
            .toEqual({ kind: 'unavailable', code: 'rpc_unreadable', sentence: 'MyRSI has been updated. Reload the page.' });
    });

    it('a carrier failure carries the code and the carrier\'s sentence — and nothing else (no read, no count)', () => {
        for (const reason of REASONS) {
            const v = voiceView({ status: 'answered', read: down(reason), receivedAt: T }, opts);
            expect(v).toEqual({ kind: 'unavailable', code: reason, sentence: unavailableSentence('livekit', reason) });
            expect(Object.keys(v).sort()).toEqual(['code', 'kind', 'sentence']);
        }
    });

    it('a live answer is a reading, live then "as of" on the tab\'s clock; not set up is unconfigured', () => {
        const read: RadioStatusRead = { configured: true, source: 'live', asOf: AS_OF, activeChannels: [] };
        expect(voiceView({ status: 'answered', read, receivedAt: T }, opts)).toEqual({ kind: 'reading', freshness: 'live', at: AS_OF, receivedAt: T, read });
        expect(voiceView({ status: 'answered', read, receivedAt: T - DISPATCH_STALE_MS - 1 }, opts))
            .toEqual({ kind: 'reading', freshness: 'as-of', at: AS_OF, receivedAt: T - DISPATCH_STALE_MS - 1, read });
        expect(voiceView({ status: 'answered', read: { configured: false }, receivedAt: T }, opts)).toEqual({ kind: 'unconfigured' });
    });
});

describe('the words — the carrier named, no number, Kestrel\'s anchor kept', () => {
    const carriers: [VoiceCarrier, string][] = [['livekit', 'LiveKit'], ['starcomms', 'Star Comms']];

    it('every carrier failure names the carrier; our own failures name MyRSI', () => {
        for (const [carrier, name] of carriers) {
            for (const reason of REASONS) expect(unavailableSentence(carrier, reason)).toContain(name);
            for (const code of CLIENT) expect(unavailableSentence(carrier, code)).toContain('MyRSI');
        }
    });

    it('unreachable and unreadable are Kestrel\'s words', () => {
        expect(unavailableSentence('livekit', 'unreachable')).toBe('LiveKit may be down or having problems right now.');
        expect(unavailableSentence('starcomms', 'unreadable')).toBe('Star Comms may be down or having problems right now.');
    });

    it('MyRSI\'s own ceiling says so, and never that the carrier may be down', () => {
        expect(unavailableSentence('livekit', 'over_limit')).toBe('LiveKit lists more rooms than MyRSI can check at once.');
        expect(unavailableSentence('starcomms', 'over_limit')).toBe('Star Comms lists more operators than MyRSI can check at once.');
        for (const [carrier] of carriers) expect(unavailableSentence(carrier, 'over_limit')).not.toMatch(/down|problem/i);
    });

    it('the remedies name the server settings\'s own fields, without the form\'s input hints', () => {
        expect(unavailableSentence('livekit', 'refused'))
            .toBe('LiveKit rejected the saved API Key or API Secret. An admin can update them in the Admin console, under Connections.');
        expect(unavailableSentence('starcomms', 'refused'))
            .toBe('Star Comms rejected the saved Owner API Key. An admin can update it in the Admin console, under Connections.');
        expect(unavailableSentence('livekit', 'address_refused'))
            .toBe("MyRSI can't use the saved LiveKit Server URL. An admin can change it in the Admin console, under Connections.");
        expect(unavailableSentence('starcomms', 'address_refused'))
            .toBe("MyRSI can't use the saved Star Comms Shard Base URL. An admin can change it in the Admin console, under Connections.");
        // "(WSS)", "(HTTPS)" and "(scok_)" are the form's format hints: jargon on a dispatcher's
        // screen, and beside "can't use" they suggest a wrong scheme where MyRSI's guard refused.
        for (const [carrier] of carriers) {
            for (const code of [...REASONS, ...CLIENT]) expect(unavailableSentence(carrier, code)).not.toMatch(/\(\s*(wss|https|scok_)\s*\)/i);
        }
    });

    it('unreadable settings offer no remedy: a re-save cannot fix a row that will not decrypt', () => {
        // The portal's save decrypts the stored row before it merges (lib/db/system.ts), so after a
        // key rotation it throws however the owner fills the form.
        expect(unavailableSentence('livekit', 'settings_unreadable')).toBe("MyRSI couldn't read the saved LiveKit settings.");
        expect(unavailableSentence('starcomms', 'settings_unreadable')).toBe("MyRSI couldn't read the saved Star Comms settings.");
        for (const [carrier] of carriers) {
            expect(unavailableSentence(carrier, 'settings_unreadable')).not.toMatch(/re-?save|server settings|owner/i);
        }
    });

    it('no sentence carries a digit or a claim about who is on the net', () => {
        for (const [carrier] of carriers) {
            for (const code of [...REASONS, ...CLIENT]) {
                const s = unavailableSentence(carrier, code);
                expect(s).not.toMatch(/\d/);
                expect(s).not.toMatch(/\blive\b|nobody|clear|empty|zero/i);
            }
        }
    });
});

describe('the landing guards accept exactly the three answers, rebuilt', () => {
    const room = { roomName: 'radio-ch1', participantCount: 2, participants: ['1', '2'], participantNames: ['Ann', 'Bob'], participantsComplete: true };

    it('not set up is exactly { configured: false }', () => {
        expect(parseRadioStatusRead({ configured: false, activeChannels: [] })).toEqual({ configured: false });
        expect(Object.keys(parseStarCommsStatusRead({ configured: false, nets: [{ uid: 'x' }] }) ?? {})).toEqual(['configured']);
    });

    it('a live answer is rebuilt key by key: an unknown key never lands', () => {
        const parsed = parseRadioStatusRead({ configured: true, source: 'live', asOf: AS_OF, fp: 'abc', activeChannels: [{ ...room, secret: 's' }] });
        expect(parsed).toEqual({ configured: true, source: 'live', asOf: AS_OF, activeChannels: [room] });
        expect(parsed).not.toHaveProperty('fp');
        if (parsed?.configured && parsed.source === 'live') expect(parsed.activeChannels[0]).not.toHaveProperty('secret');
    });

    it('an unavailable answer is rebuilt; a client-only code, an unknown reason or an unreadable time is refused', () => {
        for (const reason of REASONS) {
            expect(parseRadioStatusRead({ configured: true, source: 'unavailable', checkedAt: AS_OF, reason, detail: 'upstream said 503' }))
                .toEqual({ configured: true, source: 'unavailable', checkedAt: AS_OF, reason });
            expect(parseStarCommsRosterRead({ configured: true, source: 'unavailable', checkedAt: AS_OF, reason }))
                .toEqual({ configured: true, source: 'unavailable', checkedAt: AS_OF, reason });
        }
        for (const reason of ['rpc_failed', 'rpc_unreadable', 'connection_lost', 'Shard request timed out.', undefined]) {
            expect(parseRadioStatusRead({ configured: true, source: 'unavailable', checkedAt: AS_OF, reason })).toBeNull();
        }
        expect(parseRadioStatusRead({ configured: true, source: 'unavailable', checkedAt: 'soon', reason: 'unreachable' })).toBeNull();
    });

    it('the pre- shape, a frozen answer and anything else are refused — never read as "empty"', () => {
        expect(parseRadioStatusRead({ activeChannels: [] })).toBeNull();
        expect(parseRadioStatusRead({ activeChannels: [room] })).toBeNull();
        expect(parseRadioStatusRead({ configured: true, source: 'frozen', asOf: AS_OF, reason: 'unreachable', activeChannels: [] })).toBeNull();
        expect(parseRadioStatusRead({ configured: true, activeChannels: [] })).toBeNull();
        expect(parseRadioStatusRead({ configured: true, source: 'live', asOf: AS_OF })).toBeNull();
        expect(parseRadioStatusRead({ configured: true, source: 'live', asOf: 'now', activeChannels: [] })).toBeNull();
        for (const junk of [null, undefined, [], 'live', 0, {}]) expect(parseRadioStatusRead(junk)).toBeNull();
    });

    it('one malformed room refuses the whole answer: half a list would claim fewer than were there', () => {
        const bad = [
            { ...room, participantCount: -1 },
            { ...room, participantCount: 1.5 },
            { ...room, participantCount: '2' },
            { ...room, participantsComplete: undefined },
            { ...room, participants: [1, 2] },
            { ...room, roomName: '' },
        ];
        for (const b of bad) {
            expect(parseRadioStatusRead({ configured: true, source: 'live', asOf: AS_OF, activeChannels: [room, b] })).toBeNull();
        }
    });

    it('a Star Comms net that did not say how many is null — never 0; a real 0 stays 0', () => {
        const base = { configured: true, source: 'live', asOf: AS_OF, operationOpen: false };
        for (const occupancy of [undefined, null, -1, 2.5, '3', NaN]) {
            const parsed = parseStarCommsStatusRead({ ...base, nets: [{ uid: 'n1', name: 'Command', occupancy }] });
            expect(parsed?.configured && parsed.source === 'live' ? parsed.nets[0].occupancy : 'refused').toBeNull();
        }
        const zero = parseStarCommsStatusRead({ ...base, nets: [{ uid: 'n1', name: 'Command', occupancy: 0 }] });
        expect(zero?.configured && zero.source === 'live' ? zero.nets[0].occupancy : 'refused').toBe(0);
        // The operation flag is required: an Open/Closed label from no answer would be a claim.
        expect(parseStarCommsStatusRead({ configured: true, source: 'live', asOf: AS_OF, nets: [] })).toBeNull();
    });

    it('a net\'s slot lands as a whole number or null, and a missing one never refuses the answer', () => {
        const read = (slot: unknown) => {
            const p = parseStarCommsStatusRead({ configured: true, source: 'live', asOf: AS_OF, operationOpen: true, nets: [{ uid: 'n1', name: 'Command', occupancy: 1, slot }] });
            return p?.configured && p.source === 'live' ? p.nets[0].slot : 'refused';
        };
        expect([read(3), read(undefined), read('3'), read(1.5)]).toEqual([3, null, null, null]);
    });

    it('a roster operator is rebuilt: a non-integer userId never lands', () => {
        const parsed = parseStarCommsRosterRead({
            configured: true, source: 'live', asOf: AS_OF,
            operators: [
                { name: 'Ann', nets: ['n1'], transmitting: false, userId: 7, discordId: '1234' },
                { name: 'Guest', nets: [], slots: [2, '3', null], transmitting: true, service: true, userId: '99' },
            ],
        });
        expect(parsed).toEqual({
            configured: true, source: 'live', asOf: AS_OF,
            operators: [
                { name: 'Ann', nets: ['n1'], slots: [], transmitting: false, service: false, userId: 7 },
                { name: 'Guest', nets: [], slots: [2], transmitting: true, service: true },
            ],
        });
        expect(parseStarCommsRosterRead({ configured: true, source: 'live', asOf: AS_OF, operators: [{ name: 'Ann', nets: [] }] })).toBeNull();
    });

    it('readStamp is the server time on the answer, or null when there is none', () => {
        expect(readStamp(LIVE)).toBe(Date.parse(AS_OF));
        expect(readStamp(down('refused'))).toBe(Date.parse(AS_OF));
        expect(readStamp({ configured: false })).toBeNull();
    });
});

describe('peopleOnTheNets — one figure, one definition', () => {
    const r = (roomName: string, participantCount: number, over: Partial<ActiveRoom> = {}): ActiveRoom => ({
        roomName, participantCount, participants: [], participantNames: [], participantsComplete: false, ...over,
    });

    it('counts every room in the reading: channel, unit, request and operation rooms alike', () => {
        const read = { activeChannels: [r('radio-ch1', 2), r('radio-unit-3', 3), r('radio-req-9', 1), r('op-radio-5', 4)] };
        expect(peopleOnTheNets(read)).toBe(10);
    });

    it('is LiveKit\'s count, never the names drawn: a room whose names were not read still counts', () => {
        expect(peopleOnTheNets({ activeChannels: [r('radio-ch1', 3, { participants: ['1'], participantNames: ['Ann'], participantsComplete: false })] })).toBe(3);
    });

    it('an empty reading is a real zero', () => {
        expect(peopleOnTheNets({ activeChannels: [] })).toBe(0);
    });

    const full = (roomName: string, ids: string[]) => r(roomName, ids.length, { participants: ids, participantNames: ids, participantsComplete: true });

    it('a person in two rooms is one person: the same identity on a channel and in an op room counts once', () => {
        // Radio on `radio-ch1` and the op's own radio at the same time: two LiveKit connections, one identity.
        expect(peopleOnTheNets({ activeChannels: [full('radio-ch1', ['7']), full('op-radio-5', ['7'])] })).toBe(1);
        expect(peopleOnTheNets({ activeChannels: [full('radio-ch1', ['7', '8']), full('op-radio-5', ['7', '9'])] })).toBe(3);
    });

    it('somebody in k rooms is taken off k − 1 times, however many rooms', () => {
        const rooms = [full('radio-ch1', ['7', '8']), full('radio-unit-3', ['7']), full('radio-req-9', ['7', '8']), full('op-radio-5', ['7'])];
        // 6 connections: identity 7 in four rooms (3 repeats), identity 8 in two (1 repeat).
        expect(peopleOnTheNets({ activeChannels: rooms })).toBe(2);
    });

    it('a room whose list was not read keeps its count: it proves no repeat', () => {
        // Identity 7 may be one of the three in the unread room, or may not: nothing is taken off.
        const unread = r('op-radio-5', 3, { participants: [], participantNames: [], participantsComplete: false });
        expect(peopleOnTheNets({ activeChannels: [full('radio-ch1', ['7']), unread] })).toBe(4);
        // A partial list is not proof either, even when it names the same identity.
        const partial = r('op-radio-6', 2, { participants: ['7'], participantNames: ['Ann'], participantsComplete: false });
        expect(peopleOnTheNets({ activeChannels: [full('radio-ch1', ['7']), partial] })).toBe(3);
    });

    it('k counts rooms, not list entries: a list naming one identity twice is still one room', () => {
        const doubled = r('radio-ch1', 2, { participants: ['7', '7'], participantNames: ['Ann', 'Ann'], participantsComplete: true });
        expect(peopleOnTheNets({ activeChannels: [doubled, full('op-radio-5', ['7'])] })).toBe(2);
    });

    it('a name shared by two people is not a repeat: only the identity is', () => {
        const a = r('radio-ch1', 1, { participants: ['7'], participantNames: ['Ann'], participantsComplete: true });
        const b = r('op-radio-5', 1, { participants: ['8'], participantNames: ['Ann'], participantsComplete: true });
        expect(peopleOnTheNets({ activeChannels: [a, b] })).toBe(2);
    });
});
