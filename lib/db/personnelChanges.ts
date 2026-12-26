// =============================================================================
// The record's change history and its notices
// =============================================================================
// recordChange / recordChanges write one member_record_events row per change — who changed a
// member's rank, unit, position or a record field, or withdrew one of their commendations, from what
// to what (labels are SNAPSHOTS, so a later rename or delete keeps the words) — and then tell the
// member through notify(). The notice is GENERIC: its body never names the actor, the member or a
// value. The link lands on the member's record, whose history line names who and what. A unit move
// also tells the old and the new unit's direct lead (`units.leader_id`, read in-org), minus the
// member and minus the actor.
//
// Both run AFTER the write they record has succeeded, and both are BEST-EFFORT: they never throw
// and never reject, so a history or notice failure can never fail the change itself (the clearShift
// precedent). What they refuse to do:
//   - write a row about anyone outside the change's org (the subject is read in-org first: the
//     service-role key bypasses RLS and member_record_events.user_id is a bare FK to users);
//   - write a row for no change (the same unit id, the same label) or for a malformed change (the
//     012 CHECKs would refuse it anyway — refused here in words for the log, before the insert);
//   - tell anybody about a line that was not written (the notice promises the record shows it);
//   - tell the member about their OWN edit, or tell anyone — the member or a lead — about a
//     member who is now a Client or who has left.
//
// recordChanges is the bulk form: one insert, then ONE notify() for the members and ONE for the
// leads, however many members moved — two `notification_update` emits per call, never N. A batch
// about ONE member (one save of their file, however many fields it changed) is told exactly as
// recordChange tells one change: the line's sourceId, the link to that member's record, the single
// lead words. A batch about several members has no single subject, so its notice carries `source:
// 'personnel'` and no `sourceId`, and its link is the bare `member-record` view key, which opens
// each reader's OWN record.
//
// An AWARD is not a history row: it is its own row, with its citation and its author on it.
// tellCommended only notifies, with `source: null` ("your commendation" never groups), and it is the
// ONLY personnel notice that pushes to the phone (canvas 14e). A WITHDRAWAL is a history row: the award
// row is deleted, and the line keeps "<award> withdrawn by <officer>" (`kind: 'commendation'`, the
// award's name as from_label, to_label null; never the citation or who gave it). It is told like any
// other change, bell only, and groups with them.
//
// Transport (canvas 14e): every notice here is bell only except an award landing. `send` takes the
// transport as a REQUIRED argument, so a new call site has to choose.

import type { PersonnelChange } from '../../types.js';
import { supabase, getSystemRoles } from './common.js';
// Direct import, never via the lib/db.js barrel (the duty.ts rule): a test that mocks the barrel
// must still see the real notify call.
import { notify } from './notifications.js';
import type { NotifyInput } from './notifications.js';
import type { RecipientProfile } from '../pushTransport.js';
import { log as baseLog } from '../log.js';
import {
    RECORD_EVENT_LABEL_MAX,
    isRecordEventField, isRecordEventKind, isRecordEventSeat, isRecordEventSource, isRecordEventSystemActor, rankReasonOf,
} from '../memberProfile.js';
import type {
    RecordEventField, RecordEventKind, RecordEventSeat, RecordEventSource, RecordEventSystemActor,
} from '../memberProfile.js';

const log = baseLog.child({ module: 'db.personnelChanges' });

// ── Words (generic: no name, no value, no unit — the record line carries those) ──────────────────

export interface NoticeWords { title: string; body: string }

/**
 * What the member reads, by the kind of change. `profile` here is a record field an officer SET (name,
 * picture, job title, tenure, probation); an officer REMOVING something the member wrote reads
 * PROFILE_CLEARED_WORDS.
 */
