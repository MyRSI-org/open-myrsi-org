// The envelope, the nine lines a report carries beside its words. Import-free and shared: the sheet draws and collects these,
// the server rebuilds them from this allowlist and scrubs them again, and the reads rebuild what was stored before it leaves.
// Nothing here trusts its input: every line is rebuilt key by key, an unknown key is dropped, a line that does not fit its
// bounds is null, and a line the reporter struck is null and named in `struck`.
//
// Null means one of two things, and `struck` tells them apart: the reporter struck it (named there), or it was not collected.
// The server never adds a line the sheet did not send.

/** The nine lines, in the sheet's order. */
export const SUPPORT_ENVELOPE_LINES = ['screen', 'build', 'when', 'running', 'viewport', 'role', 'network', 'clicks', 'console'] as const;
export type SupportEnvelopeLine = (typeof SUPPORT_ENVELOPE_LINES)[number];

/** The lines whose values the server writes from its own record, whatever the sheet says: the instant, and role, clearance and duty. */
export const SUPPORT_ENVELOPE_SERVER_LINES: readonly SupportEnvelopeLine[] = ['when', 'role'];

export const ENVELOPE_RECORD_MAX = 32;
export const ENVELOPE_VERSION_MAX = 32;
export const ENVELOPE_DEPLOY_MAX = 40;
export const ENVELOPE_TIME_ZONE_MAX = 64;
export const ENVELOPE_RUNNING_PART_MAX = 40;
export const ENVELOPE_VIEWPORT_MAX = 20000;
export const ENVELOPE_ZOOM_MIN = 10;
export const ENVELOPE_ZOOM_MAX = 500;
export const ENVELOPE_ROLE_NAME_MAX = 60;
export const ENVELOPE_CLICKS_MAX = 3;
export const ENVELOPE_CLICK_MAX = 80;
/** The last five console errors, oldest first. */
export const ENVELOPE_CONSOLE_MAX = 5;
export const ENVELOPE_CONSOLE_LINE_MAX = 300;
/** What one line may measure before any pattern reads it, and what one envelope's lines may measure between them (characters). */
export const ENVELOPE_RAW_LINE_MAX = 2000;
export const ENVELOPE_RAW_MAX = 24_000;
/** How many entries of a list are looked at, newest first: the sheet sends three clicks and five errors. */
export const ENVELOPE_RAW_LINES_MAX = 24;

export const SUPPORT_REALTIME_STATES = ['connected', 'connecting', 'disconnected'] as const;
export type SupportRealtimeState = (typeof SUPPORT_REALTIME_STATES)[number];

export interface SupportEnvelope {
    /** The view key (the row's `screen`) and, on a record page, its short reference. */
    screen: { view: string; record: string | null } | null;
    build: { version: string; deploy: string | null } | null;
    /** `at` is the server's instant of filing; `timeZone` the reporter's IANA zone. */
    when: { at: string; timeZone: string | null } | null;
    running: { app: 'browser' | 'installed'; browser: string | null; os: string | null } | null;
    viewport: { width: number; height: number; zoom: number } | null;
    /** The server's record of the reporter at filing: the role's name, the clearance, on duty. */
    role: { name: string | null; clearance: { level: number; name: string } | null; onDuty: boolean } | null;
    network: { online: boolean; realtime: SupportRealtimeState | null } | null;
    /** The last three clicks, by accessible name. */
    clicks: string[] | null;
    /** The last five console errors, oldest first, scrubbed. */
    console: string[] | null;
    /** The lines the reporter struck. Each is null above. */
    struck: SupportEnvelopeLine[];
}

/** The envelope's lines whose words come off the reporter's screen: sent to a triager only under the reach rule. */
export const ENVELOPE_SCREEN_WORD_LINES = ['clicks', 'console'] as const;
export type EnvelopeScreenWordLine = typeof ENVELOPE_SCREEN_WORD_LINES[number];

/** Why a triager reads no clicks or console lines (lib/db/support/frames.ts triagerEnvelopeRule). */
export const ENVELOPE_WITHHELD_WORDS = {
    reach: 'Only the reporter sees this line.',
    unknown: "Couldn't load this line.",
} as const;

