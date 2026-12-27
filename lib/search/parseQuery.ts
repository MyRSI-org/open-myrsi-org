// =============================================================================
// What a search was asked. IMPORT-FREE: the server parses every query itself (the browser's parse is a preview, never
// trusted) and the browser shares this file for its chips and its restatement.
// =============================================================================
// Words and quoted phrases; `type:` (one of the page's chips, typed instead of clicked), `@handle` (records involving
// that member, resolved on the server only from a roster the viewer reads), `since:` and `before:` (a date window in
// plain words, in the viewer's zone). An unknown token is shown as unknown and searched as words, never dropped. No
// boolean algebra, no parentheses, no regex: `AND`, `(` and `*` are words like any other.

export const SEARCH_Q_MIN = 2;
export const SEARCH_Q_MAX = 80;
/** Terms a search holds at most: a quoted phrase is one term; a token (`type:`, `@`, a date) is not a term. */
export const SEARCH_TERMS_MAX = 6;

export const SEARCH_Q_NOT_TEXT = 'Use plain text only.';
export const SEARCH_Q_TOO_SHORT = `Enter at least ${SEARCH_Q_MIN} characters.`;
export const SEARCH_Q_TOO_LONG = `The search can be ${SEARCH_Q_MAX} characters at most.`;
export const SEARCH_Q_TOO_MANY = `The search can have ${SEARCH_TERMS_MAX} words at most.`;
/** Tokens alone: a search needs a word to look for. */
export const SEARCH_Q_NEEDS_WORDS = 'Enter a search term.';
/** `since:` on or after `before:`: a window nothing can fall in. */
export const SEARCH_Q_EMPTY_WINDOW = 'The since date must come before the before date.';

/** One thing to find: a word, or a quoted phrase matched as one run of characters. */
export interface SearchTerm {
    text: string;
    phrase: boolean;
}

/** What a chip draws: each token as typed, in the order typed. `unknown` is searched as words. */
export type SearchTokenKind = 'word' | 'phrase' | 'type' | 'handle' | 'since' | 'before' | 'unknown';
export interface SearchToken {
    kind: SearchTokenKind;
    /** As typed (a phrase without its quotes). */
    text: string;
    /** `type`: the group; `handle`: the handle without `@`; `since`/`before`: the day, YYYY-MM-DD in the viewer's zone. */
    value?: string;
}

/** A parsed search. */
export interface SearchQuery {
    terms: SearchTerm[];
    /** Each term's text, lower case, in the order typed: what the adapters match. */
    words: string[];
    /** `type:`: the page group (lib/search/kinds.ts SEARCH_GROUPS) the search is narrowed to, or null. */
    type: string | null;
    /** `@handle`: the handle as typed without `@`, or null. Resolved only on the server, only from a roster the viewer reads. */
    handle: string | null;
    /** An ISO instant, inclusive. */
    since: string | null;
    /** An ISO instant, exclusive. */
    before: string | null;
    /** A member id the viewer's roster resolved from `@handle` (set by the server, never by the parse). */
    involves: number | null;
    tokens: SearchToken[];
    /** The query as it was searched, the only echo of the term an answer carries; it parses back to the same query. */
    queryUsed: string;
}

export type SearchQueryParse = { ok: true; query: SearchQuery } | { ok: false; problem: string };

export interface ParseOptions {
    /** Now, for the date words (tests fix it). */
    nowMs?: number;
    /** The viewer's IANA zone; an unreadable zone reads UTC. */
    zone?: string | null;
}

/** `type:` words to the page group they press (27i: "One of the type chips, typed instead of clicked"). */
export const SEARCH_TYPE_WORDS: Readonly<Record<string, string>> = Object.freeze({
    people: 'people', person: 'people', member: 'people', members: 'people',
    request: 'requests', requests: 'requests',
    op: 'operations', ops: 'operations', operation: 'operations', operations: 'operations',
    event: 'events', events: 'events',
    intel: 'intel', intelligence: 'intel', subject: 'intel', subjects: 'intel', report: 'intel', reports: 'intel',
    advisory: 'advisories', advisories: 'advisories',
    case: 'cases', cases: 'cases',
    wiki: 'wiki', page: 'wiki', pages: 'wiki',
    ship: 'ships', ships: 'ships', hull: 'ships', hulls: 'ships',
    stock: 'stock', kit: 'stock', item: 'stock', items: 'stock',
    listing: 'listings', listings: 'listings',
    contract: 'contracts', contracts: 'contracts',
    ledger: 'ledger', entry: 'ledger', entries: 'ledger',
    course: 'courses', courses: 'courses',
    law: 'legislation', laws: 'legislation', bill: 'legislation', bills: 'legislation', act: 'legislation', acts: 'legislation', legislation: 'legislation',
    order: 'orders', orders: 'orders',
    alliance: 'alliances', alliances: 'alliances', partner: 'alliances', partners: 'alliances',
    blueprint: 'blueprints', blueprints: 'blueprints',
});