export const MEMBER_NOTICE_WORDS: Readonly<Record<RecordEventKind, NoticeWords>> = Object.freeze({
    rank: { title: 'Your rank changed', body: 'Your record shows the change and who made it.' },
    unit: { title: 'You moved unit', body: 'Your record shows the move and who made it.' },
    position: { title: 'Your position changed', body: 'Your record shows the change and who made it.' },
    profile: { title: 'Your record was updated', body: 'Your record shows the change and who made it.' },
    commendation: { title: 'A commendation was withdrawn', body: 'Your record shows which one and who withdrew it.' },
    // A withdrawn certificate, told as a withdrawn commendation is (bell only, the line names which and who).
    certification: { title: 'A certificate was withdrawn', body: 'Your record shows which one and who withdrew it.' },
    // An away line is the member's own act (source `self`), so it tells nobody; the words exist for the Record type.
    away: { title: 'Your away changed', body: 'Your record shows the change and who made it.' },
    // Written after the member is moved to the Client role, so it tells nobody (no personnel notice reaches a
    // Client); the departure's own notice goes to the unit lead and People Ops (lib/db/departure.ts).
    departure: { title: 'Your departure was recorded', body: 'Your record shows the change and who made it.' },
    // A withdrawn conduct entry (bell only, like every personnel notice but an award).
    conduct_withdrawn: { title: 'A conduct entry was withdrawn', body: 'Your record shows which one and who withdrew it.' },
    // The hire's own line when a departed member is accepted again. It tells nobody (tellMembers skips it): the
    // acceptance's notice is the one the member reads.
    rejoin: { title: 'You rejoined', body: 'Your record shows the change and who made it.' },
});

/** An officer cleared a field of the member's profile (personnel:clear_profile_field). */
export const PROFILE_CLEARED_WORDS: NoticeWords = { title: 'Your profile was edited', body: 'Your record shows what was removed and by whom.' };

/** A member told about more than one kind of change in one save or bulk call. */
export const MEMBER_NOTICE_WORDS_MIXED: NoticeWords = { title: 'Your record was updated', body: 'Your record shows the changes and who made them.' };

/** What a unit's lead reads when one member moves (the link opens that member's record). */
export const LEAD_JOINED_WORDS: NoticeWords = { title: 'A member joined your unit', body: 'Open their record to see who.' };
export const LEAD_LEFT_WORDS: NoticeWords = { title: 'A member left your unit', body: 'Open their record to see who.' };
/** A bulk move: one notice per lead, a count and no name; the link opens the Personnel directory. */
export const LEAD_BULK_BODY = 'Open Personnel to see who.';
export const leadBulkWords = (direction: 'joined' | 'left', n: number): NoticeWords => (n === 1
    ? { title: direction === 'joined' ? LEAD_JOINED_WORDS.title : LEAD_LEFT_WORDS.title, body: LEAD_BULK_BODY }
    : { title: `${n} members ${direction} your unit`, body: LEAD_BULK_BODY });

export const COMMENDED_WORDS: NoticeWords = { title: 'You were commended', body: 'Read it on your record.' };

// ── Links, sources, types ───────────────────────────────────────────────────────────────────────

/** The notice's source word for a history change (grouping folds one save's rows into one line). */
export const PERSONNEL_NOTICE_SOURCE = 'personnel';
/** The bell's icon keys (`notifications.type`). */
export const PERSONNEL_CHANGE_TYPE = 'personnel_change';
export const PERSONNEL_LEAD_TYPE = 'personnel_unit';
export const COMMENDED_TYPE = 'commendation';

/** The 1c address of one member's record (the link lands on the line that names who and what). */
export const recordLinkFor = (userId: number): string => `?view=member-record&member=${userId}`;
/** One link for every recipient of a bulk notice: the bare view key opens each reader's OWN record. */
export const OWN_RECORD_LINK = 'member-record';
/** A bulk lead notice names nobody, so it opens the directory (the `roster` view key, titled Personnel). */
export const PERSONNEL_DIRECTORY_LINK = 'roster';

/** The most changes one call writes (the bulk writers cap at 100; one insert, one read of subjects). */
export const RECORD_CHANGES_MAX = 500;

// ── The row ─────────────────────────────────────────────────────────────────────────────────────

interface EventInsert {
    organization_id: string;
    user_id: number;
    kind: RecordEventKind;
    seat: RecordEventSeat | null;
    field: RecordEventField | null;
    from_label: string | null;
    to_label: string | null;
    actor_user_id: number | null;
    actor_system: RecordEventSystemActor | null;
    source: RecordEventSource;
    /** A rank line's reason (066). */
    reason?: string;
}

