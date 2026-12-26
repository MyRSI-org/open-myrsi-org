// =============================================================================
// The member record's read (`personnel_record` subset).
// =============================================================================
// The one file: the same bytes for the member, a lead and HR, each section gated on the server. Org
// guard first; the subject read with USER_SELECT_QUERY (read parity with `user_detail`) and
// projected through stripSensitiveUserFields; null for a missing, cross-org, departed or Client
// subject (ONE 404, no oracle); every section wrapped to `{ state: 'unavailable' }` on error.
//
// What each section reads, and who gets it:
//   subject          — toChipData of the STRIPPED row + handle, seats, member since, probation end
//                      (from the open started onboarding track, the one source, while People Ops is
//                      on; anyone else reads null). profile — member_profiles through
//                      projectProfile: hidden ≡ empty to anyone but the member; the member's IANA
//                      zone never leaves (only its offset label). For the member themselves `null`
//                      means the read FAILED (a missing row is an OwnMemberProfile with everything
//                      empty); for anyone, a failed read also sets `profileUnavailable`, so it is
//                      never the bytes of "offered nothing". events — member_record_events, newest
//                      first, capped, with a ListMeta: its filter is all SQL (org + subject), so
//                      the meta is honest. Any record viewer reads it, except a probation line,
//                      which is filtered IN SQL for a viewer who may not read the member's
//                      probation, so the meta stays SQL-complete. A rank line's reason (066) only
//                      for the member and user:manage:conduct_record; no one else reads a reason on
//                      any line. positions — user_position_history_unified, any record viewer: the
//                      HR seats, and the Government seats only while that module is on AND the
//                      viewer holds gov:view (filtered in SQL; a switch that cannot be read makes
//                      the section unavailable). operations — only while Operations is ON and the
//                      viewer holds operations:view (a switch that cannot be read is `unavailable`,
//                      never "off"). The operations the member TOOK PART IN, dated by when they RAN
//                      (012's computed field operation_ran_at). Rows and count go through the
//                      viewer's operation visibility IN SQL (clearance, the marker anti-join, the
//                      operations:manage / owner bypass of viewerCanSeeOperation) so no count ever
//                      includes an operation the viewer cannot open. The first page rides the
//                      record with `operationsNext`; older pages come from getPersonnelHistoryPage
//                      (`personnel_history_page`), under the same gates. requests — the COMPLETED
//                      requests the member responded to, with a close time, dated by it: the count
//                      for anyone; the rows (a page of 25, no client, no location, no rating,
//                      `requestsNext`) only for the member or a board reader. certifications /
//                      commendations / specialisations — from the stripped row. clearance — the
//                      level when the strip left it; markers only when the strip left them; the
//                      history only for the member or admin:user:manage_clearance. With no level
//                      now, those two viewers still get the markers and the history (level null).
//                      conduct — only when the strip left it (the member, or
//                      user:manage:conduct_record). personnelNotes — the member's OWN personnel
//                      notes, on their own record only; absent when empty. Admin notes never ride
//                      this payload, for anyone. historySince — the org's 16.0
//                      `personnel.records_and_profiles` release notice's created_at: the day the
//                      history began. Null ⇒ the line is omitted.
//
//   The sum of the member's awards' stamped values, on their OWN record alone (read only
//                      when viewer is subject, keyset-paged, null when the read fails: drawn Unavailable, never 0). No
//                      other viewer's payload has the key, and nothing sorts or ranks by it.
//
// Never on this payload: reputation, averageRating, the role tier or id, permissions, discordId, any
// note except the member's own personnel notes (self only), voiceChannelName, tokensValidFrom,
// timezone, date format, presence, an RSVP or an attendance mark.
import type {
    PersonnelRecord, User, RecordRead, RecordEvent, RecordSubject, MemberChipData, ListMeta,
    LimitingMarker, SpecializationTag, PositionHistoryEntry,
    ServiceRequestStatus, ConductRecordType, MemberProfileView, OwnMemberProfile,
    RecordCursor, RecordHistoryPage, RecordHistorySection, RecordOperationRow, RecordRequestRow, RecordOnboarding, RecordOwedClearance,
} from '../../types.js';
import { OperationStatus } from '../../types.js';
import { supabase, getSystemRoles, moduleSwitchOf } from './common.js';
import { getUserForRecord, getRecordSubjectAccessRow, getUserPositionHistory, getClearanceHistory } from './users.js';
import { stripSensitiveUserFields } from './userFilters.js';
import { projectStaffNotesForReader, type StaffNoteHolder } from './staffNoteLinks.js';
import { toMemberRecordEvent, toMemberProfileRow } from './mappers.js';
import { MEMBER_PROFILE_SELECT } from './memberProfiles.js';
import { readChecklist } from './peopleOpsReads/onboarding.js';
import { readRecordOwedClearance } from './peopleOpsReads/clearanceGrant.js';
import { CLEARANCE_WRITE_PERMISSION } from './clearanceNotices.js';
import { awayUntilOf, readOwnAway } from './absences.js';
import { readConductLinks } from './government/reads/justice/conductLinks.js';
import { markerGateOf, unheldMarkerEmbed, applyMarkerGate, type MarkerGateable } from './markerGate.js';
import { OP_MARKING_COLS, isClassifiedOpRow, type OpMarkingRow } from '../operations/classified.js';
import { canReadRequestBoard } from './requestScope.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { hasAnyStaffViewPerm } from '../staffPerms.js';
import { projectProfile, type MemberProfileRow, type RecordEventField } from '../memberProfile.js';
import { toChipData } from '../memberChip.js';
import { listMetaOf } from '../listMeta.js';
import { holdsAnyOf, mayReadProbation } from '../personnelVisibility.js';
import { isRecordHistorySection, normaliseCursorId, recordCursorProblem } from '../recordHistory.js';
import {
    RECORD_EVENTS_CAP, RECORD_ROWS_CAP, RECORD_SHOWS_OPERATIONS_COUNT,
    RECORD_OP_ABSENT_ATTENDANCE, RECORD_OP_DECLINED_RSVP, RECORD_OP_PRESENT_ATTENDANCE, RECORD_REQUEST_STATUSES,
} from '../memberRecordConfig.js';
import type { Tables } from './rows.js';
import { RUN_GRANT_LIVE_STATUSES, RUN_SCOPE_NAME } from './opGrants.js';
import { log as baseLog } from '../log.js';
import { startRead } from '../startRead.js';

const log = baseLog.child({ module: 'db.memberRecord' });

/** users.id is int4: an id past this can name no member (and would be a Postgres range error). */
const INT4_MAX = 2_147_483_647;

/** The history line's columns, and the actor as a chip (never more than a chip carries). */
export const MEMBER_RECORD_EVENT_SELECT =
    'id, kind, seat, field, from_label, to_label, actor_system, created_at, reason, actor:users!member_record_events_actor_user_id_fkey(id, organization_id, name, display_name, avatar_url)';

/** The release notice whose first write dates the history (written once by the 16.0 uplift). */
const HISTORY_NOTICE = { version: '16.0', module: 'personnel', key: 'records_and_profiles' } as const;

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

/** A to-one embed PostgREST may hand back as an object or a one-element array. */
function one<T>(v: T | T[] | null | undefined): T | null {
    if (Array.isArray(v)) return v[0] ?? null;
    return v ?? null;
}

/** A section's read, or that it could not be read. Logged, never thrown. */
async function settle<T>(section: string, organizationId: string, read: () => Promise<T>): Promise<RecordRead<T>> {
    try {
        return { state: 'ok', data: await read() };
    } catch (err) {
        log.warn('record section unavailable', { organizationId, section, err });
        return { state: 'unavailable' };
    }
}

/** A person embedded in a row (an awarder, an author, an actor), as a chip. Unknown / id 0 ⇒ null. */
type PersonEmbed = { id?: unknown; name?: unknown; display_name?: unknown; avatar_url?: unknown; organization_id?: unknown };
/** The embed is of an account since deleted (the award's signer left the platform). */
const byFormer = (p: unknown): boolean => !!p && typeof p === 'object' && (p as { former?: unknown }).former === true;

function chipOfEmbed(p: PersonEmbed | null | undefined, organizationId?: string): MemberChipData | null {
    if (!p || !isId(p.id)) return null;
    // An actor embed carries its org: a person from another tenant is never named here.
    if (organizationId !== undefined && p.organization_id !== organizationId) return null;
    const name = text(typeof p.display_name === 'string' ? p.display_name.trim() : null) ?? text(p.name) ?? 'Unknown';
    return toChipData({ id: p.id, name, avatarUrl: text(p.avatar_url) ?? undefined });
}

/** The Client role test, by the system Client ROLE ID. While that id is unknown everyone reads as a Client (fail closed), never the staff test. */
function onClientRole(u: Pick<User, 'roleId'>, clientRoleId: number | null): boolean {
    if (clientRoleId === null) return true;
    return u.roleId === clientRoleId;
}

