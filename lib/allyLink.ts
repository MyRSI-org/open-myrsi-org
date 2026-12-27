// What a self-hosted server and myrsi.org say to each other about alliances: the signed text, the limits, the codes, and the shape of a
// call, an answer and a question. Both editions carry this file unchanged, so what one builds the other can read. IMPORTS NOTHING, on
// purpose: hashing and signing stay with each caller (lib/allyLinkCheck.ts), and tests/allyLink.test.ts pins fixed values both must
// meet.
//
// It reads shapes and lengths. Words are cleaned by whoever files them, and an intelligence record or a plan is read field by field
// by the module that takes it: here they are only counted.

/** The first line of a signed exchange, and the mark its answer carries. */
export const ALLY_PROTOCOL = 'myrsi-link-ally-v1';
/** The same for a question, which files nothing. */
export const LOOK_PROTOCOL = 'myrsi-link-look-v1';
export const ALLY_VERSION = 1;

/** On the platform's apex and nowhere else. Both are POST. */
export const ALLY_PATHS = { ally: '/api/link/ally', look: '/api/link/look' } as const;
export type AllyAct = keyof typeof ALLY_PATHS;

export const ALLY_LIMITS = {
    /** The most a server's clock may differ from the platform's. */
    clockMs: 5 * 60_000,
    callBytes: 256 * 1024,
    lookBytes: 4 * 1024,
    answerBytes: 768 * 1024,
    /** What a sender puts in one message at most; the rest waits for the next. A call's lists may leave less: itemBytesLeft. */
    itemBytes: 200 * 1024,
    items: 500,
    /** Live alliances and requests of a server, and self-hosted allies of an org. */
    pairs: 100,
    /** The list: the live ones, and those ended within 90 days. */
    roll: 1_000,
    nameChars: 80,
    askChars: 500,
    sayChars: 4_000,
    /** What an ally may have, in all three kinds together. */
    records: 2_000,
    recordsAtOnce: 100,
    ops: 50,
    people: 200,
    trades: 200,
    listings: 50,
    /** How deep a record, a plan or a stage may be nested. */
    depth: 32,
} as const;

/**
 * Every refusal. A door answers one with its status; an item is refused with one inside an answer. `unknown` alone is a 403: an unknown
 * server and a bad signature read alike.
 */
export const ALLY_CODES = {
    // A door's
    unknown: 403, clock: 400, slow_down: 429, closed: 503, paused: 409, busy: 503, update: 400, shape: 400, too_large: 413, try_again: 503,
    // An item's: a kind this side does not know, no such alliance, one in another state, too much of it, or a name that is not taken
    newer: 422, gone: 422, state: 422, full: 422, name: 422,
    // A request's: no such code; the account needs an approved card; the day's; asked within 30 days; the other side asked first
    code: 422, card: 422, too_many: 422, soon: 422, crossed: 422,
} as const;
export type AllyCode = keyof typeof ALLY_CODES;

/**
 * Why nothing passes for a server: its account, another copy of it, the platform's own pause, or `replaces`: it lists alliances of another
 * server of its account, and waits until the account says on myrsi.org whether it replaces that one. It changes nothing of its own meanwhile.
 */
export const ALLY_PAUSES = ['account', 'two_copies', 'master_control', 'replaces'] as const;
export type AllyPause = (typeof ALLY_PAUSES)[number];

export interface AllySignedParts {
    act: AllyAct;
    /** The platform's configured base domain, never a Host header. */
    baseDomain: string;
    id: string;
    time: number;
    bodySha256: string;
}

/** Exactly what is signed, as UTF-8 text with no newline at the end. */
export function allySignedText({ act, baseDomain, id, time, bodySha256 }: AllySignedParts): string {
    return [act === 'ally' ? ALLY_PROTOCOL : LOOK_PROTOCOL, 'POST', ALLY_PATHS[act], baseDomain, id, String(time), bodySha256].join('\n');
}

// ── Shapes ───────────────────────────────────────────────────────────────────────────────────────────────────────────

type Check<T> = (v: unknown) => v is T;
type Of<S> = { [K in keyof S]: S[K] extends Check<infer T> ? T : never };
type Shape = Record<string, Check<unknown>>;

