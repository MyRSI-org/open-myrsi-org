// A shown name as it is stored: what a reader sees is what is there. A name that held a control, a direction override or a
// character with no width could read as somebody else's, reorder the words beside it, or draw as nothing. Cleaned where a name is
// WRITTEN, never on the way out. Joiners a script or an emoji needs are kept where they join, and nowhere else.

/** A name other writers may bring (Discord's is 32): long enough for any of them, bounded all the same. */
export const NAME_MAX = 100;

const ZWNJ = 0x200C;
const ZWJ = 0x200D;
const CANCEL_TAG = 0xE007F;
const BLACK_FLAG = 0x1F3F4;
const KEYCAP = 0x20E3;
/** A space to the language, nothing to a reader. */
const BOM = 0xFEFF;

const SPACE = /^[\s\p{Z}]$/u;
/** Controls, lone surrogates, private use, the code points kept for a program's own use, and everything Unicode has drawn as
 *  nothing, assigned yet or not: never part of a name. The joiners, selectors and tags that earn a place are kept before this. */
const NEVER = /^[\p{Cc}\p{Cs}\p{Co}\p{Noncharacter_Code_Point}\p{Default_Ignorable_Code_Point}]$/u;
const FORMAT = /^\p{Cf}$/u;
/** The format characters that are drawn: the number and footnote signs of Arabic, Syriac and Kaithi. */
const DRAWN = new Set([0x0600, 0x0601, 0x0602, 0x0603, 0x0604, 0x0605, 0x06DD, 0x070F, 0x0890, 0x0891, 0x08E2, 0x110BD, 0x110CD]);
/** Symbols that draw nothing though Unicode counts them as drawn: the blank Braille cell, an object's stand-in, the null notehead. */
const BLANK = new Set([0x2800, 0xFFFC, 0x1D159]);

/** Scripts whose letters take their shape from what they join: a joiner between two of them is spelling. */
const JOINING = new RegExp(`^[${[
    'Arabic', 'Syriac', 'Nko', 'Mandaic', 'Mongolian', 'Adlam', 'Hanifi_Rohingya', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya',
    'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Khmer', 'Myanmar', 'Tibetan', 'Balinese', 'Javanese',
].map((s) => `\\p{Script_Extensions=${s}}`).join('')}]$`, 'u');
/** The viramas of those scripts (and Khmer's coeng, Myanmar's asat). A joiner straight after one is spelling whatever follows it:
 *  Malayalam's older chillu letters are consonant, virama and joiner, at the end of a word too. */
const VIRAMAS = new Set([
    0x094D, 0x09CD, 0x0A4D, 0x0ACD, 0x0B4D, 0x0BCD, 0x0C4D, 0x0CCD, 0x0D3B, 0x0D3C, 0x0D4D, 0x0DCA, 0x0F84, 0x1039, 0x103A, 0x17D2,
    0x1B44, 0xA9C0,
]);
const PICTURE = /^\p{Extended_Pictographic}$/u;
const SKIN_TONE = /^\p{Emoji_Modifier}$/u;
const EMOJI = /^\p{Emoji}$/u;
const HAN = /^\p{Script=Han}$/u;
const MONGOLIAN = /^\p{Script=Mongolian}$/u;

const codeOf = (ch: string | undefined): number => ch?.codePointAt(0) ?? -1;
const isTag = (code: number): boolean => code >= 0xE0020 && code <= CANCEL_TAG;
const isEmojiSelector = (code: number): boolean => code === 0xFE0E || code === 0xFE0F;
const isHanSelector = (code: number): boolean => (code >= 0xFE00 && code <= 0xFE0D) || (code >= 0xE0100 && code <= 0xE01EF);
const isMongolianSelector = (code: number): boolean => (code >= 0x180B && code <= 0x180D) || code === 0x180F;

/** Whether an invisible joiner or selector does its work between `prev` (what was kept) and `next` (what follows). */
function joins(code: number, prev: string | undefined, next: string | undefined): boolean {
    if (prev === undefined) return false;
    if (code === ZWNJ || code === ZWJ) {
        if (code === ZWJ && VIRAMAS.has(codeOf(prev))) return true;
        if (next === undefined) return false;
        if (JOINING.test(prev) && JOINING.test(next)) return true;
        return code === ZWJ && PICTURE.test(next) && (PICTURE.test(prev) || SKIN_TONE.test(prev) || isEmojiSelector(codeOf(prev)));
    }
    if (isEmojiSelector(code)) return EMOJI.test(prev) && (PICTURE.test(prev) || codeOf(next) === KEYCAP);
    return isHanSelector(code) ? HAN.test(prev) : MONGOLIAN.test(prev);
}

/** The flags spelt with tags that are drawn: England, Scotland, Wales. Any other run is letters nobody sees. */
const TAG_FLAGS = new Set(['gbeng', 'gbsct', 'gbwls']);

/** The run of tags from `i`, and whether it spells one of those flags after a black one. */
function tagRun(chars: readonly string[], i: number, prev: string | undefined): { run: string[]; drawn: boolean } {
    let end = i;
    while (end < chars.length && isTag(codeOf(chars[end]))) end += 1;
    const run = chars.slice(i, end);
    const letters = run.slice(0, -1).map((c) => String.fromCodePoint(codeOf(c) - 0xE0000)).join('');
    return { run, drawn: codeOf(prev) === BLACK_FLAG && codeOf(run[run.length - 1]) === CANCEL_TAG && TAG_FLAGS.has(letters) };
}

/** A shown name, cleaned and cut to `max` on a whole character; '' when nothing a reader could see is left. */
export function cleanDisplayName(raw: unknown, max: number = NAME_MAX): string {
    if (typeof raw !== 'string') return '';
    const chars = Array.from(raw.slice(0, 4096).normalize('NFC'));
    const kept: string[] = [];
    for (let i = 0; i < chars.length; i += 1) {
        const ch = chars[i];
        const code = codeOf(ch);
        const prev = kept[kept.length - 1];
        if (code !== BOM && SPACE.test(ch)) {
            kept.push(' ');
        } else if (isTag(code)) {
            const { run, drawn } = tagRun(chars, i, prev);
            if (drawn) kept.push(...run);
            i += run.length - 1;
        } else if (code === ZWNJ || code === ZWJ || isEmojiSelector(code) || isHanSelector(code) || isMongolianSelector(code)) {
            if (joins(code, prev, chars[i + 1])) kept.push(ch);
        } else if (!NEVER.test(ch) && !BLANK.has(code) && (!FORMAT.test(ch) || DRAWN.has(code))) {
            kept.push(ch);
        }
    }
    // Composed again: what was dropped may have stood between a letter and its mark.
    const whole = kept.join('').replace(/ +/g, ' ').trim().normalize('NFC');
    if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(whole)) return '';
    let out = '';
    for (const ch of whole) {
        if (out.length + ch.length > max) break;
        out += ch;
    }
    // A cut can leave a joiner with nothing to join: cleaned once more.
    return out.length === whole.length ? whole : cleanDisplayName(out, max);
}
