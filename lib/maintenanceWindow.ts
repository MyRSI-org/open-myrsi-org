/**
 * The maintenance window: what the stored object means, which phase the platform is in, what a stranger may be told
 * about it, and the words of a refusal.
 *
 * NO IMPORTS, on purpose. The browser program imports this file (the strips and the closed page draw what it says), so
 * one import of server code here would drag the server tree into the 4 GB build's browser check. The word limits below
 * therefore repeat the composer's (lib/platformNotices.ts, which imports); tests/maintenancePhase.test.ts holds the
 * two together by running the same drafts through both.
 *
 * The clock can begin a pause and a close and it can never end one: only Open up (or Cancel before the close) removes a
 * window. The server's clock decides; the browser's flips a strip for display and nothing else.
 */

/** none, announced (the heads-up), paused (saves refused), closed (everyone held but the operator). */
export type MaintenancePhase = 'none' | 'announced' | 'paused' | 'closed';
export type MaintenanceScope = 'tenants_only' | 'platform_wide';

const DAY_MS = 86_400_000;
/** A window longer than a week is not a window: lib/platformNotices.ts MAINTENANCE_WINDOW_MAX_MS. */
export const WINDOW_SPAN_MAX_MS = 7 * DAY_MS;
/** The pause starts at most this long before the close. */
export const PAUSE_LEAD_MAX_MS = DAY_MS;
/** lib/platformNotices.ts NOTICE_TITLE_MAX. */
export const WINDOW_TITLE_MAX = 140;
/** lib/platformNotices.ts STILL_WORKS_MAX. */
export const WINDOW_STILL_WORKS_MAX = 400;
/** An operator's update line. */
export const WINDOW_UPDATE_MAX = 280;

export interface MaintenanceWindowUpdate { words: string; at: string; next_at: string | null }

/**
 * `platform_settings.maintenance_window`. The notice's title and still-works words are kept on it: the closed page has
 * to load from the settings read alone while the database moves, so it cannot go to the notices table for them.
 * `created_by` and every id here stay with the operator; publicWindow is what leaves.
 */
export interface MaintenanceWindow {
    v: 1;
    id: string;
    rev: number;
    notice_id: string | null;
    scope: MaintenanceScope;
    pause_at: string | null;
    close_at: string;
    expected_end: string;
    first_expected_end: string;
    paused_at: string | null;
    closed_at: string | null;
    title: string;
    still_works: string;
    update: MaintenanceWindowUpdate | null;
    created_at: string | null;
    created_by: string | null;
}

/** The settings keys a phase is decided from. PlatformSettings satisfies this; so does a test's plain object. */
export interface MaintenanceFacts {
    maintenance_mode?: unknown;
    maintenance_scope?: unknown;
    maintenance_message?: unknown;
    maintenance_window?: unknown;
}

/** What anyone may be told about a window, signed in or not. Never an id or who made it. */
export interface PublicMaintenanceWindow {
    phase: MaintenancePhase;
    pauseAt: string | null;
    closeAt: string;
    expectedEnd: string;
    firstExpectedEnd: string;
    title: string;
    stillWorks: string;
    update: { words: string; at: string; nextAt: string | null } | null;
    reference: string;
}

const isInstant = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
const instantOrNull = (v: unknown): string | null => (isInstant(v) ? v : null);
const stringOrNull = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/**
 * The stored window, rebuilt key by key so nothing unknown travels; null when there is none or it cannot be read. The
 * one writer (the operator's actions, through cleanWindowDraft) cannot store an unreadable one, so only a hand edit
 * gets here: lib/db/platform.ts logs it, and maintenance_mode stays the way to close by hand.
 */