async function clientRoleIdOf(organizationId: string): Promise<number | null> {
    try {
        return (await getSystemRoles(organizationId))?.client?.id ?? null;
    } catch (err) {
        log.warn('record: the Client role id could not be read', { organizationId, err });
        return null;
    }
}

// ── The sections' reads ─────────────────────────────────────────────────────────────────────────

type EventRow = Pick<Tables<'member_record_events'>, 'id' | 'kind' | 'seat' | 'field' | 'from_label' | 'to_label' | 'actor_system' | 'created_at' | 'reason'>
    & { actor?: PersonEmbed | PersonEmbed[] | null };

/** A `profile` line about the probation dates: only the member and PROBATION_VISIBLE_PERMS read it. */
const PROBATION_FIELD: RecordEventField = 'probation';

/** A withdrawn conduct entry's line: only the member and conduct readers (user:manage:conduct_record) read it. */
const CONDUCT_WITHDRAWN_KIND = 'conduct_withdrawn';

async function readEvents(
    organizationId: string, userId: number, opts: { withholdProbation: boolean; withholdConduct: boolean; withholdReason: boolean },
): Promise<{ rows: RecordEvent[]; meta: ListMeta }> {
    let query = supabase.from('member_record_events')
        .select(MEMBER_RECORD_EVENT_SELECT)
        .eq('organization_id', organizationId)
        .eq('user_id', userId);
    // The meta is computed on this same query and stays SQL-complete. The is.null arm is
    // load-bearing: a bare neq would also drop every line with no field (rank, unit…).
    if (opts.withholdProbation) query = query.or(`field.is.null,field.neq.${PROBATION_FIELD}`);
    // The same for a withdrawn conduct entry (its type and the officer); the Conduct card is the member's and conduct
    // readers' alone, so its line is filtered IN SQL for anyone else (kind is NOT NULL, so a bare neq is exact).
    if (opts.withholdConduct) query = query.neq('kind', CONDUCT_WITHDRAWN_KIND);
    const { data, error } = await query
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(RECORD_EVENTS_CAP);
    if (error) throw new Error(`member_record_events: ${error.code ?? 'error'}`);
    const rows = ((data || []) as unknown as EventRow[])
        .slice(0, RECORD_EVENTS_CAP)
        // A rank line's reason reaches only the Conduct card's readers. Every officer's move carries words and a sanction's
        // carried-out demotion carries none, so for anyone else a line without words would name the sanction; they read no reason
        // on any line. Dropped here, before the mapper, so it never leaves the server for them.
        .map((r) => toMemberRecordEvent(opts.withholdReason ? { ...r, reason: null } : r, chipOfEmbed(one(r.actor), organizationId)));
    return { rows, meta: listMetaOf(rows, RECORD_EVENTS_CAP, (e) => e.at) };
}

/** A track's ticks read whole, or refused (one per live item at most; archived items' ticks are dropped). */
const RECORD_TICKS_MAX = 200;

/** The track's ticks as an embed of the record's track read (028's composite key hr_onboarding_ticks_track_fkey: org and track). */
const RECORD_TICKS_EMBED = 'ticks:hr_onboarding_ticks!hr_onboarding_ticks_track_fkey(item_id)';

/** The record's onboarding columns: the record's read and the week's leg select the same (read parity). */
const RECORD_TRACK_SELECT = 'id, started_at, ends_at, sponsor_user_id, sponsor_word, sponsor_word_at';

/** readRecordOnboarding's predicate, shared with the week's leg: this org's open tracks (no verdict yet). */
const recordTracks = (organizationId: string, select: string, cap: number) => supabase.from('hr_onboarding_tracks')
    .select(select)
    .eq('organization_id', organizationId)
    .is('verdict', null)
    .limit(cap);

/** One onboarding review the week draws in Mine: the track, its member, and the end it may send this viewer. */
export interface WeekOnboardingRow { id: string; memberId: number; endsAt: string; own: boolean }

/**
 * The week: readRecordOnboarding's rule exactly, as a point row on the track's end. The member's own open track always (the record sends a member their own end); a track the viewer sponsors
 * (`sponsor_user_id` the viewer, in SQL) only where the record would send them its end: they may open another member's record (a staff view permission) AND read probation (mayReadProbation, a
 * PROBATION_VISIBLE_PERMS grant), because the record sends a sponsor the track but its end only to a probation reader, and a row's place IS that end. A plain-member sponsor gets no row (no read is
 * made). A sponsored member is live in this org and never on the Client ROLE ID (the record's own 404s), on the track's member key as an inner embed that also keeps the member in the org (defence in
 * depth over 028's composite key). Each leg windowed on `ends_at` in SQL, at cap+1, the earliest first; one statement after the other. Strict: a failed read throws its code alone.
 */
export async function readWeekOnboarding(
    organizationId: string, viewerId: number, perms: readonly string[] | null | undefined, clientRoleId: number,
    ask: { from: string; to: string; cap: number },
): Promise<{ rows: WeekOnboardingRow[]; more: boolean }> {
    if (!organizationId) throw new Error('readWeekOnboarding: organizationId is required');
    if (!isId(viewerId)) throw new Error('readWeekOnboarding: the viewer is required');
    const cap = Math.min(Math.max(Math.trunc(ask.cap) || 1, 1), 999);
    type Track = { id: string; user_id?: number | null; ends_at: string | null };
    const codeOnly = (error: { code?: string } | null, what: string): Error => {
        const e = new Error(`hr_onboarding_tracks: ${what}`) as Error & { code?: string };
        if (typeof error?.code === 'string') e.code = error.code;
        return e;
    };
    // 028's one-open index: a member has at most one open track.
    const own = await recordTracks(organizationId, RECORD_TRACK_SELECT, 1)
        .eq('user_id', viewerId)
        .gte('ends_at', ask.from)
        .lt('ends_at', ask.to)
        .order('accepted_at', { ascending: false });
    if (own.error) throw codeOnly(own.error, 'your onboarding');
    const rows: WeekOnboardingRow[] = [];
    for (const t of (own.data ?? []) as unknown as Track[]) {
        if (typeof t.ends_at === 'string') rows.push({ id: String(t.id), memberId: viewerId, endsAt: t.ends_at, own: true });
    }
    if (!(hasAnyStaffViewPerm([...(perms ?? [])]) && mayReadProbation(false, perms))) return { rows, more: false };
    const sponsored = await recordTracks(organizationId, `${RECORD_TRACK_SELECT}, user_id, member:users!hr_onboarding_tracks_member_fkey!inner(id)`, cap + 1)
        .eq('sponsor_user_id', viewerId)
        .neq('user_id', viewerId)
        .is('member.deleted_at', null)
        .eq('member.organization_id', organizationId)
        .or(`role_id.is.null,role_id.neq.${Math.trunc(clientRoleId)}`, { referencedTable: 'member' })
        .gte('ends_at', ask.from)
        .lt('ends_at', ask.to)
        .order('ends_at', { ascending: true })
        .order('id', { ascending: true });
    if (sponsored.error) throw codeOnly(sponsored.error, 'the tracks you sponsor');
    const read = (sponsored.data ?? []) as unknown as Track[];
    for (const t of read.slice(0, cap)) {
        if (typeof t.ends_at === 'string' && isId(t.user_id)) rows.push({ id: String(t.id), memberId: t.user_id, endsAt: t.ends_at, own: false });
    }
    return { rows, more: read.length > cap };
}

/**
 * The member's open onboarding track, for the member and the track's own sponsor only, so the sponsor's notice ("Open their
 * record to see their onboarding") lands on the checklist they tick. For anyone but the member the sponsor filter runs IN
 * SQL: a viewer who does not sponsor them reads nothing, the same bytes as no track. The probation end rides only for a
 * viewer who reads probation. The sponsor's word (059) rides for the sponsor only, never the member. Strict: a failed read
 * throws.
 */