const NUL = String.fromCharCode(0);
const isLoneSurrogate = (ch: string): boolean => {
    const c = ch.charCodeAt(0);
    return ch.length === 1 && c >= 0xd800 && c <= 0xdfff;
};
const isPositiveInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;

/**
 * A snapshot label as 012 stores it: blank ⇒ null; NUL and unpaired surrogates dropped (Postgres
 * text cannot hold them); at most RECORD_EVENT_LABEL_MAX characters, counted as `char_length` counts
 * them (code points), so the CHECK never refuses the row.
 */
export function clampRecordLabel(v: string | null | undefined): string | null {
    if (typeof v !== 'string') return null;
    const chars = Array.from(v.split(NUL).join('').trim()).filter((ch) => !isLoneSurrogate(ch));
    const clean = chars.slice(0, RECORD_EVENT_LABEL_MAX).join('').trim();
    return clean.length > 0 ? clean : null;
}

type Planned = { ok: true; row: EventInsert } | { ok: false; why: 'unchanged' | 'malformed'; detail?: string };

/** The row a change writes, or why it writes none. Mirrors 012's CHECK so a refusal is ours, in words. */
export function planRecordEvent(c: PersonnelChange): Planned {
    const bad = (detail: string): Planned => ({ ok: false, why: 'malformed', detail });
    if (!c || typeof c !== 'object') return bad('not a change');
    if (!isPositiveInt(c.userId)) return bad('userId');
    if (!isRecordEventKind(c.kind)) return bad('kind');
    if (!isRecordEventSource(c.source)) return bad('source');

    let seat: RecordEventSeat | null = null;
    if (c.seat !== undefined && c.seat !== null) {
        if (c.kind !== 'position' || !isRecordEventSeat(c.seat)) return bad('seat');
        seat = c.seat;
    }
    let field: RecordEventField | null = null;
    if (c.kind === 'profile') {
        if (!isRecordEventField(c.field)) return bad('field');
        field = c.field;
    } else if (c.field !== undefined && c.field !== null) {
        return bad('field');
    }

    const actorUserId = c.actorUserId ?? null;
    if (actorUserId !== null && !isPositiveInt(actorUserId)) return bad('actorUserId');
    let actorSystem: RecordEventSystemActor | null = null;
    if (c.actorSystem !== undefined && c.actorSystem !== null) {
        if (!isRecordEventSystemActor(c.actorSystem)) return bad('actorSystem');
        actorSystem = c.actorSystem;
    }
    if (actorUserId === null && actorSystem === null) return bad('no actor');

    // A reason rides a rank line alone (066's CHECK: 1 to 500 characters); one on another kind, or one out of shape, is malformed.
    let reason: string | undefined;
    if (c.reason !== undefined && c.reason !== null) {
        const r = rankReasonOf(c.reason);
        if (c.kind !== 'rank' || !r.ok) return bad('reason');
        reason = r.reason;
    }

    const fromLabel = clampRecordLabel(c.fromLabel);
    const toLabel = clampRecordLabel(c.toLabel);
    // A withdrawn commendation has one meaning: its name, and nothing it became. Stricter than the CHECK. So has a
    // withdrawn certificate.
    if ((c.kind === 'commendation' || c.kind === 'conduct_withdrawn' || c.kind === 'certification') && toLabel !== null) return bad('to_label');
    // A withdrawal is a change by construction (the caller records one only after its delete removed a row), so
    // it never reads as "unchanged": a failed name read leaves both labels null, and the line must still be
    // written. So is a withdrawn away (a spell removed before its first day, both labels null): endAway records
    // one only after its update ended an open spell.
    const withdrawnAway = c.kind === 'away' && fromLabel === null && toLabel === null;
    // So is a departure: recorded only after its claim landed, both labels null. So is a
    // withdrawn conduct entry: recorded only after its stamp landed. So is a rejoin:
    // recorded only after the hire cleared the departure stamp. So is a withdrawn
    // certificate: recorded only after its delete removed a row.
    if (c.kind !== 'profile' && c.kind !== 'commendation' && c.kind !== 'certification' && c.kind !== 'departure' && c.kind !== 'conduct_withdrawn' && c.kind !== 'rejoin' && !withdrawnAway) {
        // Judged on IDS whenever the writer has them: two units or two ranks may share a name, and a
        // failed name read leaves both labels null — neither is "no change". Labels decide only when
        // the writer gave no id at all.
        const move = c.kind === 'unit' ? c.unitMove : undefined;
        const hasIds = c.fromId !== undefined || c.toId !== undefined;
        const unchanged = move
            ? (move.fromUnitId ?? null) === (move.toUnitId ?? null)
            : hasIds
                ? (c.fromId ?? null) === (c.toId ?? null)
                : fromLabel === toLabel;
        if (unchanged) return { ok: false, why: 'unchanged' };
    }

    return {
        ok: true,
        row: {
            organization_id: c.organizationId,
            user_id: c.userId,
            kind: c.kind,
            seat,
            field,
            from_label: fromLabel,
            to_label: toLabel,
            actor_user_id: actorUserId,
            actor_system: actorSystem,
            source: c.source,
            ...(reason !== undefined ? { reason } : {}),
        },
    };
}