export function readStoredWindow(raw: unknown): MaintenanceWindow | null {
    if (!raw || typeof raw !== 'object') return null;
    const w = raw as Record<string, unknown>;
    if (w.v !== 1 || typeof w.id !== 'string' || typeof w.rev !== 'number') return null;
    if (w.scope !== 'tenants_only' && w.scope !== 'platform_wide') return null;
    if (!isInstant(w.close_at) || !isInstant(w.expected_end)) return null;
    if (typeof w.title !== 'string' || typeof w.still_works !== 'string') return null;
    const u = w.update as Record<string, unknown> | null | undefined;
    const update: MaintenanceWindowUpdate | null = u && typeof u === 'object' && typeof u.words === 'string' && isInstant(u.at)
        ? { words: u.words, at: u.at, next_at: instantOrNull(u.next_at) }
        : null;
    return {
        v: 1,
        id: w.id,
        rev: w.rev,
        notice_id: stringOrNull(w.notice_id),
        scope: w.scope,
        pause_at: instantOrNull(w.pause_at),
        close_at: w.close_at,
        expected_end: w.expected_end,
        first_expected_end: instantOrNull(w.first_expected_end) ?? w.expected_end,
        paused_at: instantOrNull(w.paused_at),
        closed_at: instantOrNull(w.closed_at),
        title: w.title,
        still_works: w.still_works,
        update,
        created_at: instantOrNull(w.created_at),
        created_by: stringOrNull(w.created_by),
    };
}

/**
 * The phase. `maintenance_mode === true` is closed whatever else is stored (a bare close, or a window closed by hand);
 * after that the window's marks and its times, each at the instant itself: at close_at it IS closed.
 */
export function maintenancePhase(facts: MaintenanceFacts | null | undefined, nowMs: number): MaintenancePhase {
    if (facts?.maintenance_mode === true) return 'closed';
    const w = readStoredWindow(facts?.maintenance_window);
    if (!w) return 'none';
    if (w.closed_at || nowMs >= Date.parse(w.close_at)) return 'closed';
    if (w.paused_at || (w.pause_at && nowMs >= Date.parse(w.pause_at))) return 'paused';
    return 'announced';
}

/** Who a close covers: the window's own scope, or a bare close's setting. Tenants always; platform_wide adds the rest. */
export function maintenanceScopeOf(facts: MaintenanceFacts | null | undefined): MaintenanceScope {
    const w = readStoredWindow(facts?.maintenance_window);
    if (w) return w.scope;
    return facts?.maintenance_scope === 'platform_wide' ? 'platform_wide' : 'tenants_only';
}

const pad = (n: number): string => String(n).padStart(2, '0');
const dateDigits = (d: Date): string => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;

/** A window's reference, from the close: MNT-yyyymmdd (UTC). */
export function maintenanceReference(closeAt: string | number): string {
    return `MNT-${dateDigits(new Date(closeAt))}`;
}

/** An outage's reference, from when this server first saw the failure: INC-yyyymmdd-hhmm (UTC). */
export function outageReference(since: string | number): string {
    const d = new Date(since);
    return `INC-${dateDigits(d)}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
}

/** The public projection: a rebuild, so a key added to the stored object does not leave by default. */
export function publicWindow(facts: MaintenanceFacts | null | undefined, nowMs: number): PublicMaintenanceWindow | null {
    const w = readStoredWindow(facts?.maintenance_window);
    if (!w) return null;
    const closeAt = w.closed_at ?? w.close_at;
    return {
        phase: maintenancePhase(facts, nowMs),
        pauseAt: w.paused_at ?? w.pause_at,
        closeAt,
        expectedEnd: w.expected_end,
        firstExpectedEnd: w.first_expected_end,
        title: w.title,
        stillWorks: w.still_works,
        update: w.update ? { words: w.update.words, at: w.update.at, nextAt: w.update.next_at } : null,
        reference: maintenanceReference(closeAt),
    };
}

/** The heartbeat's maintenance_stamp: the window's rev and the phase. Null when there is nothing to know. */
export function maintenanceStamp(facts: MaintenanceFacts | null | undefined, nowMs: number): string | null {
    const phase = maintenancePhase(facts, nowMs);
    if (phase === 'none') return null;
    return `${readStoredWindow(facts?.maintenance_window)?.rev ?? 0}:${phase}`;
}

/** Resolves as `work` does, or rejects after `ms`, for the few reads a close must not wait on. The timer never outlives the answer. */
export async function withinMs<T>(work: PromiseLike<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            work,
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms); }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

// ── The refusals ───────────────────────────────────────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "02:00 UTC", with the date when it is more than a day away. */
export function utcClock(at: string, nowMs: number): string {
    const ms = Date.parse(at);
    const d = new Date(ms);
    const clock = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
    return Math.abs(ms - nowMs) > DAY_MS ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${clock}` : clock;
}

