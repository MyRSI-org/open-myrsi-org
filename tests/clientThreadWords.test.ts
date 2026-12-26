// @vitest-environment jsdom
// Clients — the client's words for a request (lib/clientThread.ts). The org works the ladder in
// lib/requestStates.ts; the client reads the SAME row as four stops, one headline and a thread of
// movements. Plain module, so the words are pinned here once and the three client surfaces (home,
// thread, list) only render what this table says.

import { describe, it, expect } from 'vitest';
import { ServiceRequestStatus as S, DEFAULT_PUBLIC_PAGE_PURPOSE, publicPurposeAnswersWork } from '../types';
import type { RequestHistoryEntry, User } from '../types';
import {
    CLIENT_STOPS, clientStop, clientLitStops, clientHeadline, threadEntries,
    orgAnswering, homeLede, homeNotice, sendLabel, sendHelp, crewChipLabel,
    reputationSummary, REPUTATION_EXPLAINER,
    medianPickupFromStats, formatPickupMinutes, pickupLine, medianPickupSentence,
    referralLine, referralOf,
    ARRIVAL_DOOR_KEY, isArrivalDoor, peekArrivalDoor, clearArrivalDoor,
    clientStopTimes, onTheWaySince, lastCrewWords, trackRecordFromStats,
} from '../lib/clientThread';
import { COMPLETED_STATUSES, STOOD_DOWN_STATUSES, TERMINAL_REQUEST_STATUSES } from '../lib/requestStates';

const NOW = Date.parse('2026-09-20T14:30:00.000Z');
const MIN = 60_000;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const ORG = "Jim's Rescue";
const CLIENT_ID = 7;

/** The wire identity the projection leaves on a client's row: id, name, avatar — nothing else. */
const who = (id: number, name: string): User => ({ id, name, avatarUrl: `/${id}.png` } as User);
const client = who(CLIENT_ID, 'Tala Renn');
const mira = who(21, 'Mira Sovik');
const kael = who(22, 'Kael Drexler');

const row = (status: S, updatedAt: string, updatedBy?: User, note?: string | null): RequestHistoryEntry =>
    ({ status, updatedAt, updatedBy, note, clientVisible: true });

describe('the four stops', () => {
    it('are SENT · SEEN · COMING · DONE, in that order, and nothing else', () => {
        expect(CLIENT_STOPS.map((s) => s.label)).toEqual(['SENT', 'SEEN', 'COMING', 'DONE']);
        expect(CLIENT_STOPS.map((s) => s.stop)).toEqual(['sent', 'seen', 'coming', 'done']);
        expect(Object.isFrozen(CLIENT_STOPS)).toBe(true);
    });

    it('clientStop: Accepted and En route are one promise (COMING); every terminal status is DONE', () => {
        expect(clientStop(S.Submitted)).toBe('sent');
        expect(clientStop(S.Triaged)).toBe('seen');
        expect(clientStop(S.Accepted)).toBe('coming');
        expect(clientStop(S.InProgress)).toBe('coming');
        for (const t of TERMINAL_REQUEST_STATUSES) expect(clientStop(t)).toBe('done');
    });
});

describe('clientLitStops — a lit stop means the row was there', () => {
    it('an open row lights up to its stop', () => {
        expect(clientLitStops({ status: S.Submitted })).toEqual(['sent']);
        expect(clientLitStops({ status: S.Triaged })).toEqual(['sent', 'seen']);
        expect(clientLitStops({ status: S.Accepted })).toEqual(['sent', 'seen', 'coming']);
        expect(clientLitStops({ status: S.InProgress })).toEqual(['sent', 'seen', 'coming']);
    });

    it('a stand-down before anyone moved lights SENT and DONE only — never COMING', () => {
        expect(clientLitStops({ status: S.Refused })).toEqual(['sent', 'done']);
        expect(clientLitStops({ status: S.Cancelled })).toEqual(['sent', 'done']);
        // Stood down once seen: SEEN lit, COMING not.
        expect(clientLitStops({ status: S.Cancelled, triagedAt: at(-5 * MIN) })).toEqual(['sent', 'seen', 'done']);
        // Aborted once a crew had taken it: the crew WAS coming.
        expect(clientLitStops({ status: S.Aborted, acceptedAt: at(-5 * MIN) })).toEqual(['sent', 'seen', 'coming', 'done']);
    });

    it('a completion lights every stop — a crew that never pressed Launch still went', () => {
        for (const c of COMPLETED_STATUSES) expect(clientLitStops({ status: c })).toEqual(['sent', 'seen', 'coming', 'done']);
    });

    it('reads the history when the stamps are missing (a row older than the third migration)', () => {
        expect(clientLitStops({ status: S.Cancelled, statusHistory: [{ status: S.Submitted }, { status: S.Triaged }, { status: S.Cancelled }] })).toEqual(['sent', 'seen', 'done']);
        expect(clientLitStops({ status: S.Aborted, statusHistory: [{ status: S.Submitted }, { status: S.Accepted }, { status: S.Aborted }] })).toEqual(['sent', 'seen', 'coming', 'done']);
    });
});