// ── Who may be told ─────────────────────────────────────────────────────────────────────────────

interface MemberRow { id: number; role_id: number | null; deleted_at: string | null }

const uniqueIds = (ids: readonly number[]): number[] => [...new Set(ids.filter(isPositiveInt))];

/** The listed users that are in THIS org, by id; null when the read failed (callers tell nobody). */
async function readMembers(organizationId: string, ids: readonly number[]): Promise<Map<number, MemberRow> | null> {
    const wanted = uniqueIds(ids);
    if (wanted.length === 0) return new Map();
    const { data, error } = await supabase.from('users')
        .select('id, role_id, deleted_at')
        .eq('organization_id', organizationId)
        .in('id', wanted)
        .order('id', { ascending: true })
        .limit(wanted.length);
    if (error) {
        log.warn('personnel notice: members read failed', { organizationId, code: error.code });
        return null;
    }
    const out = new Map<number, MemberRow>();
    for (const r of (data ?? []) as MemberRow[]) {
        if (wanted.includes(r.id)) out.set(r.id, r);
    }
    return out;
}

/** The org's Client ROLE ID; null when it cannot be told (callers then tell nobody — fail closed). */
async function clientRoleIdOf(organizationId: string): Promise<number | null> {
    try {
        const roles = await getSystemRoles(organizationId);
        const id = roles?.client?.id;
        return isPositiveInt(id) ? id : null;
    } catch (err) {
        log.warn('personnel notice: system roles unreadable', { organizationId, err });
        return null;
    }
}

/** A member who may be told about their own file: live, and not on the Client role. */
const mayBeTold = (m: MemberRow | undefined, clientRoleId: number): m is MemberRow =>
    !!m && m.deleted_at === null && m.role_id !== clientRoleId;

/** How a notice travels (canvas 14e): only an award landing buzzes the phone. */
export type NoticeTransport = 'bell' | 'bell_and_push';

async function send(input: NotifyInput, what: string, transport: NoticeTransport): Promise<void> {
    try {
        // Anything but an explicit 'bell_and_push' is bell only (notify's existing `push: false`).
        await notify(transport === 'bell_and_push' ? input : { ...input, push: false });
    } catch (err) {
        log.warn('personnel notice failed', { organizationId: input.organizationId, what, err });
    }
}

// ── recordChange / recordChanges ────────────────────────────────────────────────────────────────

/** One change: its history row, then its notice (and the leads', for a unit move). Never throws. */
export async function recordChange(change: PersonnelChange): Promise<void> {
    await recordChanges([change]);
}

/**
 * A bulk call's changes: one insert, one notice call for the members, one for the leads. Never
 * throws. Every change must carry the same organizationId (a mixed batch writes nothing).
 */
export async function recordChanges(changes: readonly PersonnelChange[]): Promise<void> {
    const organizationId = changes?.[0]?.organizationId;
    try {
        await writeAndTell(changes);
    } catch (err) {
        log.warn('recordChanges failed', { organizationId, count: changes?.length ?? 0, err });
    }
}