export interface MaintenanceRefusal {
    success: false;
    code: 'PLATFORM_CLOSED' | 'PLATFORM_PAUSED';
    message: string;
    window: PublicMaintenanceWindow | null;
}

const BARE_CLOSE_WORDS = 'MyRSI is closed for maintenance. Please try again later.';

/**
 * The operator's words off a bare close's refusal (the browser's side of closedRefusal): the message as written, or null
 * when the refusal carried only the stock line (no words were stored), which the closed page already says in its heading.
 */
export function bareCloseWordsOf(message: unknown): string | null {
    const words = typeof message === 'string' ? message.trim() : '';
    return words === '' || words === BARE_CLOSE_WORDS ? null : words;
}

/** 503 PLATFORM_CLOSED. A window says when; a bare close says the operator's words, and never a time it was not given. */
export function closedRefusal(facts: MaintenanceFacts | null | undefined, nowMs: number): MaintenanceRefusal {
    const window = publicWindow(facts, nowMs);
    let message: string;
    if (!window) {
        const words = typeof facts?.maintenance_message === 'string' ? facts.maintenance_message.trim() : '';
        message = words || BARE_CLOSE_WORDS;
    } else if (nowMs >= Date.parse(window.expectedEnd)) {
        message = 'MyRSI is closed for maintenance. Past the expected end. Still working. Nothing was saved.';
    } else {
        message = `MyRSI is closed for maintenance until about ${utcClock(window.expectedEnd, nowMs)}. Nothing was saved.`;
    }
    return { success: false, code: 'PLATFORM_CLOSED', message, window };
}

/** 403 PLATFORM_PAUSED. The time is the close's, as drawn on 2b ("until the window opens at 02:00 UTC"). */
export function pausedRefusal(facts: MaintenanceFacts | null | undefined, nowMs: number): MaintenanceRefusal {
    const window = publicWindow(facts, nowMs);
    const until = window ? ` until ${utcClock(window.closeAt, nowMs)}` : '';
    return { success: false, code: 'PLATFORM_PAUSED', message: `Saving is paused for maintenance${until}. Nothing was saved.`, window };
}

// ── Scheduling: the draft ──────────────────────────────────────────────────────────────────

export const WINDOW_DRAFT_WORDS = {
    badDate: 'Pick a real date and time.',
    closeMissing: 'Set when the platform closes.',
    closePast: 'The close has to be in the future.',
    endMissing: 'Set when you expect it to be back.',
    endOrder: 'The expected end has to be after the close.',
    endLong: 'Keep the window under 7 days.',
    pausePast: 'The pause cannot start in the past.',
    pauseOrder: 'The pause has to start before the close.',
    pauseLead: 'Start the pause at most 24 hours before the close.',
    scope: 'Pick who this closes.',
    titleMissing: "Add what's happening.",
    stillWorksMissing: 'Add what still works.',
    hidden: 'It has a hidden character. Type it again.',
    tooLong: (max: number) => `Keep it to ${max} characters.`,
} as const;

export type WindowDraftField = 'scope' | 'pause_at' | 'close_at' | 'expected_end' | 'title' | 'still_works';
export interface WindowDraftError { field: WindowDraftField; message: string }
export interface CleanWindowDraft {
    scope: MaintenanceScope;
    pause_at: string | null;
    close_at: string;
    expected_end: string;
    title: string;
    still_works: string;
}
export type WindowDraftResult = { ok: true; draft: CleanWindowDraft } | { ok: false; errors: WindowDraftError[] };

// The composer's rule (lib/platformNotices.ts).
// eslint-disable-next-line no-control-regex -- control characters are exactly what this refuses
const HIDDEN = /[\u0000-\u001f\u007f-\u009f]|[\uD800-\uDFFF]/u;

function oneLine(raw: unknown, max: number, missing: string): { ok: true; value: string } | { ok: false; message: string } {
    const value = typeof raw === 'string' ? raw.replace(/\s+/gu, ' ').trim() : '';
    if (value === '') return { ok: false, message: missing };
    if (HIDDEN.test(value)) return { ok: false, message: WINDOW_DRAFT_WORDS.hidden };
    if ([...value].length > max) return { ok: false, message: WINDOW_DRAFT_WORDS.tooLong(max) };
    return { ok: true, value };
}