/** A support_report's `envelopeWithheld` as the browser lands it: the screen-word lines withheld and the words, else null. */
export function landEnvelopeWithheld(raw: unknown): { lines: EnvelopeScreenWordLine[]; words: string } | null {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const v = raw as { lines?: unknown; words?: unknown };
    if (!Array.isArray(v.lines) || typeof v.words !== 'string') return null;
    const words = (Object.values(ENVELOPE_WITHHELD_WORDS) as string[]).includes(v.words) ? v.words : ENVELOPE_WITHHELD_WORDS.reach;
    const lines = ENVELOPE_SCREEN_WORD_LINES.filter((line) => (v.lines as unknown[]).includes(line));
    return lines.length > 0 ? { lines, words } : null;
}

/**
 * The key names whose values never travel: lib/secretKeyNames.ts's SECRET_KEY_NAME_RE (the stripSecrets net), widened by the
 * names a browser console prints a credential under. tests/supportEnvelope.test.ts holds every alternative of that pattern here.
 */
export const ENVELOPE_SECRET_NAME =
    'secret|passw(?:or)?d|api[_-]?key|webhook|credential|private[_-]?key|access[_-]?token|client[_-]?secret|bot[_-]?token|signing[_-]?key|seal[_-]?key|encryption[_-]?key|vapid[_-]?private|supabase[_-]?url|anon[_-]?key|publishable|service[_-]?role|token|cookie|authori[sz]ation|session|signature';

// eslint-disable-next-line no-control-regex -- control characters are exactly what this takes out
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g;
// Every rule below reads a line once. support:file_report is any session's, so a pattern that doubles back over a run is the
// whole server's time: where a plain pattern would, the rule is a scanner over the runs. The scanners answer what the
// patterns they replaced answered; tests/supportEnvelopeLinear.test.ts holds that and the time.
const WEBHOOK_START = /\b(?:https?:\/\/|www\.)/i;
const WEBHOOK_NAME = /webhook/i;
const JWT_START = /\beyJ/;
const AUTH_SCHEME = /\b(bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const SECRET_NAME = new RegExp(ENVELOPE_SECRET_NAME, 'i');
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** A Discord snowflake, a card or a phone number. */
const LONG_DIGITS = /\d{12,}/g;
/** A key, a hash or an encoded blob. */
const OPAQUE = /[A-Za-z0-9_+=-]{32,}/g;

const cut = (s: string, max: number): string => {
    const points = Array.from(s);
    return points.length <= max ? s : points.slice(0, max).join('');
};

/** A web address naming a webhook, to the end of its run. */
const dropWebhooks = (s: string): string => s.replace(/\S+/g, (run) => {
    const start = WEBHOOK_START.exec(run);
    return start && WEBHOOK_NAME.test(run.slice(start.index + start[0].length)) ? run.slice(0, start.index) + '[link]' : run;
});

/** A JWT: a run from its `eyJ`, a dot, a run, a dot, and the run after that. */
function dropJwts(s: string): string {
    const runs = /[A-Za-z0-9_-]+/g;
    const runTo = (i: number): number => {
        const run = /[A-Za-z0-9_-]+/y;
        run.lastIndex = i;
        return run.test(s) ? run.lastIndex : i;
    };
    let out = '';
    let from = 0;
    for (let m = runs.exec(s); m; m = runs.exec(s)) {
        const end = runs.lastIndex;
        const start = JWT_START.exec(m[0]);
        if (!start || m[0].length - start.index < 7 || s[end] !== '.') continue;
        const second = runTo(end + 1);
        if (second - end < 5 || s[second] !== '.') continue;
        out += s.slice(from, m.index + start.index) + '[token]';
        from = runTo(second + 1);
        runs.lastIndex = from;
    }
    return out + s.slice(from);
}

/** Where the value starting at `at` ends: a quoted run, or a bare one; `at` itself when there is none. */
function oneValueEnd(s: string, at: number, cutOff: boolean): number {
    const quote = s[at];
    if (quote === '"' || quote === "'") {
        const close = s.indexOf(quote, at + 1);
        if (close !== -1) return close + 1;
        if (cutOff) return s.length; // its closing quote may be in what was cut away
    }
    const bare = /[^\s,;&})\]]+/y;
    bare.lastIndex = at;
    return bare.test(s) ? bare.lastIndex : at;
}

