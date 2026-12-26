/**
 * The three nets behind the marks. A mark is the rule; a net catches what nobody marked.
 *
 * - The roster net (rule 2): any text holding a member's display name, Discord name, RSI handle or callsign the browser
 *   already holds is a name, wherever it sits. Names of three characters or more, matched whole and without case.
 * - The classified net (rule 1): any text holding the title or name of a record the browser holds whose content is gated by
 *   a clearance or a caveat (an operation, a wiki page, an Intelligence subject, bulletin or report: classifiedTitles.ts) is
 *   classified, wherever it sits, and never revealable. The roster net's own floor and rules: three characters or more,
 *   matched whole (no letter or digit either side) and without case; a run of white space inside a title matches any run.
 * - The token net (rule 3): a JWT, a dotted bot token, an auth scheme with its value, a long hex run, a long base64 run with
 *   letters and digits. A UUID is an id, not a secret, and passes.
 *
 * All are pure: the frame (drawFrame.ts) runs them over every text node, run of inline text (frameRuns.ts), attribute and
 * field value of its clone, and once more over the finished SVG before it is serialised.
 */

export interface RosterPerson {
    id: number;
    names: readonly (string | null | undefined)[];
}

export interface NameNet {
    /** Every roster name, longest first; null when the browser holds none. */
    readonly re: RegExp | null;
    /** The lower-cased names that belong only to the reporter and their crew: the one reveal may show these. */
    readonly revealable: ReadonlySet<string>;
    /** The member ids the reveal covers (the reporter and their crew). */
    readonly revealIds: ReadonlySet<number>;
    /** The classified net: every classified title, longest first; null when the browser holds none. Never revealable. */
    readonly classified: RegExp | null;
}

/** The floor of the roster and classified nets: a shorter word is too common to net. */
export const NAME_MIN = 3;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const normal = (s: string) => s.trim().toLocaleLowerCase();