describe('clientHeadline — is anyone coming, never an ETA', () => {
    it('one sentence per status; a queued filing says nobody is on shift', () => {
        expect(clientHeadline({ status: S.Submitted })).toBe('Sent. Waiting for the org to look at it.');
        expect(clientHeadline({ status: S.Submitted, queuedReason: null })).toBe('Sent. Waiting for the org to look at it.');
        expect(clientHeadline({ status: S.Submitted, queuedReason: 'no_units' })).toBe('Nobody is on shift yet. It will wait.');
        expect(clientHeadline({ status: S.Submitted, queuedReason: 'duty_off' })).toBe('Nobody is on shift yet. It will wait.');
        expect(clientHeadline({ status: S.Triaged })).toBe('Somebody has seen it.');
        expect(clientHeadline({ status: S.Accepted })).toBe('A crew has taken it.');
        expect(clientHeadline({ status: S.InProgress })).toBe('Somebody is on the way.');
        expect(clientHeadline({ status: S.Success })).toBe('Done.');
        expect(clientHeadline({ status: S.Failed })).toBe('The crew could not complete it.');
        expect(clientHeadline({ status: S.GameError })).toBe('The crew could not complete it.');
        for (const s of STOOD_DOWN_STATUSES) expect(clientHeadline({ status: s })).toBe('Stood down.');
    });

    it('never promises a time or names anyone by duty state', () => {
        for (const s of Object.values(S)) {
            const line = clientHeadline({ status: s });
            expect(line).not.toMatch(/\b\d+\s*(min|minutes|m)\b/i);
            expect(line).not.toMatch(/eta|typically|median|on duty/i);
        }
    });
});

