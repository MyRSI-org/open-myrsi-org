// Server-side text hygiene for fields that persist user-supplied strings.
//
// Why: React escapes text by default at render time, so stored text is not
// directly a XSS vector today. But persisting raw HTML/tags creates a latent
// hazard: any future consumer that adds `dangerouslySetInnerHTML`, copies the
// value into an email template, or serialises it into HTML (OG tags, RSS)
// could silently become vulnerable. Stripping + capping at the write boundary
// is cheap insurance.
//
// Also enforces length caps so a user can't bloat the DB with multi-MB blobs.

/** Every body the small parser takes (server.ts, 64 kB) fits in the first part, whatever the field's cap. */
const FIRST_PART_FLOOR = 64 * 1024;

/**
 * Tags out, each replaced by `gap`: from a '<' to the next '>', exactly as `/<[^>]*>/g` reads them. A scanner and not that
 * regex, which is quadratic on '<' with no '>' after it: it retries from every '<' to the end of the text, so one 60 kB save
 * held the process, and every org on it, for over a second. Here the first '<' with no '>' ends the scan.
 *
 * Only the first `limit` characters are kept from. A tag the limit falls inside is read to its own end, so the answer is
 * always the start of the whole text's answer, never half a tag.
 */
export function stripTags(text: string, gap = '', limit = text.length): string {
    const end = limit < text.length ? limit : text.length;
    let out = '';
    let pos = 0;
    for (;;) {
        const open = text.indexOf('<', pos);
        if (open === -1 || open >= end) break;
        const close = text.indexOf('>', open + 1);
        if (close === -1) break;
        out += text.slice(pos, open) + gap;
        pos = close + 1;
    }
    return out + text.slice(pos, end);
}

/**
 * `clean` of the whole text with its tags out, cut to `max`. The first part is cleaned alone first: what that answers is the
 * start of what the whole text answers, so once it holds `max` characters nothing after it can change the answer and nothing
 * after it is cleaned. One that holds fewer (mostly markup, or blank) is cleaned whole, in linear time.
 */
function cleanTo(raw: string, max: number, clean: (untagged: string) => string): string {
    const firstPart = Math.max(FIRST_PART_FLOOR, max * 16);
    if (raw.length > firstPart) {
        const start = clean(stripTags(raw, '', firstPart));
        if (start.length >= max) return start.slice(0, max);
    }
    return clean(stripTags(raw)).slice(0, max);
}

/** Tags out and cut to `max` characters, nothing else: for a short value (an icon's name) with its own checks after it. */
export function stripTagsTo(text: string, max: number): string {
    return cleanTo(text, max, (untagged) => untagged);
}

// Matching control chars in the regex is the entire point of this sanitiser.
// eslint-disable-next-line no-control-regex
const CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

/**
 * Strip HTML tags and control characters, trim, and cap to `max` characters.
 * Non-strings become ''. Preserves newlines and tabs for multi-line fields.
 */
export function stripHtml(raw: unknown, max: number): string {
    if (typeof raw !== 'string') return '';
    return cleanTo(raw, max, (untagged) => untagged.replace(CTRL_RE, '').trim());
}

/**
 * stripHtml's cleaning alone (HTML tags and control characters out), with no trim and no cap: for the words between a
 * text's `[[` tokens (lib/wiki/textTokens.ts cleanTextWords), whose field is bounded on the text it stores.
 */
export function stripHtmlWords(raw: string): string {
    return stripTags(raw).replace(CTRL_RE, '');
}

/**
 * Single-line variant: also collapses newlines to spaces. Good for titles,
 * names, mottos, labels.
 */
export function stripHtmlSingleLine(raw: unknown, max: number): string {
    if (typeof raw !== 'string') return '';
    return cleanTo(raw, max, (untagged) => untagged
        .replace(/[\r\n\t]+/g, ' ')
        .replace(CTRL_RE, '')
        .replace(/\s+/g, ' ')
        .trim());
}