async function writeAndTell(changes: readonly PersonnelChange[]): Promise<void> {
    if (!Array.isArray(changes) || changes.length === 0) return;
    const organizationId = changes[0]?.organizationId;
    // The org guard, in the never-throw form: no org ⇒ write nothing (fail closed), and say so.
    if (!organizationId) {
        log.warn('recordChange: organizationId is required; nothing written', { count: changes.length });
        return;
    }
    if (changes.some((c) => c?.organizationId !== organizationId)) {
        log.warn('recordChanges: a batch spans organisations; nothing written', { organizationId, count: changes.length });
        return;
    }
    if (changes.length > RECORD_CHANGES_MAX) {
        log.warn('recordChanges: batch over the cap; nothing written', { organizationId, count: changes.length, cap: RECORD_CHANGES_MAX });
        return;
    }

    const planned: Array<{ change: PersonnelChange; row: EventInsert }> = [];
    for (const change of changes) {
        const p = planRecordEvent(change);
        if (p.ok) planned.push({ change, row: p.row });
        else if (p.why === 'malformed') log.warn('recordChange: malformed change dropped', { organizationId, detail: p.detail });
    }
    if (planned.length === 0) return;

    // The subjects, in THIS org. A row is never written about anyone else.
    const subjects = await readMembers(organizationId, planned.map((p) => p.row.user_id));
    if (!subjects) return;
    const inOrg = planned.filter((p) => subjects.has(p.row.user_id));
    if (inOrg.length < planned.length) {
        log.warn('recordChange: subjects outside the org dropped', { organizationId, count: planned.length - inOrg.length });
    }
    if (inOrg.length === 0) return;

    // The history lines. Nothing below tells anyone about a line that was not written.
    const { data: written, error } = await supabase.from('member_record_events')
        .insert(inOrg.map((p) => p.row))
        .select('id, user_id, kind');
    if (error) {
        log.warn('recordChange: history row not written; nobody told', { organizationId, code: error.code });
        return;
    }
    const lines = (written ?? []) as WrittenLine[];
    if (lines.length !== inOrg.length) {
        log.warn('recordChange: history insert returned a different count; nobody told', { organizationId, sent: inOrg.length, got: lines.length });
        return;
    }

    const clientRoleId = await clientRoleIdOf(organizationId);
    if (clientRoleId === null) {
        log.warn('recordChange: Client role unknown; history written, nobody told', { organizationId });
        return;
    }

    // One member's batch (a save of one file) is told as one change is; only several members make it bulk.
    const single = new Set(inOrg.map((p) => p.row.user_id)).size === 1;
    await tellMembers(organizationId, inOrg, lines, subjects, clientRoleId, single);
    await tellLeads(organizationId, inOrg, lines, subjects, clientRoleId, single);
}

type WrittenLine = { id: string; user_id: number; kind: RecordEventKind };

/** What a line reads as in a notice: its kind, except that an officer's clear is its own words. */
type NoticeKey = RecordEventKind | 'profile_clear';
const noticeKeyOf = (row: EventInsert): NoticeKey => (row.kind === 'profile' && row.source === 'profile_clear' ? 'profile_clear' : row.kind);

/** The key's words when every change reads the same; otherwise the mixed words. */
const wordsForKinds = (keys: ReadonlySet<NoticeKey> | undefined): NoticeWords => {
    if (!keys || keys.size !== 1) return MEMBER_NOTICE_WORDS_MIXED;
    const [only] = [...keys];
    return only === 'profile_clear' ? PROFILE_CLEARED_WORDS : MEMBER_NOTICE_WORDS[only];
};

