import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import apiService from '../services/apiService';
import { useAuth } from '../contexts/AuthContext';
import { useMembers } from '../contexts/MembersContext';
import { DUTY_COVER_RELAY_EVENT, REALTIME_RECONNECTED_EVENT, joinsStaffChannel } from '../contexts/DataCoreContext';
import { EVENT_REFRESH } from './useEvents';
import { GOVERNMENT_UPDATE_EVENT } from '../lib/governmentRealtime';
import { PEOPLE_OPS_RELAY_PERMS, PEOPLE_OPS_UPDATE_EVENT } from '../lib/peopleOpsRealtime';
import { permissionSatisfied } from '../lib/permissionImplications';
import { isKnownZone } from '../lib/dutyWatch';
import { FLEET_UPDATE_EVENT } from '../components/views/fleet/useFleetRead';
import { ACADEMY_UPDATE_EVENT } from '../components/views/academy/shell/academyShellModel';
import { OPERATION_DETAIL_REFRESH_EVENT } from '../components/views/operations/debrief/debriefClient';
import { isNotificationLink } from '../lib/notificationSpine';
import {
    WEEK_EDGES, WEEK_KINDS, WEEK_KIND_SPECS, WEEK_STATES, WEEK_WORDS, isWeekKind, weekKindsInBand,
    type WeekAlso, type WeekAnswer, type WeekBand, type WeekEdge, type WeekGroup, type WeekKind, type WeekOwed, type WeekRow,
    type WeekScope, type WeekState, type WeekZoneSource,
} from '../lib/week/kinds';

// =============================================================================
//   - A first read of a week and scope is two calls, one a band, so a slow kind never holds the quick ones; Mine's band a also
//     asks the owed tag and the declared week.
//   - Each answer is kept per week and scope for a minute: a week stepped back to within it is redrawn with no call. An answer
//     for a week or scope the page has moved on from is dropped.
//   - While the page is on screen, each window relay the tab already raises marks only its kinds; `shift` is marked when the
//     app's own `myShift` changes; in Mine the member's notification relay marks the owed tag and every kind whose module relay
//     this tab does not hear. One trailing timer a tab: the first mark starts it at a random 0 to 5 s, and it sends ONE call
//     naming every kind marked since the last, at most once per 10 s; a mark while a call is out waits for the next turn.
//     Never both bands on a signal.
//   - Both bands are read again on focus after a minute hidden and after the realtime socket reconnects.
//   - An answer naming another window than the copy's (the week turned over at Monday 00:00 in the member's zone, the zone or
//     the unit changed under the page) lands nothing: every kind it did not ask still holds the old window's rows, so both
//     bands are read afresh, at most once per 10 s. On this week, the page's clock passing the copy's end does the same.
//   - Nothing here changes DataCoreContext: the relays are the ones it already raises.
// =============================================================================

/** A re-read waits at least this long after the last (the relays' own REALTIME_FETCH_COOLDOWN_MS floor in DataCoreContext). */
export const WEEK_REREAD_FLOOR_MS = 10_000;
/** The first mark starts the timer at a random 0 to this, so tabs that heard one broadcast do not read together. */
export const WEEK_REREAD_JITTER_MS = 5_000;
/** An answer is kept per week and scope this long: stepping back within it makes no call. */
export const WEEK_KEEP_MS = 60_000;
/** A tab hidden this long reads both bands again when it is shown. */
export const WEEK_HIDDEN_REREAD_MS = 60_000;
/** A call not answered by now did not answer (each kind has 4 s on the server, with the wait for a slot). */
export const WEEK_CALL_TIMEOUT_MS = 15_000;
/** On this week, a copy still on an ended window after its re-read (the server's clock behind the device's) is read again no
 * sooner than this. */
export const WEEK_TURN_RETRY_MS = 5 * 60_000;
/** The member's own notification relay (DataCoreContext relays `notification_update` to its target as this window event). */
export const WEEK_NOTICE_RELAY = 'app:realtime:notification-update';

/** What a relay marks: a kind, or the owed tag. */
export type WeekMark = WeekKind | 'owed';

/** Which channel a relay rides: the base (every member), the staff channel, or the People Ops relay (its readers only). */
type RelayChannel = 'base' | 'staff' | 'peopleOps';
export interface WeekRelay { readonly event: string; readonly kinds: readonly WeekKind[]; readonly channel: RelayChannel }

