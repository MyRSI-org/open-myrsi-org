import { describe, it, expect } from 'vitest';
import { cleanDisplayName, NAME_MAX } from '../lib/displayName';

// A stored name is what a reader sees. Written as code points, so what is tested is in the file and not behind it.
const cp = (...codes: number[]) => String.fromCodePoint(...codes);

describe('what a name never holds', () => {
    it.each<[string, number]>([
        ['NUL', 0x0000], ['BEL', 0x0007], ['ESC', 0x001B], ['DEL', 0x007F], ['a C1 control', 0x0085 + 1], ['the soft hyphen', 0x00AD],
        ['the Arabic letter mark', 0x061C], ['the Mongolian vowel separator', 0x180E], ['zero width space', 0x200B],
        ['left to right mark', 0x200E], ['right to left mark', 0x200F], ['embed left', 0x202A], ['embed right', 0x202B], ['pop', 0x202C],
        ['override left', 0x202D], ['override right', 0x202E], ['word joiner', 0x2060], ['invisible times', 0x2062], ['isolate left', 0x2066],
        ['isolate right', 0x2067], ['first strong isolate', 0x2068], ['pop isolate', 0x2069], ['a deprecated format character', 0x206E],
        ['the byte order mark', 0xFEFF], ['an interlinear anchor', 0xFFF9], ['a private use character', 0xE000], ['a musical format character', 0x1D173],
        ['the grapheme joiner', 0x034F], ['a Hangul filler', 0x3164], ['the half width filler', 0xFFA0], ['the choseong filler', 0x115F],
        ['a blank Braille cell', 0x2800], ['the null notehead', 0x1D159], ["an object's stand-in", 0xFFFC], ['a Khmer inherent vowel', 0x17B4], ['a language tag', 0xE0001], ['a tag letter', 0xE0061],
    ])('%s', (_name, code) => {
        expect(cleanDisplayName(`Mag${cp(code)}pie`)).toBe('Magpie');
        expect(cleanDisplayName(`${cp(code)}Magpie${cp(code, code)}`)).toBe('Magpie');
        expect(cleanDisplayName(cp(code))).toBe('');
    });

    it('nothing Unicode has drawn as nothing, over the whole of it: not between two letters, not alone as a name', () => {
        const IGNORED = /^[\p{Default_Ignorable_Code_Point}\p{Noncharacter_Code_Point}]$/u;
        const stays: string[] = [];
        let seen = 0;
        for (let code = 0; code <= 0x10FFFF; code += 1) {
            const ch = cp(code);
            if (!IGNORED.test(ch)) continue;
            seen += 1;
            if (cleanDisplayName(`Mag${ch}pie`) !== 'Magpie' || cleanDisplayName(ch) !== '') stays.push(code.toString(16));
        }
        expect(stays).toEqual([]);
        expect(seen).toBeGreaterThan(4000);
        // Not yet characters, in a script that joins and after a picture: the same.
        for (const code of [0x2065, 0xFFF0, 0xE0002, 0xE0080, 0xE01F0]) {
            expect(cleanDisplayName(cp(0x0645, code, 0x06CC)), code.toString(16)).toBe(cp(0x0645, 0x06CC));
            expect(cleanDisplayName(cp(0x1F468, code)), code.toString(16)).toBe(cp(0x1F468));
        }
    });

    it('a lone surrogate; a line break, a tab or any other space is one plain space', () => {
        expect(cleanDisplayName(`Mag${String.fromCharCode(0xD83D)}pie`)).toBe('Magpie');
        expect(cleanDisplayName(`  Mag\n\t${cp(0x00A0, 0x3000, 0x2028)}pie  `)).toBe('Mag pie');
        // A space either side of what was dropped is still one space.
        expect(cleanDisplayName(`Mag ${cp(0x200B)} pie`)).toBe('Mag pie');
    });

    it('a name that only draws as another: two that look alike are stored alike', () => {
        const real = cleanDisplayName('Admiral Vaunt');
        for (const fake of [cp(0x200B) + 'Admiral Vaunt', `Admiral${cp(0x200D)} Vaunt`, `Ad${cp(0x200C)}miral Vaunt`, `Admiral Vaunt${cp(0xFE0F)}`, `Admiral ${cp(0x202C)}Vaunt`]) {
            expect(cleanDisplayName(fake)).toBe(real);
        }
        // Composed and decomposed are one spelling, whatever was dropped from between.
        expect(cleanDisplayName('Zoe' + cp(0x0308))).toBe('Zo' + cp(0x00EB));
        for (const code of [0x200B, 0x034F, 0x2065]) expect(cleanDisplayName('Zoe' + cp(code, 0x0308))).toBe('Zo' + cp(0x00EB));
    });

    it('not a string, or nothing anybody could see: no name', () => {
        for (const raw of [null, undefined, 7, {}, [], '', '   ', cp(0x200B, 0x2060), cp(0x0301), cp(0x3164, 0x3164)]) expect(cleanDisplayName(raw)).toBe('');
    });
});