describe('threadEntries — movements and things said, newest first', () => {
    const history = (): RequestHistoryEntry[] => [
        row(S.Submitted, at(-41 * MIN), client, 'Request created'),
        row(S.Triaged, at(-30 * MIN), mira, null),
        row(S.Accepted, at(-19 * MIN), mira, 'Request accepted'),
        row(S.InProgress, at(-8 * MIN), kael, 'Taking the Cutlass Red, coming in from the north rim. About nine minutes.'),
        row(S.InProgress, at(-4 * MIN), kael, 'Five minutes out.'),
        row(S.InProgress, at(-2 * MIN), client, 'I can see your lights.'),
    ];

    it('phrases every movement in the client\'s words, newest first, with the filing as the org receiving it', () => {
        const out = threadEntries({ statusHistory: history(), clientId: CLIENT_ID }, ORG, CLIENT_ID);
        expect(out.map((e) => [e.who, e.verb])).toEqual([
            ['You', 'said'],
            ['Kael Drexler', 'said to you'],
            ['Kael Drexler', 'is on the way'],
            ['Mira Sovik', 'accepted your request'],
            ['Mira Sovik', 'looked at it'],
            [ORG, 'received it'],
        ]);
        expect(out.map((e) => e.at)).toEqual([at(-2 * MIN), at(-4 * MIN), at(-8 * MIN), at(-19 * MIN), at(-30 * MIN), at(-41 * MIN)]);
        // `mine` follows the ACTOR: the filing is named as the org receiving it, but the client pressed send.
        expect(out.map((e) => e.mine)).toEqual([true, false, false, false, false, true]);
        expect(out.map((e) => e.tone)).toEqual(['mute', 'mute', 'info', 'ok', 'info', 'mute']);
    });

    it('keeps the words said and drops the writer\'s fixed notes — "Request created" reads as no note', () => {
        const out = threadEntries({ statusHistory: history(), clientId: CLIENT_ID }, ORG, CLIENT_ID);
        expect(out.map((e) => e.note)).toEqual([
            'I can see your lights.',
            'Five minutes out.',
            'Taking the Cutlass Red, coming in from the north rim. About nine minutes.',
            null,
            null,
            null,
        ]);
    });

    it('a same-status row with no words is not an entry at all (nothing moved, nothing said)', () => {
        const out = threadEntries({ statusHistory: [
            row(S.Submitted, at(-10 * MIN), client, null),
            row(S.Submitted, at(-5 * MIN), mira, ''),
            row(S.Submitted, at(-4 * MIN), mira, '   '),
        ] }, ORG, CLIENT_ID);
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ who: ORG, verb: 'received it', note: null });
    });

    it('the filing is the org\'s receipt whoever pressed send; a later movement by the client is "You"', () => {
        const byMember = threadEntries({ statusHistory: [row(S.Submitted, at(-10 * MIN), mira, 'Ad-hoc request logged')] }, ORG, CLIENT_ID);
        expect(byMember[0]).toMatchObject({ who: ORG, verb: 'received it', note: null, mine: false });
        const cancelled = threadEntries({ statusHistory: [
            row(S.Submitted, at(-10 * MIN), client, 'Request created'),
            row(S.Cancelled, at(-1 * MIN), client, 'Request cancelled by client.'),
        ] }, ORG, CLIENT_ID);
        expect(cancelled[0]).toMatchObject({ who: 'You', verb: 'stood it down', note: null, mine: true, tone: 'mute' });
    });

    it('names the org for a movement with no actor on it', () => {
        const out = threadEntries({ statusHistory: [
            row(S.Submitted, at(-10 * MIN), undefined, null),
            row(S.Refused, at(-1 * MIN), undefined, 'Outside our range tonight.'),
        ] }, ORG, CLIENT_ID);
        expect(out[0]).toMatchObject({ who: ORG, verb: 'could not take it', note: 'Outside our range tonight.', tone: 'mute' });
    });

    it('every movement has a verb: completed, failed, refused, aborted, stood down', () => {
        const verbs = (s: S) => threadEntries({ statusHistory: [row(S.Submitted, at(-10 * MIN), client), row(s, at(-1 * MIN), mira)] }, ORG, CLIENT_ID)[0];
        expect(verbs(S.Success)).toMatchObject({ verb: 'completed it', tone: 'ok' });
        expect(verbs(S.Failed)).toMatchObject({ verb: 'could not complete it', tone: 'warn' });
        expect(verbs(S.GameError)).toMatchObject({ verb: 'could not complete it', tone: 'warn' });
        expect(verbs(S.Refused)).toMatchObject({ verb: 'could not take it', tone: 'mute' });
        expect(verbs(S.Aborted)).toMatchObject({ verb: 'turned around', tone: 'mute' });
        expect(verbs(S.Cancelled)).toMatchObject({ who: 'Mira Sovik', verb: 'stood it down', tone: 'mute' });
    });

    it('sorts by time whatever order the rows arrive in, with stable keys', () => {
        const reversed = [...history()].reverse();
        const out = threadEntries({ statusHistory: reversed, clientId: CLIENT_ID }, ORG, CLIENT_ID);
        expect(out.map((e) => e.verb)).toEqual(['said', 'said to you', 'is on the way', 'accepted your request', 'looked at it', 'received it']);
        expect(new Set(out.map((e) => e.key)).size).toBe(out.length);
    });

    it('is empty for no history, and never "You" without a viewer', () => {
        expect(threadEntries({ statusHistory: null }, ORG, CLIENT_ID)).toEqual([]);
        expect(threadEntries({}, ORG, CLIENT_ID)).toEqual([]);
        const out = threadEntries({ statusHistory: history() }, ORG, undefined);
        expect(out.every((e) => !e.mine && e.who !== 'You')).toBe(true);
        expect(out[0]).toMatchObject({ who: 'Tala Renn', verb: 'said to you' });
    });
});