/** Each window relay the tab already raises, and the kinds it touches. `era` and `milestone` have none. */
export const WEEK_RELAYS: readonly WeekRelay[] = Object.freeze([
    { event: OPERATION_DETAIL_REFRESH_EVENT, kinds: ['operation'], channel: 'staff' },
    { event: EVENT_REFRESH, kinds: ['event'], channel: 'staff' },
    { event: DUTY_COVER_RELAY_EVENT, kinds: ['watch'], channel: 'base' },
    { event: FLEET_UPDATE_EVENT, kinds: ['booking', 'loan'], channel: 'staff' },
    { event: ACADEMY_UPDATE_EVENT, kinds: ['run'], channel: 'staff' },
    { event: GOVERNMENT_UPDATE_EVENT, kinds: ['government'], channel: 'staff' },
    { event: PEOPLE_OPS_UPDATE_EVENT, kinds: ['interview', 'onboarding'], channel: 'peopleOps' },
]);
/** A kind with no module relay whose change reaches its member as a notice (a contract's act). */
const NOTICE_ONLY_KINDS: readonly WeekKind[] = Object.freeze(['milestone']);

/** What this tab hears: the staff channel (joinsStaffChannel, DataCoreContext's own rule) and the People Ops relay. */
export interface WeekHearing { readonly staff: boolean; readonly peopleOps: boolean }
export function weekHearingOf(perms: readonly string[], roleId: number | null | undefined, clientRoleId: number | null | undefined): WeekHearing {
    const staff = joinsStaffChannel(perms, { roleId, clientRoleId });
    return { staff, peopleOps: staff && PEOPLE_OPS_RELAY_PERMS.some((p) => permissionSatisfied(perms, p)) };
}

const asked = (kind: WeekKind, scope: WeekScope): boolean => WEEK_KIND_SPECS[kind].scopes.includes(scope);
const hears = (channel: RelayChannel, hearing: WeekHearing): boolean =>
    channel === 'base' || (channel === 'staff' ? hearing.staff : hearing.peopleOps);

/**
 * The marks one relay makes in a scope: only its kinds, and only those the scope asks. The notification relay, in Mine only,
 * marks the owed tag and every kind whose module relay this tab does not hear (a change to the member's own booking, run,
 * interview, contract or vote reaches them as a notice).
 */
export function weekRelayMarks(event: string, scope: WeekScope, hearing: WeekHearing): WeekMark[] {
    if (event === WEEK_NOTICE_RELAY) {
        if (scope !== 'mine') return [];
        const unheard = WEEK_RELAYS.filter((r) => !hears(r.channel, hearing)).flatMap((r) => r.kinds);
        return ['owed', ...WEEK_KINDS.filter((k) => asked(k, scope) && (unheard.includes(k) || NOTICE_ONLY_KINDS.includes(k)))];
    }
    const relay = WEEK_RELAYS.find((r) => r.event === event);
    return relay ? relay.kinds.filter((k) => asked(k, scope)) : [];
}

export interface WeekRereader {
    /** Marks kinds dirty; the trailing timer sends them (one call) after its jitter and the 10 s floor. */
    mark: (marks: Iterable<WeekMark>) => void;
    /** Takes the marks not yet sent (a step to another week keeps them on that week's copy). */
    drain: () => WeekMark[];
    cancel: () => void;
}

export interface WeekRereaderDeps {
    send: (marks: WeekMark[]) => Promise<unknown>;
    now?: () => number;
    random?: () => number;
}

/** One trailing timer a tab. */
export function createWeekRereader({ send, now = Date.now, random = Math.random }: WeekRereaderDeps): WeekRereader {
    const pending = new Set<WeekMark>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastSent = Number.NEGATIVE_INFINITY;
    let inFlight = false;
    let cancelled = false;
    const schedule = (): void => {
        const delay = Math.max(random() * WEEK_REREAD_JITTER_MS, lastSent + WEEK_REREAD_FLOOR_MS - now());
        timer = setTimeout(fire, Math.max(0, delay));
    };
    const fire = (): void => {
        timer = null;
        if (cancelled || pending.size === 0) return;
        const marks = [...pending];
        pending.clear();
        lastSent = now();
        inFlight = true;
        const settle = (): void => {
            inFlight = false;
            if (!cancelled && pending.size > 0 && timer === null) schedule();
        };
        send(marks).then(settle, settle);
    };
    return {
        mark: (marks) => {
            if (cancelled) return;
            for (const m of marks) pending.add(m);
            if (pending.size === 0 || timer !== null || inFlight) return;
            schedule();
        },
        drain: () => {
            const out = [...pending];
            pending.clear();
            return out;
        },
        cancel: () => {
            cancelled = true;
            pending.clear();
            if (timer !== null) clearTimeout(timer);
            timer = null;
        },
    };
}