/** The word a chip writes for its group (`type:ship`); its keys are the page's groups (tests/searchTokens.test.ts). */
export const SEARCH_TYPE_WORD_OF_GROUP: Readonly<Record<string, string>> = Object.freeze({
    people: 'people', requests: 'request', operations: 'op', events: 'event', intel: 'intel', advisories: 'advisory', cases: 'case', wiki: 'wiki',
    ships: 'ship', stock: 'stock', listings: 'listing', contracts: 'contract', ledger: 'ledger', courses: 'course',
    legislation: 'law', orders: 'order', alliances: 'alliance', blueprints: 'blueprint',
});

const typeGroupOf = (word: string): string | null => {
    const w = word.toLowerCase();
    return Object.prototype.hasOwnProperty.call(SEARCH_TYPE_WORDS, w) ? SEARCH_TYPE_WORDS[w] : null;
};

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;
const SPACE_RE = /\s+/;
const TOKEN_RE = /^([A-Za-z]+):(.*)$/;
/** A handle: what an RSI handle or a name in the roster can be typed as. */
const HANDLE_RE = /^@([\p{L}\p{N}_.-]{2,40})$/u;

// ---------------------------------------------------------------------------
// Dates, in the viewer's zone. A day is its midnight there; a week starts on Monday.
// ---------------------------------------------------------------------------

export interface SearchDay { y: number; m: number; d: number }

const MONTHS: Readonly<Record<string, number>> = Object.freeze({
    jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6,
    aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
});
const monthOf = (w: string | undefined): number | null => (w !== undefined && Object.prototype.hasOwnProperty.call(MONTHS, w) ? MONTHS[w] : null);

/** A zone Intl reads, else UTC. */
export function readableZone(zone: string | null | undefined): string {
    if (typeof zone !== 'string' || zone.trim() === '' || zone.length > 64) return 'UTC';
    try {
        new Intl.DateTimeFormat('en-GB', { timeZone: zone.trim() });
        return zone.trim();
    } catch {
        return 'UTC';
    }
}

/** Is this an IANA zone Intl can read? */
export const isReadableZone = (zone: unknown): boolean =>
    typeof zone === 'string' && zone.trim() !== '' && zone.length <= 64 && readableZone(zone) === zone.trim();

function wallOf(ms: number, zone: string): { y: number; m: number; d: number; h: number; min: number; s: number } {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(ms));
    const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? '0');
    return { y: get('year'), m: get('month') - 1, d: get('day'), h: get('hour') % 24, min: get('minute'), s: get('second') };
}

/** The zone's offset from UTC at this instant, in ms. */
function offsetAt(ms: number, zone: string): number {
    const w = wallOf(ms, zone);
    return Date.UTC(w.y, w.m, w.d, w.h, w.min, w.s) - (ms - (((ms % 1000) + 1000) % 1000));
}

/**
 * The instant a day starts in the zone: the first instant whose wall clock reads that day. Where the clock springs forward AT
 * midnight (America/Santiago), midnight never happens and the day starts at 01:00, never an hour early in the day before.
 */
function startOf(day: SearchDay, zone: string): number {
    const guess = Date.UTC(day.y, day.m, day.d);
    const first = guess - offsetAt(guess, zone);
    const second = guess - offsetAt(first, zone);
    const onDay = (ms: number): boolean => { const w = wallOf(ms, zone); return w.y === day.y && w.m === day.m && w.d === day.d; };
    const starts = [first, second].filter(onDay).sort((a, b) => a - b);
    return starts.length > 0 ? starts[0] : second;
}

