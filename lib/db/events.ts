// v16 Events EA: the events server. An event is a small object beside Operations: what, when, where, who for, who said they are
// coming. Its own `event:` namespace (api/actions/events.ts), the subsets `events` and `event_detail` (api/query.ts), 047's two
// tables. Patch day (kind 'patch_day') is lib/db/patchDay.ts's: this file only reads a TAKEN patch day as an event and never
// writes one.
//
// THE READ RULE, in SQL, one place: `kind = 'event' OR offer_state = 'taken'`, and for a viewer without
// operations:manage `audience IN ('org','allies')` OR `unit_id` in the viewer's unit and the units above it OR
// `posted_by` = the viewer (readReach, readableQuery). Every by-id act (detail, change, cancel, answer) looks its row up
// through it, so a miss, a foreign id and a unit's event the viewer is not under are the same 404.
//
// A MEMBER GONE (deleted, or on the system Client ROLE ID) is neither named nor counted: every count and name read joins
// the live member in SQL, so an answer whose delete failed (eventsMemberGone, best effort at the gone sites) still counts
// nobody. A count that could not be taken is null, never 0; a list that could not be read throws, never [].
import { supabase, handleSupabaseError, broadcastToOrg, getSystemRoles } from './common.js';
import { log } from '../log.js';
import { invalidatePublicPage } from './publicCaches.js';
import { RenderableDenial } from '../errors.js';
import { listMetaOf } from '../listMeta.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { stripHtmlSingleLine } from '../textSanitize.js';
import { notify } from './notifications.js';
import { postAnnouncementToRoom, type AnnouncementOutcome } from './notificationRooms.js';
import { usersHoldingPermission, userHoldsPermission, HOLDER_CAP_MAX } from './permissionHolders.js';
import { readAlliedEvents, jointOpsAlliesFor } from './eventAllies.js';
import { readWeekAfter } from './eventsWeekAfter.js';
import { matchWords, pgCodeOf, rowsOrThrow } from './search/text.js';
import {
    EVENT_ANSWERS, EVENT_AUDIENCES, EVENT_TITLE_MAX, EVENT_PLACE_MAX, EVENT_POST_HORIZON_MS, EVENTS_PAGE, EVENTS_MONTH_CAP,
    EVENT_GOING_NAMES_PAGE, EVENT_LIST_FILTERS, answersOpenAt,
    type EventAnswer, type EventAudience, type EventKind, type EventListFilter, type OrgEventRow, type OrgEventDetail,
    type AlliedEventRow,
} from '../events.js';
import type { ListMeta } from '../../types.js';

/** The tab's, the calendar's and the page's columns: one const, so the list and the by-id read never drift (read-parity). */
export const EVENT_SELECT = 'id, kind, title, starts_at, place_label, audience, unit_id, on_public_page, posted_by, posted_at, updated_at, cancelled_at, patch_label';
/** The live member, joined in SQL to every count and name read (a member gone neither named nor counted). */
const LIVE_MEMBER = 'member:users!org_event_answers_user_fkey!inner(id)';
/** On that join, not a Client: a member with no role stays (SQL NULL <> x is null, so a bare neq would drop them). The shape of
 *  structureMeets.ts notClientFilter, applied to the embed with { referencedTable: 'member' }. */
const notClientMember = (clientRoleId: number): string => `role_id.is.null,role_id.neq.${clientRoleId}`;
/** The deepest unit chain walked up (a loop is walked once; past this the chain stops). */
const UNIT_DEPTH_MAX = 32;
/** The units under a unit, at most; past it a unit notice is refused rather than cut. */
export const UNIT_TREE_MAX = 500;
/** One page of an id read (PostgREST's ceiling). */
const ID_PAGE = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** Who acts or reads: the dispatcher's resolved member (payload.user) or the query's currentUser. */
export interface EventViewer {
    id: number;
    permissions?: readonly string[] | null;
}

interface EventDbRow {
    id: string;
    kind: string;
    title: string;
    starts_at: string;
    place_label: string | null;
    audience: string;
    unit_id: number | null;
    on_public_page: boolean;
    posted_by: number | null;
    posted_at: string;
    updated_at: string;
    cancelled_at: string | null;
    patch_label: string | null;
}

/**
 * `event_update`'s payload: it reaches every staff stream, so it names an event only when every `operations:view` holder may
 * read it (the org's or the allies' audience). A unit's event is read by its unit and the units under it, its author and
 * `operations:manage` alone, so its signal names none: the lists re-read, and an open event page hears a signal naming none
 * as its own.
 */
const eventSignalPayload = (row: Pick<EventDbRow, 'id' | 'audience'>): { eventId?: string } =>
    row.audience === 'org' || row.audience === 'allies' ? { eventId: row.id } : {};

// ── Refusals ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const EVENT_WORDS = {
    notFound: 'That event could not be found.',
    title: 'Give the event a title.',
    place: 'Say where it is.',
    when: 'Choose a start time.',
    past: 'The start time has already passed.',
    tooFar: 'Choose a start time within the next two years.',
    audience: 'Choose who it is for.',
    unit: 'Choose a unit.',
    unitPublic: "A unit's event cannot be on the public page.",
    branding: 'Only a member who manages the public page can show an event on it.',
    noAllies: 'No ally holds joint operations with you both ways.',
    notYours: 'Only the poster or an operations manager can change this event.',
    cancelled: 'This event has been cancelled.',
    answer: 'Choose Going, Maybe or Not going.',
    answersClosed: 'Answers for this event have closed.',
    cursor: 'That page could not be read.',
} as const;

function eventRefusal(organizationId: string, words: string, clientCode: string, httpStatus: 400 | 403 | 404 | 409, fields: Record<string, unknown> = {}): RenderableDenial {
    return new RenderableDenial(words, {
        auditEvent: httpStatus === 403 || httpStatus === 404 ? 'authz.events.denied' : 'events.refused',
        outcome: httpStatus === 403 || httpStatus === 404 ? 'denied' : 'refused',
        clientCode, httpStatus, fields: { organizationId, ...fields },
    });
}

const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
const isMemberId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const mayManage = (viewer: EventViewer): boolean => permissionSatisfied(viewer.permissions ?? [], 'operations:manage');

function toRow(r: EventDbRow, myAnswer: EventAnswer | null): OrgEventRow {
    return {
        id: r.id,
        kind: r.kind as EventKind,
        title: r.title,
        startsAt: r.starts_at,
        placeLabel: r.place_label,
        audience: r.audience as EventAudience,
        unitId: r.unit_id,
        onPublicPage: r.on_public_page === true,
        postedBy: r.posted_by,
        postedAt: r.posted_at,
        updatedAt: r.updated_at,
        cancelledAt: r.cancelled_at,
        patchLabel: r.patch_label,
        myAnswer,
    };
}