// ── Landing an answer: field by field, an extra key never lands ───────────────────────────────────────────────────────

const str = (v: unknown): v is string => typeof v === 'string';
const isState = (v: unknown): v is WeekState => (WEEK_STATES as readonly unknown[]).includes(v);
const isEdge = (v: unknown): v is WeekEdge => (WEEK_EDGES as readonly unknown[]).includes(v);
const ZONE_SOURCES: readonly WeekZoneSource[] = ['profile', 'device', 'utc'];

function landRow(raw: unknown, kind: WeekKind): WeekRow | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (r.kind !== kind || !str(r.id) || !str(r.title) || !str(r.at) || !Number.isFinite(Date.parse(r.at))) return null;
    if (!str(r.link) || !isNotificationLink(r.link)) return null;
    const endsAt = str(r.endsAt) && Number.isFinite(Date.parse(r.endsAt)) ? r.endsAt : null;
    const row: WeekRow = { kind, id: r.id, title: r.title, sub: str(r.sub) ? r.sub : '', at: r.at, endsAt, link: r.link, mine: r.mine === true };
    if (isEdge(r.edge)) row.edge = r.edge;
    if (str(r.status) && r.status !== '') row.status = r.status;
    if (Array.isArray(r.people)) {
        const people = r.people.filter((p): p is number => typeof p === 'number' && Number.isSafeInteger(p) && p > 0);
        if (people.length > 0) row.people = people;
    }
    if (r.classified === true) row.classified = true;
    return row;
}

/** The answer as the page holds it, or null when it is not one (the call is then a failure). */
export function landWeekAnswer(raw: unknown): WeekAnswer | null {
    if (!raw || typeof raw !== 'object') return null;
    const a = raw as Record<string, unknown>;
    if (!str(a.zone) || !ZONE_SOURCES.includes(a.zoneSource as WeekZoneSource) || !str(a.from) || !str(a.to)) return null;
    if (!Array.isArray(a.groups)) return null;
    const groups: WeekGroup[] = [];
    for (const g of a.groups) {
        if (!g || typeof g !== 'object') continue;
        const r = g as Record<string, unknown>;
        if (!isWeekKind(r.kind) || !isState(r.state) || groups.some((x) => x.kind === r.kind)) continue;
        const kind = r.kind;
        const rows = r.state === 'failed' || !Array.isArray(r.rows) ? [] : r.rows.map((x) => landRow(x, kind)).filter((x): x is WeekRow => x !== null);
        // A row the page could not land is one it cannot draw: the kind is no longer proved whole.
        const lost = r.state !== 'failed' && Array.isArray(r.rows) && rows.length < r.rows.length;
        const state: WeekState = r.state === 'server' && (lost || r.more === true) ? 'partial' : r.state;
        groups.push({ kind, state, rows, more: r.more === true });
    }
    const unit = a.unit && typeof a.unit === 'object' && str((a.unit as { name?: unknown }).name) ? { name: (a.unit as { name: string }).name } : null;
    const answer: WeekAnswer = {
        zone: a.zone, zoneSource: a.zoneSource as WeekZoneSource, from: a.from, to: a.to,
        scope: a.scope === 'unit' || a.scope === 'org' ? a.scope : 'mine', unit, groups,
    };
    if ('freeDays' in a) answer.freeDays = typeof a.freeDays === 'number' && Number.isSafeInteger(a.freeDays) && a.freeDays >= 0 ? a.freeDays : null;
    if ('owed' in a) {
        answer.owed = Array.isArray(a.owed)
            ? a.owed.filter((o): o is WeekOwed => !!o && typeof o === 'object' && str((o as WeekOwed).link) && isNotificationLink((o as WeekOwed).link) && str((o as WeekOwed).verb))
                .map((o) => ({ link: o.link, verb: o.verb }))
            : null;
    }
    return answer;
}

/** The refusal's words by its code (the server's own words, never its message text). */
export function weekProblemOf(e: unknown): { words: string; rate: boolean } {
    const err = e as { code?: unknown; status?: unknown } | null;
    const code = err && typeof err.code === 'string' ? err.code : null;
    if (code === 'WEEK_RATE_LIMITED' || err?.status === 429) return { words: WEEK_WORDS.rateLimited, rate: true };
    if (code === 'WEEK_NO_UNIT') return { words: WEEK_WORDS.noUnit, rate: false };
    if (code === 'WEEK_UNIT_TOO_LARGE') return { words: WEEK_WORDS.unitTooLarge, rate: false };
    return { words: WEEK_WORDS.unreadable, rate: false };
}