/** The same for a secret's value, which may carry its scheme: `Bearer abc`. */
function secretValueEnd(s: string, at: number, cutOff: boolean): number {
    const scheme = /(?:bearer|basic|token)\s+/iy;
    scheme.lastIndex = at;
    if (scheme.test(s)) {
        const end = oneValueEnd(s, scheme.lastIndex, cutOff);
        if (end > scheme.lastIndex) return end;
    }
    return oneValueEnd(s, at, cutOff);
}

/**
 * A secret-named key's value: `name=value`, `"name": "value"`, `name: Bearer value`. A value already reading [removed] is
 * left alone, so a second run (the server's, a read's) changes nothing.
 */
function dropSecretValues(s: string, cutOff: boolean): string {
    const names = /[A-Za-z0-9_.-]+/g;
    const separator = /["']?\s*[:=]\s*/y;
    let out = '';
    let from = 0;
    for (let m = names.exec(s); m; m = names.exec(s)) {
        separator.lastIndex = names.lastIndex;
        if (!separator.test(s) || !SECRET_NAME.test(m[0])) continue;
        const at = separator.lastIndex;
        if (s.slice(at, at + 9).toLowerCase() === '[removed]') continue;
        const end = secretValueEnd(s, at, cutOff);
        if (end === at) continue;
        out += s.slice(from, at) + '[removed]';
        from = end;
        names.lastIndex = end;
    }
    return out + s.slice(from);
}

/** A URL's (or a path's) query string and fragment: where a browser puts codes, states and tokens. */
function dropQueries(s: string): string {
    const pieces = /[^\s?#"'<>]+|[?#]|[\s"'<>]+/g;
    const rest = /[^\s"'<>]*/y;
    let out = '';
    let from = 0;
    let inPath = false;
    for (let m = pieces.exec(s); m; m = pieces.exec(s)) {
        if (m[0] !== '?' && m[0] !== '#') {
            inPath = m[0].includes('/');
        } else if (inPath) {
            out += s.slice(from, m.index);
            rest.lastIndex = m.index;
            rest.test(s);
            from = rest.lastIndex;
            pieces.lastIndex = from;
            inPath = false;
        }
    }
    return out + s.slice(from);
}

/** Emails: for each @, the run before it and the domain after it, to its last label that starts as a word. */
function dropEmails(s: string): string {
    const locals = /[A-Za-z0-9._%+-]+/g;
    let out = '';
    let from = 0;
    for (let m = locals.exec(s); m; m = locals.exec(s)) {
        const at = locals.lastIndex;
        if (s[at] !== '@') continue;
        const domain = /[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*/y;
        domain.lastIndex = at + 1;
        const labels = domain.exec(s)?.[0].split('.') ?? [];
        let end = domain.lastIndex;
        for (let i = labels.length - 1; i >= 1; i -= 1) {
            const start = end - labels[i].length;
            const word = /^[A-Za-z]{2,}/.exec(labels[i]);
            if (word) {
                out += s.slice(from, m.index) + '[email]';
                from = start + word[0].length;
                locals.lastIndex = from;
                break;
            }
            end = start - 1;
        }
    }
    return out + s.slice(from);
}

/**
 * What of a raw line the rules read: all of it, or its first ENVELOPE_RAW_LINE_MAX characters less the run the cut fell in (half
 * a token, an email or an id is not one to any rule), an ellipsis in its place.
 */
function boundedLine(raw: string): { text: string; cutOff: boolean } {
    if (raw.length <= ENVELOPE_RAW_LINE_MAX) return { text: raw, cutOff: false };
    let end = ENVELOPE_RAW_LINE_MAX;
    while (end > 0 && /\S/.test(raw[end - 1])) end -= 1;
    return { text: raw.slice(0, end) + '…', cutOff: true };
}

/**
 * One free-text line made safe to keep and to show: control characters out, a webhook URL, a JWT, an auth header's value, a
 * secret-named key's value, every query string and fragment, emails, uuids, long numbers and long opaque runs replaced, the
 * spaces collapsed, cut to `max` characters. The line is cut to its bound
 * before any rule reads it, and no rule reads a run twice. Run in the browser before the sheet shows a line and again on the server, which
 * never trusts the browser's run.
 */
export function scrubEnvelopeText(raw: string, max: number): string {
    const { text, cutOff } = boundedLine(String(raw));
    const plain = dropJwts(dropWebhooks(text.replace(CONTROL, ' ')));
    const paired = dropSecretValues(plain, cutOff).replace(AUTH_SCHEME, '$1 [removed]');
    const s = dropEmails(dropQueries(paired))
        .replace(UUID, '[id]')
        .replace(LONG_DIGITS, '[number]')
        .replace(OPAQUE, '[token]')
        .replace(/\s+/g, ' ')
        .trim();
    return cut(s, max).trim();
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, re: RegExp, max: number): string | null =>
    typeof v === 'string' && v.length > 0 && v.length <= max && re.test(v) ? v : null;
const int = (v: unknown, min: number, max: number): number | null =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null;

const VIEW_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const RECORD_RE = /^[A-Za-z0-9#][A-Za-z0-9 #:._-]*$/;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/;
const DEPLOY_RE = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;
const ZONE_RE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2}$/;
const PART_RE = /^[A-Za-z0-9][A-Za-z0-9 ._()/-]*$/;
/** An ISO instant as `toISOString` writes it, or as Postgres renders a timestamptz. */
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/;

/** A view key the envelope may name (the row's `screen`, at most 60). Whether the app has it is the server's question. */
export const isEnvelopeView = (v: unknown): v is string => str(v, VIEW_RE, 60) !== null;

/** What one envelope's free text may still cost, spent a line at a time. A line it cannot pay for is dropped unread. */
interface RawBudget { left: number }

function scrubWithin(budget: RawBudget, raw: string, max: number): string {
    budget.left -= Math.min(raw.length, ENVELOPE_RAW_LINE_MAX);
    return budget.left < 0 ? '' : scrubEnvelopeText(raw, max);
}

/** The newest `take` lines that say something, oldest first, read from the newest back. */
function textList(v: unknown, take: number, max: number, budget: RawBudget): string[] | null {
    if (!Array.isArray(v)) return null;
    const lines: string[] = [];
    for (let i = v.length - 1; i >= 0 && i >= v.length - ENVELOPE_RAW_LINES_MAX && lines.length < take; i -= 1) {
        const line = typeof v[i] === 'string' ? scrubWithin(budget, v[i] as string, max) : '';
        if (line !== '') lines.unshift(line);
    }
    return lines;
}

const LINE_READERS: { readonly [K in SupportEnvelopeLine]: (v: unknown, budget: RawBudget) => SupportEnvelope[K] } = {
    screen: (v) => {
        if (!isObj(v) || !isEnvelopeView(v.view)) return null;
        return { view: v.view, record: str(v.record, RECORD_RE, ENVELOPE_RECORD_MAX) };
    },
    build: (v) => {
        const version = isObj(v) ? str(v.version, VERSION_RE, ENVELOPE_VERSION_MAX) : null;
        return version === null || !isObj(v) ? null : { version, deploy: str(v.deploy, DEPLOY_RE, ENVELOPE_DEPLOY_MAX) };
    },
    when: (v) => {
        if (!isObj(v) || typeof v.at !== 'string' || !INSTANT_RE.test(v.at) || !Number.isFinite(Date.parse(v.at.replace(' ', 'T')))) return null;
        return { at: v.at, timeZone: str(v.timeZone, ZONE_RE, ENVELOPE_TIME_ZONE_MAX) };
    },
    running: (v) => {
        if (!isObj(v) || (v.app !== 'browser' && v.app !== 'installed')) return null;
        return { app: v.app, browser: str(v.browser, PART_RE, ENVELOPE_RUNNING_PART_MAX), os: str(v.os, PART_RE, ENVELOPE_RUNNING_PART_MAX) };
    },
    viewport: (v) => {
        if (!isObj(v)) return null;
        const width = int(v.width, 1, ENVELOPE_VIEWPORT_MAX);
        const height = int(v.height, 1, ENVELOPE_VIEWPORT_MAX);
        const zoom = int(v.zoom, ENVELOPE_ZOOM_MIN, ENVELOPE_ZOOM_MAX);
        return width === null || height === null || zoom === null ? null : { width, height, zoom };
    },
    role: (v, budget) => {
        if (!isObj(v) || typeof v.onDuty !== 'boolean') return null;
        const name = typeof v.name === 'string' ? scrubWithin(budget, v.name, ENVELOPE_ROLE_NAME_MAX) || null : null;
        const c = v.clearance;
        const level = isObj(c) ? int(c.level, 0, 1000) : null;
        const cName = isObj(c) && typeof c.name === 'string' ? scrubWithin(budget, c.name, ENVELOPE_ROLE_NAME_MAX) : '';
        return { name, clearance: level !== null && cName !== '' ? { level, name: cName } : null, onDuty: v.onDuty };
    },
    network: (v) => {
        if (!isObj(v) || typeof v.online !== 'boolean') return null;
        const rt = (SUPPORT_REALTIME_STATES as readonly unknown[]).includes(v.realtime) ? (v.realtime as SupportRealtimeState) : null;
        return { online: v.online, realtime: rt };
    },
    clicks: (v, budget) => textList(v, ENVELOPE_CLICKS_MAX, ENVELOPE_CLICK_MAX, budget),
    console: (v, budget) => textList(v, ENVELOPE_CONSOLE_MAX, ENVELOPE_CONSOLE_LINE_MAX, budget),
};

/** The reporter's IANA zone off an untrusted envelope's `when` line, or null. The instant beside it is the server's. */
export function envelopeTimeZone(raw: unknown): string | null {
    const when = isObj(raw) ? raw.when : null;
    return isObj(when) ? str(when.timeZone, ZONE_RE, ENVELOPE_TIME_ZONE_MAX) : null;
}

/** The struck lines of an untrusted envelope: known names only, each once, in the sheet's order. */
export function struckLinesOf(raw: unknown): SupportEnvelopeLine[] {
    const s = isObj(raw) && Array.isArray(raw.struck) ? raw.struck : [];
    return SUPPORT_ENVELOPE_LINES.filter((line) => s.includes(line));
}

/**
 * The allowlist rebuild: an untrusted object (the sheet's payload, or a stored row) to an envelope. Every line read by its own
 * reader; a struck line null whatever was sent for it. Never throws.
 */
export function pickEnvelope(raw: unknown): SupportEnvelope {
    const src = isObj(raw) ? raw : {};
    const struck = struckLinesOf(src);
    const budget: RawBudget = { left: ENVELOPE_RAW_MAX };
    const line = <K extends SupportEnvelopeLine>(k: K): SupportEnvelope[K] =>
        (struck.includes(k) ? null : LINE_READERS[k](src[k], budget)) as SupportEnvelope[K];
    return {
        screen: line('screen'), build: line('build'), when: line('when'), running: line('running'), viewport: line('viewport'),
        role: line('role'), network: line('network'), clicks: line('clicks'), console: line('console'), struck,
    };
}

/**
 * An upper bound on the bytes Postgres stores for this envelope as text (046's CHECK: octet_length(envelope::text) <= 8192).
 * jsonb's text adds a space after every colon and comma, so each is counted twice.
 */
export function envelopeStoredBytes(e: SupportEnvelope): number {
    const json = JSON.stringify(e);
    const separators = (json.match(/[:,]/g) ?? []).length;
    return new TextEncoder().encode(json).length + separators;
}