// ── The read rule ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A failed read: through handleSupabaseError, or a throw carrying the PostgREST code alone, never the message, so nothing a
 * search reads is logged with its filter.
 */
function readFailed(error: unknown, message: string, codeOnly: boolean): void {
    if (!error) return;
    if (!codeOnly) { handleSupabaseError({ error, message }); return; }
    const e = new Error(message) as Error & { code?: string };
    const code = pgCodeOf(error);
    if (code) e.code = code;
    throw e;
}

/** The viewer's unit and every unit above it, in this org (a unit's event reaches that unit and the units under it). Strict. */
async function viewerUnitChain(organizationId: string, viewerId: number, codeOnly = false): Promise<number[]> {
    const { data, error } = await supabase.from('users').select('unit_id')
        .eq('organization_id', organizationId).eq('id', viewerId).maybeSingle();
    readFailed(error, 'Failed to read your unit', codeOnly);
    let unit = (data as { unit_id: number | null } | null)?.unit_id ?? null;
    const chain: number[] = [];
    while (isMemberId(unit) && !chain.includes(unit) && chain.length < UNIT_DEPTH_MAX) {
        chain.push(unit);
        const { data: u, error: uError } = await supabase.from('units').select('parent_unit_id')
            .eq('organization_id', organizationId).eq('id', unit).maybeSingle();
        readFailed(uError, 'Failed to read your unit', codeOnly);
        unit = (u as { parent_unit_id: number | null } | null)?.parent_unit_id ?? null;
    }
    return chain;
}

/**
 * The rule's reach for this viewer: null for operations:manage (every event and taken patch day of the org), else the `or`
 * clause `audience IN ('org','allies')`, `posted_by` = the viewer, `unit_id` in their unit chain. Strict: a failed read
 * throws. Async because of the chain; the query itself is built by readableQuery (a builder is never awaited unrun).
 */
async function readReach(organizationId: string, viewer: EventViewer, codeOnly = false): Promise<string | null> {
    if (!organizationId) throw new Error('readReach: organizationId is required');
    if (!isMemberId(viewer?.id)) throw new Error('readReach: a viewer is required');
    if (mayManage(viewer)) return null;
    const chain = await viewerUnitChain(organizationId, viewer.id, codeOnly);
    const reach = ['audience.in.(org,allies)', `posted_by.eq.${viewer.id}`];
    if (chain.length > 0) reach.push(`unit_id.in.(${chain.join(',')})`);
    return reach.join(',');
}

/** The rule's kinds: an event, or a TAKEN patch day (an offer still open is no one's to read). */
const READABLE_KINDS = 'kind.eq.event,offer_state.eq.taken';

/** The rule on a query of org_events, org-scoped (fail closed): an event, or a TAKEN patch day; then the reach; at most `cap` rows. */
function readableQuery(organizationId: string, reach: string | null, cap: number) {
    if (!organizationId) throw new Error('readableQuery: organizationId is required');
    const q = supabase.from('org_events').select(EVENT_SELECT).eq('organization_id', organizationId).or(READABLE_KINDS).limit(cap);
    return reach === null ? q : q.or(reach);
}

/** The same rule with one embed beside EVENT_SELECT (the week's My unit Going leg), so a filter on the embed counts only rows the rule gives. */
function readableQueryWith(organizationId: string, reach: string | null, cap: number, embed: string) {
    if (!organizationId) throw new Error('readableQueryWith: organizationId is required');
    const q = supabase.from('org_events').select(`${EVENT_SELECT}, ${embed}`).eq('organization_id', organizationId).or(READABLE_KINDS).limit(cap);
    return reach === null ? q : q.or(reach);
}