async function readRecordOnboarding(
    organizationId: string, memberId: number, viewerId: number, isSelf: boolean, perms: readonly string[] | null | undefined,
): Promise<RecordOnboarding | null> {
    // The track's ticks ride the track's own statement, joined on 028's composite key (org, track): read only for a track
    // the viewer reads, the sponsor filter included, in the same order and to the same ceiling as their own read was.
    let query = recordTracks(organizationId, `${RECORD_TRACK_SELECT}, ${RECORD_TICKS_EMBED}`, 1).eq('user_id', memberId);
    if (!isSelf) query = query.eq('sponsor_user_id', viewerId);
    // The org's checklist: on the member's own record it is read beside the track; anyone else reads it only once the sponsor
    // filter has given them a track, so a viewer who sponsors no one sends no statement for it.
    const checklistBeside = isSelf ? startRead(() => readChecklist(organizationId)) : null;
    // 028's one-open index: a member has at most one open track.
    const { data, error } = await query
        .order('accepted_at', { ascending: false })
        .order('item_id', { ascending: true, referencedTable: 'ticks' })
        .limit(RECORD_TICKS_MAX + 1, { referencedTable: 'ticks' });
    if (error) throw new Error(`hr_onboarding_tracks: ${error.code ?? 'error'}`);
    const t = ((data ?? []) as unknown as Array<{ id: string; started_at: string | null; ends_at: string | null; sponsor_user_id: number | null; sponsor_word?: string | null; sponsor_word_at?: string | null; ticks?: unknown }>)[0];
    if (!t) return null;
    const checklist = await (checklistBeside ?? readChecklist(organizationId));
    if (!Array.isArray(t.ticks)) throw new Error('hr_onboarding_ticks: no rows');
    const tickRows = t.ticks as Array<{ item_id: string }>;
    if (tickRows.length > RECORD_TICKS_MAX) throw new Error('hr_onboarding_ticks: past its ceiling');
    const live = new Set(checklist.map((i) => i.id));
    const sponsorUserId = isId(t.sponsor_user_id) ? t.sponsor_user_id : null;
    return {
        trackId: String(t.id),
        started: typeof t.started_at === 'string',
        endsAt: mayReadProbation(isSelf, perms) && typeof t.ends_at === 'string' ? t.ends_at : null,
        sponsorUserId,
        checklist: checklist.map((i) => ({ id: i.id, label: i.label })),
        tickedItemIds: tickRows.map((r) => String(r.item_id)).filter((id) => live.has(id)),
        mayTick: !isSelf && sponsorUserId !== null && sponsorUserId === viewerId,
        ...(!isSelf && sponsorUserId !== null && sponsorUserId === viewerId
            ? { sponsorWord: typeof t.sponsor_word === 'string' && t.sponsor_word.length > 0 && typeof t.sponsor_word_at === 'string' ? { text: t.sponsor_word, at: t.sponsor_word_at } : null }
            : {}),
    };
}

/**
 * The probation end, from the member's open STARTED track (an accepted track has no end yet). Only the end: the
 * track's checklist and sponsor stay the member's and the sponsor's (readRecordOnboarding). Strict: a failed read
 * throws.
 */
async function readProbationEnd(organizationId: string, memberId: number): Promise<string | null> {
    const { data, error } = await supabase.from('hr_onboarding_tracks')
        .select('ends_at')
        .eq('organization_id', organizationId)
        .eq('user_id', memberId)
        .is('verdict', null)
        .not('started_at', 'is', null)
        // 028's one-open index: a member has at most one open track.
        .order('accepted_at', { ascending: false })
        .limit(1);
    if (error) throw new Error(`hr_onboarding_tracks: ${error.code ?? 'error'}`);
    const t = ((data ?? []) as Array<{ ends_at: string | null }>)[0];
    return t && typeof t.ends_at === 'string' ? t.ends_at : null;
}

/** Does the member hold an open track (028's one-open index Strict: a failed read throws. */
async function hasOpenTrack(organizationId: string, memberId: number): Promise<boolean> {
    const { data, error } = await supabase.from('hr_onboarding_tracks')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('user_id', memberId)
        .is('verdict', null)
        .limit(1);
    if (error) throw new Error(`hr_onboarding_tracks: ${error.code ?? 'error'}`);
    return ((data ?? []) as unknown[]).length > 0;
}