const INT_MAX = 2_147_483_647;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX = /^[0-9a-f]{64}$/;
const CODE = /^[A-Za-z0-9_-]{43}$/;
/** Half of a character that needs two: like a zero character, text no column takes. */
const HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** Text a column takes. */
const plain = (v: string): boolean => !v.includes('\0') && !HALF.test(v);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const flag = (v: unknown): v is boolean => typeof v === 'boolean';
const id = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const hash = (v: unknown): v is string => typeof v === 'string' && HEX.test(v);
const inviteCode = (v: unknown): v is string => typeof v === 'string' && CODE.test(v);
const whole = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const int = (max = INT_MAX, min = 0): Check<number> => (v): v is number => whole(v) && v >= min && v <= max;
const text = (max: number, min = 1): Check<string> => (v): v is string => typeof v === 'string' && v.length >= min && v.length <= max && plain(v);
const maybe = <T>(check: Check<T>): Check<T | null> => (v): v is T | null => v === null || check(v);
const some = <T>(check: Check<T>, max: number): Check<T[]> => (v): v is T[] => Array.isArray(v) && v.length <= max && v.every((x) => check(x));
const one = <const T extends readonly string[]>(...of: T): Check<T[number]> => (v): v is T[number] => typeof v === 'string' && of.includes(v);
const always = (v: unknown): v is true => v === true;
/** Exactly these fields. One with nothing in it travels as null. */
const only = <S extends Shape>(shape: S): Check<Of<S>> => (v): v is Of<S> => isRecord(v) && Object.keys(v).length === Object.keys(shape).length
    && Object.entries(shape).every(([k, check]) => Object.prototype.hasOwnProperty.call(v, k) && check(v[k]));
const unique = (ids: readonly unknown[]): boolean => new Set(ids).size === ids.length;
/** A list that names nothing twice: what is filed from it has one row for each. */
const once = <T>(check: Check<T>, max: number, by: (v: T) => unknown = (v) => v): Check<T[]> => (v): v is T[] => some(check, max)(v) && unique(v.map(by));
/** A record that is read field by field elsewhere: here, only one that can be stored and written out again. Walked without recursion. */
const free = (v: unknown): v is Record<string, unknown> => {
    if (!isRecord(v)) return false;
    let level: unknown[] = [v];
    for (let deep = 0; level.length > 0; deep++) {
        if (deep >= ALLY_LIMITS.depth) return false;
        const next: unknown[] = [];
        for (const x of level) {
            if (!Array.isArray(x) && !Object.keys(x as object).every(plain)) return false;
            for (const y of Array.isArray(x) ? x : Object.values(x as object)) {
                if (typeof y === 'string' ? !plain(y) : typeof y === 'number' && !Number.isFinite(y)) return false;
                if (typeof y === 'object' && y !== null) next.push(y);
            }
        }
        level = next;
    }
    return true;
};

const idLists = only({ reports: once(id, ALLY_LIMITS.records), warrants: once(id, ALLY_LIMITS.records), bulletins: once(id, ALLY_LIMITS.records) });
const records = only({ reports: some(free, ALLY_LIMITS.recordsAtOnce), warrants: some(free, ALLY_LIMITS.recordsAtOnce), bulletins: some(free, ALLY_LIMITS.recordsAtOnce) });
const ofAll = <T>(check: Check<{ reports: T[]; warrants: T[]; bulletins: T[] }>, max: number) => (v: unknown): v is { reports: T[]; warrants: T[]; bulletins: T[] } =>
    check(v) && v.reports.length + v.warrants.length + v.bulletins.length <= max;

/** The answers a person gives to an operation. */
export const ALLY_OP_ANSWERS = ['Accepted', 'Tentative', 'Declined'] as const;
const version = int(INT_MAX, 1);
const level = int(1_000);
const name = text(ALLY_LIMITS.nameChars);
/** The last millisecond a date is written with four digits of year, which every database and every Date takes. */
const time = int(253_402_300_799_999);