async function tellMembers(
    organizationId: string,
    written: ReadonlyArray<{ change: PersonnelChange; row: EventInsert }>,
    lines: ReadonlyArray<WrittenLine>,
    subjects: ReadonlyMap<number, MemberRow>,
    clientRoleId: number,
    single: boolean,
): Promise<void> {
    // Not the member's own edit; not a member who is now a Client or has left.
    const told = written.filter((w) => w.row.kind !== 'rejoin' && w.row.actor_user_id !== w.row.user_id && mayBeTold(subjects.get(w.row.user_id), clientRoleId));
    if (told.length === 0) return;

    if (single) {
        const w = told[0];
        // One change reads its kind's words; one save that changed several kinds reads the mixed words.
        const words = wordsForKinds(new Set(told.map((t) => noticeKeyOf(t.row))));
        // The notice's subject is a line this save wrote about the member (the first, for several).
        const line = lines.find((l) => l.user_id === w.row.user_id) ?? lines[0];
        await send({
            organizationId,
            to: { users: [w.row.user_id] },
            kind: 'fyi',
            category: 'about_me',
            source: PERSONNEL_NOTICE_SOURCE,
            sourceId: line.id,
            type: PERSONNEL_CHANGE_TYPE,
            title: words.title,
            body: words.body,
            link: recordLinkFor(w.row.user_id),
        }, 'member', 'bell');
        return;
    }

    // Bulk: one call. A member whose changes are all one kind reads that kind's words.
    const kindsOf = new Map<number, Set<NoticeKey>>();
    for (const w of told) {
        const set = kindsOf.get(w.row.user_id) ?? new Set<NoticeKey>();
        set.add(noticeKeyOf(w.row));
        kindsOf.set(w.row.user_id, set);
    }
    const wordsFor = (userId: number): NoticeWords => wordsForKinds(kindsOf.get(userId));
    const recipients = [...kindsOf.keys()];
    const distinct = new Set(recipients.map((id) => wordsFor(id).title));
    const same = distinct.size === 1 ? wordsFor(recipients[0]) : null;
    await send({
        organizationId,
        to: { users: recipients },
        kind: 'fyi',
        category: 'about_me',
        source: PERSONNEL_NOTICE_SOURCE,
        type: PERSONNEL_CHANGE_TYPE,
        title: same?.title ?? MEMBER_NOTICE_WORDS_MIXED.title,
        body: same?.body ?? MEMBER_NOTICE_WORDS_MIXED.body,
        ...(same ? {} : { perRecipient: (p: RecipientProfile) => wordsFor(p.userId) }),
        link: OWN_RECORD_LINK,
    }, 'members', 'bell');
}