async function readProfileRow(organizationId: string, userId: number): Promise<MemberProfileRow | null> {
    const { data, error } = await supabase.from('member_profiles')
        .select(MEMBER_PROFILE_SELECT)
        .eq('user_id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw new Error(`member_profiles: ${error.code ?? 'error'}`);
    return data ? toMemberProfileRow(data) : null;
}

function headCount(step: string, res: { count: number | null; error: { code?: string } | null }): number {
    if (res.error) throw new Error(`${step}: ${res.error.code ?? 'error'}`);
    const n = res.count;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw new Error(`${step}: no count`);
    return n;
}

// ── The history's pages ──────────────────────────────────────────────────────────────
// Operations and requests page on a keyset: (at desc, id desc), where `at` is what the row is dated
// by. Each read asks for one row more than a page, so `next` is exact: the cut's last row when more
// exist, null when the list is complete. It is decided only from rows this viewer may open, and the
// cursor is a comparison, never a lookup of "its" row (a lookup would be an oracle).

/** A keyset filter built by keysetAfter, and only by it: the one road from a cursor to a filter. */
type Keyset = string & { readonly __recordKeyset: unique symbol };

/** The column each section is dated, ordered and paged by: an operation's run date, a request's close. */
const pageColumn = (section: RecordHistorySection): string => (section === 'operations' ? OP_RAN_AT : 'closed_at');

/**
 * The keyset arm: every row strictly older than the cursor. The cursor is checked HERE
 * (recordCursorProblem: its alphabets admit no comma, paren or quote) and a bad one throws; the
 * page reader builds it before anything is read. `before` travels VERBATIM (a Date round-trip drops
 * the microseconds PostgREST emits and would skip a row that ties at the boundary); the id is compared
 * the way the column stores it.
 */
function keysetAfter(section: RecordHistorySection, cursor: RecordCursor | null | undefined): Keyset {
    const problem = recordCursorProblem(section, cursor?.before, cursor?.beforeId);
    if (problem !== null) throw new Error(`record history: invalid cursor (${problem})`);
    // recordCursorProblem refused a missing cursor and any field that is not its shape.
    const { before, beforeId } = cursor as RecordCursor;
    const column = pageColumn(section);
    const id = normaliseCursorId(section, beforeId);
    return `${column}.lt.${before},and(${column}.eq.${before},id.lt.${id})` as Keyset;
}

/**
 * One page of rows already in SQL order and fetched N+1: the first RECORD_ROWS_CAP, and `next` = the
 * cut's last row iff there were more.
 */
function pageOf<T extends { id: string; at: string }>(rows: T[]): RecordHistoryPage<T> {
    const cut = rows.slice(0, RECORD_ROWS_CAP);
    const last = cut[cut.length - 1];
    return { rows: cut, next: rows.length > RECORD_ROWS_CAP && last ? { before: last.at, beforeId: last.id } : null };
}

/** A timestamptz as PostgREST emits one: date, time, up to microseconds (trailing zeros trimmed), an offset. */
const EMITTED_TIMESTAMP_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/;

/**
 * The instant a timestamp names, in microseconds since the epoch, or null when it is not one. The
 * string itself is never re-formatted (a cursor carries it verbatim): the whole seconds are parsed
 * with their offset and the fraction is read as digits, so no microsecond is lost.
 */
function instantMicros(ts: string): number | null {
    const m = EMITTED_TIMESTAMP_RE.exec(ts);
    if (!m) return null;
    const [, day, time, fraction = '', zone] = m;
    const offset = zone === 'Z' ? 'Z' : `${zone.slice(0, 3)}:${zone.slice(3).replace(':', '') || '00'}`;
    const seconds = Date.parse(`${day}T${time}${offset}`);
    if (Number.isNaN(seconds)) return null;
    return seconds * 1000 + Number(fraction.padEnd(6, '0'));
}

/**
 * SQL's order, (at desc, id desc), for the two-leg merge: `at` compared as the INSTANT it names (as
 * Postgres compares timestamptz), so the order holds whatever offset the database emits (it runs in
 * UTC, the Supabase default, but nothing here depends on that); a uuid's text order is its byte order.
 * Every `at` reaching here parsed (toOpRows refuses one that does not).
 */
const newestFirst = (a: { id: string; atMicros: number }, b: { id: string; atMicros: number }): number =>
    a.atMicros < b.atMicros ? 1 : a.atMicros > b.atMicros ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;

// ── Requests: the COMPLETED requests the member responded to, dated by their close ────
// service_requests is the parent, so the order and the keyset are its own columns; the responder
// embed is the join (`!inner`, filtered to the member) and projects nothing past its user_id.

const REQ_RECORD_SELECT = 'id, service_type, status, closed_at, me:request_responders!inner(user_id)';
const REQ_COUNT_SELECT = 'id, me:request_responders!inner(user_id)';

/**
 * THE record's request rule, for the count, the first page and every page: this org's requests in
 * RECORD_REQUEST_STATUSES with a close time, that the member responded to.
 */
function requestQuery(organizationId: string, subjectId: number, select: string, head: boolean, counted = false) {
    return supabase.from('service_requests')
        .select(select, head ? { count: 'exact', head: true } : counted ? { count: 'exact' } : undefined)
        .eq('organization_id', organizationId)
        .in('status', [...RECORD_REQUEST_STATUSES])
        .not('closed_at', 'is', null)
        .eq('me.user_id', subjectId);
}

async function countRequests(organizationId: string, subjectId: number): Promise<number> {
    return headCount('service_requests count', await requestQuery(organizationId, subjectId, REQ_COUNT_SELECT, true));
}

type RequestRow = { id?: unknown; service_type?: unknown; status?: unknown; closed_at?: unknown };

/** A malformed row throws: a skipped row would make the page shorter than its cursor claims. */
function toRequestRows(data: unknown): RecordRequestRow[] {
    if (!Array.isArray(data)) throw new Error('service_requests rows: no rows');
    return (data as RequestRow[]).map((r) => {
        if (typeof r.id !== 'string' || typeof r.closed_at !== 'string') throw new Error('service_requests rows: a row with no id or close time');
        return {
            id: r.id,
            serviceType: typeof r.service_type === 'string' ? r.service_type : '',
            status: r.status as ServiceRequestStatus,
            at: r.closed_at,
        };
    });
}

/** The member's requests strictly older than the keyset (null: the newest), one page, dated by when they closed. */
async function readRequestsPage(organizationId: string, subjectId: number, after: Keyset | null): Promise<RecordHistoryPage<RecordRequestRow>> {
    const query = requestQuery(organizationId, subjectId, REQ_RECORD_SELECT, false);
    const { data, error } = await (after ? query.or(after) : query)
        .order('closed_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(RECORD_ROWS_CAP + 1);
    if (error) throw new Error(`service_requests rows: ${error.code ?? 'error'}`);
    // One query: its rows are already in SQL's order (the id compares under the column's collation).
    return pageOf(toRequestRows(data));
}

/**
 * The record's requests for a viewer who reads the rows: the first page and the count from ONE statement (the rule's own
 * exact count over the same filter, before the page's limit). Still two sections, each settled on its own: rows that do not
 * parse leave the count, and a count that did not come back leaves the rows. When the statement itself fails, the count is
 * asked on its own, as it was before it rode the rows, so a failed page never takes a count that can still be read.
 */
async function readRequestsFirst(organizationId: string, subjectId: number): Promise<{ count: RecordRead<number>; page: RecordRead<RecordHistoryPage<RecordRequestRow>> }> {
    const statement = await settle('requests_rows', organizationId, async () => {
        const res = await requestQuery(organizationId, subjectId, REQ_RECORD_SELECT, false, true)
            .order('closed_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(RECORD_ROWS_CAP + 1);
        if (res.error) throw new Error(`service_requests rows: ${res.error.code ?? 'error'}`);
        return res;
    });
    if (statement.state === 'unavailable') {
        return { page: statement, count: await settle('requests_count', organizationId, () => countRequests(organizationId, subjectId)) };
    }
    const res = statement.data;
    const [page, count] = await Promise.all([
        // One query: its rows are already in SQL's order (the id compares under the column's collation).
        settle('requests_rows', organizationId, async () => pageOf(toRequestRows(res.data))),
        settle('requests_count', organizationId, async () => headCount('service_requests count', res)),
    ]);
    return { count, page };
}

// ── Operations: the ones the member TOOK PART IN, dated by when they ran ─────────────

/**
 * The run date, as PostgREST names it: 012's computed field `operation_ran_at(operations)` = when it
 * went live, else its schedule, else when it concluded, else when it was filed. Selected, ordered
 * and compared like a column. Never ordered from an embedded operation (PostgREST refuses a computed
 * field of an embed in `order`, 42846): `operations` stays the parent.
 */
const OP_RAN_AT = 'operation_ran_at';
/** `me` is the member's roster row: the join, filtered on RSVP and attendance, never projecting either. */
const OP_RECORD_SELECT = `id, name, status, ran_at:${OP_RAN_AT}, me:operation_participants!inner(user_id, role_requested), ${OP_MARKING_COLS}`;
const OP_COUNT_SELECT = 'id, me:operation_participants!inner(user_id)';

/** "col is NULL, or matches none of the patterns". The is.null arm is load-bearing: a bare not.ilike drops a NULL. */
function noneOf(column: string, patterns: readonly string[]): string {
    const nots = patterns.map((p) => `${column}.not.ilike.${p}`);
    return `or(${column}.is.null,${nots.length === 1 ? nots[0] : `and(${nots.join(',')})`})`;
}

/**
 * The took-part tree on the roster row, ONE embedded logic tree (two `me.or` params would AND, and
 * could not say "a present mark wins"): a present mark, OR (not a miss AND not a declined RSVP).
 * Proven on real PostgREST 12.2–16.4 over Postgres 17 and 18.
 */
const TOOK_PART_ME_OR = [
    ...RECORD_OP_PRESENT_ATTENDANCE.map((p) => `attendance_status.ilike.${p}`),
    `and(${noneOf('attendance_status', RECORD_OP_ABSENT_ATTENDANCE)},${noneOf('rsvp_status', RECORD_OP_DECLINED_RSVP)})`,
].join(',');

interface TookPartFilterable<Q> {
    eq(column: string, value: unknown): Q;
    or(filters: string, options?: { referencedTable?: string }): Q;
}

/**
 * THE record's took-part rule: a Concluded operation whose roster row for the member is a present
 * mark (Attended, Late), or else neither a miss (No Show, Excused) nor a declined RSVP. A present
 * mark wins over a declined RSVP; an unanswered RSVP with no mark counts. The count, the first page
 * and every page run through this one builder, so they cannot drift. The roster embed is FILTERED on
 * RSVP and attendance and never projects them: no "declined" or "no show" reaches a record. SEAM:
 * when the Operations rebuild records who actually flew, this reads that record instead, and nothing
 * else here changes.
 */
function tookPart<Q extends TookPartFilterable<Q>>(query: Q): Q {
    return query.eq('status', OperationStatus.Concluded).or(TOOK_PART_ME_OR, { referencedTable: 'me' });
}

function operationQuery(organizationId: string, subjectId: number, select: string, head: boolean, counted = false) {
    return tookPart(supabase.from('operations')
        .select(select, head ? { count: 'exact', head: true } : counted ? { count: 'exact' } : undefined)
        .eq('organization_id', organizationId)
        .eq('me.user_id', subjectId));
}
type OperationQuery = ReturnType<typeof operationQuery>;

/** What a viewer-gated operations leg needs of its query (the PostgREST builder satisfies it). */
export interface OperationLegQuery<Q> extends MarkerGateable<Q> {
    or(filters: string, options?: { referencedTable?: string }): Q;
    eq(column: string, value: unknown): Q;
}

/**
 * The legs whose union is exactly the operations of `base` that the VIEWER may open:
 * viewerCanSeeOperation (lib/opVisibility.ts), in SQL. The record's took-part list and the unit page's
 * "what it has done" both read through it, so the two cannot drift.
 *   - operations:manage (a literal grant, as the predicate reads it) sees every one: one leg;
 *   - otherwise TWO disjoint legs:
 *       gated  — clearance_level ≤ the viewer's level (NULL counts as 0) AND the marker anti-join,
 *                over the operations the viewer does NOT own;
 *       owned  — the operations the viewer owns (the owner bypass: no clearance, no markers).
 * `base(gated, head)` builds the leg's query; when `gated` its select must carry
 * unheldMarkerEmbed('operation_limiting_markers'). Each leg reads rows (`head` false) or its exact count (`head` true).
 */
export function operationViewerLegs<Q extends OperationLegQuery<Q>>(
    viewer: Pick<User, 'id' | 'permissions' | 'clearanceLevel' | 'limitingMarkers'>,
    base: (gated: boolean, head: boolean) => Q,
): Array<(head: boolean) => Q> {
    const perms = viewer.permissions ?? [];
    if (perms.includes('operations:manage')) {
        return [(head) => base(false, head)];
    }
    if (!isId(viewer.id)) throw new Error('operations: the viewer has no id');
    const viewerId = viewer.id;
    const rawLevel = Number(viewer.clearanceLevel?.level ?? 0);
    const level = Number.isSafeInteger(rawLevel) && rawLevel > 0 ? rawLevel : 0;
    const gate = markerGateOf(false, viewer.limitingMarkers);
    const gated = (head: boolean) => applyMarkerGate(
        base(true, head)
            .or(`clearance_level.is.null,clearance_level.lte.${level}`)
            .or(`owner_id.is.null,owner_id.neq.${viewerId}`),
        gate,
    );
    const owned = (head: boolean) => base(false, head).eq('owner_id', viewerId);
    return [gated, owned];
}

/** What a full-verdict leg needs of its query beyond the gate's (the PostgREST builder satisfies it). */
export interface OperationFullLegQuery<Q> extends OperationLegQuery<Q> {
    in(column: string, values: readonly string[]): Q;
}

/** The viewer's own roster row on the operation (an inner embed, filtered to them: the operation goes when they hold none). */
const VIEWER_SEAT_EMBED = 'vseat:operation_participants!inner(user_id)';
/** The same row as a LEFT embed, for the anti-join `vseat IS NULL` (they hold no roster row). */
const VIEWER_NO_SEAT_EMBED = 'vseat:operation_participants(user_id)';
/** The viewer's run grant on the operation (an inner embed, filtered to them, this org and the run scope). */
const VIEWER_GRANT_EMBED = 'vgrant:operation_grants!inner(user_id)';
/** operationVerdict's open arm: neither a draft nor PIN (lib/db/opSearch.ts VERDICT_OPEN_ARM is the same rule). */
const FULL_OPEN_ARM = `and(status.neq.${OperationStatus.Planning},or(is_special.is.null,is_special.eq.false))`;
/** Its complement on the non-null columns: a draft or a PIN operation, read in full only on its roster or by a live deputy. */
const FULL_CLOSED_ARM = `status.eq.${OperationStatus.Planning},is_special.eq.true`;

/**
 * The legs whose union is exactly the operations of `base` the VIEWER reads in FULL under the Operations module's own
 * verdict (lib/operations/projection.ts operationVerdict), in SQL, before any cap or count: operationViewerLegs' clearance
 * and caveat legs WITH the verdict's draft and PIN rule. A PIN operation (is_special) or a draft the viewer neither commands
 * nor is a deputy of nor sits on is a stub or hidden there, so it never takes a row, a name or a count here. Four disjoint
 * legs (operations:manage, a literal grant as operationViewerLegs reads it, is the one bypass: one leg):
 *   owned   — the operations the viewer owns (staff: full whatever they are);
 *   open    — not owned, within their clearance and caveats, neither a draft nor PIN;
 *   roster  — not owned, within their clearance and caveats, a draft or PIN, the viewer on its roster;
 *   deputy  — not owned, within their clearance and caveats, a draft or PIN, the viewer NOT on its roster, holding a live
 *             run grant on it in this org (the operation Scheduled or Active: RUN_GRANT_LIVE_STATUSES).
 * `base(gated, head, embeds)` builds the leg's query; its select MUST end with `embeds` (each `, alias:…`), and when `gated`
 * also carry unheldMarkerEmbed('operation_limiting_markers'). The record's took-part list and its count, its history page
 * and the unit page read through this one builder, so none can drift from the verdict (tests/operationFullLegsParity).
 */
export function operationFullLegs<Q extends OperationFullLegQuery<Q>>(
    organizationId: string,
    viewer: Pick<User, 'id' | 'permissions' | 'clearanceLevel' | 'limitingMarkers'>,
    base: (gated: boolean, head: boolean, embeds: string) => Q,
): Array<(head: boolean) => Q> {
    if (!organizationId) throw new Error('operationFullLegs: organizationId is required');
    const legs = operationViewerLegs<Q>(viewer, (gated, head) => base(gated, head, ''));
    if (legs.length === 1) return legs;
    if (!isId(viewer.id)) throw new Error('operations: the viewer has no id');
    const viewerId = viewer.id;
    const [, owned] = legs;
    // The gated leg with extra embeds: operationViewerLegs' own gate, rebuilt on a base carrying them.
    const gatedWith = (embeds: string) => operationViewerLegs<Q>(viewer, (gated, head) => base(gated, head, embeds))[0];
    const open = (head: boolean) => gatedWith('')(head).or(FULL_OPEN_ARM);
    const roster = (head: boolean) => gatedWith(`, ${VIEWER_SEAT_EMBED}`)(head)
        .or(FULL_CLOSED_ARM)
        .eq('vseat.user_id', viewerId);
    const deputy = (head: boolean) => gatedWith(`, ${VIEWER_NO_SEAT_EMBED}, ${VIEWER_GRANT_EMBED}`)(head)
        .or(FULL_CLOSED_ARM)
        .eq('vseat.user_id', viewerId)
        .is('vseat', null)
        .eq('vgrant.user_id', viewerId)
        .eq('vgrant.organization_id', organizationId)
        .eq('vgrant.scope', RUN_SCOPE_NAME)
        .in('status', [...RUN_GRANT_LIVE_STATUSES]);
    return [owned, open, roster, deputy];
}

/**
 * The member's took-part operations in THIS org that the VIEWER reads in full (operationFullLegs). `counted`: each leg's rows
 * also carry the leg's exact count (the record's first page, whose count is the section's).
 */
function operationLegs(organizationId: string, subjectId: number, viewer: User, counted = false): Array<(head: boolean) => OperationQuery> {
    const selectOf = (head: boolean) => (head ? OP_COUNT_SELECT : OP_RECORD_SELECT);
    return operationFullLegs(organizationId, viewer, (gated, head, embeds) => operationQuery(organizationId, subjectId,
        `${selectOf(head)}${gated ? `, ${unheldMarkerEmbed('operation_limiting_markers')}` : ''}${embeds}`, head, counted && !head));
}

type OpRow = OpMarkingRow & { id?: unknown; name?: unknown; status?: unknown; ran_at?: unknown; me?: { role_requested?: unknown } | Array<{ role_requested?: unknown }> | null };

/**
 * A malformed row throws (the section is unavailable), never an `at` of '' that would poison a cursor
 * or a row skipped that would under-fill a page. `atMicros` is the merge's sort key, never sent.
 */
function toOpRows(data: unknown): Array<{ row: RecordOperationRow; id: string; atMicros: number }> {
    if (!Array.isArray(data)) throw new Error('operations rows: no rows');
    return (data as OpRow[]).map((raw) => {
        const atMicros = typeof raw.ran_at === 'string' ? instantMicros(raw.ran_at) : null;
        if (typeof raw.id !== 'string' || typeof raw.ran_at !== 'string' || atMicros === null) {
            throw new Error('operations rows: a row with no id or run date');
        }
        const me = one(raw.me);
        const row: RecordOperationRow = {
            id: raw.id,
            name: typeof raw.name === 'string' ? raw.name : '',
            status: raw.status as OperationStatus,
            at: raw.ran_at,
            role: me && typeof me.role_requested === 'string' && me.role_requested !== '' ? me.role_requested : null,
            ...(isClassifiedOpRow(raw) ? { classified: true as const } : {}),
        };
        return { row, id: raw.id, atMicros };
    });
}

/**
 * One page of the took-part operations the viewer may open, strictly older than the keyset (null: the
 * newest). Each leg reads N+1 on the same keyset; the N newest of a disjoint union are among the N
 * newest of each leg, and a union of N or fewer means every leg ran out, so `next` null is exact.
 */
async function readOperationsPage(organizationId: string, subjectId: number, viewer: User, after: Keyset | null): Promise<RecordHistoryPage<RecordOperationRow>> {
    return (await readOperationLegs(organizationId, subjectId, viewer, after, false)).page;
}

/**
 * The record's first page and how many took-part operations the viewer may open, from the same statements: each leg's rows
 * carry its exact count (over the leg's whole filter, before the page's limit), and the legs' counts are added. One section:
 * a leg that fails, or a count that did not come back, makes both unavailable.
 */
async function readOperationsFirst(organizationId: string, subjectId: number, viewer: User): Promise<{ page: RecordHistoryPage<RecordOperationRow>; count: number }> {
    const { page, count } = await readOperationLegs(organizationId, subjectId, viewer, null, true);
    if (count === null) throw new Error('operations count: no count');
    return { page, count };
}

async function readOperationLegs(
    organizationId: string, subjectId: number, viewer: User, after: Keyset | null, counted: boolean,
): Promise<{ page: RecordHistoryPage<RecordOperationRow>; count: number | null }> {
    const legs = operationLegs(organizationId, subjectId, viewer, counted);
    const results = await Promise.all(legs.map((leg) => {
        const query = leg(false);
        return (after ? query.or(after) : query)
            .order(OP_RAN_AT, { ascending: false })
            .order('id', { ascending: false })
            .limit(RECORD_ROWS_CAP + 1);
    }));
    const seen = new Set<string>();
    const union = results
        .flatMap((res, i) => {
            if (res.error) throw new Error(`operations rows ${i}: ${res.error.code ?? 'error'}`);
            return toOpRows(res.data);
        })
        // The legs are disjoint; the dedupe is a belt.
        .filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)))
        .sort(newestFirst)
        .map((r) => r.row);
    const count = counted ? results.reduce((n, res, i) => n + headCount(`operations count ${i}`, res), 0) : null;
    return { page: pageOf(union), count };
}