function instantField(raw: unknown): { ms: number; iso: string } | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string') return 'bad';
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? { ms, iso: new Date(ms).toISOString() } : 'bad';
}

const own = (raw: unknown, key: string): unknown =>
    raw !== null && typeof raw === 'object' && Object.hasOwn(raw, key) ? (raw as Record<string, unknown>)[key] : undefined;

/**
 * What Schedule may store, built from an allowlist with words for each refusal (it refuses, it never trims a word or
 * moves a time). A blank scope is platform-wide, as the composer defaults it: a database move with the portal writing
 * is the risk, so the wider close is the one you get without choosing.
 */
export function cleanWindowDraft(raw: unknown, nowMs: number): WindowDraftResult {
    const errors: WindowDraftError[] = [];
    const fail = (field: WindowDraftField, message: string): void => { errors.push({ field, message }); };

    const rawScope = own(raw, 'scope');
    let scope: MaintenanceScope = 'platform_wide';
    if (rawScope === 'tenants_only' || rawScope === 'platform_wide') scope = rawScope;
    else if (rawScope !== undefined && rawScope !== null && rawScope !== '') fail('scope', WINDOW_DRAFT_WORDS.scope);

    const close = instantField(own(raw, 'close_at'));
    if (close === 'bad') fail('close_at', WINDOW_DRAFT_WORDS.badDate);
    else if (close === null) fail('close_at', WINDOW_DRAFT_WORDS.closeMissing);
    else if (close.ms <= nowMs) fail('close_at', WINDOW_DRAFT_WORDS.closePast);
    const closeMs = close !== 'bad' && close !== null ? close.ms : null;

    const end = instantField(own(raw, 'expected_end'));
    if (end === 'bad') fail('expected_end', WINDOW_DRAFT_WORDS.badDate);
    else if (end === null) fail('expected_end', WINDOW_DRAFT_WORDS.endMissing);
    else if (closeMs !== null && end.ms <= closeMs) fail('expected_end', WINDOW_DRAFT_WORDS.endOrder);
    else if (closeMs !== null && end.ms - closeMs > WINDOW_SPAN_MAX_MS) fail('expected_end', WINDOW_DRAFT_WORDS.endLong);

    const pause = instantField(own(raw, 'pause_at'));
    if (pause === 'bad') fail('pause_at', WINDOW_DRAFT_WORDS.badDate);
    else if (pause !== null) {
        if (pause.ms < nowMs) fail('pause_at', WINDOW_DRAFT_WORDS.pausePast);
        else if (closeMs !== null && pause.ms >= closeMs) fail('pause_at', WINDOW_DRAFT_WORDS.pauseOrder);
        else if (closeMs !== null && closeMs - pause.ms > PAUSE_LEAD_MAX_MS) fail('pause_at', WINDOW_DRAFT_WORDS.pauseLead);
    }

    const title = oneLine(own(raw, 'title'), WINDOW_TITLE_MAX, WINDOW_DRAFT_WORDS.titleMissing);
    if (!title.ok) fail('title', title.message);
    const still = oneLine(own(raw, 'still_works'), WINDOW_STILL_WORKS_MAX, WINDOW_DRAFT_WORDS.stillWorksMissing);
    if (!still.ok) fail('still_works', still.message);

    if (errors.length > 0 || close === 'bad' || close === null || end === 'bad' || end === null || pause === 'bad' || !title.ok || !still.ok) {
        return { ok: false, errors };
    }
    return {
        ok: true,
        draft: {
            scope,
            pause_at: pause === null ? null : pause.iso,
            close_at: close.iso,
            expected_end: end.iso,
            title: title.value,
            still_works: still.value,
        },
    };
}

// ── the operator's acts: their words, and the two inputs that are not a draft ─────────────

export const WINDOW_ACTION_WORDS = {
    unread: 'Platform settings could not be read, so the window cannot be changed. Try again once the read recovers.',
    stale: 'The window changed. Reload it.',
    none: 'There is no window.',
    exists: 'A window is already set. Edit it or cancel it first.',
    alreadyClosed: 'The platform is already closed. Open up first.',
    alreadyPaused: 'Saving is already paused.',
    editAfterPause: 'Saving has paused, so the window can no longer be edited. Post an update or cancel it.',
    noticeStuck: 'The heads-up could not be moved, so nothing changed. Cancel the window and schedule it again.',
    noticeApart: 'The window was not saved, and its heads-up could not be put back: it shows the new times. Cancel the window and schedule it again.',
    notClosed: 'The platform is not closed.',
    notClosedCancel: 'The platform is not closed. Cancel the window instead.',
    cancelAfterClose: 'The platform has closed. Open up instead.',
    oneWriter: 'The maintenance window has its own actions. It cannot be set here.',
    updateMissing: 'Add what has changed.',
    nextPast: 'The next update has to be in the future.',
    endEarlier: 'The new end has to be later than the one showing.',
    endPast: 'The new end has to be in the future.',
} as const;