describe('the home copy — one reading', () => {
    it('orgAnswering: shifts run AND somebody is on one', () => {
        expect(orgAnswering('availability', 3)).toBe(true);
        expect(orgAnswering('availability', 1)).toBe(true);
        expect(orgAnswering('availability', 0)).toBe(false);
        expect(orgAnswering('off', 3)).toBe(false);
        expect(orgAnswering('off', 0)).toBe(false);
        expect(orgAnswering(undefined, 2)).toBe(true);
    });

    it('the lede, the notice, the button and its helper all turn on that one reading', () => {
        expect(homeLede(true, ORG)).toBe('Pick what went wrong and the nearest crew gets it.');
        expect(homeLede(false, ORG)).toBe(`Nobody is on shift at ${ORG} right now. You can still send this. Read the notice before you do.`);

        expect(homeNotice('availability', ORG)).toBe(`No crews are on duty at ${ORG} right now. You can still send this. It will wait until a crew comes on shift, and it is possible nobody will be able to respond.`);
        expect(homeNotice('off', ORG)).toBe(`${ORG} does not run duty shifts, so nobody is waiting for this. You can still send it. It will wait until somebody picks it up, and it is possible nobody will be able to respond.`);

        expect(sendLabel(true)).toBe('Send the request');
        expect(sendLabel(false)).toBe('Send it anyway');
        expect(sendHelp(true)).toBe('Sent straight to the on-duty board. You will see it move in your requests.');
        expect(sendHelp(false)).toBe('It will wait until a crew comes on shift, and it is possible nobody will be able to respond.');
    });

    it('a reading that could not be taken is never nobody: its own notice, no chip, no waiting for a shift', () => {
        expect(homeNotice('availability', ORG, true)).toBe(`Couldn't read who is on duty at ${ORG}. You can still send this. It will wait until a crew picks it up, and it is possible nobody will be able to respond.`);
        expect(crewChipLabel('availability', 0, true)).toBeNull();
        expect(sendLabel(false, true)).toBe('Send the request');
        for (const words of [homeLede(false, ORG, true), homeNotice('availability', ORG, true), sendHelp(false, true)]) {
            expect(words).not.toMatch(/nobody is on shift|no crews|comes on shift|median/i);
        }
    });

    it('the notice is the org\'s fault, named, and never a refusal', () => {
        for (const mode of ['availability', 'off'] as const) {
            const n = homeNotice(mode, ORG);
            expect(n).toContain(ORG);
            expect(n).toContain('You can still send');
            expect(n).not.toMatch(/cannot send|not allowed|refused/i);
        }
    });

    it('the crew chip is a count, never a name — and absent when the org does not run shifts', () => {
        expect(crewChipLabel('off', 5)).toBeNull();
        expect(crewChipLabel('availability', 0)).toBe('No crews on duty');
        expect(crewChipLabel('availability', 1)).toBe('1 crew on duty');
        expect(crewChipLabel('availability', 7)).toBe('7 crews on duty');
    });
});