/** The day the org's history began, or null (no notice yet, or it could not be read). */
async function readHistorySince(organizationId: string): Promise<string | null> {
    try {
        const { data, error } = await supabase.from('release_notices')
            .select('created_at')
            .eq('organization_id', organizationId)
            .eq('version', HISTORY_NOTICE.version)
            .eq('module', HISTORY_NOTICE.module)
            .eq('key', HISTORY_NOTICE.key)
            .order('created_at', { ascending: true })
            .limit(1)
            .maybeSingle();
        if (error) {
            log.warn('record: the history start could not be read — the line is omitted', { organizationId, code: error.code });
            return null;
        }
        return text((data as { created_at?: unknown } | null)?.created_at);
    } catch (err) {
        log.warn('record: the history start read threw — the line is omitted', { organizationId, err });
        return null;
    }
}

// ── The record ──────────────────────────────────────────────────────────────────────────────────

const newestAward = <T extends { awardedAt: string }>(a: T, b: T): number => (a.awardedAt < b.awardedAt ? 1 : a.awardedAt > b.awardedAt ? -1 : 0);

function markerOf(m: unknown): LimitingMarker | null {
    const r = (m ?? {}) as { id?: unknown; name?: unknown; code?: unknown; description?: unknown };
    if (!isId(r.id)) return null;
    const out: LimitingMarker = { id: r.id, name: typeof r.name === 'string' ? r.name : '', code: typeof r.code === 'string' ? r.code : '' };
    if (typeof r.description === 'string' && r.description !== '') out.description = r.description;
    return out;
}