/** One event the viewer may read, or null (missing, another org's, a unit's they are not under: one answer). Strict. */
async function readableEventById(organizationId: string, viewer: EventViewer, eventId: string): Promise<EventDbRow | null> {
    const reach = await readReach(organizationId, viewer);
    const { data, error } = await readableQuery(organizationId, reach, 1).eq('id', eventId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the event' });
    return (data as EventDbRow | null) ?? null;
}

/**
 * Whether this viewer may read this event now: the page's own rule (readableEventById), so a miss, another org's and a unit's event
 * they are not under are all false. Strict: a failed read throws.
 */
export async function eventReadableBy(organizationId: string, viewer: EventViewer, eventId: unknown): Promise<boolean> {
    if (!organizationId) throw new Error('eventReadableBy: organizationId is required');
    if (!isUuid(eventId)) return false;
    return (await readableEventById(organizationId, viewer, eventId)) !== null;
}

/** The columns a search matches an event on, each shown to every reader of the row (the tab's Event and Where). */
export const EVENT_SEARCH_COLUMNS: readonly string[] = Object.freeze(['title', 'place_label']);
/** The most rows a search or a re-check reads (the one-kind cap and its proof). */
const EVENT_SEARCH_MAX = 51;

/** An event as search finds it: what the tab's row shows, nothing of the viewer's answer. */
export interface EventSearchRow {
    id: string;
    kind: EventKind;
    title: string;
    startsAt: string;
    placeLabel: string | null;
    audience: EventAudience;
    postedBy: number | null;
    updatedAt: string;
    cancelledAt: string | null;
}

/**
 * The events this viewer may read, through THE read rule in SQL before the cut (readReach, readableQuery; a unit's event only
 * to that unit and the units under it, its author or operations:manage; an event or a taken patch day; this org's alone, so an
 * ally's event is never a result). Every word on the title or the place, a cancelled one as the Cancelled tab lists it, the
 * latest start first; or the rows among these ids (the re-check). Strict: a failure throws with its code alone (the term is
 * never logged).
 */
export async function searchEventRows(organizationId: string, viewer: EventViewer, narrow: { words: readonly string[] } | { ids: readonly string[] }, limit: number): Promise<EventSearchRow[]> {
    if (!organizationId) throw new Error('searchEventRows: organizationId is required');
    const cap = Math.min(Math.max(Math.trunc(limit) || 1, 1), EVENT_SEARCH_MAX);
    let q = readableQuery(organizationId, await readReach(organizationId, viewer, true), cap);
    if ('words' in narrow) q = matchWords(q, EVENT_SEARCH_COLUMNS, narrow.words);
    else q = q.in('id', narrow.ids.filter(isUuid).map((id) => id.toLowerCase()));
    const rows = rowsOrThrow<EventDbRow>(await q.order('starts_at', { ascending: false }).order('id', { ascending: false }), 'the events searched');
    return rows.map((r) => ({
        id: r.id, kind: r.kind as EventKind, title: r.title, startsAt: r.starts_at, placeLabel: r.place_label,
        audience: r.audience as EventAudience, postedBy: r.posted_by, updatedAt: r.updated_at, cancelledAt: r.cancelled_at,
    }));
}

/** The viewer's own answers to these events (a Can't is theirs alone). Strict. */
async function myAnswersTo(organizationId: string, viewerId: number, eventIds: readonly string[]): Promise<Map<string, EventAnswer>> {
    const out = new Map<string, EventAnswer>();
    if (eventIds.length === 0) return out;
    const { data, error } = await supabase.from('org_event_answers').select('event_id, answer')
        .eq('organization_id', organizationId).eq('user_id', viewerId).in('event_id', [...eventIds]).limit(eventIds.length);
    handleSupabaseError({ error, message: 'Failed to read your answers' });
    for (const r of (data ?? []) as Array<{ event_id: string; answer: string }>) {
        if ((EVENT_ANSWERS as readonly string[]).includes(r.answer)) out.set(r.event_id, r.answer as EventAnswer);
    }
    return out;
}

// ── The week ────────────────────────────────────────────────────────────────

/** The viewer's own answers a week reads at most; past it the kind is partial (a floor). */
export const WEEK_EVENT_ANSWERS_CAP = 200;
/**
 * My unit's Going reach: the Going answers of the tree's live members, an inner embed on THE rule's own query (the event
 * goes when none is left), so the cut counts events the viewer reads at cap+1, never answers.
 */
const WEEK_GOING_EMBED = 'going:org_event_answers!org_event_answers_event_fkey!inner(user_id, member:users!org_event_answers_user_fkey!inner(id))';
/** Ids an `id.in.(…)` narrowing carries at most. */
const WEEK_EVENT_ID_CHUNK = 200;
const WEEK_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** An event as the week draws it: what the tab's row shows, the viewer's own answer, and (My unit) the tree's members going. */
export interface WeekEventRow {
    id: string;
    title: string;
    startsAt: string;
    placeLabel: string | null;
    cancelledAt: string | null;
    postedBy: number | null;
    myAnswer: EventAnswer | null;
    /** My unit: the tree's live members who said Going (the page names those going to every reader). */
    going: number[];
}

export interface WeekEventsAsk {
    scope: 'mine' | 'unit' | 'org';
    from: string;
    to: string;
    cap: number;
    unitIds: readonly number[] | null;
    clientRoleId: number;
}

const weekInstant = (v: unknown, what: string): string => {
    const ms = typeof v === 'string' ? Date.parse(v) : NaN;
    const iso = Number.isFinite(ms) ? new Date(ms).toISOString() : '';
    if (!WEEK_ISO_RE.test(iso)) throw new Error(`readWeekEvents: ${what} is not an instant`);
    return iso;
};

/**
 * The events inside the week this viewer may read, through THE read rule in SQL before the cut (readReach, readableQuery: an
 * event or a taken patch day of this org, a unit's event only to that unit and the units under it, its author or
 * operations:manage; an ally's event is never one), `starts_at` inside the window, the earliest first, at most `cap`
 * (`more`: a further one lies past it). Mine: posted by the viewer, or their answer Going or Maybe. My unit: a unit's event
 * whose unit is in the tree, or one a live member of the tree said Going to (THE rule's query with the tree's Going embedded,
 * inner: an event the viewer may not read is never counted). The org: every one the rule gives. `partial`: the viewer's own
 * answers were cut. Strict: a failure throws with its code alone.
 */
export async function readWeekEvents(organizationId: string, viewer: EventViewer, ask: WeekEventsAsk): Promise<{ rows: WeekEventRow[]; more: boolean; partial: boolean }> {
    if (!organizationId) throw new Error('readWeekEvents: organizationId is required');
    if (!isMemberId(viewer?.id)) throw new Error('readWeekEvents: a viewer is required');
    const from = weekInstant(ask.from, 'from');
    const to = weekInstant(ask.to, 'to');
    const cap = Math.min(Math.max(Math.trunc(ask.cap) || 1, 1), 999);
    const reach = await readReach(organizationId, viewer, true);
    const windowed = () => readableQuery(organizationId, reach, cap + 1).gte('starts_at', from).lt('starts_at', to);
    type Q = ReturnType<typeof windowed>;
    const ordered = (q: Q): Q => q.order('starts_at', { ascending: true }).order('id', { ascending: true });
    const answerEvents = 'ev:org_events!org_event_answers_event_fkey!inner(id)';

    let partial = false;
    const going = new Map<string, number[]>();
    const legs: Q[] = [];
    const read: EventDbRow[] = [];
    if (ask.scope === 'mine') {
        const mine = rowsOrThrow<{ event_id?: unknown }>(await supabase.from('org_event_answers').select(`event_id, ${answerEvents}`)
            .eq('organization_id', organizationId).eq('user_id', viewer.id).in('answer', ['going', 'maybe'])
            .gte('ev.starts_at', from).lt('ev.starts_at', to)
            .order('event_id', { ascending: true }).limit(WEEK_EVENT_ANSWERS_CAP + 1), 'your answers this week');
        partial = mine.length > WEEK_EVENT_ANSWERS_CAP;
        const ids = [...new Set(mine.slice(0, WEEK_EVENT_ANSWERS_CAP).map((r) => r.event_id).filter(isUuid))];
        legs.push(ordered(windowed().eq('posted_by', viewer.id)));
        for (let i = 0; i < ids.length; i += WEEK_EVENT_ID_CHUNK) legs.push(ordered(windowed().in('id', ids.slice(i, i + WEEK_EVENT_ID_CHUNK))));
    } else if (ask.scope === 'unit') {
        const tree = (ask.unitIds ?? []).filter(isMemberId);
        if (tree.length > 0) {
            if (!isMemberId(ask.clientRoleId)) throw new Error('readWeekEvents: the Client role is required');
            legs.push(ordered(windowed().in('unit_id', tree)));
            const goingLeg = readableQueryWith(organizationId, reach, cap + 1, WEEK_GOING_EMBED).gte('starts_at', from).lt('starts_at', to)
                .eq('going.organization_id', organizationId).eq('going.answer', 'going')
                .in('going.member.unit_id', tree).eq('going.member.organization_id', organizationId).is('going.member.deleted_at', null)
                .or(notClientMember(ask.clientRoleId), { referencedTable: 'going.member' })
                .order('starts_at', { ascending: true }).order('id', { ascending: true });
            for (const r of rowsOrThrow<EventDbRow & { going?: unknown }>(await goingLeg, 'the unit\'s answers this week')) {
                if (!isUuid(r.id)) continue;
                const list = going.get(r.id) ?? [];
                for (const g of Array.isArray(r.going) ? (r.going as Array<{ user_id?: unknown } | null>) : []) {
                    const userId = g?.user_id;
                    if (isMemberId(userId) && !list.includes(userId)) list.push(userId);
                }
                going.set(r.id, list.sort((x, y) => x - y));
                read.push(r);
            }
        }
    } else {
        legs.push(ordered(windowed()));
    }

    for (const leg of legs) read.push(...rowsOrThrow<EventDbRow>(await leg, 'the week\'s events'));
    const seen = new Set<string>();
    const merged = read.filter((r) => isUuid(r.id) && (seen.has(r.id) ? false : (seen.add(r.id), true)))
        .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const more = merged.length > cap;
    const kept = merged.slice(0, cap);
    const answers = new Map<string, EventAnswer>();
    if (kept.length > 0) {
        const mine = rowsOrThrow<{ event_id: string; answer: string }>(await supabase.from('org_event_answers').select('event_id, answer')
            .eq('organization_id', organizationId).eq('user_id', viewer.id).in('event_id', kept.map((r) => r.id)).limit(kept.length), 'your answers this week');
        for (const r of mine) if ((EVENT_ANSWERS as readonly string[]).includes(r.answer)) answers.set(r.event_id, r.answer as EventAnswer);
    }
    return {
        rows: kept.map((r) => ({
            id: r.id, title: r.title, startsAt: r.starts_at, placeLabel: r.place_label, cancelledAt: r.cancelled_at, postedBy: r.posted_by,
            myAnswer: answers.get(r.id) ?? null, going: ask.scope === 'unit' ? [...(going.get(r.id) ?? [])] : [],
        })),
        more,
        partial,
    };
}

// ── Reads: the tab, the calendar, the page ───────────────────────────────────────────────────────────────────────────

export interface EventListQuery {
    filter?: unknown;
    /** `<startsAt>~<id>` from the last row of the page before. */
    after?: unknown;
    /** `YYYY-MM` (UTC): the calendar's month, every event in it not cancelled, at most EVENTS_MONTH_CAP. */
    month?: unknown;
}

export interface EventList {
    rows: OrgEventRow[];
    meta: ListMeta;
    /** The cursor of the next page, or null when the page was not full. */
    next: string | null;
    /** "From allies" (upcoming, first page only). null: could not be read. Absent: Alliances is off in this org. */
    allied?: AlliedEventRow[] | null;
}

function landCursor(organizationId: string, raw: unknown): { startsAt: string; id: string } | null {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string') throw eventRefusal(organizationId, EVENT_WORDS.cursor, 'EVENT_CURSOR', 400);
    const [startsAt, id] = raw.split('~');
    if (!startsAt || !ISO_RE.test(startsAt) || !Number.isFinite(Date.parse(startsAt)) || !isUuid(id)) {
        throw eventRefusal(organizationId, EVENT_WORDS.cursor, 'EVENT_CURSOR', 400);
    }
    return { startsAt: new Date(Date.parse(startsAt)).toISOString(), id: id.toLowerCase() };
}

/** The tab (Upcoming soonest first, Past and Cancelled latest first; keyset on (starts_at, id), 25 a page) or a month. */
export async function listEvents(organizationId: string, viewer: EventViewer, query: EventListQuery = {}): Promise<EventList> {
    if (!organizationId) throw new Error('listEvents: organizationId is required');
    const filter: EventListFilter = (EVENT_LIST_FILTERS as readonly unknown[]).includes(query.filter) ? query.filter as EventListFilter : 'upcoming';
    const nowIso = new Date().toISOString();
    const byMonth = query.month !== undefined && query.month !== null && query.month !== '';
    let q = readableQuery(organizationId, await readReach(organizationId, viewer), byMonth ? EVENTS_MONTH_CAP : EVENTS_PAGE);
    let cap = EVENTS_PAGE;
    let firstPage = true;
    if (byMonth) {
        const m = typeof query.month === 'string' ? MONTH_RE.exec(query.month) : null;
        if (!m) throw eventRefusal(organizationId, EVENT_WORDS.cursor, 'EVENT_MONTH', 400);
        const from = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)).toISOString();
        const to = new Date(Date.UTC(Number(m[1]), Number(m[2]), 1)).toISOString();
        cap = EVENTS_MONTH_CAP;
        q = q.is('cancelled_at', null).gte('starts_at', from).lt('starts_at', to).order('starts_at', { ascending: true }).order('id', { ascending: true });
    } else {
        const cursor = landCursor(organizationId, query.after);
        firstPage = cursor === null;
        const ascending = filter === 'upcoming';
        if (filter === 'cancelled') q = q.not('cancelled_at', 'is', null);
        else q = q.is('cancelled_at', null);
        if (filter === 'upcoming') q = q.gte('starts_at', nowIso);
        if (filter === 'past') q = q.lt('starts_at', nowIso);
        if (cursor) {
            const op = ascending ? 'gt' : 'lt';
            q = q.or(`starts_at.${op}.${cursor.startsAt},and(starts_at.eq.${cursor.startsAt},id.${op}.${cursor.id})`);
        }
        q = q.order('starts_at', { ascending }).order('id', { ascending });
    }
    const { data, error } = await q.limit(cap);
    handleSupabaseError({ error, message: 'Failed to read the events' });
    const raw = (data ?? []) as unknown as EventDbRow[];
    const mine = await myAnswersTo(organizationId, viewer.id, raw.map((r) => r.id));
    const rows = raw.map((r) => toRow(r, mine.get(r.id) ?? null));
    const last = rows[rows.length - 1];
    const out: EventList = {
        rows,
        meta: listMetaOf(rows, cap, (r) => r.startsAt),
        // The cursor in Z form (no `+` to be read back as a space from a query string).
        next: rows.length >= cap && last && !byMonth ? `${new Date(Date.parse(last.startsAt)).toISOString()}~${last.id}` : null,
    };
    if (filter === 'upcoming' && firstPage && !byMonth) {
        const allied = await readAlliedEvents(organizationId, viewer);
        if (allied !== undefined) out.allied = allied;
    }
    return out;
}