describe('the published number', () => {
    it('medianPickupFromStats takes the median off the public stats payload and refuses anything that is not a number', () => {
        expect(medianPickupFromStats({ totalCompleted: 40, medianPickupMinutes: 12 })).toBe(12);
        expect(medianPickupFromStats({ medianPickupMinutes: 0 })).toBe(0);
        expect(medianPickupFromStats({ medianPickupMinutes: 12.5 })).toBe(12.5);
        expect(medianPickupFromStats({ medianPickupMinutes: null })).toBeNull();
        expect(medianPickupFromStats({ totalCompleted: 40 })).toBeNull();
        expect(medianPickupFromStats({ medianPickupMinutes: '12' })).toBeNull();
        expect(medianPickupFromStats({ medianPickupMinutes: -1 })).toBeNull();
        expect(medianPickupFromStats({ medianPickupMinutes: Number.NaN })).toBeNull();
        expect(medianPickupFromStats({ medianPickupMinutes: Number.POSITIVE_INFINITY })).toBeNull();
        expect(medianPickupFromStats(null)).toBeNull();
        expect(medianPickupFromStats(undefined)).toBeNull();
        expect(medianPickupFromStats('12')).toBeNull();
        expect(medianPickupFromStats([])).toBeNull();
    });

    // The door's AT A GLANCE and the home's cards read ONE formatter, so 90 minutes is never a
    // rounded `2h` on one surface and `1 H 30 MIN` on the other.
    it('formatPickupMinutes is the one short spelling — minutes under an hour, hours and minutes after, never rounded to the hour', () => {
        expect(formatPickupMinutes(14)).toBe('14 min');
        expect(formatPickupMinutes(6)).toBe('6 min');
        expect(formatPickupMinutes(1)).toBe('1 min');
        expect(formatPickupMinutes(12.4)).toBe('12 min');
        expect(formatPickupMinutes(12.5)).toBe('13 min');
        expect(formatPickupMinutes(0)).toBe('under 1 min');
        expect(formatPickupMinutes(0.3)).toBe('under 1 min');
        expect(formatPickupMinutes(59.6)).toBe('1 h');
        expect(formatPickupMinutes(60)).toBe('1 h');
        // The door said '2h' for both of these.
        expect(formatPickupMinutes(90)).toBe('1 h 30 min');
        expect(formatPickupMinutes(125)).toBe('2 h 5 min');
        expect(formatPickupMinutes(120)).toBe('2 h');
        expect(formatPickupMinutes(61)).toBe('1 h 1 min');
    });

    it('formatPickupMinutes is null with no honest number — the caller draws its own dash, never a number nobody published', () => {
        expect(formatPickupMinutes(null)).toBeNull();
        expect(formatPickupMinutes(undefined)).toBeNull();
        expect(formatPickupMinutes(-5)).toBeNull();
        expect(formatPickupMinutes(Number.NaN)).toBeNull();
        expect(formatPickupMinutes(Number.POSITIVE_INFINITY)).toBeNull();
    });

    it('the cards\' line and the short spelling never disagree: pickupLine is TYPICALLY + the same words, uppercased', () => {
        for (const n of [0, 0.3, 1, 6, 12.4, 12.5, 14, 59.6, 60, 61, 90, 120, 125, 600]) {
            expect(pickupLine(n)).toBe(`TYPICALLY ${formatPickupMinutes(n)!.toUpperCase()}`);
        }
        // The long form keeps the minutes too — the same split, said in words.
        expect(medianPickupSentence(90)).toBe('Median pickup over the last 90 days is 1 hour 30 minutes.');
    });

    it('pickupLine is the cards\' mono word, or null with no number — never a number nobody published', () => {
        expect(pickupLine(12)).toBe('TYPICALLY 12 MIN');
        expect(pickupLine(1)).toBe('TYPICALLY 1 MIN');
        expect(pickupLine(12.4)).toBe('TYPICALLY 12 MIN');
        expect(pickupLine(12.5)).toBe('TYPICALLY 13 MIN');
        expect(pickupLine(0)).toBe('TYPICALLY UNDER 1 MIN');
        expect(pickupLine(0.3)).toBe('TYPICALLY UNDER 1 MIN');
        expect(pickupLine(59.6)).toBe('TYPICALLY 1 H');
        expect(pickupLine(60)).toBe('TYPICALLY 1 H');
        expect(pickupLine(125)).toBe('TYPICALLY 2 H 5 MIN');
        expect(pickupLine(null)).toBeNull();
        expect(pickupLine(undefined)).toBeNull();
        expect(pickupLine(-5)).toBeNull();
        expect(pickupLine(Number.NaN)).toBeNull();
    });

    it('medianPickupSentence is the canvas\'s lede sentence, said as what it is — a median over 90 days', () => {
        expect(medianPickupSentence(12)).toBe('Median pickup over the last 90 days is 12 minutes.');
        expect(medianPickupSentence(1)).toBe('Median pickup over the last 90 days is 1 minute.');
        expect(medianPickupSentence(0.2)).toBe('Median pickup over the last 90 days is under a minute.');
        expect(medianPickupSentence(60)).toBe('Median pickup over the last 90 days is 1 hour.');
        expect(medianPickupSentence(120)).toBe('Median pickup over the last 90 days is 2 hours.');
        expect(medianPickupSentence(61)).toBe('Median pickup over the last 90 days is 1 hour 1 minute.');
        expect(medianPickupSentence(125)).toBe('Median pickup over the last 90 days is 2 hours 5 minutes.');
    });

    // The answering card says the median beside the lede, so the lede never does (the front desk, direction A).
    it('the lede never carries the number: answering, nobody on shift or unread, it says only what to do', () => {
        expect(homeLede(true, ORG)).toBe('Pick what went wrong and the nearest crew gets it.');
        for (const words of [homeLede(true, ORG), homeLede(false, ORG), homeLede(false, ORG, true)]) expect(words).not.toMatch(/median|minute/i);
    });
});