function specialisationOf(t: SpecializationTag): SpecializationTag {
    const out: SpecializationTag = { id: t.id, name: t.name };
    if (typeof t.description === 'string' && t.description !== '') out.description = t.description;
    if (typeof t.icon === 'string' && t.icon !== '') out.icon = t.icon;
    if (typeof t.imageUrl === 'string' && t.imageUrl !== '') out.imageUrl = t.imageUrl;
    return out;
}

/** Who the record is about, and how the viewer stands to it: resolved once, the same way for the record and its pages. */
interface RecordAccess {
    found: NonNullable<Awaited<ReturnType<typeof getUserForRecord>>>;
    target: User;
    isSelf: boolean;
    perms: string[];
    clientRoleId: number | null;
}

/**
 * The record's access resolution, in two halves shared by getPersonnelRecord and getPersonnelHistoryPage so a page's "not
 * found" set is the record's by construction: admitRecordViewer (the viewer's gates), then the subject. Null for a bad id,
 * a viewer from another org, a Client viewer (by ROLE ID, even for their own id), a non-self viewer with no staff view
 * permission, and a missing, cross-org, departed or Client subject: ONE answer, never which. The record reads its subject
 * with the user_detail select (readRecordSubject); the history page reads only what its decision does, under the same
 * filters.
 *
 * RecordViewer: how the viewer stands to the record, decided before anything about the subject is read.
 */
type RecordViewer = Omit<RecordAccess, 'found' | 'target'>;
/** The rest of the record's subject read, its statement already out (lib/db/users.ts startUserForRecord's `finish`). */
export type RecordSubjectRead = () => ReturnType<typeof getUserForRecord>;

/** The access resolution's first half: the viewer's own gates. Null answers the one "not found"; nothing of the subject is read. */
async function admitRecordViewer(
    organizationId: string,
    targetUserId: number,
    viewer: User,
    opts?: { clientRoleId: number | null },
): Promise<RecordViewer | null> {
    if (!organizationId) throw new Error('admitRecordViewer: organizationId is required');
    if (!isId(targetUserId) || targetUserId > INT4_MAX) return null;
    if (!viewer || !isId(viewer.id)) return null;
    if (viewer.organizationId !== undefined && viewer.organizationId !== organizationId) return null;

    const clientRoleId = opts ? opts.clientRoleId : await clientRoleIdOf(organizationId);
    const isSelf = targetUserId === viewer.id;
    const perms = viewer.permissions ?? [];
    // Belts under the handler's gates: a Client never reads a record, even their own, and a non-self
    // read needs a staff view permission. Both answer the one "not found".
    if (onClientRole(viewer, clientRoleId)) return null;
    if (!isSelf && !hasAnyStaffViewPerm(perms)) return null;
    return { isSelf, perms, clientRoleId };
}

/**
 * The access resolution's second half for the record: the subject, for a viewer admitRecordViewer let through. `started` finishes the same read,
 * its statement begun beside the handler's gates and first awaited here; the ONE 404 is decided from its row exactly as from a read begun here.
 */
async function readRecordSubject(organizationId: string, targetUserId: number, admitted: RecordViewer, started?: RecordSubjectRead): Promise<RecordAccess | null> {
    const found = await (started ? started() : getUserForRecord(targetUserId, organizationId));
    if (!found) return null;
    if (onClientRole(found.user, admitted.clientRoleId)) return null;
    return { found, target: found.user, ...admitted };
}

/**
 * The access resolution's second half for the history page: the subject's id and role id, read under the record's own filters
 * and role embed (lib/db/users.ts getRecordSubjectAccessRow), and judged by the same Client test, so the page's ONE 404 is
 * the record's. Nothing else of the member is read for a page.
 */
async function readRecordPageSubject(organizationId: string, targetUserId: number, admitted: RecordViewer): Promise<(RecordViewer & { targetId: number }) | null> {
    const row = await getRecordSubjectAccessRow(targetUserId, organizationId);
    if (!row) return null;
    if (onClientRole(row, admitted.clientRoleId)) return null;
    return { targetId: row.id, ...admitted };
}

/** The record's module switches: org config only, each started at once. */
interface RecordSwitches {
    operations: Promise<boolean | null>;
    government: Promise<boolean | null>;
    peopleOps: Promise<boolean | null>;
}

/**
 * Operations and Government only for a viewer who would see the module's rows at all (off otherwise, never asked); People
 * Ops for everyone. People Ops is asked once Operations has answered: both read the org's features row, so a cold cache
 * reads it once.
 */
function recordSwitches(organizationId: string, perms: readonly string[]): RecordSwitches {
    const operations = startRead(() => (permissionSatisfied(perms, 'operations:view') ? moduleSwitchOf(organizationId, 'operations') : false));
    const government = startRead(() => (permissionSatisfied(perms, 'gov:view') ? moduleSwitchOf(organizationId, 'government') : false));
    const peopleOps = startRead(async () => {
        await operations.catch(() => undefined);
        return moduleSwitchOf(organizationId, 'hr');
    });
    return { operations, government, peopleOps };
}

/** One page of a member's awards when their total is added up. */
const REPUTATION_PAGE = 500;
/** Pages read before the total is given up as unreadable (20,000 awards), never cut short. */
const REPUTATION_PAGES_MAX = 40;

/**
 * The member's reputation: the sum of their awards' stamped values, keyset-paged on the award id so PostgREST's row ceiling
 * never shortens it. The caller is the record's self branch: the subject was placed in the org by the access read
 * (user_commendations has no org column of its own, its writers assert the parent). Throws on a failed read or a total past
 * the read ceiling; the caller draws Unavailable. Never exported: no other reader may ask for it.
 */
async function readOwnReputation(memberId: number): Promise<number> {
    let total = 0;
    let cursor = 0;
    for (let page = 0; ; page++) {
        if (page >= REPUTATION_PAGES_MAX) throw new Error('readOwnReputation: past its read ceiling');
        // The first page also carries the exact count of every award (the same statement, so the same snapshot).
        const { data, error, count } = await supabase.from('user_commendations')
            .select('id, reputation_value', page === 0 ? { count: 'exact' } : undefined)
            .eq('user_id', memberId)
            .gt('id', cursor)
            .order('id', { ascending: true })
            .limit(REPUTATION_PAGE);
        if (error) throw new Error('readOwnReputation: the awards could not be read');
        const rows = (data ?? []) as Array<{ id: number; reputation_value: number }>;
        if (rows.length === 0) return total;
        for (const r of rows) total += r.reputation_value;
        // A first page holding every award is the whole total: the empty page after it is not read. Any other page, short or
        // not, is never taken as the end (an operator can set max-rows below REPUTATION_PAGE, the permissionHolders rule):
        // only an empty page ends it.
        if (page === 0 && count === rows.length) return total;
        cursor = rows[rows.length - 1].id;
    }
}