const dayAdd = (day: SearchDay, days: number): SearchDay => {
    const t = new Date(Date.UTC(day.y, day.m, day.d + days));
    return { y: t.getUTCFullYear(), m: t.getUTCMonth(), d: t.getUTCDate() };
};
const dayKey = (day: SearchDay): string => `${String(day.y).padStart(4, '0')}-${String(day.m + 1).padStart(2, '0')}-${String(day.d).padStart(2, '0')}`;
const isRealDay = (y: number, m: number, d: number): boolean => {
    const t = new Date(Date.UTC(y, m, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m && t.getUTCDate() === d;
};
const cmpDay = (a: SearchDay, b: SearchDay): number => (a.y - b.y) || (a.m - b.m) || (a.d - b.d);

/**
 * The day a date phrase starts on (`march`, `last week`, `12 sep`, `2026-03-01`, `today`), or null. A month or a day with no
 * year is its latest one not after today.
 */
export function dayOfDateWords(phrase: string, today: SearchDay): SearchDay | null {
    const words = phrase.toLowerCase().trim().split(SPACE_RE).filter((w) => w !== '');
    if (words.length === 0 || words.length > 3) return null;
    const one = words.join(' ');
    if (one === 'today') return today;
    if (one === 'yesterday') return dayAdd(today, -1);
    const monday = dayAdd(today, -((new Date(Date.UTC(today.y, today.m, today.d)).getUTCDay() + 6) % 7));
    if (one === 'this week') return monday;
    if (one === 'last week') return dayAdd(monday, -7);
    if (one === 'this month') return { y: today.y, m: today.m, d: 1 };
    if (one === 'last month') return today.m === 0 ? { y: today.y - 1, m: 11, d: 1 } : { y: today.y, m: today.m - 1, d: 1 };
    if (one === 'this year') return { y: today.y, m: 0, d: 1 };
    if (one === 'last year') return { y: today.y - 1, m: 0, d: 1 };
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(one);
    if (iso) {
        const [y, m, d] = [Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])];
        return isRealDay(y, m, d) ? { y, m, d } : null;
    }
    const year = (w: string | undefined): number | null => (w !== undefined && /^(19|20)\d{2}$/.test(w) ? Number(w) : null);
    if (words.length === 1 && year(words[0]) !== null) return { y: Number(words[0]), m: 0, d: 1 };
    const latest = (m: number, d: number): SearchDay | null => {
        for (const y of [today.y, today.y - 1]) {
            if (isRealDay(y, m, d) && cmpDay({ y, m, d }, today) <= 0) return { y, m, d };
        }
        return null;
    };
    // `march`, `march 2025`
    const lead = monthOf(words[0]);
    if (lead !== null && words.length <= 2 && !/^\d{1,2}$/.test(words[1] ?? '')) {
        if (words.length === 1) return latest(lead, 1);
        const y = year(words[1]);
        return y === null ? null : { y, m: lead, d: 1 };
    }
    // `12 sep`, `12 sep 2025`, `sep 12`
    const dayNum = (w: string | undefined): number | null => (w !== undefined && /^\d{1,2}$/.test(w) ? Number(w) : null);
    let d: number | null = null;
    let m: number | null = null;
    let rest: string | undefined;
    if (dayNum(words[0]) !== null && monthOf(words[1]) !== null) { d = dayNum(words[0]); m = monthOf(words[1]); rest = words[2]; }
    else if (lead !== null && dayNum(words[1]) !== null) { m = lead; d = dayNum(words[1]); rest = words[2]; }
    if (d === null || m === null) return null;
    if (rest === undefined) return latest(m, d);
    const y = year(rest);
    return y !== null && isRealDay(y, m, d) ? { y, m, d } : null;
}

// ---------------------------------------------------------------------------
// The parse.
// ---------------------------------------------------------------------------

/** Each piece as typed: a quoted phrase, or a whitespace word. An unclosed quote reads the rest as words. */
function piecesOf(q: string): Array<{ text: string; quoted: boolean }> {
    const out: Array<{ text: string; quoted: boolean }> = [];
    const words = (s: string) => {
        for (const w of s.split(SPACE_RE)) if (w !== '') out.push({ text: w, quoted: false });
    };
    let rest = q;
    for (;;) {
        const open = rest.indexOf('"');
        if (open < 0) { words(rest); break; }
        const close = rest.indexOf('"', open + 1);
        if (close < 0) { words(rest.slice(0, open) + ' ' + rest.slice(open + 1)); break; }
        words(rest.slice(0, open));
        const phrase = rest.slice(open + 1, close).trim().replace(/\s+/g, ' ');
        if (phrase !== '') out.push({ text: phrase, quoted: true });
        rest = rest.slice(close + 1);
    }
    return out;
}