/** The device's zone when Intl reads it (the server uses it only when the member's profile has none). */
export function deviceZone(): string | undefined {
    try {
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        return isKnownZone(zone) && zone.length <= 64 ? zone : undefined;
    } catch {
        return undefined;
    }
}

// ── The store: the copies, the calls and the re-reads, outside React (the hook only subscribes) ──────────────────────

/** Where each kind the viewer reads stands on the page: its answered state, or pending while its call is out. */
export type WeekKindStanding = WeekState | 'pending';

interface Entry {
    key: string;
    scope: WeekScope;
    offset: number;
    /** When the last first read was sent: the copy is kept a minute from it. */
    readAt: number;
    head: Pick<WeekAnswer, 'zone' | 'zoneSource' | 'from' | 'to' | 'unit'> | null;
    groups: Map<WeekKind, WeekGroup>;
    /** Kinds an answer for this copy has named (the viewer reads them). */
    known: Set<WeekKind>;
    /** Kinds an answer or a failure has settled for this copy: a re-read of one keeps its standing until its answer lands. */
    answered: Set<WeekKind>;
    pending: Set<WeekKind>;
    /** Per kind (and per `also`), the id of the last call landed: an older call's late answer never lands over a newer one. */
    landed: Map<WeekKind | WeekAlso, number>;
    /** Known kinds whose last call failed: named on the page. */
    failed: Set<WeekKind>;
    /** What the failed calls asked, for Try again (only those). */
    retryKinds: Set<WeekKind>;
    retryAlso: Set<WeekAlso>;
    /** A call failed whose kinds this copy cannot name (a band on a first read): the read is not whole and no count is drawn. */
    unnamedFailure: boolean;
    owed: WeekOwed[] | null | undefined;
    freeDays: number | null | undefined;
    problem: string | null;
    rate: boolean;
    calls: Set<number>;
    retrying: boolean;
    /** Marks heard while another week was on screen: sent when this copy is shown again. */
    dirty: Set<WeekMark>;
    /** An answer named another window (or the clock passed its end): never drawn from the keep again; read afresh. */
    turned: boolean;
    /** The copy as the page draws it, rebuilt on every change (a stable snapshot between them). */
    view: WeekView;
}

export interface WeekView {
    scope: WeekScope;
    offset: number;
    /** loading: nothing answered yet; failed: nothing answered and the reads failed (the could-not-load panel); answered. */
    phase: 'loading' | 'failed' | 'answered';
    zone: string | null;
    zoneSource: WeekZoneSource | null;
    from: string | null;
    to: string | null;
    unit: { name: string } | null;
    /** The kinds answered, in the kinds' order (a kind the viewer may not read, or whose module is off, is absent). */
    groups: WeekGroup[];
    /** Every kind the viewer reads (or whose call is out) and where it stands. */
    standings: ReadonlyMap<WeekKind, WeekKindStanding>;
    /** A failed call whose kinds cannot be named (a band on a first read): the page says part of the week couldn't be read. */
    unnamedFailure: boolean;
    /** The known kinds whose call failed: the banner names them. */
    failedKinds: WeekKind[];
    /** Mine only: null when unread (no tag is drawn and nothing says "nothing owed"); undefined when not asked. */
    owed: WeekOwed[] | null | undefined;
    freeDays: number | null | undefined;
    /** The words of a refusal (no unit, too large, unreadable, the rate), while it is the latest for this copy. */
    problem: string | null;
    rateLimited: boolean;
    retrying: boolean;
}

export const weekKeyOf = (scope: WeekScope, offset: number): string => `${scope}:${offset}`;

export const loadingWeekView = (scope: WeekScope, offset: number): WeekView => ({
    scope, offset, phase: 'loading', zone: null, zoneSource: null, from: null, to: null, unit: null, groups: [], standings: new Map(),
    unnamedFailure: false, failedKinds: [], owed: undefined, freeDays: undefined, problem: null, rateLimited: false, retrying: false,
});