export async function getPersonnelRecord(
    organizationId: string,
    targetUserId: number,
    viewer: User,
    opts?: { clientRoleId: number | null; subject?: RecordSubjectRead },
): Promise<PersonnelRecord | null> {
    if (!organizationId) throw new Error('getPersonnelRecord: organizationId is required');
    const admitted = await admitRecordViewer(organizationId, targetUserId, viewer, opts);
    if (!admitted) return null;
    // The module switches, read the way a page must: on, off, or null when the switch could not be read — never
    // "off" for "we could not tell". Only asked of a viewer who would see the module's rows at all. Org config,
    // never the subject's: read beside the subject, once the viewer is admitted.
    const switches = recordSwitches(organizationId, admitted.perms);
    const access = await readRecordSubject(organizationId, targetUserId, admitted, opts?.subject);
    if (!access) return null;
    const { found, target, isSelf, perms, clientRoleId } = access;

    const s = stripSensitiveUserFields(target, { id: viewer.id, role: viewer.role, permissions: perms }, { clientRoleId });
    const now = new Date();

    const levelShown = !!s.clearanceLevel && typeof s.clearanceLevel.level === 'number';
    // The member and a clearance officer read the markers (the strip) and the history — whether or
    // not the member holds a level now (a revoked level keeps its history; markers can stand
    // without a level). Every other viewer reads the level the strip left, or nothing.
    const clearanceOfficer = isSelf || permissionSatisfied(perms, 'admin:user:manage_clearance');
    const requestRowsAllowed = isSelf || canReadRequestBoard(viewer, clientRoleId);

    // The Conduct card: only when the strip left it (the member, or user:manage:conduct_record), newest first.
    let conduct: PersonnelRecord['conduct'];
    if (Object.prototype.hasOwnProperty.call(s, 'conductRecord')) {
        conduct = (s.conductRecord ?? [])
            .filter((r) => isId(r?.id))
            .map((r) => ({
                id: r.id,
                type: r.type as ConductRecordType,
                reason: typeof r.reason === 'string' ? r.reason : '',
                createdAt: typeof r.createdAt === 'string' ? r.createdAt : '',
                enteredBy: chipOfEmbed(r.enteredBy as PersonEmbed | undefined),
            }))
            .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    }

    // Every read below needs only the stripped subject and the viewer, never another section's answer, so they all start
    // here, together. Each is settled on its own: one that fails is said, never the rest's.

    // The Conduct card's own test (lib/db/userFilters.ts: self, or user:manage:conduct_record in the resolved set).
    const conductReader = isSelf || holdsAnyOf(perms, ['user:manage:conduct_record']);
    const sectionsRead = Promise.all([
        settle('events', organizationId, () => readEvents(organizationId, target.id, {
            withholdProbation: !mayReadProbation(isSelf, perms),
            withholdConduct: !conductReader,
            // A rank line's reason: the same readers, since its absence on a carried-out demotion is the sanction.
            withholdReason: !conductReader,
        })),
        // Government seats ride only while the module is on AND the viewer holds gov:view,
        // filtered in SQL before the cap. A switch that could not be read leaves the section
        // unavailable rather than a list that silently lacks the seats.
        switches.government.then((governmentSwitch) => (governmentSwitch === null
            ? { state: 'unavailable' } as RecordRead<PositionHistoryEntry[]>
            : settle('positions', organizationId, () => getUserPositionHistory(target.id, organizationId, { government: governmentSwitch })))),
        settle('profile', organizationId, () => readProfileRow(organizationId, target.id)),
        // The count and the first page are one statement where the viewer reads the rows; the count alone otherwise.
        requestRowsAllowed
            ? readRequestsFirst(organizationId, target.id)
            : settle('requests_count', organizationId, () => countRequests(organizationId, target.id)).then((count) => ({ count, page: null })),
        // The count and the first page are one section: either both arrive or it is unavailable.
        switches.operations.then((operationsSwitch) => (operationsSwitch === true
            ? settle('operations', organizationId, () => readOperationsFirst(organizationId, target.id, viewer))
            : (operationsSwitch === null ? ({ state: 'unavailable' } as const) : null))),
        clearanceOfficer ? settle('clearance_history', organizationId, () => getClearanceHistory(target.id, organizationId)) : Promise.resolve(null),
        readHistorySince(organizationId),
    ]);
    // The open onboarding track, for the member and its sponsor, while People Ops is on. A switch or a read that could
    // not be told is unavailable to the member; to anyone else it is nothing (they may sponsor no one).
    const peopleOpsSwitch = switches.peopleOps;
    const onboardingRead = async (): Promise<RecordRead<RecordOnboarding> | null> => {
        const peopleOps = await peopleOpsSwitch;
        if (peopleOps === false) return null;
        const r: RecordRead<RecordOnboarding | null> = peopleOps === null
            ? { state: 'unavailable' }
            : await settle('onboarding', organizationId, () => readRecordOnboarding(organizationId, target.id, viewer.id, isSelf, perms));
        if (r.state === 'unavailable') return isSelf ? r : null;
        return r.data ? { state: 'ok', data: r.data } : null;
    };
    // The header's probation end from its one source, the open started track (v15's Hired stamp of users.probation_end
    // is retired), for a viewer who reads probation while People Ops is on. A read that could not be told draws no
    // line: the header claims nothing it did not read.
    const probationRead = async (): Promise<string | null> => {
        if (!mayReadProbation(isSelf, perms) || (await peopleOpsSwitch) !== true) return null;
        const r = await settle('probation', organizationId, () => readProbationEnd(organizationId, target.id));
        return r.state === 'ok' ? r.data : null;
    };
    // Whether they hold an open track, for the Manage tab's Start onboarding (hr:manager's, never on your own record, while
    // People Ops is on). The same fact People Ops' onboarding list gives that viewer; a read that could not be told sends
    // nothing, and the control is not offered.
    const onboardingOpenRead = async (): Promise<boolean | null> => {
        if (isSelf || !permissionSatisfied(perms, 'hr:manager') || (await peopleOpsSwitch) !== true) return null;
        const r = await settle('onboarding_open', organizationId, () => hasOpenTrack(organizationId, target.id));
        return r.state === 'ok' ? r.data : null;
    };
    // An owed clearance grant (`clearance_grant`) sends its writers to this record, so a clearance writer on another
    // member's record reads the level the grant owes and whether the clamp lets them set it (readRecordOwedClearance: the
    // facts of their Needs you row), only while a grant is owed: one read otherwise. The level alone, never the vetting's
    // reason, checks, notes or case. A read that could not be told is unavailable, never nothing.
    const owedClearanceRead = async (): Promise<RecordRead<RecordOwedClearance | null> | null> => {
        if (isSelf || !permissionSatisfied(perms, CLEARANCE_WRITE_PERMISSION)) return null;
        return settle('owed_clearance', organizationId, () => readRecordOwedClearance(organizationId, { userId: viewer.id, permissions: perms }, target.id));
    };
    // The away line. Anyone who may open the record reads the last day of the spell running today
    // (subject.awayUntil); the member alone reads their own spell, a future one included (record.away).
    const peopleRead = Promise.all([
        settle('away', organizationId, () => awayUntilOf(organizationId, target.id, now)),
        isSelf ? settle('own_away', organizationId, () => readOwnAway(organizationId, target.id, now)) : Promise.resolve(null),
        onboardingRead(),
        probationRead(),
        onboardingOpenRead(),
        owedClearanceRead(),
    ]);
    // Their own total, asked only on their own record. A failed read is null, never 0.
    const reputationRead = isSelf ? settle('reputation', organizationId, () => readOwnReputation(target.id)) : Promise.resolve(null);
    // The court's links on the entries, each only where the viewer may read its case (a closed hearing only by those
    // in it). A failed read is said (conductLinksUnavailable), never an entry that silently lost its link.
    const linksRead = conduct && conduct.length > 0
        ? settle('conduct_links', organizationId, () => readConductLinks(organizationId, target.id, conduct!.map((c) => c.id), { id: viewer.id, permissions: perms }))
        : Promise.resolve(null);
    // Ruling 5: the member reads the personnel notes written about them, on their OWN record only (the strip leaves them for
    // self). As the member's projection (its links built here; a failed read withholds every one).
    const ownNotes = isSelf ? text(s.personnelNotes) : null;
    const notesHeld: StaffNoteHolder | null = ownNotes !== null ? { id: viewer.id, personnelNotes: ownNotes } : null;
    const notesRead = notesHeld ? startRead(() => projectStaffNotesForReader(organizationId, viewer, [notesHeld])) : null;

    const [
        [events, positions, profileRead, requestsFirst, operations, clearanceHistory, historySince],
        [awayToday, ownAway, onboarding, probationEnd, onboardingOpen, owedClearance],
        ownReputation,
        links,
    ] = await Promise.all([sectionsRead, peopleRead, reputationRead, linksRead]);
    const requestCount = requestsFirst.count;
    const requestPage = requestsFirst.page;

    // Profile: the member reads their own (switches, stored values); anyone else reads what is
    // shown, and hidden is the same bytes as empty. The zone stays here; only its offset ships.
    let profile: MemberProfileView | OwnMemberProfile | null = null;
    if (profileRead.state === 'ok') {
        const zone = { timezone: target.timezone ?? null, now };
        profile = isSelf
            ? projectProfile(profileRead.data, { ...zone, self: true })
            : projectProfile(profileRead.data, { ...zone, self: false });
    }

    const chip = toChipData(s);
    const callsign = profileRead.state === 'ok' ? text(profileRead.data?.callsign) : text(chip.callsign);
    const seats: { id: number; name: string }[] = [];
    for (const p of s.positions ?? []) { // Every position held (the open holdings)
        if (p && isId(p.id) && typeof p.name === 'string') seats.push({ id: p.id, name: p.name });
    }
    const subject: RecordSubject = {
        id: chip.id,
        name: chip.name,
        avatarUrl: chip.avatarUrl ?? null,
        callsign,
        rank: chip.rank ?? null,
        unit: chip.unit ?? null,
        position: chip.position ?? null,
        tenureSince: chip.tenureSince ?? null,
        rsiHandle: typeof s.rsiHandle === 'string' ? s.rsiHandle : '',
        positions: seats,
        memberSince: text(s.tenureStartDate) ?? s.createdAt,
        probationEnd,
        isSelf,
    };
    if (awayToday.state === 'ok' && awayToday.data) subject.awayUntil = awayToday.data;

    const certifications: PersonnelRecord['certifications'] = (s.certifications ?? [])
        .filter((c) => isId(c?.id))
        .map((c) => {
            const row: PersonnelRecord['certifications'][number] = {
                id: c.id,
                name: c.name,
                awardedAt: c.awardedAt ?? '',
                awardedBy: chipOfEmbed(c.awardedBy as PersonEmbed | undefined),
            };
            if (byFormer(c.awardedBy)) row.byFormer = true;
            // Past its refresh interval (toUser read it from the detail select); the member keeps it.
            if (c.needsReview === true) row.needsReview = true;
            if (typeof c.icon === 'string' && c.icon !== '') row.icon = c.icon;
            if (typeof c.imageUrl === 'string' && c.imageUrl !== '') row.imageUrl = c.imageUrl;
            return row;
        })
        .sort(newestAward);

    // The award row id (what admin:revoke_commendation takes), never the catalogue id: index i of
    // commendationAwardIds is target.commendations[i], and the strip copies that array as-is.
    const awardIds = found.commendationAwardIds;
    const commendations: PersonnelRecord['commendations'] = [];
    (s.commendations ?? []).forEach((c, i) => {
        const awardId = s.commendations === target.commendations ? awardIds[i] : null;
        if (!isId(awardId)) return;
        const row: PersonnelRecord['commendations'][number] = {
            id: awardId,
            name: c.name,
            citation: typeof c.reason === 'string' ? c.reason : '',
            awardedAt: c.awardedAt ?? '',
            awardedBy: chipOfEmbed(c.awardedBy as PersonEmbed | undefined),
        };
        if (byFormer(c.awardedBy)) row.byFormer = true;
        if (typeof c.icon === 'string' && c.icon !== '') row.icon = c.icon;
        if (typeof c.imageUrl === 'string' && c.imageUrl !== '') row.imageUrl = c.imageUrl;
        commendations.push(row);
    });
    commendations.sort(newestAward);

    const specialisations = (s.specializations ?? []).filter((t) => isId(t?.id)).map(specialisationOf);

    let clearance: PersonnelRecord['clearance'];
    const markers = Object.prototype.hasOwnProperty.call(s, 'limitingMarkers')
        ? (s.limitingMarkers ?? []).map(markerOf).filter((m): m is LimitingMarker => m !== null)
        : undefined;
    const history = clearanceHistory && clearanceHistory.state === 'ok' ? clearanceHistory.data : undefined;
    // A history this viewer may read but that could not be read is said, never dropped. Only a
    // viewer who was ASKED the history can see it fail: everyone else's clearanceHistory is null.
    const historyUnavailable = clearanceHistory !== null && clearanceHistory.state === 'unavailable';
    if (levelShown && s.clearanceLevel) {
        clearance = { level: s.clearanceLevel.level, name: s.clearanceLevel.name };
        if (markers) clearance.markers = markers;
        if (history) clearance.history = history;
        if (historyUnavailable) clearance.historyUnavailable = true;
    } else if (clearanceOfficer && ((markers?.length ?? 0) > 0 || (history?.length ?? 0) > 0 || historyUnavailable)) {
        // No level now, but markers or a history the member (or a clearance officer) may read — or a
        // history that could not be read, which must not look like "never held a clearance".
        clearance = { level: null, name: null };
        if (markers) clearance.markers = markers;
        if (history) clearance.history = history;
        if (historyUnavailable) clearance.historyUnavailable = true;
    }

    // The court's links (read above, beside the sections), each set on its entry.
    let conductLinksUnavailable = false;
    if (conduct && links) {
        if (links.state === 'ok') {
            for (const c of conduct) {
                const judgment = links.data.judgment.get(c.id);
                const disputed = links.data.disputed.get(c.id);
                const upheld = links.data.upheld.get(c.id);
                const closesAt = links.data.disputeClosesAt.get(c.id);
                if (judgment) c.judgment = { id: judgment.id, ref: judgment.ref };
                if (disputed) c.disputed = { caseId: disputed.caseId, ref: disputed.ref, state: disputed.state };
                if (upheld) c.upheld = { id: upheld.id, ref: upheld.ref };
                if (closesAt) c.disputeClosesAt = closesAt;
            }
        } else {
            conductLinksUnavailable = true;
        }
    }

    const counts: PersonnelRecord['counts'] = {
        requests: requestCount,
        certifications: certifications.length,
        commendations: commendations.length,
    };
    if (operations && RECORD_SHOWS_OPERATIONS_COUNT) {
        counts.operations = operations.state === 'ok' ? { state: 'ok', data: operations.data.count } : { state: 'unavailable' };
    }

    // Request rows: the member or a board reader gets the first page and where the next starts; anyone
    // else gets `data: null` (the count alone) and no cursor.
    let requests: PersonnelRecord['requests'] = { state: 'ok', data: null };
    if (requestPage) requests = requestPage.state === 'ok' ? { state: 'ok', data: requestPage.data.rows } : { state: 'unavailable' };

    const record: PersonnelRecord = {
        subject,
        profile,
        // A failed profile read is said, never the same bytes as "offered nothing".
        ...(profileRead.state === 'unavailable' ? { profileUnavailable: true as const } : {}),
        counts,
        events: events.state === 'ok' ? { state: 'ok', data: events.data.rows } : { state: 'unavailable' },
        eventsMeta: events.state === 'ok' ? events.data.meta : null,
        historySince,
        positions,
        requests,
        certifications,
        commendations,
        specialisations,
    };
    if (requestPage?.state === 'ok') record.requestsNext = requestPage.data.next;
    if (operations) {
        if (operations.state === 'ok') {
            record.operations = { state: 'ok', data: operations.data.page.rows };
            record.operationsNext = operations.data.page.next;
        } else {
            record.operations = { state: 'unavailable' };
        }
    }
    if (clearance) record.clearance = clearance;
    if (conduct) record.conduct = conduct;
    if (conductLinksUnavailable) record.conductLinksUnavailable = true;
    if (onboarding) record.onboarding = onboarding;
    if (onboardingOpen !== null) record.onboardingOpen = onboardingOpen;
    if (owedClearance?.state === 'unavailable') record.owedClearance = owedClearance;
    else if (owedClearance?.state === 'ok' && owedClearance.data) record.owedClearance = { state: 'ok', data: owedClearance.data };
    // Ruling 5: the member reads the personnel notes written about them, on their OWN record only
    // (the strip leaves them for self). Admin notes are never copied, for anyone.
    if (isSelf) {
        record.memberReputation = ownReputation && ownReputation.state === 'ok' ? ownReputation.data : null;
        if (notesHeld) {
            // Projected above, beside the sections.
            await notesRead;
            const held = notesHeld;
            if (typeof held.personnelNotes === 'string') record.personnelNotes = held.personnelNotes;
            if (held.staffNoteLinks?.personnelNotes) record.staffNoteLinks = { personnelNotes: held.staffNoteLinks.personnelNotes };
            if (held.staffNoteLinksUnavailable) record.staffNoteLinksUnavailable = true;
        }
        // Absent when it could not be read (never "not away" for "could not tell").
        if (ownAway && ownAway.state === 'ok') record.away = ownAway.data;
    }
    return record;
}