/** Alliances. Every one names its pair. */
const PAIR_ITEMS = {
    /** A request: `to` an org, or by a `code` it gave out. */
    ask: { pair: id, to: maybe(id), code: maybe(inviteCode), name, message: maybe(text(ALLY_LIMITS.askChars)) },
    answer: { pair: id, yes: flag },
    /** An alliance ends or a request is withdrawn. */
    end: { pair: id, take_back: flag },
    /** Hosted's side alone: a server says this of itself in its card. */
    card: { pair: id, name, code: maybe(text(10)), description: maybe(text(300)), focus: some(text(40), 3), rsi: maybe(text(10)), discord: maybe(text(32)), web: maybe(text(300)) },
    /** The whole of what the sender shares now. `hash` is the sender's own and is only ever compared. */
    share: {
        pair: id, version, hash, reports: flag, advisories: flag, bulletins: flag, places: flag, operations: flag, trade: flag, upTo: level,
        levels: once(only({ n: level, name: text(60) }), 20, (l) => l.n),
    },
    say: { pair: id, id, by: name, text: text(ALLY_LIMITS.sayChars), at: time },
    /** Every record the receiver may have now. Without `complete` it closes nothing. */
    list: { pair: id, complete: always, records: ofAll(idLists, ALLY_LIMITS.records) },
    want: { pair: id, records: ofAll(idLists, ALLY_LIMITS.recordsAtOnce), ops: once(id, ALLY_LIMITS.ops) },
    /** The records asked for, in the shapes both editions' feeds serve. */
    intel: { pair: id, records: ofAll(records, ALLY_LIMITS.recordsAtOnce) },
    /** Every operation of the sender's that the receiver is invited to. */
    ops: { pair: id, ops: once(only({ op: id, version }), ALLY_LIMITS.ops, (o) => o.op) },
    op: { pair: id, op: id, version, snapshot: free },
    op_answer: { pair: id, op: id, yes: flag },
    op_people: {
        pair: id, op: id,
        people: once(only({ ref: hash, name, ship: maybe(text(80)), answer: one(...ALLY_OP_ANSWERS), ready: flag }), ALLY_LIMITS.people, (p) => p.ref),
    },
} satisfies Record<string, Shape>;

const side = one('buyer', 'seller');
const fact = only({ stage: maybe(int(12)), side, fact: text(40), terms: maybe(hash), at: time, by: maybe(name) });
const facts = { trade: id, facts: some(fact, 40) };
/** `what` is the listing's own kind: an item's `kind` says which item it is. */
const listingWords = { what: text(40), type: text(40), title: text(200), quantity: int() };

/** The Marketplace. In the shape from the start so its release needs no new version; until then each is answered `newer`. */
const TRADE_ITEMS = {
    listing: { id, version, reach: text(20), ...listingWords, description: maybe(text(4_000)), price: int(Number.MAX_SAFE_INTEGER), category: maybe(text(80)), place: maybe(text(200)), tags: some(text(40), 20), ends: maybe(time) },
    listing_gone: { id },
    listing_state: { id, state: one('shown', 'waiting_review', 'taken_down', 'refused'), code: maybe(text(40)) },
    offer: { ref: id, listing: id, quantity: int(INT_MAX, 1), total: int(Number.MAX_SAFE_INTEGER), stages: some(free, 12), message: maybe(text(2_000)) },
    move: { trade: id, fact: text(40), stage: maybe(int(12)), terms: maybe(hash), from: maybe(text(40)), reason: maybe(text(250)) },
    terms: {
        id, ref: maybe(id), you: side, offered_by: side, listing: maybe(id), ...listingWords, them: only({ name, code: maybe(text(10)) }), total: int(Number.MAX_SAFE_INTEGER),
        note: maybe(text(2_000)), stages: some(free, 12), hash,
    },
    facts,
    facts_back: facts,
    trade_gone: { id },
    trade_say: { id, trade: id, by: name, text: text(2_000) },
    trade_rate: { trade: id, stars: int(5, 1), words: maybe(text(500)) },
    trade_report: { listing: maybe(id), trade: maybe(id), reason: text(40), details: maybe(text(1_000)) },
} satisfies Record<string, Shape>;

const ITEMS = { ...PAIR_ITEMS, ...TRADE_ITEMS };
type Items = typeof ITEMS;
export type AllyKind = keyof Items;
export type TradeKind = keyof typeof TRADE_ITEMS;
export const ALLY_KINDS = Object.keys(ITEMS) as AllyKind[];
export const TRADE_KINDS = Object.keys(TRADE_ITEMS) as TradeKind[];
/** One thing said. `n` is the sender's own number for it, by which the answer names it. */
export type ItemOf<K extends AllyKind> = K extends AllyKind ? { n: number; kind: K } & Of<Items[K]> : never;
export type AllyItem = ItemOf<AllyKind>;
/** An item as it was read. One of a kind or a shape this side does not know is refused alone, never with the rest. */
export type ReadItem = { n: number; item: AllyItem } | { n: number; refused: 'newer' | 'shape' };

const kindOf = (kind: unknown): AllyKind | null => (typeof kind === 'string' && Object.prototype.hasOwnProperty.call(ITEMS, kind) ? kind as AllyKind : null);