/** The daily jobs a close held: written with Open up, claimed by the first minute after it (lib/cronLock.ts catchUpHeldJobs). */
export const MAINTENANCE_HELD_JOBS_KEY = 'maintenance_held_jobs';

/** The settings platform:update_setting refuses: one writer each. */
export const MAINTENANCE_ACT_KEYS: readonly string[] = ['maintenance_window', 'maintenance_mode', 'maintenance_started_at', MAINTENANCE_HELD_JOBS_KEY];

export interface WindowActionError { field: string; message: string }
export type WindowUpdateResult = { ok: true; words: string; next_at: string | null; expected_end: string | null } | { ok: false; errors: WindowActionError[] };

/** An update line: the words (required), when the next one is due (optional), a later expected end (optional, within the 7 days). */
export function cleanWindowUpdate(raw: unknown, w: Pick<MaintenanceWindow, 'close_at' | 'closed_at' | 'expected_end'>, nowMs: number): WindowUpdateResult {
    const errors: WindowActionError[] = [];
    const words = oneLine(own(raw, 'words'), WINDOW_UPDATE_MAX, WINDOW_ACTION_WORDS.updateMissing);
    if (!words.ok) errors.push({ field: 'words', message: words.message });

    const next = instantField(own(raw, 'next_at'));
    if (next === 'bad') errors.push({ field: 'next_at', message: WINDOW_DRAFT_WORDS.badDate });
    else if (next !== null && next.ms <= nowMs) errors.push({ field: 'next_at', message: WINDOW_ACTION_WORDS.nextPast });

    const end = instantField(own(raw, 'expected_end'));
    if (end === 'bad') errors.push({ field: 'expected_end', message: WINDOW_DRAFT_WORDS.badDate });
    else if (end !== null) {
        if (end.ms <= Date.parse(w.expected_end)) errors.push({ field: 'expected_end', message: WINDOW_ACTION_WORDS.endEarlier });
        else if (end.ms <= nowMs) errors.push({ field: 'expected_end', message: WINDOW_ACTION_WORDS.endPast });
        else if (end.ms - Date.parse(w.closed_at ?? w.close_at) > WINDOW_SPAN_MAX_MS) errors.push({ field: 'expected_end', message: WINDOW_DRAFT_WORDS.endLong });
    }

    if (errors.length > 0 || !words.ok || next === 'bad' || end === 'bad') return { ok: false, errors };
    return { ok: true, words: words.value, next_at: next === null ? null : next.iso, expected_end: end === null ? null : end.iso };
}

export type BareCloseResult = { ok: true; message: string; scope: MaintenanceScope } | { ok: false; errors: WindowActionError[] };

/** A close with no window: its words (blank is allowed, closedRefusal has its own) and its scope (blank is platform-wide, as a draft's is). */
export function cleanBareClose(raw: unknown): BareCloseResult {
    const errors: WindowActionError[] = [];
    const rawScope = own(raw, 'scope');
    let scope: MaintenanceScope = 'platform_wide';
    if (rawScope === 'tenants_only' || rawScope === 'platform_wide') scope = rawScope;
    else if (rawScope !== undefined && rawScope !== null && rawScope !== '') errors.push({ field: 'scope', message: WINDOW_DRAFT_WORDS.scope });

    const rawWords = own(raw, 'message');
    let message = '';
    if (typeof rawWords === 'string' && rawWords.trim() !== '') {
        const words = oneLine(rawWords, WINDOW_STILL_WORKS_MAX, WINDOW_DRAFT_WORDS.stillWorksMissing);
        if (words.ok) message = words.value;
        else errors.push({ field: 'message', message: words.message });
    } else if (rawWords !== undefined && rawWords !== null && typeof rawWords !== 'string') {
        errors.push({ field: 'message', message: WINDOW_DRAFT_WORDS.hidden });
    }
    return errors.length > 0 ? { ok: false, errors } : { ok: true, message, scope };
}

