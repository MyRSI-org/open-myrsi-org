import { describe, expect, it } from 'vitest';
import { stripHtml, stripHtmlSingleLine, stripHtmlWords, stripTags, stripTagsTo } from '../lib/textSanitize';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The tag stripper is a scanner. The regex it replaced was quadratic on '<' with no '>': one save a Client can send (60 kB
// of '<' in a request's description) held the process for 1.3 s, 120 kB for over 8 s, and ran before the field's cap. Held
// here: the answer is the regex's, byte for byte, for every text however long; the work is linear; a text whose first part
// already holds the cap is not cleaned past it.
// =============================================================================

const REGEX = /<[^>]*>/g;
// eslint-disable-next-line no-control-regex
const CTRL = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

/** mulberry32: the fuzz is the same fuzz on every run. */
function seeded(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
}

const ALPHABET = ['<', '>', 'a', 'b', ' ', '\n', '\t', '\x00', '\x7f', '/', 'é', '\u{1F680}'];
function text(rand: () => number, max: number): string {
    let s = '';
    for (let n = Math.floor(rand() * max); n > 0; n--) s += ALPHABET[Math.floor(rand() * ALPHABET.length)];
    return s;
}

describe('stripTags', () => {
    it('answers what the regex answered: 60,000 fuzzed texts, with and without a gap', () => {
        const rand = seeded(20261124);
        const wrong: string[] = [];
        for (let i = 0; i < 60_000; i++) {
            const s = text(rand, 24);
            if (stripTags(s) !== s.replace(REGEX, '')) wrong.push(s);
            if (stripTags(s, ' ') !== s.replace(REGEX, ' ')) wrong.push(s);
        }
        expect(wrong.slice(0, 5)).toEqual([]);
    });

    it('under a limit it answers the start of the whole answer, and never half a tag', () => {
        const rand = seeded(7);
        for (let i = 0; i < 20_000; i++) {
            const s = text(rand, 24);
            const limit = Math.floor(rand() * 26);
            const whole = s.replace(REGEX, '');
            const part = stripTags(s, '', limit);
            expect(whole.startsWith(part)).toBe(true);
            expect(part.length).toBeLessThanOrEqual(limit);
            if (limit >= s.length) expect(stripTags(s, '', limit)).toBe(whole);
        }
        expect(stripTags('ab<script src=x>cd', '', 6)).toBe('ab');
        expect(stripTags('abcdef<b>gh', '', 3)).toBe('abc');
        expect(stripTags('a < b and no close', '', 5)).toBe('a < b');
    });
});

/** What each helper answered with the regex, before its cap. */
const was = {
    html: (s: string) => s.replace(REGEX, '').replace(CTRL, '').trim(),
    line: (s: string) => s.replace(REGEX, '').replace(/[\r\n\t]+/g, ' ').replace(CTRL, '').replace(/\s+/g, ' ').trim(),
    words: (s: string) => s.replace(REGEX, '').replace(CTRL, ''),
    tags: (s: string) => s.replace(REGEX, ''),
};

/** 60 kB or more of runs, long and short: markup, blanks, control characters, words, an inline image. Its last '<' is closed. */
const RUNS = ['<b>', '<p>\n</p>', '<', '>', ' ', '\n', '\t ', '\x00', '\x00\n', '\u00a0', '\u2028', 'a', 'Hold ', '\u{1F680}', `<img src="${'A'.repeat(9_000)}">`];
function long(rand: () => number): string {
    const want = 60_000 + Math.floor(rand() * 80_000);
    let s = '';
    while (s.length < want) {
        const run = RUNS[Math.floor(rand() * RUNS.length)];
        s += run.repeat(1 + Math.floor((rand() * (rand() < 0.2 ? 70_000 : 60)) / run.length));
    }
    return `${s}>${'tail \n'.repeat(Math.floor(rand() * 3))}`;
}

describe('the helpers', () => {
    it('answer what they answered before, for every short text', () => {
        const rand = seeded(99);
        for (let i = 0; i < 20_000; i++) {
            const s = text(rand, 60);
            const max = Math.floor(rand() * 40);
            expect(stripHtml(s, max)).toBe(was.html(s).slice(0, max));
            expect(stripHtmlSingleLine(s, max)).toBe(was.line(s).slice(0, max));
            expect(stripHtmlWords(s)).toBe(was.words(s));
            expect(stripTagsTo(s, max)).toBe(was.tags(s).slice(0, max));
        }
    });

    it('and for every long one, whether its first part holds the cap or not', () => {
        const rand = seeded(64);
        const wrong: string[] = [];
        let held = 0;
        let short = 0;
        for (let i = 0; i < 150; i++) {
            const s = long(rand);
            const [html, line, tags] = [was.html(s), was.line(s), was.tags(s)];
            for (const max of [0, 1, 40, 501, 4_000, 5_000, 10_000]) {
                if (stripHtml(s, max) !== html.slice(0, max)) wrong.push(`html ${i} ${max}`);
                if (stripHtmlSingleLine(s, max) !== line.slice(0, max)) wrong.push(`line ${i} ${max}`);
                if (stripTagsTo(s, max) !== tags.slice(0, max)) wrong.push(`tags ${i} ${max}`);
                const first = Math.max(65_536, max * 16);
                if (s.length <= first) continue;
                if (was.line(stripTags(s, '', first)).length >= max) held++; else short++;
            }
            if (stripHtmlWords(s) !== was.words(s)) wrong.push(`words ${i}`);
        }
        expect(wrong).toEqual([]);
        expect(held).toBeGreaterThan(100);
        expect(short).toBeGreaterThan(100);
    }, timeBudget(30_000));

    it('find words past the first 64 kB of markup, blanks or control characters', () => {
        expect(stripHtml(`<p><img src="data:image/png;base64,${'A'.repeat(70_000)}"></p>Regroup at Port Olisar`, 4_000)).toBe('Regroup at Port Olisar');
        expect(stripHtml(`${'<b>'.repeat(30_000)}words`, 4_000)).toBe('words');
        expect(stripHtmlSingleLine(`${'<b>'.repeat(30_000)}words`, 200)).toBe('words');
        expect(stripTagsTo(`${'<b>'.repeat(30_000)}fa-star`, 40)).toBe('fa-star');
        expect(stripHtml(`a${' '.repeat(70_000)}b`, 4_000)).toBe(`a${' '.repeat(3_999)}`);
        expect(stripHtmlSingleLine(`${'\n'.repeat(70_000)}title`, 200)).toBe('title');
        expect(stripHtmlSingleLine(`${'\x01'.repeat(70_000)}title`, 200)).toBe('title');
        expect(stripHtmlSingleLine(`Hold${' '.repeat(70_000)}fast`, 200)).toBe('Hold fast');
    });

    it('leave one character over the cap for a caller that refuses a text too long (issueOrder: cap + 1)', () => {
        expect(stripHtml(`Hold${' '.repeat(66_000)}${'x'.repeat(10_000)}`, 501)).toHaveLength(501);
        expect(stripHtml(`a${'<b>'.repeat(22_000)}${'x'.repeat(10_000)}`, 501)).toHaveLength(501);
        expect(stripHtml(`Hold${' '.repeat(66_000)}`, 501)).toBe('Hold');
    });

    it('clean nothing past a first part that holds the cap', () => {
        const raw = 'a \n'.repeat(3_000_000);
        const took = (max: number): number => { const t = performance.now(); stripHtmlSingleLine(raw, max); return performance.now() - t; };
        const whole = took(Number.MAX_SAFE_INTEGER);
        expect(Math.min(took(200), took(200), took(200))).toBeLessThan(whole / 8);
    });

    it('take a "<" flood in linear time, in every form it is written', () => {
        // The regex took 8 s on 120 kB here, so this one asks first; 2 MB of it would not come back.
        const first = performance.now();
        expect(stripHtml('<'.repeat(120_000), 4_000)).toBe('<'.repeat(4_000));
        expect(performance.now() - first).toBeLessThan(timeBudget(2_000));
        const floods = ['<'.repeat(2_000_000), '<a '.repeat(700_000), `${'<'.repeat(1_000_000)}${' '.repeat(1_000_000)}`, '<>'.repeat(1_000_000), ' '.repeat(2_000_000), '\x00'.repeat(2_000_000)];
        for (const flood of floods) {
            const started = performance.now();
            stripTags(flood);
            stripTags(flood, ' ');
            stripTagsTo(flood, 40);
            stripHtml(flood, 4_000);
            stripHtml(flood, Number.MAX_SAFE_INTEGER);
            stripHtmlSingleLine(flood, 200);
            stripHtmlWords(flood);
            expect(performance.now() - started).toBeLessThan(timeBudget(2_000));
        }
    });
});