describe('referral — the org\'s call, never the platform\'s', () => {
    const LANDING = 'https://myrsi.org/';

    it('referralLine: on AND nobody answering ⇒ the sentence and the platform\'s door; off, or answering ⇒ null', () => {
        expect(referralLine(true, false, LANDING)).toEqual({ text: 'Find an org answering now', href: LANDING });
        expect(referralLine(true, true, LANDING)).toBeNull();
        expect(referralLine(false, false, LANDING)).toBeNull();
        expect(referralLine(false, true, LANDING)).toBeNull();
    });

    it('with no other address given there is no line: this server has no list of organisations', () => {
        expect(referralLine(true, false)).toBeNull();
    });

    it('referralOf reads the boot config\'s switch: a literal true and nothing else', () => {
        expect(referralOf({ enabled: true, referral: true })).toBe(true);
        expect(referralOf({ enabled: true, referral: false })).toBe(false);
        expect(referralOf({ enabled: true })).toBe(false);
        expect(referralOf({ enabled: true, referral: 'true' })).toBe(false);
        expect(referralOf({ enabled: true, referral: 1 })).toBe(false);
        expect(referralOf(null)).toBe(false);
        expect(referralOf(undefined)).toBe(false);
    });

    // The stored switch outlives a purpose change (so switching back loses nothing), but a
    // recruiting or presence door never hands a client on; the projection withholds it
    // (lib/db/public.ts), the wire withholds it (stripSecrets), and the client home reads it the
    // same way. Belt and braces beside the server gate; true } reading as ON here.
    it('referralOf also requires a purpose that answers work: recruiting + referral true ⇒ off', () => {
        expect(publicPurposeAnswersWork('recruiting')).toBe(false);
        expect(referralOf({ enabled: true, purpose: 'recruiting', referral: true })).toBe(false);
        expect(referralOf({ enabled: true, purpose: 'presence', referral: true })).toBe(false);
        expect(referralOf({ enabled: true, purpose: 'client_services', referral: true })).toBe(true);
        expect(referralOf({ enabled: true, purpose: 'both', referral: true })).toBe(true);
        // The purpose never turns the switch ON by itself.
        expect(referralOf({ enabled: true, purpose: 'client_services', referral: false })).toBe(false);
        expect(referralOf({ enabled: true, purpose: 'client_services' })).toBe(false);
    });

    it('referralOf: an absent purpose is the default; a word this build does not know withholds', () => {
        expect(DEFAULT_PUBLIC_PAGE_PURPOSE).toBe('client_services');
        expect(referralOf({ enabled: true, purpose: undefined, referral: true })).toBe(true);
        expect(referralOf({ enabled: true, purpose: null, referral: true })).toBe(true);
        expect(referralOf({ enabled: true, purpose: 'marketplace', referral: true })).toBe(false);
        expect(referralOf({ enabled: true, purpose: '', referral: true })).toBe(false);
        expect(referralOf({ enabled: true, purpose: 42, referral: true })).toBe(false);
        expect(referralOf({ enabled: true, purpose: { purpose: 'both' }, referral: true })).toBe(false);
    });

    it('the whole line follows: recruiting + referral true + nobody answering ⇒ no line at all', () => {
        const cfg = { enabled: true, purpose: 'recruiting', referral: true };
        expect(referralLine(referralOf(cfg), false, LANDING)).toBeNull();
        expect(referralLine(referralOf({ ...cfg, purpose: 'both' }), false, LANDING)).toEqual({ text: 'Find an org answering now', href: LANDING });
    });
});

