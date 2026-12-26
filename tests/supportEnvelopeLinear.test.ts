import { describe, it, expect } from 'vitest';
import {
    ENVELOPE_CONSOLE_LINE_MAX, ENVELOPE_CONSOLE_MAX, ENVELOPE_RAW_LINE_MAX, ENVELOPE_RAW_LINES_MAX, ENVELOPE_RAW_MAX, ENVELOPE_SECRET_NAME,
    pickEnvelope, scrubEnvelopeText,
} from '../lib/support/envelope';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// A report's lines are cut before any rule reads them, every rule reads a line once, and the scrub takes out exactly what the
// patterns it replaced took out (the cubic pattern held the only server process for seconds at 4,000 characters, hours inside
// 64 kB, from any session).
// =============================================================================

/** The scrub as it stood before: the patterns, verbatim. The oracle the scanners are fuzzed against, on short lines only. */
/* eslint-disable no-control-regex -- control characters are exactly what the first pattern takes out */
const WAS: ReadonlyArray<readonly [RegExp, string]> = [
    [/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, ' '],
    [/\b(?:https?:\/\/|www\.)\S*webhook\S*/gi, '[link]'],
    [/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g, '[token]'],
    [new RegExp(`(["']?[A-Za-z0-9_.-]*(?:${ENVELOPE_SECRET_NAME})[A-Za-z0-9_.-]*["']?\\s*[:=]\\s*)((?!\\[removed\\])(?:(?:bearer|basic|token)\\s+)?(?:"[^"]*"|'[^']*'|[^\\s,;&})\\]]+))`, 'gi'), '$1[removed]'],
    [/\b(bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [removed]'],
    [/((?:https?:\/\/|\/)[^\s?#"'<>]*)[?#][^\s"'<>]*/gi, '$1'],
    [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '[email]'],
    [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[id]'],
    [/\d{12,}/g, '[number]'],
    [/[A-Za-z0-9_+=-]{32,}/g, '[token]'],
    [/\s+/g, ' '],
];
/* eslint-enable no-control-regex */
const scrubAsItWas = (raw: string, max: number): string => {
    const s = WAS.reduce((t, [re, to]) => t.replace(re, to), raw).trim();
    const points = Array.from(s);
    return (points.length <= max ? s : points.slice(0, max).join('')).trim();
};

/** A seeded generator (mulberry32): the same lines on every run. */
const seeded = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const UUID_TEXT = '5a000000-0000-4000-8000-000000000001';
const PIECES = [
    'token', 'TOKEN', 'access_token', 'api-key', 'apikey', 'passwd', 'password', 'session', 'signature', 'webhook', 'WebHook', 'cookie',
    'authorization', 'x-client-secret.y', 'bearer', 'Basic', 'Bearer abcdefgh', 'basic ', 'token ', ':', '=', ': ', ' = ', ' ', '  ', '\t', '\n', '\u00A0', '\u0000',
    '"', "'", '"a b"', "'a b'", '[removed]', '[REMOVED]', '[removed', ']', '}', ')', ',', ';', '&', '[', '{', '(', '<', '>',
    'http://', 'https://', 'HTTPS://', 'www.', 'x.test', '/', '//', '/api/query', '?', '#', '?a=1&b=2', '#frag',
    'pilot', 'pilot@example.com', '@', '.', '.com', '.c', '.1a', '-', '_', '%', '+', 'a.b-c', '@a.b.c1', '@1.2.3', '@x.co.uk', 'a@b',
    'eyJ', 'eyJhbGciOiJI', 'eyJabcd.efgh.ijkl', 'eyJabc.defg.hi', '-eyJabcd', '.abcd', '.abc', '..', 'a', 'é', '漢', 'İ', '\u212A', 'ſ',
    UUID_TEXT, UUID_TEXT.toUpperCase(), '300000000000000003', '12345678901', '0123456789abcdef0123456789abcdef01', 'abcdefghijklmnop', 'GET', '403', 'failed with',
];
const lineOf = (rand: () => number, pieces: readonly string[], most: number) =>
    Array.from({ length: 1 + Math.floor(rand() * most) }, () => pieces[Math.floor(rand() * pieces.length)]).join('');

describe('the scrub answers what the patterns it replaced answered', () => {
    const check = (raw: string) => {
        const now = scrubEnvelopeText(raw, 10_000);
        if (now !== scrubAsItWas(raw, 10_000)) expect({ raw, now }).toEqual({ raw, now: scrubAsItWas(raw, 10_000) });
    };

    it('on 60,000 lines built of the pieces every rule turns on', () => {
        const rand = seeded(20261124);
        for (let n = 0; n < 60_000; n += 1) check(lineOf(rand, PIECES, 12));
    }, timeBudget(60_000));

    it('on 40,000 lines of three or four pieces at a time, where one rule meets itself', () => {
        const rand = seeded(7);
        for (let n = 0; n < 40_000; n += 1) {
            const few = Array.from({ length: 4 }, () => PIECES[Math.floor(rand() * PIECES.length)]);
            check(lineOf(rand, few, 14));
        }
    }, timeBudget(60_000));

    it('on 20,000 lines of loose characters', () => {
        const rand = seeded(99);
        const chars = [...'aeyJtokn.-_@:="\'/?#&,;{}[]() 019\t'];
        for (let n = 0; n < 20_000; n += 1) check(lineOf(rand, chars, 60));
    }, timeBudget(60_000));

    it('on the lines a browser console prints', () => {
        for (const raw of [
            'POST https://discord.com/api/webhooks/123/abcDEF failed', 'see www.x.test/webhook, then http://y.test', 'webhook https://x.test',
            'Uncaught (in promise) TypeError: Cannot read properties of undefined (reading \'session\')', 'Warning: token "abc', '{"access_token":"a b","x":1}',
            'session: Bearer "a b c" and cookie=\'q r\'; path=/', 'Authorization: bearer ,', 'token: token token: x', 'GET /a/b?c=/d?e#f "x/y?z" <p/q#r>',
            'a@b.co.1x c@d.e1.org2 e@f..com g@h', 'eyJabcd.efgh. eyJabcd.efg.hijk eyJa.eyJabcd.efgh.ij.kl', 'x-eyJabcd.efgh.z',
        ]) check(raw);
    });
});

describe('a line and an envelope are cut before any rule reads them', () => {
    it('a line over its bound is read to the bound, less the run the cut fell in', () => {
        const lead = 'w '.repeat((ENVELOPE_RAW_LINE_MAX - 10) / 2);
        for (const tail of ['pilot.name@example.com', 'eyJabcd.efghijkl.mnop', UUID_TEXT, '300000000000000003', 'https://x.test/api/webhooks/9/k']) {
            const now = scrubEnvelopeText(lead + tail, 10_000);
            expect(now).toBe(`${lead.trim()} …`);
        }
        expect(scrubEnvelopeText('x'.repeat(5000), 300)).toBe('…');
    });

    it('a secret\'s quoted value whose closing quote was cut away is taken out to the end', () => {
        const raw = `password: "${'my words '.repeat(400)}"`;
        expect(scrubEnvelopeText(raw, 300)).toBe('password: [removed]');
        // Uncut, an unclosed quote keeps its old answer.
        expect(scrubEnvelopeText('password: "my words', 300)).toBe('password: [removed] words');
    });

    it('a list is read newest first, and no further back than its bound', () => {
        const many = Array.from({ length: 10_000 }, (_, i) => `line ${i}`);
        expect(pickEnvelope({ console: many }).console).toEqual(many.slice(-ENVELOPE_CONSOLE_MAX));
        expect(pickEnvelope({ console: ['a', ...Array(ENVELOPE_RAW_LINES_MAX - 1).fill(' ')] }).console).toEqual(['a']);
        expect(pickEnvelope({ console: ['a', ...Array(ENVELOPE_RAW_LINES_MAX).fill(' ')] }).console).toEqual([]);
    });

    it('an envelope whose lines are over its bound between them drops what it cannot pay for, whole', () => {
        const spent = Array(ENVELOPE_RAW_LINES_MAX).fill(' '.repeat(ENVELOPE_RAW_LINE_MAX));
        expect(spent.length * ENVELOPE_RAW_LINE_MAX).toBeGreaterThan(ENVELOPE_RAW_MAX);
        expect(pickEnvelope({ clicks: spent, console: ['after'] }).console).toEqual([]);
        expect(pickEnvelope({ clicks: ['one'], console: ['after'] }).console).toEqual(['after']);
        expect(pickEnvelope({ role: { name: 'R', onDuty: true, clearance: { level: 1, name: 'L1' } }, clicks: spent }).role?.name).toBe('R');
    });
});

describe('time', () => {
    // The old patterns took 0.27 s on the 2,000 characters of the first of these and 5.7 s on 4,000. A bound, never a speed claim.
    const HOSTILE = [
        'token', 'token-', 'tokentoken:', 'token:"', 'token=\'', 'token: bearer ', '/', 'http://', 'http://x/', 'www.', '?', '/?', 'a', 'a@', 'a@1.', '@a.', '-eyJ',
        'eyJabcd.', 'eyJabcd.efgh', '-eyJabcd', 'basic ', 'token\t', ' ', '\u0000', '"', "'", '0', '0-', 'é',
    ];

    it('the largest body a session may post is scrubbed inside the bound, whatever it is made of', () => {
        for (const piece of HOSTILE) {
            const huge = piece.repeat(Math.ceil(200_000 / piece.length));
            const started = performance.now();
            const e = pickEnvelope({
                console: Array(50).fill(huge), clicks: Array(50).fill(huge),
                role: { name: huge, clearance: { level: 1, name: huge }, onDuty: true },
                when: { at: huge, timeZone: huge }, screen: { view: huge, record: huge }, build: { version: huge, deploy: huge },
                running: { app: 'browser', browser: huge, os: huge },
            });
            expect(performance.now() - started, JSON.stringify(piece)).toBeLessThan(timeBudget(400));
            for (const line of e.console ?? []) expect(Array.from(line).length).toBeLessThanOrEqual(ENVELOPE_CONSOLE_LINE_MAX);
        }
    }, timeBudget(60_000));

    it('a line at its bound costs a few milliseconds, whatever it is made of', () => {
        for (const piece of HOSTILE) {
            for (const end of ['', '=', '@', '?', '.', ' x']) {
                const line = piece.repeat(Math.ceil(ENVELOPE_RAW_LINE_MAX / piece.length)).slice(0, ENVELOPE_RAW_LINE_MAX - end.length) + end;
                const started = performance.now();
                for (let n = 0; n < 5; n += 1) scrubEnvelopeText(line, ENVELOPE_CONSOLE_LINE_MAX);
                expect(performance.now() - started, JSON.stringify(piece + end)).toBeLessThan(timeBudget(150));
            }
        }
    }, timeBudget(60_000));
});
