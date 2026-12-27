import { describe, it, expect } from 'vitest';
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
    ALLY_CODES, ALLY_KINDS, ALLY_LIMITS, ALLY_PATHS, ALLY_PAUSES, ALLY_PROTOCOL, LOOK_PROTOCOL, TRADE_KINDS, allyShareText, allySignedText, itemBytesLeft, readAllyAnswer, readAllyCall, readLookQuestion,
    type AllyItem, type AllyShare,
} from '../lib/allyLink';
import { allySignatureHolds, shareHash } from '../lib/allyLinkCheck';
import { linkSignedText } from '../lib/selfHostLink';
import { linkServerId, linkSha256 } from '../lib/selfHostLinkCheck';

// The one file both editions hold of the alliances between them. The values under "fixed" are the agreement: a change to any of them is
// a message the other edition would refuse, and needs a new version, never a new value here.

const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60'; // RFC 8032, test 1
const PUBLIC_KEY = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(SEED, 'hex')]), format: 'der', type: 'pkcs8' });
const TIME = 1_798_300_800_000;
const P = '0b9f1c0e-5a55-4c36-9a3b-2f4f8f0a1b2c';
const Q = '1b9f1c0e-5a55-4c36-9a3b-2f4f8f0a1b2c';
const H = 'ab'.repeat(32);
const SHARE: AllyShare = { reports: true, advisories: true, bulletins: false, places: false, operations: true, trade: false, upTo: 2, words: ['watch', 'hostile'] };

describe('fixed: what both editions must compute', () => {
    const body = '{"v":1,"edition":"16.1.0"}';
    const id = linkServerId(PUBLIC_KEY);
    const parts = { act: 'ally', baseDomain: 'myrsi.org', id, time: TIME, bodySha256: linkSha256(body) } as const;

    it('the signed text and its signature', () => {
        const text = allySignedText(parts);
        expect(text).toBe(`myrsi-link-ally-v1\nPOST\n/api/link/ally\nmyrsi.org\n${id}\n1798300800000\n${linkSha256(body)}`);
        expect(allySignedText({ ...parts, act: 'look' })).toBe(`myrsi-link-look-v1\nPOST\n/api/link/look\nmyrsi.org\n${id}\n1798300800000\n${linkSha256(body)}`);
        const signature = sign(null, Buffer.from(text), privateKey).toString('hex');
        expect(signature).toBe('1adef787fa1804fe01b0598f861bc73d84c978928ff98a3b6e44bf09aedb40a73f5cdf443f2ea1601b72c9f007091cc036e2a01c45d588468e5bdd24d1a54b0b');
        expect(allySignatureHolds(PUBLIC_KEY, signature, parts)).toBe(true);
    });

    it('one changed part and the signature no longer holds, and no message passes for one of the link itself', () => {
        const signature = sign(null, Buffer.from(allySignedText(parts)), privateKey).toString('hex');
        for (const changed of [{ act: 'look' }, { baseDomain: 'other.org' }, { id: linkSha256('x') }, { time: TIME + 1 }, { bodySha256: linkSha256(`${body} `) }] as const) {
            expect(allySignatureHolds(PUBLIC_KEY, signature, { ...parts, ...changed })).toBe(false);
        }
        for (const act of ['state', 'connect', 'leave'] as const) {
            const other = sign(null, Buffer.from(linkSignedText({ ...parts, act })), privateKey).toString('hex');
            expect(allySignatureHolds(PUBLIC_KEY, other, parts)).toBe(false);
        }
        for (const bad of ['', 'zz', signature.toUpperCase(), `${signature}00`]) expect(allySignatureHolds(PUBLIC_KEY, bad, parts)).toBe(false);
        expect(allySignatureHolds('00', signature, parts)).toBe(false);
    });

    it('a share\'s text and hash, whatever the order of its words', () => {
        expect(allyShareText(SHARE)).toBe('myrsi-share-v1\nreports:1\nadvisories:1\nbulletins:0\nplaces:0\noperations:1\ntrade:0\nupTo:2\nwords:hostile,watch');
        expect(shareHash(SHARE)).toBe('4cb0b42fae77393574d2e81e6bf615f7212e4274bb5474d7aee415c7281e2a23');
        expect(shareHash({ ...SHARE, words: ['hostile', 'watch'] })).toBe(shareHash(SHARE));
    });

    it('the names on the wire', () => {
        expect(ALLY_PATHS).toEqual({ ally: '/api/link/ally', look: '/api/link/look' });
        expect(ALLY_KINDS.filter((k) => !(TRADE_KINDS as string[]).includes(k))).toEqual(['ask', 'answer', 'end', 'card', 'share', 'say', 'list', 'want', 'intel', 'ops', 'op', 'op_answer', 'op_people']);
        expect(TRADE_KINDS).toEqual(['listing', 'listing_gone', 'listing_state', 'offer', 'move', 'terms', 'facts', 'facts_back', 'trade_gone', 'trade_say', 'trade_rate', 'trade_report']);
        expect(Object.entries(ALLY_CODES).filter(([, status]) => status === 403).map(([code]) => code)).toEqual(['unknown']);
        expect(ALLY_LIMITS).toMatchObject({ clockMs: 300_000, callBytes: 262_144, answerBytes: 786_432, itemBytes: 204_800, records: 2_000, recordsAtOnce: 100, depth: 32 });
        expect(ALLY_PAUSES).toEqual(['account', 'two_copies', 'master_control', 'replaces']);
    });
});