const wholeWords = (alternatives: readonly string[]): RegExp | null => (alternatives.length === 0 ? null
    : new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}_])`, 'giu'));

/** The classified net's pattern: each title once (without case), at the floor or over, longest first, inner white space loose. */
export function classifiedPattern(titles: readonly (string | null | undefined)[]): RegExp | null {
    const spelled = new Map<string, string>();
    for (const raw of titles) {
        if (typeof raw !== 'string') continue;
        const title = raw.trim().replace(/\s+/g, ' ');
        if (title.length < NAME_MIN) continue;
        const key = title.toLocaleLowerCase();
        if (!spelled.has(key)) spelled.set(key, title);
    }
    const sorted = Array.from(spelled.values()).sort((a, b) => b.length - a.length);
    return wholeWords(sorted.map((t) => escapeRe(t).replace(/ /g, '\\s+')));
}

export function buildNameNet(roster: readonly RosterPerson[], revealIds: ReadonlySet<number> = new Set(), classified: readonly (string | null | undefined)[] = []): NameNet {
    // A name is revealable only if every member who bears it is the reporter or their crew: a shared name stays a block.
    const bearers = new Map<string, boolean>();
    const spelled = new Map<string, string>();
    for (const p of roster) {
        const mine = revealIds.has(p.id);
        for (const raw of p.names) {
            if (typeof raw !== 'string') continue;
            const name = raw.trim();
            if (name.length < NAME_MIN) continue;
            const key = normal(name);
            bearers.set(key, (bearers.get(key) ?? true) && mine);
            if (!spelled.has(key)) spelled.set(key, name);
        }
    }
    const names = Array.from(spelled.values()).sort((a, b) => b.length - a.length);
    const re = wholeWords(names.map(escapeRe));
    const revealable = new Set(Array.from(bearers.entries()).filter(([, mine]) => mine).map(([k]) => k));
    return { re, revealable, revealIds, classified: classifiedPattern(classified) };
}

export const EMPTY_NAME_NET: NameNet = { re: null, revealable: new Set(), revealIds: new Set(), classified: null };

const TOKEN_RES: readonly RegExp[] = [
    /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g,
    /[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{20,}/g,
    /\b(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    /(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])/g,
    /(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{32,}={0,2}/g,
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A long base64 run counts only with letters and digits both: a row of dashes or a long word is not a token. */
const tokenLike = (s: string) => !UUID.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s);

export type SpanKind = 'secret' | 'classified' | 'name';

/** Where spans overlap, the stronger kind stands: a secret over a classified title over a name. */
const RANK: Readonly<Record<SpanKind, number>> = { name: 0, classified: 1, secret: 2 };

/** The strongest kind among spans. */
export const strongestKind = (spans: readonly TextSpan[]): SpanKind =>
    spans.reduce<SpanKind>((k, s) => (RANK[s.kind] > RANK[k] ? s.kind : k), 'name');

export interface TextSpan {
    start: number;
    end: number;
    kind: SpanKind;
    /** A name the one reveal may show. Never set on a secret. */
    revealable: boolean;
    /** The second or later piece of a name split over text nodes (frameRuns.ts): a bar, but not counted again. */
    cont?: boolean;
}

function tokenSpans(text: string): TextSpan[] {
    const out: TextSpan[] = [];
    for (const re of TOKEN_RES) {
        re.lastIndex = 0;
        for (let m = re.exec(text); m !== null; m = re.exec(text)) {
            if (m[0].length === 0) { re.lastIndex += 1; continue; }
            if (tokenLike(m[0])) out.push({ start: m.index, end: m.index + m[0].length, kind: 'secret', revealable: false });
        }
    }
    return out;
}

function nameSpans(text: string, net: NameNet): TextSpan[] {
    if (!net.re) return [];
    const out: TextSpan[] = [];
    const re = new RegExp(net.re.source, net.re.flags);
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
        if (m[0].length === 0) { re.lastIndex += 1; continue; }
        out.push({ start: m.index, end: m.index + m[0].length, kind: 'name', revealable: net.revealable.has(normal(m[0])) });
    }
    return out;
}

function classifiedSpans(text: string, net: NameNet): TextSpan[] {
    if (!net.classified) return [];
    const out: TextSpan[] = [];
    const re = new RegExp(net.classified.source, net.classified.flags);
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
        if (m[0].length === 0) { re.lastIndex += 1; continue; }
        out.push({ start: m.index, end: m.index + m[0].length, kind: 'classified', revealable: false });
    }
    return out;
}

/**
 * The spans of a text the nets catch, in order and never overlapping. A secret wins over a classified title, which wins over
 * a name; overlapping spans merge, and a merged span is revealable only if every part was a revealable name.
 */
export function netSpans(text: string, net: NameNet): TextSpan[] {
    if (text.trim() === '') return [];
    return mergeSpans([...tokenSpans(text), ...classifiedSpans(text, net), ...nameSpans(text, net)]);
}

/** Spans in order and never overlapping: overlapping spans merge, the stronger kind stands, revealable only if every part was. */
export function mergeSpans(spans: readonly TextSpan[]): TextSpan[] {
    const all = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
    const out: TextSpan[] = [];
    for (const s of all) {
        const last = out[out.length - 1];
        if (last && s.start < last.end) {
            last.end = Math.max(last.end, s.end);
            if (RANK[s.kind] > RANK[last.kind]) last.kind = s.kind;
            last.revealable = last.kind === 'name' && last.revealable && s.revealable;
            if (last.cont && !s.cont) delete last.cont;
            continue;
        }
        out.push({ ...s });
    }
    return out;
}

/** Does any net catch this text? `allowRevealable`: a revealable name passes (the reveal is on). */
export function netCatches(text: string, net: NameNet, allowRevealable = false): boolean {
    return netSpans(text, net).some((s) => !(allowRevealable && s.revealable));
}

/** Each character a net caught as a figure space (U+2007): the same run, nothing of the text. */
export const FILLER = String.fromCharCode(0x2007);

export function fillerOf(text: string, max = 240): string {
    let out = '';
    for (const ch of text) {
        if (out.length >= max) break;
        out += /\s/.test(ch) ? ch : FILLER;
    }
    return out;
}