// ── The browser's side: what the screens read and how they say the time ─────────

/** GET /api/status's answer (api/status.ts): the platform's state, never its capabilities. */
export interface PlatformStatusAnswer {
    state: 'up' | 'paused' | 'closed' | 'down';
    window: PublicMaintenanceWindow | null;
    outage: { ref: string; since: string; checkedAt: string | null; words: string } | null;
}

const PHASES: readonly MaintenancePhase[] = ['none', 'announced', 'paused', 'closed'];
/** One of the four phases, or not. */
export const isMaintenancePhase = (v: unknown): v is MaintenancePhase => typeof v === 'string' && (PHASES as readonly string[]).includes(v);
const wordsOf = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/**
 * The browser's belt on a public window off the wire (the boot, a refusal, /api/status): rebuilt key by key, so only the
 * projection's keys are ever drawn, and null for anything that is not one.
 */
export function readPublicWindow(raw: unknown): PublicMaintenanceWindow | null {
    if (!raw || typeof raw !== 'object') return null;
    const w = raw as Record<string, unknown>;
    if (!isMaintenancePhase(w.phase) || !isInstant(w.closeAt) || !isInstant(w.expectedEnd)) return null;
    const title = wordsOf(w.title);
    const stillWorks = wordsOf(w.stillWorks);
    const reference = wordsOf(w.reference);
    if (title === null || stillWorks === null || reference === null) return null;
    const u = w.update as Record<string, unknown> | null | undefined;
    const update = u && typeof u === 'object' && typeof u.words === 'string' && isInstant(u.at)
        ? { words: u.words, at: u.at, nextAt: instantOrNull(u.nextAt) }
        : null;
    return {
        phase: w.phase,
        pauseAt: instantOrNull(w.pauseAt),
        closeAt: w.closeAt,
        expectedEnd: w.expectedEnd,
        firstExpectedEnd: instantOrNull(w.firstExpectedEnd) ?? w.expectedEnd,
        title,
        stillWorks,
        update,
        reference,
    };
}

/** The status answer, rebuilt; null when it is not one (the page then says it cannot reach MyRSI). */
export function readPlatformStatus(raw: unknown): PlatformStatusAnswer | null {
    if (!raw || typeof raw !== 'object') return null;
    const s = raw as Record<string, unknown>;
    if (s.state !== 'up' && s.state !== 'paused' && s.state !== 'closed' && s.state !== 'down') return null;
    const o = s.outage as Record<string, unknown> | null | undefined;
    const outage = o && typeof o === 'object' && typeof o.ref === 'string' && isInstant(o.since) && typeof o.words === 'string'
        ? { ref: o.ref, since: o.since, checkedAt: instantOrNull(o.checkedAt), words: o.words }
        : null;
    return { state: s.state, window: readPublicWindow(s.window), outage };
}

/**
 * The phase a strip draws: the server's, moved on by this tab's clock when a time it named has passed. Only ever forward
 * and only for display: the server's clock decides what is refused.
 */
export function shownPhase(w: PublicMaintenanceWindow | null, serverPhase: MaintenancePhase, nowMs: number): MaintenancePhase {
    if (!w) return serverPhase;
    let phase = serverPhase;
    const rank = (p: MaintenancePhase): number => PHASES.indexOf(p);
    if (nowMs >= Date.parse(w.closeAt)) phase = rank(phase) < rank('closed') ? 'closed' : phase;
    else if (w.pauseAt && nowMs >= Date.parse(w.pauseAt)) phase = rank(phase) < rank('paused') ? 'paused' : phase;
    return phase;
}

