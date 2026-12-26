// What a published 15.8 server really sent and answered (fixtures/partnerLink158.json, taken from one running), against this
// edition's side of the link: a partner on 15.x must not be able to tell the difference.
import { createHash, createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HydratedOperation } from '../types';
import { agree, answerProof, callNonce, directionKeys, freshCode, isOurKind, keyMark, masterOf, nonceSays, sharedSecret, starterProof } from '../lib/link/crypto';
import { answerOf, ourAnswersOn, planOf, snapshotOf, storableSnapshot, versionOf } from '../lib/link/projection';
import { cardFrom, fleetFrom, rosterFrom, rosterMember } from '../lib/link/partners';
import { sinceOf } from '../lib/link/share';

type Json = Record<string, unknown>;
const s = JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/partnerLink158.json'), 'utf8')) as Record<string, { status: number; url: string; body: Json; sent: Json }> & { pairing: Record<string, string> & { request: Record<string, string>; answer: Record<string, string>; keyMark: { h: string; scopes: string[] } } };
const keysOf = (o: unknown): string[] => Object.keys(o as Json).sort();

describe('the handshake', () => {
    const { theirCode, ourCode, request, answer } = s.pairing;
    const secret = sharedSecret(ourCode, theirCode);
    it('15.8 took a proof made as ours is made, and its own proves out here', () => {
        expect(starterProof(secret, request.ephemeralPub, request.nonce).toString('base64')).toBe(request.codeProof);
        expect(answerProof(secret, request.ephemeralPub, request.nonce, answer.ephemeralPub, answer.nonce).toString('base64')).toBe(answer.mac);
        // Whoever typed which code, both sides hold one secret; another code makes another
        expect(sharedSecret(theirCode, ourCode).equals(secret)).toBe(true);
        expect(sharedSecret(ourCode, `${theirCode}x`).equals(secret)).toBe(false);
    });
    it('a call of ours says who starts it and where it is meant to go, and one of 15.8 says neither', () => {
        const nonce = callNonce(secret, ourCode, 'https://their.example');
        expect([nonceSays(secret, nonce, 'starter', ourCode), nonceSays(secret, nonce, 'starter', theirCode)]).toEqual([true, false]);
        expect([nonceSays(secret, nonce, 'called', 'https://their.example'), nonceSays(secret, nonce, 'called', 'https://relay.example')]).toEqual([true, false]);
        expect(nonceSays(sharedSecret(ourCode, 'another'), nonce, 'starter', ourCode)).toBe(false);
        expect([ourCode, theirCode].some((code) => nonceSays(secret, request.nonce, 'starter', code))).toBe(false);
        // 27 letters in 15.x, whatever they are
        expect([isOurKind(freshCode()), isOurKind(`v16_${'a'.repeat(23)}`), isOurKind(ourCode)]).toEqual([true, false, false]);
    });
    it('gives the key 15.8 wrote down for us', () => {
        const mine = createPrivateKey({ key: Buffer.from(s.pairing.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
        const keys = directionKeys(masterOf(agree(mine, answer.ephemeralPub), secret));
        expect(keyMark(keys.fromStarter)).toBe(s.pairing.keyMark.h);
        expect(createHash('sha256').update(keys.toStarter).digest('hex')).not.toBe(s.pairing.keyMark.h);
        expect(s.pairing.keyMark.scopes).toEqual(['alliance']);
    });
});

describe('an operation of a 15.8 server', () => {
    it('is stored and drawn from what it really sends', () => {
        for (const sent of [s.invite.body, s.accept.body, s.operation.body, s.pushStatus.body, s.pushAlert.body]) {
            expect(versionOf(sent.version)).toBe(sent.version);
            const plan = planOf(storableSnapshot(sent.snapshot));
            expect(plan).toMatchObject({ name: 'Long Haul', description: 'Escort to Pyro', roe: 'Fire when fired upon', clearanceLevel: 1, lead: 'Member 1' });
            expect(plan?.scheduledStart).toMatch(/Z$/);
        }
        expect(planOf(s.pushStatus.body.snapshot)?.status).toBe('Active');
        expect([...ourAnswersOn(s.operation.body.snapshot).keys()]).toEqual(['Guest_One']);
        expect(answerOf(s.theirAnswer.body.rsvpStatus)).toBe('Accepted');
    });

    const guest = { operation_id: 'o', peer_id: 'p', remote_user_handle: 'Guest_One', display_name: 'Guest One', role: null, ship_text: 'Cutlass', rsvp_status: 'Accepted', is_ready: true, updated_at: '2949-01-01' };
    const full = {
        id: 'o', name: 'Ours', type: 'PvP', status: 'Active', description: 'd', isSpecial: true, clearanceLevel: 1, roe: 'r', ownerId: 1, owner: { id: 1, name: 'Real Name', discordId: '1' }, joinCode: '1234', commanderNotes: 'alone', situation: 'ours', afterAction: 'later',
        commsPlan: [{ frequency: '1.1' }], log: [{ entry: 'x' }], totalUec: 9, totalCosts: 8, tracksUec: true, payoutMode: 'percentage', payoutSplits: [{ userId: 1, percent: 100 }],
        location: { id: 5, name: 'Pyro', type: 'System' }, limitingMarkers: [{ id: 9, name: 'Close hold', code: 'CH' }],
        participants: [{ userId: 1, user: { id: 1, name: 'Real Name', avatarUrl: 'x' }, rsvpStatus: 'Accepted', uecShare: 5 }, { userId: 2, user: { id: 2, name: 'A client' }, rsvpStatus: 'Accepted' }],
        tasks: [{ id: 't', title: 'T', assignments: [{ userId: 1 }], fulfilledBy: 1 }], boardElements: [{ id: 'b', elementType: 'text', data: { text: 'hi', userId: 1, assignedUserIds: [1] } }],
        shipSlots: [{ id: 's' }], alliedParticipants: [{ peerId: 'another partner', remoteUserHandle: 'Other' }],
    } as unknown as HydratedOperation;
    const ours = snapshotOf(full, new Map([[1, { label: 'Callsign', handle: 'Handle_1' }]]), { accepted: true, invitedAt: 'i', acceptedAt: 'a', guests: [guest] });

    it('ours holds no field a 15.8 server does not send', () => {
        const theirs = s.operation.body.snapshot as Record<string, unknown[]>;
        const extra = keysOf(ours).filter((k) => !(k in theirs) && ours[k] !== undefined);
        // Two it sends when it has them: the operation in the sample had no place in words and no live state
        expect(extra.filter((k) => !['liveStatus', 'locationText', 'additionalLocationTexts'].includes(k))).toEqual([]);
        for (const k of ['alliedOrgs', 'alliedParticipants'] as const) expect(keysOf(theirs[k][0]), k).toEqual(expect.arrayContaining(keysOf((ours[k] as unknown[])[0])));
        for (const k of keysOf((ours.participants as unknown[])[0])) expect([...keysOf(theirs.participants[0]), 'liveStatus'], k).toContain(k);
    });
    it('and nothing that stays home: no money, no notes, no numbers or names of people, nobody who may not be named', () => {
        const text = JSON.stringify(ours);
        for (const word of ['1234', 'alone', '"ours"', 'later', '1.1', 'percent":', 'Real Name', 'A client', 'fulfilledBy', 'assign', 'another partner', '"s"', 'discord']) expect(text, word).not.toContain(word);
        expect(ours).toMatchObject({ ownerId: 0, commsPlan: [], log: [], totalUec: 0, totalCosts: 0, tracksUec: false });
        expect(ours.participants).toHaveLength(1);
        // What we send, a server of this edition draws
        expect(planOf(storableSnapshot(JSON.parse(text)))).toMatchObject({ name: 'Ours', lead: 'Callsign', markers: [{ code: 'CH', name: 'Close hold' }], places: ['Pyro'] });
    });
});

describe('what a 15.8 server shows of itself', () => {
    it('its card, roster and fleet are read whole', () => {
        expect(cardFrom(s.profile.body)).toEqual({ peer_org_name: 'Old Guard', peer_org_tag: 'OLDG', peer_blurb: 'Since 2949.', peer_icon_url: null });
        const roster = rosterFrom(s.roster.body);
        expect(roster.memberCount).toBe(s.roster.body.memberCount);
        expect(roster.members[1]).toMatchObject({ rsiHandle: 'Handle_2', name: 'Member 2', roleName: 'Dispatcher', isDuty: true });
        expect(fleetFrom(s.fleet.body)).toMatchObject({ groupCount: 3, totalShips: 5, shipsByCategory: [{ category: 'Other', count: 4 }, { category: 'career platform_ships', count: 1 }] });
    });
    it('one of ours has the fields one of theirs has', () => {
        expect(keysOf(rosterMember({ id: 77, name: 'A', rsi_handle: 'B' }, 3))).toEqual(keysOf((s.roster.body.members as unknown[])[0]));
        expect(rosterMember({ id: 77 }, 3).id).toBe(3);
    });
    it('the moment it read at is a moment to ask from', () => {
        const at = (s.data.body._meta as Json).fetchedAt as string;
        expect(sinceOf(at)).toBe(at);
        for (const bad of ['yesterday', '', 'x'.repeat(41), ['2949'], undefined]) expect(sinceOf(bad)).toBeUndefined();
    });
});

describe('what no honest server sends', () => {
    it('markup, wrong types and far too much are taken out or refused', () => {
        const plan = planOf({ name: '<img src=x onerror=alert(1)>Raid', description: '<script>alert(1)</script>words', status: 'Exploded', clearanceLevel: 'zero', participants: 'x', tasks: [null, 5, { title: '<b>t</b>' }], owner: 'me', limitingMarkers: [{}] })!;
        expect(JSON.stringify(plan)).not.toMatch(/<|onerror/);
        expect(plan).toMatchObject({ status: 'Scheduled', people: [], markers: [{ code: '?', name: '' }] });
        // A level nobody can read is above everybody
        expect(plan.clearanceLevel).toBe(Number.MAX_SAFE_INTEGER);
        for (const v of ['3', -1, 1.5, 1e300, null, undefined, NaN]) expect(() => versionOf(v), String(v)).toThrow();
        for (const v of [[1], 'x', { name: 'a\u0000b' }]) expect(() => storableSnapshot(v)).toThrow();
        const kept = storableSnapshot({ name: 'x', shipSlots: [{ assignedUserId: 4 }], anything: 'x'.repeat(1_000_001) });
        expect(kept).toMatchObject({ name: 'x' });
        expect(JSON.stringify(kept)).not.toMatch(/shipSlots|anything|xx/);
    });
    it('a card or a roster cannot point a browser at an address of its choosing, nor carry more than asked', () => {
        expect(cardFrom({ orgName: `<b>${'N'.repeat(500)}</b>`, iconUrl: 'javascript:alert(1)', orgTag: {}, blurb: 4 }).peer_org_name).toHaveLength(120);
        for (const iconUrl of ['javascript:alert(1)', 'https://their.example/pixel.gif']) expect(cardFrom({ iconUrl }).peer_icon_url).toBeNull();
        const r = rosterFrom({ memberCount: 1e9, members: [{ name: '<i>x</i>', rsiHandle: { a: 1 }, avatarUrl: 'https://their.example/x.gif', rankIcon: 'https://their.example/r.gif', email: 'a@b.c', isDuty: 'yes' }, null, 7] });
        expect(r).toMatchObject({ memberCount: 1, members: [{ id: 1, name: 'x', rsiHandle: '', avatarUrl: null, isDuty: false }] });
        expect(JSON.stringify(r)).not.toMatch(/a@b\.c|their\.example/);
    });
});