describe('the file imports nothing', () => {
    it('so the other edition carries it unchanged', () => {
        const src = readFileSync('lib/allyLink.ts', 'utf8').replace(/\r\n/g, '\n');
        expect(src).not.toMatch(/^\s*import\b|\brequire\(|\bimport\(|\bprocess\.|\bBuffer\b/m);
    });
});

const NOTHING = { reports: [], warrants: [], bulletins: [] };
const ITEMS: AllyItem[] = [
    { n: 1, kind: 'ask', pair: P, to: Q, code: null, name: 'Kessler Salvage', message: null },
    { n: 2, kind: 'answer', pair: P, yes: true },
    { n: 3, kind: 'end', pair: P, take_back: true },
    { n: 4, kind: 'card', pair: P, name: 'Org', code: 'ORG', description: null, focus: ['Trade'], rsi: null, discord: null, web: null },
    { n: 5, kind: 'share', pair: P, version: 3, hash: H, reports: true, advisories: false, bulletins: false, places: false, operations: true, trade: false, upTo: 2, levels: [{ n: 0, name: 'Open' }] },
    { n: 6, kind: 'say', pair: P, id: Q, by: 'Jo', text: 'Hello', at: TIME },
    { n: 7, kind: 'list', pair: P, complete: true, records: { ...NOTHING, reports: [Q] } },
    { n: 8, kind: 'want', pair: P, records: { ...NOTHING, warrants: [Q] }, ops: [Q] },
    { n: 9, kind: 'intel', pair: P, records: { ...NOTHING, bulletins: [{ id: Q, title: 'x' }] } },
    { n: 10, kind: 'ops', pair: P, ops: [{ op: Q, version: 1 }] },
    { n: 11, kind: 'op', pair: P, op: Q, version: 1, snapshot: { name: 'Op' } },
    { n: 12, kind: 'op_answer', pair: P, op: Q, yes: false },
    { n: 13, kind: 'op_people', pair: P, op: Q, people: [{ ref: H, name: 'Jo', ship: null, answer: 'Accepted', ready: true }] },
];
const WORDS = { what: 'Good', type: 'WTS', title: 'T', quantity: 1 };
const FACTS = { trade: P, facts: [{ stage: null, side: 'buyer' as const, fact: 'paid', terms: H, at: TIME, by: null }] };
const TRADES: AllyItem[] = [
    { n: 1, kind: 'listing', id: P, version: 1, reach: 'allies', ...WORDS, description: null, price: 5, category: null, place: null, tags: [], ends: null },
    { n: 2, kind: 'listing_gone', id: P },
    { n: 3, kind: 'listing_state', id: P, state: 'shown', code: null },
    { n: 4, kind: 'offer', ref: P, listing: Q, quantity: 1, total: 5, stages: [], message: null },
    { n: 5, kind: 'move', trade: P, fact: 'accepted', stage: null, terms: H, from: null, reason: null },
    { n: 6, kind: 'terms', id: P, ref: null, you: 'buyer', offered_by: 'seller', listing: null, ...WORDS, them: { name: 'Jo', code: null }, total: 5, note: null, stages: [], hash: H },
    { n: 7, kind: 'facts', ...FACTS },
    { n: 8, kind: 'facts_back', ...FACTS },
    { n: 9, kind: 'trade_gone', id: P },
    { n: 10, kind: 'trade_say', id: P, trade: Q, by: 'Jo', text: 'Hello' },
    { n: 11, kind: 'trade_rate', trade: P, stars: 5, words: null },
    { n: 12, kind: 'trade_report', listing: null, trade: P, reason: 'scam', details: null },
];
const call = (over: Record<string, unknown> = {}) => ({ v: 1, edition: '16.1.0', takes: ['ask'], ticket: null, restored: false, roll: [], trades: [], listings: [], items: ITEMS, ...over });
const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => P.replace('0b9f1c0e', i.toString(16).padStart(8, '0')));
const itemsOf = (items: unknown[]) => { const r = readAllyCall(call({ items })); return typeof r === 'string' ? r : r.items.map((i) => ('refused' in i ? i.refused : i.item.kind)); };

describe('a call', () => {
    it('is read whole, every kind of item in it', () => {
        const read = readAllyCall(JSON.parse(JSON.stringify(call())));
        expect(read).toEqual({ ...call(), items: ITEMS.map((item) => ({ n: item.n, item })) });
    });

    it.each([
        ['no body', null], ['a list', []], ['no version', { ...call(), v: undefined }], ['a key it does not know', call({ more: 1 })], ['a ticket of another shape', call({ ticket: 'x' })], ['restored as a word', call({ restored: 'yes' })],
        ['a pair twice in its list', call({ roll: [[P, 'ended'], [P, 'active', 1, H, 0, null]] })], ['a state it does not know', call({ roll: [[P, 'maybe', 1, H, 0, null]] })],
        ['a version past the end of the numbers', call({ roll: [[P, 'active', 2_147_483_648, H, 0, null]] })], ['a version below 0', call({ roll: [[P, 'active', -1, H, 0, null]] })], ['half a list entry', call({ roll: [[P, 'active', 1, H]] })],
        ['a list past its length', call({ roll: Array.from({ length: ALLY_LIMITS.roll + 1 }, (_, i) => [P.replace('0b9f1c0e', i.toString(16).padStart(8, '0')), 'ended']) })],
        ['items without a number', call({ items: [{ kind: 'answer', pair: P, yes: true }] })], ['one number twice', call({ items: [ITEMS[1], { ...ITEMS[2], n: 2 }] })], ['too many items', call({ items: Array.from({ length: ALLY_LIMITS.items + 1 }, (_, n) => ({ ...ITEMS[1], n })) })],
    ])('refuses %s', (_what, body) => { expect(readAllyCall(body)).toBe('shape'); });

    it('says when it is of another version', () => { expect(readAllyCall(call({ v: 2 }))).toBe('update'); });

    it('refuses an item alone', () => {
        const ask = ITEMS[0];
        expect(itemsOf([ITEMS[1], { n: 90, kind: 'later', pair: P }, { n: 91, kind: 'constructor' }, { ...ITEMS[2], n: 92, more: 1 }, { n: 93, kind: 'answer', pair: P }])).toEqual(['answer', 'newer', 'newer', 'shape', 'shape']);
        expect(itemsOf([{ ...ask, code: 'x'.repeat(43) }, { ...ask, n: 2, to: null }, { ...ask, n: 3, to: null, code: 'x'.repeat(43) }])).toEqual(['shape', 'shape', 'ask']);
        expect(itemsOf([{ ...ask, name: '' }, { ...ask, n: 2, name: 'x'.repeat(81) }, { ...ask, n: 3, name: 'a\u0000b' }, { ...ask, n: 4, name: 'a\ud800' }, { ...ask, n: 5, pair: P.toUpperCase() }])).toEqual(Array(5).fill('shape'));
        expect(itemsOf([{ ...ITEMS[6], complete: false }, { ...ITEMS[6], n: 1, records: { ...NOTHING, reports: ids(1001), warrants: ids(1000) } }, { ...ITEMS[7], records: { ...NOTHING, reports: ids(101) } }])).toEqual(Array(3).fill('shape'));
    });

    it('refuses an item that names one thing twice: each has one row where it is filed', () => {
        const [share, list, want, ops, people] = [4, 6, 7, 9, 12].map((i) => ITEMS[i] as unknown as Record<string, unknown>);
        const person = (people.people as unknown[])[0];
        expect(itemsOf([{ ...share, levels: [{ n: 0, name: 'Open' }, { n: 0, name: 'Shut' }] }])).toEqual(['shape']);
        expect(itemsOf([{ ...list, records: { ...NOTHING, warrants: [Q, Q] } }])).toEqual(['shape']);
        expect(itemsOf([{ ...want, records: { ...NOTHING, reports: [Q, P, Q] } }, { ...want, n: 1, ops: [Q, Q] }])).toEqual(['shape', 'shape']);
        expect(itemsOf([{ ...ops, ops: [{ op: Q, version: 1 }, { op: Q, version: 2 }] }])).toEqual(['shape']);
        expect(itemsOf([{ ...people, people: [person, { ...(person as object), name: 'Al' }] }])).toEqual(['shape']);
        expect(itemsOf([{ ...list, records: { reports: [Q], warrants: [Q], bulletins: [P] } }, { ...ops, n: 1, ops: [{ op: Q, version: 1 }, { op: P, version: 1 }] }])).toEqual(['list', 'ops']);
    });

    it('refuses a record that cannot be stored or written out again', () => {
        const nested = (n: number): string => `${'{"a":'.repeat(n)}1${'}'.repeat(n)}`;
        const op = (snapshot: string, n = 1) => JSON.parse(`{"n":${n},"kind":"op","pair":"${P}","op":"${Q}","version":1,"snapshot":${snapshot}}`) as unknown;
        expect(itemsOf([op(nested(32)), op(nested(33), 2), op(`{"a":${'['.repeat(32)}${']'.repeat(32)}}`, 3)])).toEqual(['op', 'shape', 'shape']);
        const deep = op(nested(40_000)); // Not written out by hand in the call: JSON.stringify is what would fail on it
        expect(itemsOf([deep])).toEqual(['shape']);
        expect(itemsOf([op('{"a":"x\\u0000"}'), op('{"a":["x\\ud800"]}', 2), op('{"x\\u0000":1}', 3), op('{"a":[{"\\udc00":1}]}', 4), op('{"a":1e400}', 5)])).toEqual(Array(5).fill('shape'));
        expect(itemsOf([{ ...ITEMS[8], records: { ...NOTHING, reports: [{ id: Q, summary: 'a\u0000' }] } }, { ...ITEMS[8], n: 10 }])).toEqual(['shape', 'intel']);
    });

    it('reads one of every kind there is, the Marketplace\'s too', () => {
        expect(itemsOf(ITEMS)).toEqual(ALLY_KINDS.filter((k) => !(TRADE_KINDS as string[]).includes(k)));
        expect(itemsOf(TRADES)).toEqual(TRADE_KINDS);
    });

    it('refuses the stages of an offer and of terms that cannot be stored, and takes the others', () => {
        const [offer, terms] = [TRADE_KINDS.indexOf('offer'), TRADE_KINDS.indexOf('terms')].map((i) => TRADES[i]);
        const nested = (n: number): unknown => JSON.parse(`${'{"a":'.repeat(n)}1${'}'.repeat(n)}`);
        for (const item of [offer, terms]) {
            const bad = [{ a: 'x\u0000' }, { 'x\u0000': 1 }, { a: ['x\ud800'] }, { a: Infinity }, nested(33), nested(40_000), 'x', null];
            expect(itemsOf(bad.map((stage, i) => ({ ...item, n: i + 1, stages: [{ name: 'fine' }, stage] }))), item.kind).toEqual(bad.map(() => 'shape'));
            expect(itemsOf([{ ...item, n: 1, stages: [] }, { ...item, n: 2, stages: [{ name: 'fine' }, nested(32)] }, { ...item, n: 3, stages: Array(13).fill({}) }]), item.kind).toEqual([item.kind, item.kind, 'shape']);
        }
    });

    it('refuses a time no date holds', () => {
        const last = 253_402_300_799_999;
        expect(new Date(last).toISOString()).toBe('9999-12-31T23:59:59.999Z');
        expect(itemsOf([{ ...ITEMS[5], at: last }, { ...ITEMS[5], n: 1, at: last + 1 }, { ...ITEMS[5], n: 2, at: Number.MAX_SAFE_INTEGER }])).toEqual(['say', 'shape', 'shape']);
    });

    it('leaves the items what its lists do not need: the largest legal call passes the door', () => {
        const lists = {
            ...call(), roll: ids(ALLY_LIMITS.roll).map((p, i) => (i < 100 ? [p, 'answering', 2_147_483_647, H, 2_147_483_647, H] : [p, 'ended'])),
            trades: ids(ALLY_LIMITS.trades).map((t) => [t, 1_000, H]), listings: ids(ALLY_LIMITS.listings).map((l) => [l, 2_147_483_647]),
        } as unknown as Parameters<typeof itemBytesLeft>[0];
        const { items: _items, ...rest } = lists as unknown as Record<string, unknown>;
        const room = itemBytesLeft(rest as unknown as Parameters<typeof itemBytesLeft>[0]);
        expect(room).toBeLessThan(ALLY_LIMITS.itemBytes);
        expect(itemBytesLeft(call({ items: undefined }) as unknown as Parameters<typeof itemBytesLeft>[0])).toBe(ALLY_LIMITS.itemBytes);
        const items: unknown[] = []; let used = 0; // Every letter two bytes: what counts is what is sent, not what is typed
        for (let n = 1; ; n++) { const item = { ...ITEMS[5], n, text: 'é'.repeat(3_000) }; const size = Buffer.byteLength(JSON.stringify(item)) + 1; if (used + size > room) break; used += size; items.push(item); }
        const body = JSON.stringify({ ...rest, items });
        expect(items.length).toBeGreaterThan(20);
        expect(Buffer.byteLength(body)).toBeLessThanOrEqual(ALLY_LIMITS.callBytes);
        expect(typeof readAllyCall(JSON.parse(body))).toBe('object');
    });
});

describe('an answer', () => {
    const answer = (over: Record<string, unknown> = {}) => ({ ally: ALLY_PROTOCOL, ok: true, ticket: H, took: [[1, null], [2, 'state'], [3, 'crossed', P]], items: [ITEMS[5]], roll: [[P, 'active', 1, H, 0, null]], trades: [[P, 2, H]], listings: [[Q, 1]], more: false, next: 60_000, hold: null, ...over });
    it('is read whole', () => { expect(readAllyAnswer(answer())).toEqual({ ...answer(), items: [{ n: 6, item: ITEMS[5] }] }); });
    it('carries a hold\'s number, which is a time in milliseconds', () => { expect(readAllyAnswer(answer({ hold: TIME }))).toMatchObject({ hold: TIME }); });
    it('is one of ours or nothing', () => {
        for (const other of [null, 'x', [], {}, { ok: true }, answer({ ally: LOOK_PROTOCOL }), answer({ took: [[1, 'whatever']] }), answer({ took: [[1, 'state', P]] }), answer({ next: -1 }), { ally: ALLY_PROTOCOL, ok: false, code: 'whatever' }]) expect(readAllyAnswer(other)).toBeNull();
    });
    it('is a refusal, with why nothing passes', () => {
        expect(readAllyAnswer({ ally: ALLY_PROTOCOL, ok: false, code: 'closed', extra: 1 })).toEqual({ ally: ALLY_PROTOCOL, ok: false, code: 'closed' });
        expect(readAllyAnswer({ ally: ALLY_PROTOCOL, ok: false, code: 'paused', paused: 'two_copies' })).toEqual({ ally: ALLY_PROTOCOL, ok: false, code: 'paused', paused: 'two_copies' });
        expect(readAllyAnswer({ ally: ALLY_PROTOCOL, ok: false, code: 'paused', paused: 'replaces' })).toEqual({ ally: ALLY_PROTOCOL, ok: false, code: 'paused', paused: 'replaces' });
    });
});

describe('a question', () => {
    it('is read, or refused', () => {
        expect(readLookQuestion({ v: 1, ask: 'find', words: '', after: null })).toEqual({ v: 1, ask: 'find', words: '', after: null });
        for (const bad of [null, { v: 1 }, { v: 1, ask: 'find' }, { v: 1, ask: 'find', words: 1, after: null }, { v: 1, ask: 'find', words: '', after: null, more: 1 }]) expect(readLookQuestion(bad)).toBe('shape');
        for (const newer of [{ v: 2, ask: 'find' }, { v: 1, ask: 'shelf' }, { v: 1, ask: 'constructor' }]) expect(readLookQuestion(newer)).toBe('update');
    });
});