describe('the arrival door — the public page\'s stash, read once', () => {
    const store = (initial: Record<string, string> = {}) => {
        const map = new Map(Object.entries(initial));
        return {
            map,
            getItem: (k: string) => map.get(k) ?? null,
            removeItem: (k: string) => { map.delete(k); },
        };
    };

    it('the key is the one the public page writes, and only the two public doors are doors', () => {
        expect(ARRIVAL_DOOR_KEY).toBe('arrival_door');
        expect(isArrivalDoor('public_page')).toBe(true);
        expect(isArrivalDoor('directory')).toBe(true);
        expect(isArrivalDoor('client_home')).toBe(false);
        expect(isArrivalDoor('logged_by_member')).toBe(false);
        expect(isArrivalDoor('')).toBe(false);
        expect(isArrivalDoor(null)).toBe(false);
        expect(isArrivalDoor(undefined)).toBe(false);
    });

    it('peekArrivalDoor reads without clearing; clearArrivalDoor drops the stash', () => {
        const s = store({ arrival_door: 'public_page' });
        expect(peekArrivalDoor(s)).toBe('public_page');
        expect(peekArrivalDoor(s)).toBe('public_page');
        expect(s.map.has('arrival_door')).toBe(true);
        clearArrivalDoor(s);
        expect(s.map.has('arrival_door')).toBe(false);
        expect(peekArrivalDoor(s)).toBeNull();
    });

    it('a stash that is not a door reads as none; a missing store reads as none; a throwing store reads as none', () => {
        expect(peekArrivalDoor(store({ arrival_door: 'client_home' }))).toBeNull();
        expect(peekArrivalDoor(store({ arrival_door: 'anything' }))).toBeNull();
        expect(peekArrivalDoor(store())).toBeNull();
        expect(peekArrivalDoor(null)).toBeNull();
        const broken = { getItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
        expect(peekArrivalDoor(broken)).toBeNull();
        expect(() => clearArrivalDoor(broken)).not.toThrow();
        expect(() => clearArrivalDoor(null)).not.toThrow();
    });

    it('the default store is the window\'s sessionStorage', () => {
        sessionStorage.setItem(ARRIVAL_DOOR_KEY, 'directory');
        expect(peekArrivalDoor()).toBe('directory');
        clearArrivalDoor();
        expect(sessionStorage.getItem(ARRIVAL_DOOR_KEY)).toBeNull();
        expect(peekArrivalDoor()).toBeNull();
    });
});

describe('the reputation card', () => {
    it('reputationSummary counts the client\'s own rows — requests, completed, stood down', () => {
        expect(reputationSummary([])).toBe('No requests yet.');
        expect(reputationSummary([{ status: S.Success }])).toBe('1 request, 1 completed.');
        expect(reputationSummary([{ status: S.Success }, { status: S.Success }, { status: S.Failed }, { status: S.Submitted }])).toBe('4 requests, 3 completed.');
        expect(reputationSummary([{ status: S.Success }, { status: S.Cancelled }, { status: S.Refused }, { status: S.InProgress }])).toBe('4 requests, 1 completed, 2 stood down.');
    });

    it('keeps the two words apart: reputation is the client\'s, standing is the org\'s', () => {
        expect(REPUTATION_EXPLAINER).toContain('your reputation with this org only');
        // The second sentence ("Standing is the other direction…") was a note, not copy.
        expect(REPUTATION_EXPLAINER).not.toMatch(/standing|public directory/i);
    });

    // No client copy mentions money at all — the canvases' cost card is not built.
    it('no client copy says plan, seat, upgrade, billing, cost or money', () => {
        const rest = [
            ...Object.values(S).map((s) => clientHeadline({ status: s })),
            homeLede(true, ORG), homeLede(false, ORG), homeNotice('off', ORG), homeNotice('availability', ORG),
            sendLabel(true), sendLabel(false), sendHelp(true), sendHelp(false), REPUTATION_EXPLAINER,
        ].join('\n');
        expect(rest).not.toMatch(/\bplan\b|\bseat|upgrade|billing|\bcosts?\b|money/i);
    });
});

describe('the front desk (direction A): when each stop was reached, the crew moving, the last words, the track record', () => {
    const h = (status: S, n: number, by: User = kael, note: string | null = null): RequestHistoryEntry =>
        ({ status, updatedAt: at(n * MIN), updatedBy: by, note, clientVisible: true } as RequestHistoryEntry);

    it("times each passed stop from the row's own stamps first, then the first history row, and leaves unpassed stops bare", () => {
        const row = {
            status: S.InProgress, createdAt: at(-30 * MIN), triagedAt: null, acceptedAt: at(-20 * MIN), closedAt: null,
            statusHistory: [h(S.Submitted, -30, client), h(S.Triaged, -25, mira), h(S.Accepted, -20), h(S.InProgress, -15)],
        };
        expect(clientStopTimes(row)).toEqual({ sent: at(-30 * MIN), seen: at(-25 * MIN), coming: at(-20 * MIN) });
    });

    it('never times a stop the row did not pass, and a passed stop with nothing that says when has no time', () => {
        const stood = { status: S.Cancelled, createdAt: at(-30 * MIN), closedAt: at(-5 * MIN), statusHistory: [h(S.Submitted, -30, client), h(S.Cancelled, -5, client)] };
        expect(clientStopTimes(stood)).toEqual({ sent: at(-30 * MIN), done: at(-5 * MIN) });
        const bare = { status: S.Accepted, createdAt: at(-30 * MIN), statusHistory: [] };
        expect(clientStopTimes(bare)).toEqual({ sent: at(-30 * MIN) });
    });

    it('says since when the crew is moving only while it is, from the first In-Progress row', () => {
        const rows = [h(S.Accepted, -20), h(S.InProgress, -15), h(S.InProgress, -10, kael, 'Out of quantum.')];
        expect(onTheWaySince({ status: S.InProgress, statusHistory: rows })).toBe(at(-15 * MIN));
        expect(onTheWaySince({ status: S.Accepted, statusHistory: rows })).toBeNull();
        expect(onTheWaySince({ status: S.InProgress, statusHistory: [] })).toBeNull();
    });

    it("the last words are the newest said to the client by the org, never the client's own and never a movement", () => {
        const entries = threadEntries({
            clientId: CLIENT_ID,
            statusHistory: [h(S.Submitted, -30, client), h(S.Accepted, -20), h(S.Accepted, -18, mira, 'Got it.'), h(S.Accepted, -16, client, 'Thanks.')],
        }, ORG, CLIENT_ID);
        expect(lastCrewWords(entries)).toMatchObject({ who: 'Mira Sovik', note: 'Got it.', mine: false });
        expect(lastCrewWords(threadEntries({ clientId: CLIENT_ID, statusHistory: [h(S.Submitted, -30, client), h(S.Accepted, -20)] }, ORG, CLIENT_ID))).toBeNull();
    });

    it('the track record takes positive numbers alone: zero, a missing field or junk is "could not tell"', () => {
        expect(trackRecordFromStats({ totalCompleted: 212, avgRatingTimes10: 48, medianPickupMinutes: 9 })).toEqual({ completed: 212, rating: '4.8' });
        expect(trackRecordFromStats({ totalCompleted: 0, avgRatingTimes10: 0 })).toEqual({ completed: null, rating: null });
        expect(trackRecordFromStats({ totalCompleted: '12', avgRatingTimes10: Number.NaN })).toEqual({ completed: null, rating: null });
        expect(trackRecordFromStats({ totalCompleted: 3, avgRatingTimes10: 90 })).toEqual({ completed: 3, rating: null });
        expect(trackRecordFromStats(null)).toEqual({ completed: null, rating: null });
        expect(trackRecordFromStats('nope')).toEqual({ completed: null, rating: null });
    });
});