function viewOf(e: Entry): WeekView {
    const standings = new Map<WeekKind, WeekKindStanding>();
    for (const k of WEEK_KINDS) {
        if (e.pending.has(k)) standings.set(k, 'pending');
        else if (e.failed.has(k)) standings.set(k, 'failed');
        else if (e.groups.has(k)) standings.set(k, (e.groups.get(k) as WeekGroup).state);
    }
    return {
        scope: e.scope, offset: e.offset,
        phase: e.head !== null ? 'answered' : e.calls.size > 0 ? 'loading' : 'failed',
        zone: e.head?.zone ?? null, zoneSource: e.head?.zoneSource ?? null, from: e.head?.from ?? null, to: e.head?.to ?? null,
        unit: e.head?.unit ?? null,
        groups: WEEK_KINDS.filter((k) => e.groups.has(k)).map((k) => e.groups.get(k) as WeekGroup),
        standings, unnamedFailure: e.unnamedFailure, failedKinds: WEEK_KINDS.filter((k) => e.failed.has(k)),
        owed: e.owed, freeDays: e.freeDays, problem: e.problem, rateLimited: e.rate, retrying: e.retrying && e.calls.size > 0,
    };
}

const freshEntry = (scope: WeekScope, offset: number, now: number): Entry => ({
    key: weekKeyOf(scope, offset), scope, offset, readAt: now, head: null, groups: new Map(), known: new Set(), answered: new Set(),
    pending: new Set(), landed: new Map(), failed: new Set(), retryKinds: new Set(), retryAlso: new Set(), unnamedFailure: false, owed: undefined, freeDays: undefined,
    problem: null, rate: false, calls: new Set(), retrying: false, dirty: new Set(), turned: false, view: loadingWeekView(scope, offset),
});

type WeekHead = NonNullable<Entry['head']>;
/** The window an answer was read for: its week, its zone and (My unit) its unit. Rows of two windows never share a page. */
export const sameWeekWindow = (head: WeekHead, a: WeekHead): boolean =>
    head.from === a.from && head.to === a.to && head.zone === a.zone && (head.unit?.name ?? null) === (a.unit?.name ?? null);

const dayFormats = new Map<string, Intl.DateTimeFormat>();
/**
 * A Monday 00:00 in the copy's zone lies between its read and `t` (a kept copy is at most a minute old, so the two are a day
 * apart at most): the copy's week is not the one its offset names now. A zone Intl cannot read counts as turned (read again).
 */
export function weekTurnedSince(readAt: number, t: number, zone: string): boolean {
    try {
        let f = dayFormats.get(zone);
        if (!f) {
            f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit' });
            dayFormats.set(zone, f);
        }
        return f.format(readAt) !== f.format(t) && f.formatToParts(t).find((x) => x.type === 'weekday')?.value === 'Mon';
    } catch {
        return true;
    }
}

export interface WeekStoreDeps {
    /** The one call (`week:read`); its result's `data` is the answer. */
    rpc: (payload: Record<string, unknown>) => Promise<unknown>;
    now?: () => number;
    random?: () => number;
    zone?: () => string | undefined;
}

export interface WeekStore {
    /** The copy for this scope and week is on screen: kept a minute, else both bands are read. */
    show: (scope: WeekScope, offset: number) => void;
    /** The page left (or moved on): unsent marks stay on the copy; a copy with a call out is dropped, its late answer too. */
    leave: () => void;
    /** A window relay was raised. */
    relay: (event: string) => void;
    /** The app's own myShift changed. */
    shiftChanged: () => void;
    /** Both bands again (a reconnect; focus after a minute hidden). */
    reread: () => void;
    /** The page's clock: on this week, passing the copy's end reads both bands again. */
    clock: (nowMs: number) => void;
    /** Asks again only what failed. */
    retry: () => void;
    setHearing: (hearing: WeekHearing) => void;
    subscribe: (listener: () => void) => () => void;
    /** The copy of this scope and week as drawn (a kept copy at once, before `show` runs), or its loading view. */
    viewFor: (scope: WeekScope, offset: number) => WeekView;
}