function readItem(raw: unknown): ReadItem | null {
    if (!isRecord(raw) || !whole(raw.n) || typeof raw.kind !== 'string') return null;
    const { n, kind: said, ...fields } = raw;
    const kind = kindOf(said);
    if (!kind) return { n, refused: 'newer' };
    if (!only(ITEMS[kind] as Shape)(fields)) return { n, refused: 'shape' };
    if (kind === 'ask' && (fields.to === null) === (fields.code === null)) return { n, refused: 'shape' };
    return { n, item: raw as unknown as AllyItem };
}

function readItems(raw: unknown): ReadItem[] | null {
    if (!Array.isArray(raw) || raw.length > ALLY_LIMITS.items) return null;
    const items = raw.map(readItem);
    if (!items.every((i): i is ReadItem => i !== null) || !unique(items.map((i) => i.n))) return null;
    return items;
}

// ── The list of alliances ────────────────────────────────────────────────────────────────────────────────────────────

/** How a side sees a pair. `answering`: active, and this side's own yes has not been confirmed yet. */
export const ROLL_STATES = ['asked_by_us', 'asked_by_them', 'active', 'answering'] as const;
export type RollState = (typeof ROLL_STATES)[number];
/** [pair, state, the sender's share's version, its hash, the version it holds of the receiver's, that one's hash] */
export type RollEntry = [string, RollState, number, string | null, number, string | null] | [string, 'ended'];
/** [trade, how many facts, their hash] and [listing, version]. */
export type TradeRollEntry = [string, number, string];
export type ListingRollEntry = [string, number];

const tuple = <T extends unknown[]>(...of: { [K in keyof T]: Check<T[K]> }): Check<T> => (v): v is T => Array.isArray(v) && v.length === of.length && of.every((check, i) => check(v[i]));
const liveEntry = tuple(id, one(...ROLL_STATES), int(), maybe(hash), int(), maybe(hash));
const endedEntry = tuple(id, one('ended'));
const rollEntry: Check<RollEntry> = (v): v is RollEntry => endedEntry(v) || liveEntry(v);
const tradeEntry: Check<TradeRollEntry> = tuple(id, int(1_000), hash);
const listingEntry: Check<ListingRollEntry> = tuple(id, version);
const roll = <T extends readonly [string, ...unknown[]]>(check: Check<T>, max: number): Check<T[]> => once(check, max, (e) => e[0]);
const rolls = { roll: roll(rollEntry, ALLY_LIMITS.roll), trades: roll(tradeEntry, ALLY_LIMITS.trades), listings: roll(listingEntry, ALLY_LIMITS.listings) };

// ── The call and its answer ──────────────────────────────────────────────────────────────────────────────────────────

export interface AllyCall {
    v: typeof ALLY_VERSION;
    /** The server's release, for the operator. */
    edition: string;
    /** The kinds it can file. Nothing else is sent to it. */
    takes: string[];
    /** The newest ticket it was given; null on its first call. */
    ticket: string | null;
    /** Its database was restored since its last call. */
    restored: boolean;
    roll: RollEntry[];
    trades: TradeRollEntry[];
    listings: ListingRollEntry[];
    items: ReadItem[];
}
/** What a caller builds: an AllyCall whose items are plain. */
export type AllyCallBody = Omit<AllyCall, 'items'> & { items: AllyItem[] };

/** How many bytes of items still fit in this call: its lists ride on every one. An item costs its JSON in UTF-8, and 1 for its comma. */
export function itemBytesLeft(call: Omit<AllyCallBody, 'items'>): number {
    const rest = new TextEncoder().encode(JSON.stringify({ ...call, items: [] })).length;
    return Math.max(0, Math.min(ALLY_LIMITS.itemBytes, ALLY_LIMITS.callBytes - rest));
}

const CALL = { edition: text(20), takes: some(text(20), 60), ticket: maybe(hash), restored: flag, ...rolls };

/** A body this file cannot take: its version is another one, or it is not the shape. */
export type AllyBodyRefusal = 'update' | 'shape';

function versionOf(body: unknown): AllyBodyRefusal | null {
    if (!isRecord(body) || typeof body.v !== 'number') return 'shape';
    return body.v === ALLY_VERSION ? null : 'update';
}

export function readAllyCall(body: unknown): AllyCall | AllyBodyRefusal {
    const refused = versionOf(body);
    if (refused || !isRecord(body)) return refused ?? 'shape';
    const { v: _v, items: raw, ...rest } = body;
    const items = readItems(raw);
    const call = only(CALL);
    if (!items || !call(rest)) return 'shape';
    return { v: ALLY_VERSION, ...rest, items };
}