/** The query as the server takes it, or its refusal in words (a 400). The same term twice is searched once. */
export function parseSearchQuery(raw: unknown, options: ParseOptions = {}): SearchQueryParse {
    if (typeof raw !== 'string' || CONTROL_RE.test(raw)) return { ok: false, problem: SEARCH_Q_NOT_TEXT };
    const q = raw.trim();
    if (Array.from(q).length > SEARCH_Q_MAX) return { ok: false, problem: SEARCH_Q_TOO_LONG };
    const zone = readableZone(options.zone);
    const nowMs = typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
    const w = wallOf(nowMs, zone);
    const today: SearchDay = { y: w.y, m: w.m, d: w.d };

    const pieces = piecesOf(q);
    const tokens: SearchToken[] = [];
    const terms: SearchTerm[] = [];
    const seen = new Set<string>();
    let type: string | null = null;
    let handle: string | null = null;
    let since: SearchDay | null = null;
    let before: SearchDay | null = null;

    const addTerm = (text: string, phrase: boolean, kind: 'word' | 'phrase' | 'unknown') => {
        const key = text.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        terms.push({ text, phrase });
        tokens.push({ kind, text });
    };

    for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i];
        // A quoted single word is a word; a quoted token is a word too (quoting is how to search for `type:ship` itself).
        if (p.quoted) { addTerm(p.text, p.text.includes(' '), p.text.includes(' ') ? 'phrase' : 'word'); continue; }
        const tok = TOKEN_RE.exec(p.text);
        if (tok) {
            const key = tok[1].toLowerCase();
            const value = tok[2];
            if (key === 'type' && type === null && typeGroupOf(value) !== null) {
                type = typeGroupOf(value);
                tokens.push({ kind: 'type', text: p.text, value: type as string });
                continue;
            }
            if ((key === 'since' || key === 'before') && value !== '' && (key === 'since' ? since === null : before === null)) {
                // The longest run of the next words that reads as a date: `since:12 sep 2025`, `since:last week`, `since:march`.
                let found: { day: SearchDay; used: number } | null = null;
                for (let n = Math.min(3, pieces.length - i); n >= 1; n--) {
                    const run = pieces.slice(i, i + n);
                    if (run.slice(1).some((x) => x.quoted)) continue;
                    const day = dayOfDateWords([value, ...run.slice(1).map((x) => x.text)].join(' '), today);
                    if (day) { found = { day, used: n }; break; }
                }
                if (found) {
                    const text = pieces.slice(i, i + found.used).map((x) => x.text).join(' ');
                    if (key === 'since') since = found.day; else before = found.day;
                    tokens.push({ kind: key, text, value: dayKey(found.day) });
                    i += found.used - 1;
                    continue;
                }
            }
            // A token this search does not read (or a second of one it does): shown as unknown, searched as words.
            addTerm(p.text, false, 'unknown');
            continue;
        }
        const h = HANDLE_RE.exec(p.text);
        if (h && handle === null) {
            handle = h[1];
            tokens.push({ kind: 'handle', text: p.text, value: h[1] });
            continue;
        }
        if (h) {
            // A second handle: shown as typed (unknown) and searched as the name without its @, as the first is when it names
            // nobody (run.ts handleWord); a word with the @ would match nothing and empty the whole search.
            const key = h[1].toLowerCase();
            if (!seen.has(key)) {
                seen.add(key);
                terms.push({ text: h[1], phrase: false });
            }
            tokens.push({ kind: 'unknown', text: p.text });
            continue;
        }
        addTerm(p.text, false, 'word');
    }

    const hasTokens = type !== null || handle !== null || since !== null || before !== null;
    const letters = terms.reduce((n, t) => n + Array.from(t.text).length, 0);
    if (terms.length === 0 && hasTokens) return { ok: false, problem: SEARCH_Q_NEEDS_WORDS };
    if (letters < SEARCH_Q_MIN) return { ok: false, problem: SEARCH_Q_TOO_SHORT };
    if (terms.length > SEARCH_TERMS_MAX) return { ok: false, problem: SEARCH_Q_TOO_MANY };
    if (since !== null && before !== null && cmpDay(since, before) >= 0) return { ok: false, problem: SEARCH_Q_EMPTY_WINDOW };

    return {
        ok: true,
        query: {
            terms,
            words: terms.map((t) => t.text.toLowerCase()),
            type,
            handle,
            since: since === null ? null : new Date(startOf(since, zone)).toISOString(),
            before: before === null ? null : new Date(startOf(before, zone)).toISOString(),
            involves: null,
            tokens,
            // A quoted single word that reads as a token stays quoted, so the echo parses back to the same query.
            queryUsed: tokens.map((t) => (t.kind === 'phrase' || (t.kind === 'word' && (TOKEN_RE.test(t.text) || HANDLE_RE.test(t.text))) ? `"${t.text}"` : t.text)).join(' '),
        },
    };
}