/** An exact head count of one answer word among live members; null when it could not be taken. */
async function countAnswers(organizationId: string, eventId: string, answer: 'going' | 'maybe', clientRoleId: number): Promise<number | null> {
    try {
        const { count, error } = await supabase.from('org_event_answers').select(`user_id, ${LIVE_MEMBER}`, { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('event_id', eventId).eq('answer', answer)
            .is('member.deleted_at', null).or(notClientMember(clientRoleId), { referencedTable: 'member' });
        if (error || typeof count !== 'number') return null;
        return count;
    } catch {
        return null;
    }
}

/** The live members going, by id ascending from `after`, a page of EVENT_GOING_NAMES_PAGE; null when unread. */
async function goingPage(organizationId: string, eventId: string, clientRoleId: number, after: number): Promise<{ ids: number[]; next: number | null } | null> {
    try {
        const { data, error } = await supabase.from('org_event_answers').select(`user_id, ${LIVE_MEMBER}`)
            .eq('organization_id', organizationId).eq('event_id', eventId).eq('answer', 'going')
            .is('member.deleted_at', null).or(notClientMember(clientRoleId), { referencedTable: 'member' })
            .gt('user_id', after).order('user_id', { ascending: true }).limit(EVENT_GOING_NAMES_PAGE);
        if (error) return null;
        const ids = ((data ?? []) as Array<{ user_id: number }>).map((r) => r.user_id).filter(isMemberId);
        return { ids, next: ids.length >= EVENT_GOING_NAMES_PAGE ? ids[ids.length - 1] : null };
    } catch {
        return null;
    }
}

/** The event page, or null for a miss (the caller's 404). Counts and names of live members only; a Can't is never either. */
export async function readEventDetail(organizationId: string, viewer: EventViewer, eventId: unknown, goingAfter?: unknown): Promise<OrgEventDetail | null> {
    if (!organizationId) throw new Error('readEventDetail: organizationId is required');
    if (!isUuid(eventId)) return null;
    const row = await readableEventById(organizationId, viewer, eventId);
    if (!row) return null;
    const mine = await myAnswersTo(organizationId, viewer.id, [row.id]);
    const after = typeof goingAfter === 'number' && isMemberId(goingAfter) ? goingAfter : 0;
    // The live-member join needs the Client ROLE ID; a role that cannot be placed counts and names nobody (null, said so).
    const clientRoleId = await getSystemRoles(organizationId).then((r) => r.client?.id ?? null, () => null);
    const [going, maybe, names] = clientRoleId === null
        ? [null, null, null]
        : await Promise.all([
            countAnswers(organizationId, row.id, 'going', clientRoleId),
            countAnswers(organizationId, row.id, 'maybe', clientRoleId),
            goingPage(organizationId, row.id, clientRoleId, after),
        ]);
    // The week after: a taken patch day's two counts (eventsWeekAfter.ts), on the page's first read only (a names page needs none).
    const weekAfter = row.kind === 'patch_day' && after === 0 ? await readWeekAfter(organizationId, row.id) : undefined;
    return {
        event: toRow(row, mine.get(row.id) ?? null),
        going,
        maybe,
        goingIds: names ? names.ids : null,
        goingNext: names ? names.next : null,
        mayChange: row.kind === 'event' && row.cancelled_at === null && (row.posted_by === viewer.id || mayManage(viewer)),
        answersOpen: answersOpenAt(row.starts_at, row.cancelled_at, Date.now()),
        ...(weekAfter !== undefined ? { weekAfter } : {}),
    };
}

/** The door's cached page drops, and a build already running cannot put it back (invalidatePublicPage's generation). */
const dropPublicPage = (organizationId: string): void => { invalidatePublicPage(organizationId); };

// ── Writes ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A client-supplied unit id is this org's, or a SecurityDenial (one audit record). */
export async function assertEventUnitInOrg(organizationId: string, unitId: number): Promise<void> {
    if (!organizationId) throw new Error('assertEventUnitInOrg: organizationId is required');
    const { data, error } = await supabase.from('units').select('id').eq('id', unitId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the unit' });
    if (!data) {
        throw new RenderableDenial(EVENT_WORDS.unit, {
            auditEvent: 'authz.cross_org.denied', clientCode: 'EVENT_UNIT', httpStatus: 404, fields: { organizationId, unitId },
        });
    }
}

function landTitle(organizationId: string, raw: unknown): string {
    const title = stripHtmlSingleLine(raw, EVENT_TITLE_MAX);
    if (title.length < 1) throw eventRefusal(organizationId, EVENT_WORDS.title, 'EVENT_TITLE', 400);
    return title;
}

function landPlace(organizationId: string, raw: unknown): string {
    const place = stripHtmlSingleLine(raw, EVENT_PLACE_MAX);
    if (place.length < 1) throw eventRefusal(organizationId, EVENT_WORDS.place, 'EVENT_PLACE', 400);
    return place;
}

function landStart(organizationId: string, raw: unknown, nowMs: number): string {
    if (typeof raw !== 'string' || !ISO_RE.test(raw.trim())) throw eventRefusal(organizationId, EVENT_WORDS.when, 'EVENT_WHEN', 400);
    const ms = Date.parse(raw.trim());
    if (!Number.isFinite(ms)) throw eventRefusal(organizationId, EVENT_WORDS.when, 'EVENT_WHEN', 400);
    if (ms <= nowMs) throw eventRefusal(organizationId, EVENT_WORDS.past, 'EVENT_PAST', 400);
    if (ms > nowMs + EVENT_POST_HORIZON_MS) throw eventRefusal(organizationId, EVENT_WORDS.tooFar, 'EVENT_TOO_FAR', 400);
    return new Date(ms).toISOString();
}

function assertMayShowPublic(organizationId: string, actor: EventViewer): void {
    if (!permissionSatisfied(actor.permissions ?? [], 'admin:config:branding')) {
        throw eventRefusal(organizationId, EVENT_WORDS.branding, 'EVENT_PUBLIC_PERMISSION', 403, { userId: actor.id });
    }
}

export interface EventPostInput {
    title?: unknown;
    startsAt?: unknown;
    placeLabel?: unknown;
    audience?: unknown;
    unitId?: unknown;
    onPublicPage?: unknown;
}

/** What the poster is told: the event, and whether its Discord line landed (null: a unit's event, never posted). */
export interface EventPostResult {
    event: OrgEventRow;
    discord: AnnouncementOutcome | null;
}

const eventLink = (eventId: string): string => `?view=event-detail&event=${eventId}`;

const UTC_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
/**
 * The start as plain words for the Discord line ("Nov 14 2026, 19:00 UTC"). Never Discord's `<t:unix:F>` code: the room
 * builder (roomPostOf) escapes every `<` so a title draws no markup, and the code would show as itself, not as a time.
 */
function eventStartWords(startsAt: string): string {
    const d = new Date(Date.parse(startsAt));
    const pad = (n: number): string => String(n).padStart(2, '0');
    return `${UTC_MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} ${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/** event:post: whoever holds operations:create (the map); a new event for the org, a unit, or the org with allies too. */
export async function postEvent(organizationId: string, actor: EventViewer, input: EventPostInput): Promise<EventPostResult> {
    if (!organizationId) throw new Error('postEvent: organizationId is required');
    if (!isMemberId(actor?.id)) throw new Error('postEvent: an actor is required');
    const nowMs = Date.now();
    const title = landTitle(organizationId, input.title);
    const startsAt = landStart(organizationId, input.startsAt, nowMs);
    const placeLabel = landPlace(organizationId, input.placeLabel);
    if (!(EVENT_AUDIENCES as readonly unknown[]).includes(input.audience)) throw eventRefusal(organizationId, EVENT_WORDS.audience, 'EVENT_AUDIENCE', 400);
    const audience = input.audience as EventAudience;
    const onPublicPage = input.onPublicPage === true;
    let unitId: number | null = null;
    if (audience === 'unit') {
        if (!isMemberId(input.unitId)) throw eventRefusal(organizationId, EVENT_WORDS.unit, 'EVENT_UNIT', 400);
        if (onPublicPage) throw eventRefusal(organizationId, EVENT_WORDS.unitPublic, 'EVENT_UNIT_PUBLIC', 400);
        await assertEventUnitInOrg(organizationId, input.unitId);
        unitId = input.unitId;
    }
    if (onPublicPage) assertMayShowPublic(organizationId, actor);
    // Alliances on here, a partner both ways, and one not withheld from the poster: the form's offer, held on the server.
    if (audience === 'allies' && (await jointOpsAlliesFor(organizationId, actor)).length === 0) throw eventRefusal(organizationId, EVENT_WORDS.noAllies, 'EVENT_NO_ALLIES', 400);

    const { data, error } = await supabase.from('org_events').insert({
        organization_id: organizationId, kind: 'event', title, starts_at: startsAt, place_label: placeLabel, audience,
        unit_id: unitId, on_public_page: onPublicPage, posted_by: actor.id,
    }).select(EVENT_SELECT).single();
    handleSupabaseError({ error, message: 'Failed to post the event' });
    const row = data as unknown as EventDbRow;

    if (onPublicPage) dropPublicPage(organizationId);
    await broadcastToOrg(organizationId, 'event_update', eventSignalPayload(row));
    try {
        await tellPosted(organizationId, row, actor.id);
    } catch (err) {
        log.error('the new event notice failed', { organizationId, eventId: row.id, err });
    }
    // One line in the org's Org business channel when one is set; never a unit's event. Never blocks the post.
    let discord: AnnouncementOutcome | null = null;
    if (audience !== 'unit') {
        discord = await postAnnouncementToRoom(organizationId, 'org_business', { line: `New event: ${title}, ${eventStartWords(startsAt)}, ${placeLabel}`, link: eventLink(row.id) });
    }
    return { event: toRow(row, null), discord };
}

export interface EventChangeInput {
    eventId?: unknown;
    title?: unknown;
    startsAt?: unknown;
    placeLabel?: unknown;
    onPublicPage?: unknown;
}

/** The row an act may change: readable (else 404), an event, not cancelled, and the author's or operations:manage's. */
async function changeableEvent(organizationId: string, actor: EventViewer, eventId: unknown): Promise<EventDbRow> {
    if (!isMemberId(actor?.id)) throw new Error('changeableEvent: an actor is required');
    if (!isUuid(eventId)) throw eventRefusal(organizationId, EVENT_WORDS.notFound, 'EVENT_NOT_FOUND', 404);
    const row = await readableEventById(organizationId, actor, eventId);
    if (!row || row.kind !== 'event') throw eventRefusal(organizationId, EVENT_WORDS.notFound, 'EVENT_NOT_FOUND', 404, { eventId });
    if (row.posted_by !== actor.id && !mayManage(actor)) throw eventRefusal(organizationId, EVENT_WORDS.notYours, 'EVENT_NOT_YOURS', 403, { eventId, userId: actor.id });
    if (row.cancelled_at !== null) throw eventRefusal(organizationId, EVENT_WORDS.cancelled, 'EVENT_CANCELLED', 409, { eventId });
    return row;
}

/** event:update: the author or operations:manage changes the title, the time, the place or the public switch. */
export async function updateEvent(organizationId: string, actor: EventViewer, input: EventChangeInput): Promise<OrgEventRow> {
    if (!organizationId) throw new Error('updateEvent: organizationId is required');
    const row = await changeableEvent(organizationId, actor, input.eventId);
    const patch: Record<string, unknown> = {};
    if (input.title !== undefined) {
        const title = landTitle(organizationId, input.title);
        if (title !== row.title) patch.title = title;
    }
    // Compared before it is gated: the same start resent with another change is not a change (an event under way keeps it).
    const sentStart = typeof input.startsAt === 'string' ? input.startsAt.trim() : '';
    const sameStart = ISO_RE.test(sentStart) && Date.parse(sentStart) === Date.parse(row.starts_at);
    if (input.startsAt !== undefined && !sameStart) {
        const startsAt = landStart(organizationId, input.startsAt, Date.now());
        if (Date.parse(startsAt) !== Date.parse(row.starts_at)) patch.starts_at = startsAt;
    }
    if (input.placeLabel !== undefined) {
        const place = landPlace(organizationId, input.placeLabel);
        if (place !== row.place_label) patch.place_label = place;
    }
    if (input.onPublicPage !== undefined) {
        const on = input.onPublicPage === true;
        if (on !== row.on_public_page) {
            if (on && row.audience === 'unit') throw eventRefusal(organizationId, EVENT_WORDS.unitPublic, 'EVENT_UNIT_PUBLIC', 400);
            assertMayShowPublic(organizationId, actor);
            patch.on_public_page = on;
        }
    }
    if (Object.keys(patch).length === 0) return toRow(row, (await myAnswersTo(organizationId, actor.id, [row.id])).get(row.id) ?? null);
    patch.updated_at = new Date().toISOString();
    const { data, error } = await supabase.from('org_events').update(patch)
        .eq('organization_id', organizationId).eq('id', row.id).is('cancelled_at', null).select(EVENT_SELECT);
    handleSupabaseError({ error, message: 'Failed to change the event' });
    const updated = ((data ?? []) as unknown as EventDbRow[])[0];
    if (!updated) throw eventRefusal(organizationId, EVENT_WORDS.cancelled, 'EVENT_CANCELLED', 409, { eventId: row.id });

    if (row.on_public_page || updated.on_public_page) dropPublicPage(organizationId);
    await broadcastToOrg(organizationId, 'event_update', eventSignalPayload(row));
    if ('starts_at' in patch || 'place_label' in patch) {
        try {
            await tellAnswered(organizationId, updated, 'changed', actor.id);
        } catch (err) {
            log.error('the changed event notice failed', { organizationId, eventId: row.id, err });
        }
    }
    return toRow(updated, (await myAnswersTo(organizationId, actor.id, [row.id])).get(row.id) ?? null);
}

/** event:cancel: the author or operations:manage. The row stays (Cancelled on the tab); nothing is deleted. */
export async function cancelEvent(organizationId: string, actor: EventViewer, input: { eventId?: unknown }): Promise<{ eventId: string; cancelledAt: string }> {
    if (!organizationId) throw new Error('cancelEvent: organizationId is required');
    const row = await changeableEvent(organizationId, actor, input.eventId);
    const at = new Date().toISOString();
    const { data, error } = await supabase.from('org_events').update({ cancelled_at: at, cancelled_by: actor.id, updated_at: at })
        .eq('organization_id', organizationId).eq('id', row.id).is('cancelled_at', null).select('id');
    handleSupabaseError({ error, message: 'Failed to cancel the event' });
    if (((data ?? []) as unknown[]).length === 0) throw eventRefusal(organizationId, EVENT_WORDS.cancelled, 'EVENT_CANCELLED', 409, { eventId: row.id });
    if (row.on_public_page) dropPublicPage(organizationId);
    await broadcastToOrg(organizationId, 'event_update', eventSignalPayload(row));
    try {
        await tellAnswered(organizationId, row, 'cancelled', actor.id);
    } catch (err) {
        log.error('the cancelled event notice failed', { organizationId, eventId: row.id, err });
    }
    return { eventId: row.id, cancelledAt: at };
}

/**
 * event:answer: Going, Maybe or Not going on an event the viewer may read, until 24 h after its start. The same word
 * again takes the answer back. No notice and no signal (an answer is a courtesy, read on the next read).
 */
export async function answerEvent(organizationId: string, actor: EventViewer, input: { eventId?: unknown; answer?: unknown }): Promise<{ eventId: string; myAnswer: EventAnswer | null }> {
    if (!organizationId) throw new Error('answerEvent: organizationId is required');
    if (!isMemberId(actor?.id)) throw new Error('answerEvent: an actor is required');
    if (!(EVENT_ANSWERS as readonly unknown[]).includes(input.answer)) throw eventRefusal(organizationId, EVENT_WORDS.answer, 'EVENT_ANSWER', 400);
    const answer = input.answer as EventAnswer;
    if (!isUuid(input.eventId)) throw eventRefusal(organizationId, EVENT_WORDS.notFound, 'EVENT_NOT_FOUND', 404);
    const row = await readableEventById(organizationId, actor, input.eventId);
    if (!row) throw eventRefusal(organizationId, EVENT_WORDS.notFound, 'EVENT_NOT_FOUND', 404, { eventId: input.eventId });
    if (row.cancelled_at !== null) throw eventRefusal(organizationId, EVENT_WORDS.cancelled, 'EVENT_CANCELLED', 409, { eventId: row.id });
    if (!answersOpenAt(row.starts_at, row.cancelled_at, Date.now())) throw eventRefusal(organizationId, EVENT_WORDS.answersClosed, 'EVENT_ANSWERS_CLOSED', 409, { eventId: row.id });

    const current = (await myAnswersTo(organizationId, actor.id, [row.id])).get(row.id) ?? null;
    if (current === answer) {
        const { error } = await supabase.from('org_event_answers').delete()
            .eq('organization_id', organizationId).eq('event_id', row.id).eq('user_id', actor.id);
        handleSupabaseError({ error, message: 'Failed to take your answer back' });
        return { eventId: row.id, myAnswer: null };
    }
    const { error } = await supabase.from('org_event_answers').upsert({
        organization_id: organizationId, event_id: row.id, user_id: actor.id, answer, answered_at: new Date().toISOString(),
    }, { onConflict: 'event_id,user_id' });
    handleSupabaseError({ error, message: 'Failed to save your answer' });
    return { eventId: row.id, myAnswer: answer };
}

// ── Notices (one path: notify(); bell only, generic words, a deep link) ──────────────────────────────────────────────

export const EVENT_NOTICE_WORDS = {
    posted: { title: 'New event posted', body: 'Open it to see when and where.' },
    changed: { title: 'An event you answered has changed', body: 'Open it to see the new time or place.' },
    cancelled: { title: 'An event you answered was cancelled', body: 'Open it to see the details.' },
} as const;

/**
 * The units under one unit passed UNIT_TREE_MAX: the tree is refused, never cut. An Error with today's message, so the events
 * callers answer as before; the week maps it to WEEK_UNIT_TOO_LARGE (lib/db/week/scope.ts).
 */
export class UnitTreeTooLarge extends Error {
    constructor() {
        super('unitTree: too many units under it');
        this.name = 'UnitTreeTooLarge';
        Object.setPrototypeOf(this, UnitTreeTooLarge.prototype);
    }
}

/**
 * Every unit under this one, and itself, in this org; refused past UNIT_TREE_MAX rather than cut (UnitTreeTooLarge). Strict,
 * and org-scoped (fail closed). `codeOnly` (the week's My unit, as readReach's for a search): a failed read throws the PostgREST
 * code alone, never handleSupabaseError's message, which can quote the frontier's ids.
 */
export async function unitTree(organizationId: string, unitId: number, opts: { codeOnly?: boolean } = {}): Promise<number[]> {
    if (!organizationId) throw new Error('unitTree: organizationId is required');
    if (!isMemberId(unitId)) throw new Error('unitTree: a unit is required');
    const seen = new Set<number>([unitId]);
    let frontier = [unitId];
    while (frontier.length > 0) {
        const { data, error } = await supabase.from('units').select('id')
            .eq('organization_id', organizationId).in('parent_unit_id', frontier).order('id', { ascending: true }).limit(UNIT_TREE_MAX + 1);
        readFailed(error, 'Failed to read the units under it', opts.codeOnly === true);
        const next: number[] = [];
        for (const u of (data ?? []) as Array<{ id: number }>) {
            if (isMemberId(u.id) && !seen.has(u.id)) { seen.add(u.id); next.push(u.id); }
        }
        if (seen.size > UNIT_TREE_MAX) throw new UnitTreeTooLarge();
        frontier = next;
    }
    return [...seen];
}

/** The live members posted in these units, paged by id to the end. Strict. */
async function membersInUnits(organizationId: string, unitIds: readonly number[]): Promise<Set<number>> {
    const out = new Set<number>();
    let after = 0;
    for (let page = 0; page < 50; page++) {
        const { data, error } = await supabase.from('users').select('id')
            .eq('organization_id', organizationId).in('unit_id', [...unitIds]).is('deleted_at', null)
            .gt('id', after).order('id', { ascending: true }).limit(ID_PAGE);
        handleSupabaseError({ error, message: 'Failed to read the unit members' });
        const ids = ((data ?? []) as Array<{ id: number }>).map((r) => r.id).filter(isMemberId);
        for (const id of ids) out.add(id);
        if (ids.length < ID_PAGE) return out;
        after = ids[ids.length - 1];
    }
    return out;
}

/** Posted: operations:view holders (Clients left out by the holder read); a unit's event, those in that unit and under it. */
async function tellPosted(organizationId: string, row: EventDbRow, actorId: number): Promise<void> {
    const base = {
        organizationId, kind: 'fyi' as const, category: 'org_business' as const, source: 'event', sourceId: row.id, type: 'event',
        title: EVENT_NOTICE_WORDS.posted.title, body: EVENT_NOTICE_WORDS.posted.body, link: eventLink(row.id), push: false as const,
        excludeUserIds: [actorId],
    };
    if (row.audience !== 'unit' || !isMemberId(row.unit_id)) {
        await notify({ ...base, to: { permission: 'operations:view' } });
        return;
    }
    // The unit's members first, then which of them hold operations:view: a holder list that was cut asks each member past it
    // on their own (holdersAmong), so nobody in the unit is left out by the cut.
    const inUnits = [...await membersInUnits(organizationId, await unitTree(organizationId, row.unit_id))];
    const viewing = await holdersAmong(organizationId, 'operations:view', inUnits, { left: HOLDER_CHECK_MAX });
    const users = inUnits.filter((id) => viewing.has(id));
    if (users.length === 0) return;
    await notify({ ...base, to: { users } });
}

/** Who the read rule admits among these members: operations:view holders; for a unit's event, those in that unit or under it,
 *  its author and operations:manage holders. Strict. */
async function readersAmong(organizationId: string, row: EventDbRow, memberIds: readonly number[]): Promise<number[]> {
    // One bound for the whole notice: both permissions' own checks draw on it (never HOLDER_CHECK_MAX each).
    const budget = { left: HOLDER_CHECK_MAX };
    const viewing = await holdersAmong(organizationId, 'operations:view', memberIds, budget);
    let admitted = memberIds.filter((id) => viewing.has(id));
    if (row.audience === 'unit' && isMemberId(row.unit_id) && admitted.length > 0) {
        const inUnits = await membersInUnits(organizationId, await unitTree(organizationId, row.unit_id));
        const managing = await holdersAmong(organizationId, 'operations:manage', admitted.filter((id) => !inUnits.has(id) && id !== row.posted_by), budget);
        admitted = admitted.filter((id) => inUnits.has(id) || id === row.posted_by || managing.has(id));
    }
    return admitted;
}

/** Members asked on their own at once, past a holder list's cut. */
const HOLDER_CHECK_BATCH = 8;
/** The most members asked on their own for one notice, across every permission it asks (each check is a few reads on the
 *  shared pool); past it, left out (logged). */
const HOLDER_CHECK_MAX = 500;

/**
 * Which of these members hold the permission. The holder list answers for the members on it; when it was cut (`saturated`: past
 * HOLDER_CAP_MAX holders, or its office half unread) each member past the cut is asked on their own (`userHoldsPermission`, the
 * gate's own answer), a few at a time, drawing on the notice's one `budget` (HOLDER_CHECK_MAX in all), since the members asked
 * about are bounded and the holders are not. A member whose own check fails, or past that bound, is left out (logged). Strict on
 * the list itself.
 */
async function holdersAmong(organizationId: string, permission: 'operations:view' | 'operations:manage', memberIds: readonly number[], budget: { left: number }): Promise<Set<number>> {
    const held = new Set<number>();
    if (memberIds.length === 0) return held;
    const { ids, saturated } = await usersHoldingPermission(organizationId, permission, { cap: HOLDER_CAP_MAX });
    const listed = new Set(ids);
    for (const id of memberIds) if (listed.has(id)) held.add(id);
    if (!saturated) return held;
    const past = [...new Set(memberIds.filter((id) => !listed.has(id)))];
    const room = Math.max(0, budget.left);
    if (past.length > room) log.warn('events: members past the holder cut left out', { organizationId, permission, left: past.length - room });
    const rest = past.slice(0, room);
    budget.left = room - rest.length;
    for (let i = 0; i < rest.length; i += HOLDER_CHECK_BATCH) {
        const batch = rest.slice(i, i + HOLDER_CHECK_BATCH);
        const answers = await Promise.all(batch.map((id) => userHoldsPermission(organizationId, id, permission).catch((err: unknown) => {
            log.warn('events: an own permission check failed, the member left out', { organizationId, permission, userId: id, err });
            return false;
        })));
        batch.forEach((id, k) => { if (answers[k]) held.add(id); });
    }
    return held;
}

/** Changed or cancelled: only those who said Going or Maybe, live members (never a Client, never a member gone) the read rule
 *  still admits (a member moved out of the unit's tree, or who lost operations:view, is not told of a page they cannot open). */
async function tellAnswered(organizationId: string, row: EventDbRow, what: 'changed' | 'cancelled', actorId: number): Promise<void> {
    const eventId = row.id;
    const clientRoleId = (await getSystemRoles(organizationId)).client?.id;
    if (typeof clientRoleId !== 'number') throw new Error('tellAnswered: the Client role could not be placed');
    const users: number[] = [];
    let after = 0;
    for (let page = 0; page < 50; page++) {
        const { data, error } = await supabase.from('org_event_answers').select(`user_id, ${LIVE_MEMBER}`)
            .eq('organization_id', organizationId).eq('event_id', eventId).in('answer', ['going', 'maybe'])
            .is('member.deleted_at', null).or(notClientMember(clientRoleId), { referencedTable: 'member' })
            .gt('user_id', after).order('user_id', { ascending: true }).limit(ID_PAGE);
        handleSupabaseError({ error, message: 'Failed to read who answered' });
        const ids = ((data ?? []) as Array<{ user_id: number }>).map((r) => r.user_id).filter(isMemberId);
        users.push(...ids);
        if (ids.length < ID_PAGE) break;
        after = ids[ids.length - 1];
    }
    if (users.length === 0) return;
    const readers = await readersAmong(organizationId, row, users);
    if (readers.length === 0) return;
    const words = EVENT_NOTICE_WORDS[what];
    await notify({
        organizationId, to: { users: readers }, kind: 'fyi', category: 'org_business', source: 'event', sourceId: eventId, type: 'event',
        title: words.title, body: words.body, link: eventLink(eventId), push: false, excludeUserIds: [actorId],
    });
}