async function tellLeads(
    organizationId: string,
    written: ReadonlyArray<{ change: PersonnelChange; row: EventInsert }>,
    lines: ReadonlyArray<WrittenLine>,
    subjects: ReadonlyMap<number, MemberRow>,
    clientRoleId: number,
    single: boolean,
): Promise<void> {
    // Only a move of a member who still HAS a record to open: a subject demoted to Client in the same
    // save, or who has left, is no one a lead can open — the notice's link would 404, and a bulk
    // count would include them. Read after the write, so a same-save demotion shows.
    const moves = written.filter((w) => w.row.kind === 'unit' && w.change.unitMove && mayBeTold(subjects.get(w.row.user_id), clientRoleId));
    if (moves.length === 0) return;

    const unitIds = uniqueIds(moves.flatMap((w) => [w.change.unitMove?.fromUnitId ?? 0, w.change.unitMove?.toUnitId ?? 0]));
    if (unitIds.length === 0) return;
    // The leads are read in-org: a unit id, or a leader id, from anywhere else matches nothing.
    const { data: unitRows, error } = await supabase.from('units')
        .select('id, leader_id')
        .eq('organization_id', organizationId)
        .in('id', unitIds)
        .order('id', { ascending: true })
        .limit(unitIds.length);
    if (error) {
        log.warn('personnel notice: units read failed; leads not told', { organizationId, code: error.code });
        return;
    }
    const leaderOf = new Map<number, number>();
    for (const u of (unitRows ?? []) as Array<{ id: number; leader_id: number | null }>) {
        if (unitIds.includes(u.id) && isPositiveInt(u.leader_id)) leaderOf.set(u.id, u.leader_id);
    }

    const joined = new Map<number, Set<number>>();
    const left = new Map<number, Set<number>>();
    const add = (into: Map<number, Set<number>>, lead: number | undefined, member: number, actor: number | null) => {
        if (lead === undefined || lead === member || lead === actor) return;
        const set = into.get(lead) ?? new Set<number>();
        set.add(member);
        into.set(lead, set);
    };
    for (const w of moves) {
        const move = w.change.unitMove;
        if (!move) continue;
        const member = w.row.user_id;
        const actor = w.row.actor_user_id;
        if (isPositiveInt(move.toUnitId)) add(joined, leaderOf.get(move.toUnitId), member, actor);
        if (isPositiveInt(move.fromUnitId)) add(left, leaderOf.get(move.fromUnitId), member, actor);
    }
    const candidates = uniqueIds([...joined.keys(), ...left.keys()]);
    if (candidates.length === 0) return;
    const leads = await readMembers(organizationId, candidates);
    if (!leads) return;
    const recipients = candidates.filter((id) => mayBeTold(leads.get(id), clientRoleId));
    if (recipients.length === 0) return;

    // A lead who both lost and gained (one person leads both units) reads that a member joined.
    const wordsFor = (lead: number): NoticeWords => {
        const inCount = joined.get(lead)?.size ?? 0;
        const outCount = left.get(lead)?.size ?? 0;
        if (single) return inCount > 0 ? LEAD_JOINED_WORDS : LEAD_LEFT_WORDS;
        return inCount > 0 ? leadBulkWords('joined', inCount) : leadBulkWords('left', outCount);
    };
    const first = wordsFor(recipients[0]);
    const same = recipients.every((id) => wordsFor(id).title === first.title);
    // One member's move: the notice's subject is the move's own line (not a rank line the same save wrote).
    const moveLine = single ? (lines.find((l) => l.user_id === moves[0].row.user_id && l.kind === 'unit') ?? lines[0]) : null;
    await send({
        organizationId,
        to: { users: recipients },
        kind: 'fyi',
        category: 'org_business',
        source: PERSONNEL_NOTICE_SOURCE,
        ...(moveLine ? { sourceId: moveLine.id } : {}),
        type: PERSONNEL_LEAD_TYPE,
        title: first.title,
        body: first.body,
        ...(same ? {} : { perRecipient: (p: RecipientProfile) => wordsFor(p.userId) }),
        link: single ? recordLinkFor(moves[0].row.user_id) : PERSONNEL_DIRECTORY_LINK,
    }, 'leads', 'bell');
}

// ── An award landing (no history row: the award is its own record, with its author) ─────────────

/**
 * Tell the members an award landed. One call however many were commended; `source: null` so the rows
 * never group; the one personnel notice that pushes (canvas 14e). A withdrawal is not told here: it is a
 * history line, through recordChange. Never throws.
 */
export async function tellCommended(
    organizationId: string,
    input: { userIds: readonly number[]; actorUserId: number | null },
): Promise<void> {
    try {
        if (!organizationId) return;
        const recipients = await eligibleFor(organizationId, input.userIds, input.actorUserId);
        if (!recipients || recipients.length === 0) return;
        await send({
            organizationId,
            to: { users: recipients },
            kind: 'fyi',
            category: 'about_me',
            type: COMMENDED_TYPE,
            title: COMMENDED_WORDS.title,
            body: COMMENDED_WORDS.body,
            link: recipients.length === 1 && uniqueIds(input.userIds).length === 1 ? recordLinkFor(recipients[0]) : OWN_RECORD_LINK,
        }, 'commended', 'bell_and_push');
    } catch (err) {
        log.warn('tellCommended failed', { organizationId, err });
    }
}

/** In-org, live, not a Client, not the actor. Null when that cannot be told (tell nobody). */
async function eligibleFor(organizationId: string, ids: readonly number[], actorUserId: number | null): Promise<number[] | null> {
    const wanted = uniqueIds(ids).filter((id) => id !== actorUserId);
    if (wanted.length === 0) return [];
    const members = await readMembers(organizationId, wanted);
    if (!members) return null;
    const clientRoleId = await clientRoleIdOf(organizationId);
    if (clientRoleId === null) return null;
    return wanted.filter((id) => mayBeTold(members.get(id), clientRoleId));
}