/** What became of one item: filed (null) or refused. `pair` with `crossed`: the request that stands. An item not named was not reached: send it again. */
export type TookEntry = [n: number, refused: AllyCode | null] | [n: number, refused: 'crossed', pair: string];

export type AllyAnswer =
    | {
        ally: typeof ALLY_PROTOCOL; ok: true; ticket: string; took: TookEntry[]; items: ReadItem[]; roll: RollEntry[]; trades: TradeRollEntry[]; listings: ListingRollEntry[];
        /** More waits: call again at once. */
        more: boolean;
        /** How long to wait before the next call, in ms. */
        next: number;
        /** The number of the hold every active alliance is under, until the server has heard of it. One it has not seen holds its own side; it never repeats. */
        hold: number | null;
    }
    | { ally: typeof ALLY_PROTOCOL; ok: false; code: AllyCode; paused?: AllyPause };

const codeOf = (v: unknown): v is AllyCode => typeof v === 'string' && Object.prototype.hasOwnProperty.call(ALLY_CODES, v);
const tookEntry: Check<TookEntry> = (v): v is TookEntry => tuple(whole as Check<number>, maybe(codeOf))(v) || tuple(whole as Check<number>, one('crossed'), id)(v);
const ANSWER = { ticket: hash, took: some(tookEntry, ALLY_LIMITS.items), ...rolls, more: flag, next: int(24 * 60 * 60_000), hold: maybe(int(Number.MAX_SAFE_INTEGER)) };

/** An answer of ours, from parsed JSON; null for anything else (a page, a proxy's words, another service). */
export function readAllyAnswer(raw: unknown): AllyAnswer | null {
    if (!isRecord(raw) || raw.ally !== ALLY_PROTOCOL) return null;
    if (raw.ok === false) {
        const paused = ALLY_PAUSES.find((p) => p === raw.paused);
        return codeOf(raw.code) ? { ally: ALLY_PROTOCOL, ok: false, code: raw.code, ...(paused ? { paused } : {}) } : null;
    }
    const { ally: _ally, ok, items: said, ...rest } = raw;
    const items = readItems(said);
    const answer = only(ANSWER);
    return ok === true && items && answer(rest) ? { ally: ALLY_PROTOCOL, ok: true, ...rest, items } : null;
}

// ── A question ───────────────────────────────────────────────────────────────────────────────────────────────────────

const QUESTIONS = {
    /** Orgs on myrsi.org by name, a page at a time; `after` is the page before's own mark. */
    find: { words: text(80, 0), after: maybe(text(200)) },
} satisfies Record<string, Shape>;
export type LookQuestion = { [K in keyof typeof QUESTIONS]: { v: typeof ALLY_VERSION; ask: K } & Of<(typeof QUESTIONS)[K]> }[keyof typeof QUESTIONS];

/** A question of a kind this side does not know is `update`, like a version: it is always the older side that lacks one. */
export function readLookQuestion(body: unknown): LookQuestion | AllyBodyRefusal {
    const refused = versionOf(body);
    if (refused || !isRecord(body)) return refused ?? 'shape';
    const { v: _v, ask, ...rest } = body;
    if (typeof ask !== 'string') return 'shape';
    if (!Object.prototype.hasOwnProperty.call(QUESTIONS, ask)) return 'update';
    return only(QUESTIONS[ask as keyof typeof QUESTIONS])(rest) ? { v: ALLY_VERSION, ask: ask as 'find', ...rest } : 'shape';
}

// ── The share ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What one side shares. `words` are the reports' own (watch, caution, hostile) and never travel: they only make a change a new version. */
export interface AllyShare {
    reports: boolean; advisories: boolean; bulletins: boolean; places: boolean; operations: boolean; trade: boolean;
    upTo: number;
    words: readonly string[];
}

/** The text a share's hash is made of. 078's private.outside_share_stamp builds the same (the lane's prove078 holds them equal). */
export function allyShareText(s: AllyShare): string {
    const words = [...s.words].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(',');
    return ['myrsi-share-v1', `reports:${+s.reports}`, `advisories:${+s.advisories}`, `bulletins:${+s.bulletins}`, `places:${+s.places}`, `operations:${+s.operations}`,
        `trade:${+s.trade}`, `upTo:${s.upTo}`, `words:${words}`].join('\n');
}