export function createWeekStore({ rpc, now = Date.now, random = Math.random, zone = deviceZone }: WeekStoreDeps): WeekStore {
    const entries = new Map<string, Entry>();
    const listeners = new Set<() => void>();
    let current: string | null = null;
    let hearing: WeekHearing = { staff: false, peopleOps: false };
    let seq = 0;
    const loading = new Map<string, WeekView>();

    const publish = (): void => {
        for (const e of entries.values()) e.view = viewOf(e);
        for (const l of listeners) l();
    };
    const holds = (entry: Entry, id: number): boolean => current === entry.key && entries.get(entry.key) === entry && entry.calls.has(id);
    /** A copy never drawn from the keep again: turned, a minute old, or read before a Monday 00:00 that has since passed. */
    const stale = (e: Entry, t: number): boolean =>
        e.turned || t - e.readAt >= WEEK_KEEP_MS || (e.head !== null && weekTurnedSince(e.readAt, t, e.head.zone));
    /** Does the call `id` land on this kind (or `also`): no newer call's answer has landed on it. */
    const lands = (entry: Entry, k: WeekKind | WeekAlso, id: number): boolean => {
        if ((entry.landed.get(k) ?? 0) > id) return false;
        entry.landed.set(k, id);
        return true;
    };

    /** Both bands afresh for the copy on screen: every kept copy is dropped and every unsent mark with them. */
    const readAfresh = (entry: Entry): void => {
        rereader.drain();
        entries.clear();
        const next = freshEntry(entry.scope, entry.offset, now());
        entries.set(next.key, next);
        firstRead(next);
        publish();
    };

    // A new window: read afresh at once, or (a turn in the last 10 s) once the floor has passed, the copy's kinds left pending.
    let turnedAt = Number.NEGATIVE_INFINITY;
    let turnTimer: ReturnType<typeof setTimeout> | null = null;
    const turn = (entry: Entry): void => {
        entry.turned = true;
        const wait = turnedAt + WEEK_REREAD_FLOOR_MS - now();
        if (wait <= 0) {
            turnedAt = now();
            readAfresh(entry);
            return;
        }
        publish();
        if (turnTimer !== null) return;
        turnTimer = setTimeout(() => {
            turnTimer = null;
            const e = current !== null ? entries.get(current) : undefined;
            if (e && e.turned) {
                turnedAt = now();
                readAfresh(e);
            }
        }, wait);
    };
    let clockTurn: { to: string; at: number } | null = null;

    /** One call for a copy; its answer lands only while the copy is the one on screen and the call is still its own. */
    const ask = (entry: Entry, kinds: readonly WeekKind[], also: readonly WeekAlso[]): Promise<void> => {
        const id = ++seq;
        entry.calls.add(id);
        // Only a kind with nothing settled yet is pending: a re-read of one already answered keeps its rows, count and cells
        // on screen until its answer lands (no flicker on every signal).
        for (const k of kinds) if (!entry.answered.has(k)) entry.pending.add(k);
        const payload: Record<string, unknown> = { scope: entry.scope, week: entry.offset, kinds: [...kinds] };
        const z = zone();
        if (z !== undefined) payload.zone = z;
        if (also.length > 0) payload.also = [...also];
        return new Promise<void>((resolve) => {
            let settled = false;
            let timer: ReturnType<typeof setTimeout> | null = null;
            const fail = (e: unknown): void => {
                if (settled) return;
                settled = true;
                if (timer !== null) clearTimeout(timer);
                resolve();
                if (!holds(entry, id)) return;
                entry.calls.delete(id);
                const problem = weekProblemOf(e);
                entry.problem = problem.words;
                entry.rate = problem.rate;
                for (const k of kinds) {
                    if (!lands(entry, k, id)) continue;
                    entry.pending.delete(k);
                    entry.groups.delete(k);
                    entry.answered.add(k);
                    entry.retryKinds.add(k);
                    if (entry.known.has(k)) entry.failed.add(k); else entry.unnamedFailure = true;
                }
                for (const a of also) {
                    if (!lands(entry, a, id)) continue;
                    entry.retryAlso.add(a);
                    if (a === 'owed') entry.owed = null; else entry.freeDays = null;
                }
                if (entry.calls.size === 0) entry.retrying = false;
                publish();
            };
            timer = setTimeout(() => fail(null), WEEK_CALL_TIMEOUT_MS);
            rpc(payload).then((res) => {
                if (settled) return;
                const answer = landWeekAnswer((res as { data?: unknown } | null)?.data);
                if (answer === null) { fail(null); return; }
                settled = true;
                if (timer !== null) clearTimeout(timer);
                resolve();
                if (!holds(entry, id)) return;
                entry.calls.delete(id);
                const head: WeekHead = { zone: answer.zone, zoneSource: answer.zoneSource, from: answer.from, to: answer.to, unit: answer.unit };
                // Another window than the copy's: the kinds this call did not ask hold the old window's rows, so nothing lands.
                if (entry.turned || (entry.head !== null && !sameWeekWindow(entry.head, head))) {
                    if (entry.calls.size === 0) entry.retrying = false;
                    // Its kinds are not known for the new window: pending until the fresh read lands.
                    for (const k of kinds) entry.pending.add(k);
                    turn(entry);
                    return;
                }
                entry.head = head;
                for (const k of kinds) {
                    if (!lands(entry, k, id)) continue;
                    entry.pending.delete(k);
                    entry.failed.delete(k);
                    entry.retryKinds.delete(k);
                    entry.answered.add(k);
                    const g = answer.groups.find((x) => x.kind === k);
                    if (g) { entry.groups.set(k, g); entry.known.add(k); } else { entry.groups.delete(k); entry.known.delete(k); }
                }
                for (const a of also) {
                    if (!lands(entry, a, id)) continue;
                    entry.retryAlso.delete(a);
                    if (a === 'owed') entry.owed = answer.owed ?? null; else entry.freeDays = answer.freeDays ?? null;
                }
                if (entry.retryKinds.size === 0 && entry.retryAlso.size === 0) { entry.unnamedFailure = false; entry.problem = null; entry.rate = false; }
                if (entry.calls.size === 0) entry.retrying = false;
                publish();
            }, fail);
        });
    };

    /** A first read: both bands, Mine's band a with the owed tag and the declared week. */
    const firstRead = (entry: Entry): void => {
        const kindsOf = (band: WeekBand) => weekKindsInBand(band).filter((k) => asked(k, entry.scope));
        const a = kindsOf('a');
        const b = kindsOf('b');
        const also: WeekAlso[] = entry.scope === 'mine' ? ['owed', 'free'] : [];
        if (a.length > 0 || also.length > 0) void ask(entry, a, also);
        if (b.length > 0) void ask(entry, b, []);
    };

    const rereader = createWeekRereader({
        now, random,
        send: (marks) => {
            const entry = current !== null ? entries.get(current) : undefined;
            if (!entry) return Promise.resolve();
            const kinds = WEEK_KINDS.filter((k) => marks.includes(k) && asked(k, entry.scope));
            const also: WeekAlso[] = marks.includes('owed') && entry.scope === 'mine' ? ['owed'] : [];
            if (kinds.length === 0 && also.length === 0) return Promise.resolve();
            const out = ask(entry, kinds, also);
            publish();
            return out;
        },
    });

    const markAll = (marksOf: (e: Entry) => WeekMark[]): void => {
        for (const e of entries.values()) {
            const marks = marksOf(e);
            if (marks.length === 0) continue;
            if (e.key === current) rereader.mark(marks);
            else for (const m of marks) e.dirty.add(m);
        }
    };

    return {
        show: (scope, offset) => {
            const key = weekKeyOf(scope, offset);
            current = key;
            const t = now();
            let entry = entries.get(key);
            if (entry && (entry.calls.size > 0 || entry.head === null || stale(entry, t))) {
                entries.delete(key);
                entry = undefined;
            }
            if (!entry) {
                entry = freshEntry(scope, offset, t);
                entries.set(key, entry);
                firstRead(entry);
            } else if (entry.dirty.size > 0) {
                rereader.mark(entry.dirty);
                entry.dirty.clear();
            }
            // A copy older than a minute is never drawn again: dropped, so the map holds at most a minute of weeks.
            for (const [k, e] of entries) if (k !== key && stale(e, t)) entries.delete(k);
            publish();
        },
        leave: () => {
            const entry = current !== null ? entries.get(current) : undefined;
            const unsent = rereader.drain();
            if (entry) {
                for (const m of unsent) entry.dirty.add(m);
                if (entry.calls.size > 0) entries.delete(entry.key);
            }
            current = null;
        },
        relay: (event) => markAll((e) => weekRelayMarks(event, e.scope, hearing)),
        shiftChanged: () => markAll((e) => (e.scope === 'mine' ? ['shift'] : [])),
        reread: () => {
            if (current === null) return;
            const entry = entries.get(current);
            if (!entry) return;
            readAfresh(entry);
        },
        clock: (nowMs) => {
            const entry = current !== null ? entries.get(current) : undefined;
            if (!entry || entry.offset !== 0 || entry.head === null || entry.turned) return;
            const to = Date.parse(entry.head.to);
            if (!Number.isFinite(to) || nowMs < to) return;
            if (clockTurn !== null && clockTurn.to === entry.head.to && now() - clockTurn.at < WEEK_TURN_RETRY_MS) return;
            clockTurn = { to: entry.head.to, at: now() };
            turn(entry);
        },
        retry: () => {
            const entry = current !== null ? entries.get(current) : undefined;
            if (!entry) return;
            const kinds = WEEK_KINDS.filter((k) => entry.retryKinds.has(k));
            const also = [...entry.retryAlso];
            // Nothing answered, or nothing failed though the page could not draw the answer's window (the could-not-load
            // panel): Try again reads both bands afresh, never a dead button.
            if (entry.head === null || (kinds.length === 0 && also.length === 0)) {
                const next = freshEntry(entry.scope, entry.offset, now());
                next.retrying = true;
                entries.set(next.key, next);
                firstRead(next);
                publish();
                return;
            }
            for (const k of kinds) entry.answered.delete(k);
            entry.retryKinds.clear();
            entry.retryAlso.clear();
            entry.failed.clear();
            entry.unnamedFailure = false;
            entry.problem = null;
            entry.rate = false;
            entry.retrying = true;
            void ask(entry, kinds, also);
            publish();
        },
        setHearing: (h) => { hearing = h; },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        viewFor: (scope, offset) => {
            const key = weekKeyOf(scope, offset);
            const e = entries.get(key);
            if (e && e.head !== null && e.calls.size === 0 && !stale(e, now())) return e.view;
            if (e && e.key === current) return e.view;
            let l = loading.get(key);
            if (!l) { l = loadingWeekView(scope, offset); loading.set(key, l); }
            return l;
        },
    };
}