/** A ticking span: "1:05:09", "05:09"; days in front past a day ("2 d 03:10:00"). Never negative. */
export function countdownWords(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const days = Math.floor(total / 86_400);
    const h = Math.floor((total % 86_400) / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const clock = h > 0 || days > 0 ? `${days > 0 ? pad(h) : h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
    return days > 0 ? `${days} d ${clock}` : clock;
}

/** How long until, in round words: "in 3 d", "in 6 h", "in 25 min", "in under a minute". */
export function timeToGoWords(ms: number): string {
    if (ms >= 2 * DAY_MS) return `in ${Math.floor(ms / DAY_MS)} d`;
    if (ms >= 3_600_000) return `in ${Math.floor(ms / 3_600_000)} h`;
    if (ms >= 60_000) return `in ${Math.floor(ms / 60_000)} min`;
    return 'in under a minute';
}

/** "13:00" on the 24-hour clock in a zone (the reader's, or this browser's when none is given). */
export function zoneClock(at: string, timeZone?: string | null): string {
    try {
        return new Date(Date.parse(at)).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, ...(timeZone ? { timeZone } : {}) });
    } catch {
        return new Date(Date.parse(at)).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
    }
}

/** "02:00–04:00 UTC" (the dates too when the start is more than a day away). */
export function utcSpan(from: string, to: string, nowMs: number): string {
    return `${utcClock(from, nowMs).replace(/ UTC$/u, '')}–${utcClock(to, nowMs)}`;
}

/** "Nov 23" in the viewer's zone (the UTC clock's own shape), or null when the zone cannot be read. */
function zoneDate(at: string, timeZone?: string | null): string | null {
    try {
        const parts = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...(timeZone ? { timeZone } : {}) }).formatToParts(new Date(Date.parse(at)));
        const month = parts.find((p) => p.type === 'month')?.value;
        const day = parts.find((p) => p.type === 'day')?.value;
        return month && day ? `${month} ${day}` : null;
    } catch {
        return null;
    }
}

/** One end in the viewer's zone, dated as utcClock dates it: more than a day away, so the two spans never disagree. */
function zoneEnd(at: string, nowMs: number, timeZone?: string | null): string {
    const clock = zoneClock(at, timeZone);
    const date = Math.abs(Date.parse(at) - nowMs) > DAY_MS ? zoneDate(at, timeZone) : null;
    return date ? `${date}, ${clock}` : clock;
}

/** "13:00–15:00 your time" (the dates too when an end is more than a day away, as utcSpan). */
export function localSpan(from: string, to: string, nowMs: number, timeZone?: string | null): string {
    return `${zoneEnd(from, nowMs, timeZone)}–${zoneEnd(to, nowMs, timeZone)} your time`;
}

/** The closed page's second fixed line: what the close keeps (the time is the close's). */
export const keptBeforeWords = (closeAt: string, nowMs: number): string => `Anything saved before ${utcClock(closeAt, nowMs)} is kept.`;

/** The paused strip's line: saving stops until the close. */
export const pausedUntilWords = (closeAt: string, nowMs: number): string => `Saving is paused until the window opens at ${utcClock(closeAt, nowMs)}.`;

/** The outage page: it is MyRSI that is down, never the org the reader came for. */
export const notTheOrgWords = (org: string | null): string => `This is the server, not ${org ?? 'your org'}.`;

/**
 * The heads-up line of a maintenance notice before its window opens: how long to go and the window in UTC, under the
 * kicker that already gives it in the reader's zone. Empty once it has opened, or when a time does not parse (nothing said
 * rather than something false).
 */
export function headsUpWords(notice: { kind: string; startsAt: string | null; endsAt: string | null }, nowMs: number): string {
    if (notice.kind !== 'maintenance' || !notice.startsAt || !notice.endsAt) return '';
    const start = Date.parse(notice.startsAt);
    if (!Number.isFinite(start) || !Number.isFinite(Date.parse(notice.endsAt)) || start <= nowMs) return '';
    return `HEADS-UP · ${timeToGoWords(start - nowMs).toUpperCase()} · ${utcSpan(notice.startsAt, notice.endsAt, nowMs)}`;
}

/** Running long: past the expected end, or an end moved later than the first one. Null when on time. */
export function runningLong(w: Pick<PublicMaintenanceWindow, 'expectedEnd' | 'firstExpectedEnd'>, nowMs: number): { past: true; words: string } | { past: false; words: string } | null {
    if (nowMs >= Date.parse(w.expectedEnd)) return { past: true, words: 'Past the expected end. Still working.' };
    if (Date.parse(w.expectedEnd) > Date.parse(w.firstExpectedEnd)) return { past: false, words: `Running long. New estimate ${utcClock(w.expectedEnd, nowMs)}.` };
    return null;
}