/** The query with no `type:` (the chip All), or with this group's (a chip pressed): one state, the term. */
export function withSearchType(raw: string, group: string | null): string {
    const text = typeof raw === 'string' ? raw.trim() : '';
    // The `type:` the parse reads comes out (the first known one, outside any quoted phrase, as piecesOf reads quotes); a
    // second known one, which the parse searches as words, is quoted so it stays words and never becomes the type; an unknown
    // or a quoted one stays as typed, and so does everything else, a phrase's own spacing included.
    const quoted: Array<[number, number]> = [];
    for (let at = 0; ;) {
        const open = text.indexOf('"', at);
        if (open < 0) break;
        const close = text.indexOf('"', open + 1);
        if (close < 0) break;
        quoted.push([open, close]);
        at = close + 1;
    }
    const known: Array<{ start: number; end: number; text: string }> = [];
    for (const m of text.matchAll(/[^\s"]+/g)) {
        const start = m.index ?? 0;
        if (quoted.some(([open, close]) => start > open && start < close)) continue;
        const tok = TOKEN_RE.exec(m[0]);
        if (tok && tok[1].toLowerCase() === 'type' && typeGroupOf(tok[2]) !== null) known.push({ start, end: start + m[0].length, text: m[0] });
    }
    let rest = text;
    // From the end, so each edit leaves the earlier places where they were.
    for (let i = known.length - 1; i >= 0; i--) {
        const { start, end, text: tok } = known[i];
        rest = i === 0
            ? `${rest.slice(0, start).trimEnd()} ${rest.slice(end).trimStart()}`
            : `${rest.slice(0, start)}"${tok}"${rest.slice(end)}`;
    }
    rest = rest.trim();
    const word = group === null || !Object.prototype.hasOwnProperty.call(SEARCH_TYPE_WORD_OF_GROUP, group) ? undefined : SEARCH_TYPE_WORD_OF_GROUP[group];
    return [...(word ? [`type:${word}`] : []), ...(rest !== '' ? [rest] : [])].join(' ');
}

/** The phone's date chip: the windows it offers, each written as `since:<words>`, the parse's own date words. */
export const SEARCH_SINCE_CHOICES = ['today', 'this week', 'this month', 'this year'] as const;
export type SearchSinceChoice = typeof SEARCH_SINCE_CHOICES[number];
export const isSearchSinceChoice = (v: unknown): v is SearchSinceChoice =>
    typeof v === 'string' && (SEARCH_SINCE_CHOICES as readonly string[]).includes(v);

/** Today in the viewer's zone, as the parse reads it. */
function todayOf(options: ParseOptions): SearchDay {
    const zone = readableZone(options.zone);
    const nowMs = typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
    const w = wallOf(nowMs, zone);
    return { y: w.y, m: w.m, d: w.d };
}

/**
 * Where the `since:` the parse reads sits in the text, and its date words: the first `since:` outside a quoted phrase whose
 * value and the next unquoted words (the longest run of three or fewer) read as a date, as `parseSearchQuery` takes it.
 */
function sinceSpanOf(text: string, today: SearchDay): { start: number; end: number; words: string } | null {
    const quoted: Array<[number, number]> = [];
    for (let at = 0; ;) {
        const open = text.indexOf('"', at);
        if (open < 0) break;
        const close = text.indexOf('"', open + 1);
        if (close < 0) break;
        quoted.push([open, close]);
        at = close + 1;
    }
    const pieces: Array<{ start: number; end: number; text: string; quoted: boolean }> = [];
    for (const m of text.matchAll(/[^\s"]+/g)) {
        const start = m.index ?? 0;
        pieces.push({ start, end: start + m[0].length, text: m[0], quoted: quoted.some(([open, close]) => start > open && start < close) });
    }
    for (let i = 0; i < pieces.length; i++) {
        if (pieces[i].quoted) continue;
        const tok = TOKEN_RE.exec(pieces[i].text);
        if (!tok || tok[1].toLowerCase() !== 'since' || tok[2] === '') continue;
        for (let n = Math.min(3, pieces.length - i); n >= 1; n--) {
            const run = pieces.slice(i, i + n);
            if (run.slice(1).some((x) => x.quoted)) continue;
            const words = [tok[2], ...run.slice(1).map((x) => x.text)].join(' ');
            if (dayOfDateWords(words, today)) return { start: run[0].start, end: run[n - 1].end, words: words.toLowerCase() };
        }
    }
    return null;
}

/** The date words of the `since:` the parse reads (`this week`, `12 sep`), lower case, or null when the query holds none. */
export function searchSinceWords(raw: string, options: ParseOptions = {}): string | null {
    const text = typeof raw === 'string' ? raw.trim() : '';
    return sinceSpanOf(text, todayOf(options))?.words ?? null;
}

/**
 * The query with the date chip's window (27l: "the chip writes the token"): the `since:` the parse reads comes out, with its
 * date words, and `since:<choice>` goes on the end; null (Any time) only takes it out. Everything else stays as typed, a
 * `before:` included, so the chip and a typed `since:` are one state, the term.
 */
export function withSearchSince(raw: string, choice: SearchSinceChoice | null, options: ParseOptions = {}): string {
    const text = typeof raw === 'string' ? raw.trim() : '';
    const span = sinceSpanOf(text, todayOf(options));
    const rest = span === null ? text : `${text.slice(0, span.start).trimEnd()} ${text.slice(span.end).trimStart()}`.trim();
    return [...(rest !== '' ? [rest] : []), ...(choice !== null && isSearchSinceChoice(choice) ? [`since:${choice}`] : [])].join(' ');
}

/** A member a handle may name: their id, name and RSI handle as the roster the viewer reads shows them. */
export interface HandleCandidate { id: number; name: string | null | undefined; handle: string | null | undefined }

/** The name a member is shown under, which `@` names them by: a display name over the Discord name (toUser's rule). */
export function shownMemberName(name: string | null | undefined, displayName: string | null | undefined): string | null {
    const shown = typeof displayName === 'string' ? displayName.trim() : '';
    return shown !== '' ? shown : name ?? null;
}

/**
 * The browser's candidates for `@`, the same list the server resolves on (lib/db/search/involves.ts): the chip roster (its
 * names already shown names) less a departed or deleted member, whom the server's roster read leaves out.
 */
export function rosterHandleCandidates(users: Iterable<{ id: number; name: string | null; rsiHandle?: string | null; departedAt?: string | null; deletedAt?: string | null }>): HandleCandidate[] {
    const out: HandleCandidate[] = [];
    for (const u of users) if (!u.departedAt && !u.deletedAt) out.push({ id: u.id, name: u.name, handle: u.rsiHandle ?? null });
    return out;
}

/**
 * The member `@handle` names among these roster rows, or null: an exact RSI handle first, else one exact name, ignoring
 * case. Two members answering to it is no one. The server resolves on its roster read and the chips on the roster the
 * browser holds, by this one rule.
 */
export function memberNamedBy(handle: string, rows: readonly HandleCandidate[]): number | null {
    const h = typeof handle === 'string' ? spaceTrim(handle).toLowerCase() : '';
    if (h === '') return null;
    const one = (ids: number[]): number | null => (new Set(ids).size === 1 ? ids[0] : null);
    const byHandle = rows.filter((r) => typeof r.handle === 'string' && spaceTrim(r.handle).toLowerCase() === h).map((r) => r.id);
    if (byHandle.length > 0) return one(byHandle);
    return one(rows.filter((r) => typeof r.name === 'string' && spaceTrim(r.name).toLowerCase() === h).map((r) => r.id));
}

/**
 * The outer spaces the server's exact match drops (lib/db/search/involves.ts: Postgres `\s`, the ASCII spaces), never a
 * no-break space, so a name stored with one is a word on both sides, never a member to the chips and a word to the server.
 */
function spaceTrim(s: string): string {
    return s.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, '');
}