// ── The hook ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface UseWeekOptions {
    scope: WeekScope;
    offset: number;
    /** False holds every call (a scope the viewer is not offered, before the page corrects it). */
    enabled?: boolean;
    /** The page's clock (its today): on this week, passing the copy's end reads both bands again. */
    nowMs?: number;
}

export interface UseWeekResult extends WeekView {
    retry: () => void;
}

/** The week's answer for the scope and week on screen. */
export function useWeek({ scope, offset, enabled = true, nowMs }: UseWeekOptions): UseWeekResult {
    const { currentUser } = useAuth();
    const { myShift, clientRoleId } = useMembers();
    const [store] = useState(() => createWeekStore({ rpc: (payload) => apiService.rpc('week:read', payload) }));

    const perms = currentUser?.permissions;
    const roleId = currentUser?.roleId;
    useEffect(() => { store.setHearing(weekHearingOf(perms ?? [], roleId, clientRoleId)); }, [store, perms, roleId, clientRoleId]);

    useEffect(() => {
        if (!enabled) return;
        store.show(scope, offset);
        return () => store.leave();
    }, [store, scope, offset, enabled]);

    // The relays the tab already raises (no change to DataCoreContext); both bands again on a reconnect and on focus after a
    // minute hidden.
    useEffect(() => {
        if (!enabled) return;
        const events = [...WEEK_RELAYS.map((r) => r.event), WEEK_NOTICE_RELAY];
        const handlers = events.map((ev) => [ev, () => store.relay(ev)] as const);
        for (const [ev, h] of handlers) window.addEventListener(ev, h);
        const reread = () => store.reread();
        let hiddenAt: number | null = null;
        const onVisibility = () => {
            if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
            if (hiddenAt !== null && Date.now() - hiddenAt >= WEEK_HIDDEN_REREAD_MS) store.reread();
            hiddenAt = null;
        };
        window.addEventListener(REALTIME_RECONNECTED_EVENT, reread);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            for (const [ev, h] of handlers) window.removeEventListener(ev, h);
            window.removeEventListener(REALTIME_RECONNECTED_EVENT, reread);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [store, enabled]);

    useEffect(() => {
        if (enabled && nowMs !== undefined) store.clock(nowMs);
    }, [store, nowMs, enabled]);

    // `shift` needs no relay: the app's own myShift (refreshed by the duty board signal) changing marks it, in Mine.
    const shiftKey = myShift ? `${myShift.id}:${myShift.endsAt}:${myShift.endedAt ?? ''}` : 'none';
    const seenShift = useRef(shiftKey);
    useEffect(() => {
        if (seenShift.current === shiftKey) return;
        seenShift.current = shiftKey;
        if (enabled) store.shiftChanged();
    }, [store, shiftKey, enabled]);

    const snapshot = useCallback(() => store.viewFor(scope, offset), [store, scope, offset]);
    const view = useSyncExternalStore(store.subscribe, snapshot, snapshot);
    const retry = useCallback(() => store.retry(), [store]);
    return useMemo(() => ({ ...(enabled ? view : loadingWeekView(scope, offset)), retry }), [enabled, view, scope, offset, retry]);
}