describe('what a name keeps', () => {
    it.each<[string, string]>([
        ['a Latin name with its marks', 'Siobh' + cp(0x00E1) + 'n O' + cp(0x2019) + 'Neill'],
        ['punctuation and symbols', '[MED] Kestrel_7 | <3 & co.'],
        ['Hebrew, with no marks of direction', cp(0x05DE, 0x05E9, 0x05D4)],
        ['Persian, its non-joiner between two letters', cp(0x0645, 0x06CC, 0x200C, 0x062E, 0x0648, 0x0627, 0x0647, 0x0645)],
        ['Devanagari, a joiner after the virama', cp(0x0915, 0x094D, 0x200D, 0x0937)],
        ['Malayalam, a non-joiner after the virama', cp(0x0D28, 0x0D4D, 0x200C, 0x0D2E)],
        ['Japanese with an ideographic variation', cp(0x845B, 0xE0100, 0x57CE)],
        ['Hangul', cp(0xD55C, 0xAE00)],
        ['a family', cp(0x1F468, 0x200D, 0x1F469, 0x200D, 0x1F467)],
        ['an astronaut with a skin tone', cp(0x1F9D1, 0x1F3FD, 0x200D, 0x1F680)],
        ['the rainbow flag', cp(0x1F3F3, 0xFE0F, 0x200D, 0x1F308)],
        ['a pirate flag', cp(0x1F3F4, 0x200D, 0x2620, 0xFE0F)],
        ['a heart in colour', 'Nurse ' + cp(0x2764, 0xFE0F)],
        ['a keycap', cp(0x0031, 0xFE0F, 0x20E3) + ' wing'],
        ['a country', cp(0x1F1F3, 0x1F1FF)],
        ['a flag spelt with tags', cp(0x1F3F4, 0xE0067, 0xE0062, 0xE0073, 0xE0063, 0xE0074, 0xE007F)],
        ['an Arabic number sign', cp(0x0600, 0x0661)],
        ['an emoji newer than most fonts', cp(0x1FAE9)],
    ])('%s', (_name, name) => {
        expect(cleanDisplayName(name)).toBe(name.normalize('NFC'));
    });

    it('cleaned twice is cleaned once, and a joiner kept for what it joined goes with it', () => {
        const family = cp(0x1F468, 0x200D, 0x1F469);
        expect(cleanDisplayName(cleanDisplayName(`A${cp(0x200D)} ${family}${cp(0x200D)}`))).toBe(`A ${family}`);
        expect(cleanDisplayName(cp(0x1F3F4, 0xE0067, 0xE0062))).toBe(cp(0x1F3F4));
        // Tags that spell no flag that is drawn: words nobody sees.
        for (const word of ['ggggggggg', 'bsct', 'gbsct gbsct', 'admin', '']) {
            const tags = [...word].map((c) => cp(0xE0000 + c.charCodeAt(0))).join('') + cp(0xE007F);
            expect(cleanDisplayName(cp(0x1F3F4) + tags), word).toBe(cp(0x1F3F4));
        }
        expect(cleanDisplayName('7' + cp(0xFE0F) + ' Wing')).toBe('7 Wing');
    });

    // sec-doors LOW 1: Malayalam's older chillu (consonant, virama, joiner) at the end of a word keeps its joiner.
    it('a joiner straight after a virama is kept at the end of a word or the name; elsewhere the rule is unchanged', () => {
        const avan = cp(0x0D05, 0x0D35, 0x0D28, 0x0D4D, 0x200D);
        const raju = cp(0x0D30, 0x0D3E, 0x0D1C, 0x0D41);
        for (const name of [avan, `${avan} ${raju}`, cp(0x0915, 0x094D, 0x200D) + ' Dev']) {
            expect(cleanDisplayName(name), name).toBe(name);
            expect(cleanDisplayName(cleanDisplayName(name)), name).toBe(name);
        }
        // A joiner after a Latin letter, or at the very start, still joins nothing.
        expect(cleanDisplayName(`Magpie${cp(0x200D)}`)).toBe('Magpie');
        expect(cleanDisplayName(`Magpie${cp(0x200D)} ${raju}`)).toBe(`Magpie ${raju}`);
        expect(cleanDisplayName(`${cp(0x200D)}${avan}`)).toBe(avan);
        // A non-joiner after a virama still needs a letter after it.
        expect(cleanDisplayName(cp(0x0D28, 0x0D4D, 0x200C))).toBe(cp(0x0D28, 0x0D4D));
    });

    it('is cut on a whole character and never grows', () => {
        expect(cleanDisplayName('x'.repeat(NAME_MAX + 50))).toHaveLength(NAME_MAX);
        expect(cleanDisplayName('x'.repeat(31) + cp(0x1F600), 32)).toBe('x'.repeat(31));
        expect(cleanDisplayName('x'.repeat(5_000_000))).toHaveLength(NAME_MAX);
        const family = cp(0x1F468, 0x200D, 0x1F469);
        expect(cleanDisplayName('x'.repeat(29) + family, 32)).toBe('x'.repeat(29) + cp(0x1F468));
    });
});