// ── The history's older pages ──────────────────────────────

export type RecordPageOutcome =
    | { kind: 'not_found' }
    | { kind: 'withheld' }
    | { kind: 'page'; page: RecordRead<RecordHistoryPage<RecordOperationRow>> | RecordRead<RecordHistoryPage<RecordRequestRow>> };

/**
 * One page of a member's operations or requests strictly older than the cursor, under the record's
 * OWN gates: the same access resolution (so the same "not found"), then the section's gate as the
 * record applies it. Operations: the viewer holds operations:view and the module is on (off ⇒
 * withheld; a switch that cannot be read ⇒ unavailable, never "off"), through the same took-part rule
 * and SQL visibility as the record. Requests: the member or a board reader (a peer keeps the count,
 * never the rows). A read that fails, a calendar-impossible cursor included, is `unavailable`. No
 * count rides a page: the number is the record's. The section and the cursor are checked before
 * anything is read, and a bad one throws (the handler has already answered 400).
 */
export async function getPersonnelHistoryPage(
    organizationId: string,
    targetUserId: number,
    viewer: User,
    section: RecordHistorySection,
    cursor: RecordCursor,
    opts?: { clientRoleId: number | null },
): Promise<RecordPageOutcome> {
    if (!organizationId) throw new Error('getPersonnelHistoryPage: organizationId is required');
    if (!isRecordHistorySection(section)) throw new Error('getPersonnelHistoryPage: unknown section');
    // The cursor becomes its filter here, before anything is read; a bad one throws.
    const after = keysetAfter(section, cursor);

    const admitted = await admitRecordViewer(organizationId, targetUserId, viewer, opts);
    const access = admitted ? await readRecordPageSubject(organizationId, targetUserId, admitted) : null;
    if (!access) return { kind: 'not_found' };
    const { targetId, isSelf, perms, clientRoleId } = access;

    if (section === 'operations') {
        if (!permissionSatisfied(perms, 'operations:view')) return { kind: 'withheld' };
        const operationsSwitch = await moduleSwitchOf(organizationId, 'operations');
        if (operationsSwitch === false) return { kind: 'withheld' };
        if (operationsSwitch === null) return { kind: 'page', page: { state: 'unavailable' } };
        return { kind: 'page', page: await settle('operations_page', organizationId, () => readOperationsPage(organizationId, targetId, viewer, after)) };
    }
    if (!(isSelf || canReadRequestBoard(viewer, clientRoleId))) return { kind: 'withheld' };
    return { kind: 'page', page: await settle('requests_page', organizationId, () => readRequestsPage(organizationId, targetId, after)) };
}
