// The Government clock's other half: motions, bills, orders and terms.
//
// The runner (lib/db/sweeps/government.ts) calls these per eligible org with one GovTick. They
// decide nothing about eligibility, never touch the watch row and never broadcast — the runner
// does all three, once per org, when a slice says `changed`. Each works a QUEUE: at most PER_TICK
// records per slice, oldest due first; the rest waits for the next tick. Past `t.deadlineMs` no
// new record is started (one `deferred` line).
//
// DECIDERS change an outcome, so they act only on what fell due while the clock was watching:
//   - a motion whose close time passed is concluded (closeMotion, the button's own path); one
//     that closed before `t.watchingSince` is FLAGGED for a person instead and the people who
//     conclude motions are told once, as owed work that the conclusion or the cancel resolves.
// RECORDERS write down what the read already shows (every reader applies the same test at read
// time, lib/governmentReadTime.ts), so they are not floor-gated:
//   - a bill in Voting for BILL_STALL_DAYS is flagged once and never concluded; the
//     chamber's seats that have not voted are told, unless it stalled before the clock
//     watched.
//   - an order past its expiry is recorded `expired`, with no notice.
//   - a seat past its recorded term end is ended AT that end, 'term_ended'.
//   - a departed holder's live seat is closed: a soft-deleted member at their deletion
//     ('org_left'); a member under an active PERMANENT ban placed on or after the org's v16
//     line (`t.firstWatchedAt`) at the ban ('removed'). Earlier bans, temporary bans and
//     Clients stay seated (the uplift report counts them). Never inferred from activity.
//   - a term that ends within TERM_WARNING_DAYS is told once to the people who can refill the
//     seat: electoral officers for an Elected seat, gov:manage for any other.
//
// CLAIM FIRST, THEN ACT. Every transition is a conditional UPDATE carrying its FROM state and its
// due predicate, with `.select('id')`; only the winner logs and notifies (the lease fails open, so
// two replicas may run one tick). A notice is its own claim (`flag_told_at`, `term_warned_at`, the
// bill's flag): set where NULL, then notify; a throw un-claims so it is tried again; nobody to tell
// un-claims too and says `told_nobody`. Bodies are generic — no names, titles or figures.

import { supabase, handleSupabaseError, getSystemRoles } from '../common.js';
import { notify, resolveNotifications } from '../notifications.js';
import { readExactly, chunksOf } from '../exactReads.js';
import { BILL_STALL_DAYS, GOV_CLOCK_ACTOR, TERM_WARNING_DAYS } from '../../governmentClock.js';
import type { GovTick, GovTickResult } from '../../sweeps.js';
import { PositionFillMethod } from '../../../types.js';
import { closeMotion, motionSubjectId } from './legislation.js';
import { liveSeatFilter, log, fanOutSeatChanges, type SeatChange } from './internal.js';
import { billSubject, positionSubject, releaseBillVotesOf, resolveVoteEnded } from './notices.js';
import { releaseBenchSeatsOf } from './justice/bench.js';
import { motionLink, billLink, officeLink } from '../../governmentLinks.js';
import { applyDue, askDue, knownIdle, type DueCheck, type DuePredicate } from './dueProbe.js';

/** At most this many records per slice per org per tick; the rest waits (a queue, oldest due first). */
export const PER_TICK = 100;

const DAY_MS = 24 * 60 * 60 * 1000;
/** The windows job's interval: a watch that (re)started less than this ago is on its first tick. */
const WINDOWS_TICK_MS = 5 * 60 * 1000;

/** The record kinds, in the runner's words (lib/db/sweeps/governmentJobs.ts). */
export const MOTION_SUBJECT = 'government_motion';
export const BILL_SUBJECT = 'government_bill';
export const ORDER_SUBJECT = 'government_order';
export const HOLDER_SUBJECT = 'government_holder';

/** Above these an exact read refuses (lib/db/exactReads.ts); below them it pages past the row cap. */
const CHAMBER_OFFICE_CAP = 1000;
const CHAMBER_SEAT_CAP = 5000;
const BILL_VOTER_CAP = 20000;
const OPEN_SEAT_CAP = 5000;
const BAN_CAP = 5000;

/** The subject of a bill's notices (one definition, ./notices.ts). */
export const billSubjectId = billSubject;
/** The subject of an office's notices (one definition, ./notices.ts). */
export const positionSubjectId = positionSubject;

// ── Notice words (generic: nothing about which record, whose, or why) ─────────────────────────────

export const MOTION_FLAG_TITLE = 'A motion is waiting to be concluded';
export const MOTION_FLAG_BODY = 'Its vote time ran out. Conclude or cancel it.';
export const BILL_STALLED_TITLE = `A bill has been in voting for ${BILL_STALL_DAYS} days`;
export const BILL_STALLED_BODY = 'You have not voted on it yet.';
export const TERM_ENDING_TITLE = `A term of office ends within ${TERM_WARNING_DAYS} days`;
export const TERM_ENDING_BODY = 'Decide who holds it next.';

// ── Tick helpers ─────────────────────────────────────────────────────────────────────────────────

function orgOf(t: GovTick, fn: string): string {
    if (!t.organizationId) throw new Error(`${fn}: organizationId is required`);
    return t.organizationId;
}

/** True (and one `deferred` line for the slice) once the tick's soft deadline has passed. */
function deadlineGuard(t: GovTick, subject: string): () => boolean {
    let said = false;
    return () => {
        if (Date.now() <= t.deadlineMs) return false;
        if (!said) {
            said = true;
            t.log({ subject, recordId: null, outcome: 'deferred' });
        }
        return true;
    };
}

/**
 * When an untold notice is retried: on the watch's first tick (the clock just started or resumed —
 * a switch-off un-tells every flag so this re-tells them) and on the hourly boundary. Between those
 * a notice that found nobody (or failed) waits, so the log is not a line every five minutes.
 */
function retellNow(t: GovTick): boolean {
    const now = Date.parse(t.nowIso);
    const since = Date.parse(t.watchingSince);
    if (Number.isFinite(now) && Number.isFinite(since) && now - since < WINDOWS_TICK_MS) return true;
    return new Date(now).getUTCMinutes() < 5;
}

const isoPlus = (iso: string, ms: number): string => new Date(Date.parse(iso) + ms).toISOString();
const laterOf = (a: string, b: string | null | undefined): string => (b && Date.parse(b) > Date.parse(a) ? b : a);

// ── Motions (the decider) ────────────────────────────────────────────────────────────────────────

/**
 * The motion slice's two scans, at the tick's instant: ONE definition each, put on the scan as filters and on the slice's
 * probe as one member of its `or` (./dueProbe.ts), so the probe answers "idle" only when both scans would read nothing.
 */
export const MOTION_STEP_DUE = {
    /** In Voting, not flagged, its close time come. */
    close: (nowIso: string): DuePredicate => [
        { col: 'status', op: 'eq', val: 'Voting' }, { col: 'flagged_at', op: 'is_null' },
        { col: 'closes_at', op: 'not_null' }, { col: 'closes_at', op: 'lte', val: nowIso },
    ],
    /** Flagged, still in Voting, nobody told yet. */
    tellFlags: (): DuePredicate => [
        { col: 'status', op: 'eq', val: 'Voting' }, { col: 'flagged_at', op: 'not_null' }, { col: 'flag_told_at', op: 'is_null' },
    ],
} as const;

/** Both scans' predicates at this instant: the slice's probe asks for any motion matching one of them. */
export const motionDuePredicates = (nowIso: string): DuePredicate[] => [MOTION_STEP_DUE.close(nowIso), MOTION_STEP_DUE.tellFlags()];

/** The slice's one question: its probe and the tick's gov_clock_due check are this. */
export const MOTION_DUE_CHECK = (nowIso: string): DueCheck => ({ table: 'government_motions', predicates: motionDuePredicates(nowIso) });

/**
 * Motions in Voting whose close time has passed: concluded as the clock, or — when the close came
 * before the clock was watching — flagged for a person. Then the untold flags are told.
 */
export async function tickMotions(t: GovTick): Promise<GovTickResult> {
    const org = orgOf(t, 'tickMotions');
    const outOfTime = deadlineGuard(t, MOTION_SUBJECT);
    let changed = false;
    const flaggedNow = new Set<number>();

    // One read first: a motion due to close, or a flag still untold? Only a clear "no" skips the two scans (the first
    // feeds the second only by flagging a due motion, so "no" holds for the slice); a probe that could not tell scans.
    if (await askDue(t, MOTION_DUE_CHECK(t.nowIso)) === 'idle') return { changed };

    const { data: due, error } = await applyDue(supabase.from('government_motions')
        .select('id, closes_at')
        .eq('organization_id', org), MOTION_STEP_DUE.close(t.nowIso))
        .order('closes_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(PER_TICK);
    handleSupabaseError({ error, message: 'Could not read the motions due to close.' });

    const watchingSinceMs = Date.parse(t.watchingSince);
    for (const m of (due ?? []) as Array<{ id: number; closes_at: string | null }>) {
        if (outOfTime()) break;
        const recordId = String(m.id);
        try {
            const closesMs = m.closes_at ? Date.parse(m.closes_at) : NaN;
            if (!Number.isFinite(closesMs)) continue;
            if (closesMs < watchingSinceMs) {
                // Missed: it came due while the clock was not watching. Flag, never conclude.
                const { data: won, error: flagError } = await supabase.from('government_motions')
                    .update({ flagged_at: t.nowIso })
                    .eq('id', m.id)
                    .eq('organization_id', org)
                    .eq('status', 'Voting')
                    .is('flagged_at', null)
                    .lt('closes_at', t.watchingSince)
                    .select('id');
                handleSupabaseError({ error: flagError, message: 'Could not flag the motion.' });
                if (won && won.length > 0) {
                    changed = true;
                    flaggedNow.add(m.id);
                    t.log({ subject: MOTION_SUBJECT, recordId, outcome: 'flagged' });
                    // Its close time passed, so no vote is taken now (castMotionVote refuses): the owed votes end as
                    // expired, whoever concludes or cancels it later.
                    await resolveVoteEnded(org, 'motion', m.id, 'expired');
                }
            } else {
                const closed = await closeMotion(org, m.id, GOV_CLOCK_ACTOR, { nowIso: t.nowIso, watchingSince: t.watchingSince });
                if (closed) {
                    changed = true;
                    t.log({ subject: MOTION_SUBJECT, recordId, outcome: 'concluded' });
                }
            }
        } catch (err) {
            log.warn('government clock: a motion was not moved on; it retries', { organizationId: org, motionId: m.id, err });
            t.log({ subject: MOTION_SUBJECT, recordId, outcome: 'failed' });
        }
    }

    // The tell: flagged motions still in Voting that nobody has been told about.
    const { data: untold, error: untoldError } = await applyDue(supabase.from('government_motions')
        .select('id')
        .eq('organization_id', org), MOTION_STEP_DUE.tellFlags())
        .order('flagged_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(PER_TICK);
    handleSupabaseError({ error: untoldError, message: 'Could not read the flagged motions.' });
    const retell = retellNow(t);
    for (const m of (untold ?? []) as Array<{ id: number }>) {
        if (!retell && !flaggedNow.has(m.id)) continue;
        if (outOfTime()) break;
        await tellMotionFlag(t, org, m.id);
    }
    return { changed };
}

/** One motion flag's notice: claim `flag_told_at`, tell the people who conclude motions, settle. */
async function tellMotionFlag(t: GovTick, org: string, motionId: number): Promise<void> {
    const recordId = String(motionId);
    try {
        const { data: claimed, error } = await supabase.from('government_motions')
            .update({ flag_told_at: t.nowIso })
            .eq('id', motionId)
            .eq('organization_id', org)
            .eq('status', 'Voting')
            .not('flagged_at', 'is', null)
            .is('flag_told_at', null)
            .select('id');
        handleSupabaseError({ error, message: 'Could not claim the motion notice.' });
        if (!claimed || claimed.length === 0) return;

        const unclaim = async () => {
            const { error: unclaimError } = await supabase.from('government_motions')
                .update({ flag_told_at: null })
                .eq('id', motionId)
                .eq('organization_id', org)
                .eq('flag_told_at', t.nowIso);
            if (unclaimError) log.warn('government clock: a motion notice claim was not released', { organizationId: org, motionId, code: unclaimError.code });
        };

        let recipients: number;
        try {
            const told = await notify({
                organizationId: org,
                to: { permission: 'gov:manage' },
                kind: 'action',
                category: 'work',
                source: 'government',
                sourceId: motionSubjectId(motionId),
                type: 'motion_flag',
                title: MOTION_FLAG_TITLE,
                body: MOTION_FLAG_BODY,
                link: motionLink(motionId),
                push: false,
            });
            recipients = told.recipientIds.length;
        } catch (err) {
            await unclaim();
            log.warn('government clock: a motion notice failed; it retries', { organizationId: org, motionId, err });
            t.log({ subject: MOTION_SUBJECT, recordId, outcome: 'failed' });
            return;
        }
        if (recipients === 0) {
            await unclaim();
            t.log({ subject: MOTION_SUBJECT, recordId, outcome: 'told_nobody' });
            return;
        }
        t.log({ subject: MOTION_SUBJECT, recordId, outcome: 'told', count: recipients });

        // Concluded or cancelled while it was being told: the rows just written are already moot.
        const { data: still } = await supabase.from('government_motions')
            .select('status')
            .eq('id', motionId)
            .eq('organization_id', org)
            .maybeSingle();
        if (still && still.status !== 'Voting') {
            await resolveNotifications({
                organizationId: org,
                source: 'government',
                sourceId: motionSubjectId(motionId),
                scope: 'group',
                resolvedBy: { by: 'system', reason: 'closed' },
                types: ['motion_flag'],
            });
        }
    } catch (err) {
        log.warn('government clock: a motion notice was not sent; it retries', { organizationId: org, motionId, err });
        t.log({ subject: MOTION_SUBJECT, recordId, outcome: 'failed' });
    }
}

// ── Bills ────────────────────────────────────────────────────────────────────

/**
 * A stalled bill whose chamber could not be judged because the org's Client role cannot be placed (getSystemRoles answers no
 * client on a failed roles read too): `${org}:${billId}` to when it was tried, per process. Its flag is released as any failed
 * notice's is, so it is told once the role is placed; this holds the retry to once an hour, so the log says it hourly, not
 * every five minutes. Best-effort, as electionClock's toldNobody: forgetting it only retries sooner.
 */
const chamberUnplacedAt = new Map<string, number>();
const CHAMBER_UNPLACED_MAX = 10_000;
const CHAMBER_UNPLACED_RETRY_MS = 60 * 60_000;

/** The bill scan's due predicate: in Voting, not flagged, voting started BILL_STALL_DAYS ago. ONE definition, the scan's and the tick's check. */
export const BILL_STALL_DUE = (nowIso: string): DuePredicate => [
    { col: 'status', op: 'eq', val: 'Voting' }, { col: 'stalled_flagged_at', op: 'is_null' },
    { col: 'voting_start', op: 'lte', val: isoPlus(nowIso, -BILL_STALL_DAYS * DAY_MS) },
];

/** The bill slice's one question (its scan is its probe): the tick's gov_clock_due check. */
export const BILL_DUE_CHECK = (nowIso: string): DueCheck => ({ table: 'government_legislation', predicates: [BILL_STALL_DUE(nowIso)] });

/**
 * Bills in Voting for BILL_STALL_DAYS: flagged once (`stalled_flagged_at`), never concluded. The
 * chamber's live seats that have not voted are told, unless the bill stalled before the clock was
 * watching (flag, no notice). A notice that throws un-flags the bill so the next tick tries again. One that cannot be judged
 * because the Client role cannot be placed is un-flagged too (no member is told on a guess, and the bill is told once the role
 * is placed), and held to an hourly retry (chamberUnplacedAt), so it is not flagged and refused every five minutes.
 */
export async function tickBills(t: GovTick): Promise<GovTickResult> {
    const org = orgOf(t, 'tickBills');
    const outOfTime = deadlineGuard(t, BILL_SUBJECT);
    let changed = false;
    const cutoff = isoPlus(t.nowIso, -BILL_STALL_DAYS * DAY_MS);
    // The tick's verdict said no bill is due: the scan (this slice's only read when idle) is not sent.
    if (knownIdle(t, 'government_legislation')) return { changed };

    const { data: due, error } = await applyDue(supabase.from('government_legislation')
        .select('id, voting_start')
        .eq('organization_id', org), BILL_STALL_DUE(t.nowIso))
        .order('voting_start', { ascending: true })
        .order('id', { ascending: true })
        .limit(PER_TICK);
    handleSupabaseError({ error, message: 'Could not read the bills in voting.' });

    const watchingSinceMs = Date.parse(t.watchingSince);
    const nowMs = Date.parse(t.nowIso);
    for (const b of (due ?? []) as Array<{ id: number; voting_start: string | null }>) {
        if (outOfTime()) break;
        const recordId = String(b.id);
        const heldKey = `${org}:${b.id}`;
        const heldAt = chamberUnplacedAt.get(heldKey);
        if (heldAt !== undefined && nowMs - heldAt < CHAMBER_UNPLACED_RETRY_MS) continue;
        try {
            const { data: won, error: flagError } = await supabase.from('government_legislation')
                .update({ stalled_flagged_at: t.nowIso })
                .eq('id', b.id)
                .eq('organization_id', org)
                .eq('status', 'Voting')
                .is('stalled_flagged_at', null)
                .lte('voting_start', cutoff)
                .select('id');
            handleSupabaseError({ error: flagError, message: 'Could not flag the bill.' });
            if (!won || won.length === 0) continue;
            changed = true;
            t.log({ subject: BILL_SUBJECT, recordId, outcome: 'flagged' });

            // Stalled before the clock was watching: the flag is on the record, nobody is pushed.
            const stalledMs = b.voting_start ? Date.parse(b.voting_start) + BILL_STALL_DAYS * DAY_MS : NaN;
            if (!(stalledMs >= watchingSinceMs)) continue;

            try {
                const audience = await unvotedChamber(org, b.id, t.nowIso);
                const told = audience.length === 0 ? 0 : (await notify({
                    organizationId: org,
                    to: { users: audience },
                    kind: 'fyi',
                    category: 'work',
                    source: 'government',
                    sourceId: billSubjectId(b.id),
                    type: 'bill_stalled',
                    title: BILL_STALLED_TITLE,
                    body: BILL_STALLED_BODY,
                    link: billLink(b.id),
                })).recipientIds.length;
                chamberUnplacedAt.delete(heldKey);
                if (told === 0) t.log({ subject: BILL_SUBJECT, recordId, outcome: 'told_nobody' });
                else t.log({ subject: BILL_SUBJECT, recordId, outcome: 'told', count: told });
            } catch (err) {
                if (err instanceof ChamberClientUnplaced) {
                    // Nobody is told on a guess (a Client never is); un-flagged below, tried again in an hour.
                    if (chamberUnplacedAt.size >= CHAMBER_UNPLACED_MAX) chamberUnplacedAt.clear();
                    chamberUnplacedAt.set(heldKey, nowMs);
                }
                // Un-flag, so the next tick flags and tells again.
                const { error: unflagError } = await supabase.from('government_legislation')
                    .update({ stalled_flagged_at: null })
                    .eq('id', b.id)
                    .eq('organization_id', org)
                    .eq('stalled_flagged_at', t.nowIso);
                if (unflagError) log.warn('government clock: a bill flag was not released', { organizationId: org, legislationId: b.id, code: unflagError.code });
                throw err;
            }
        } catch (err) {
            log.warn('government clock: a stalled bill was not flagged or told; it retries', { organizationId: org, legislationId: b.id, err });
            t.log({ subject: BILL_SUBJECT, recordId, outcome: 'failed' });
        }
    }
    return { changed };
}

/** The chamber cannot be judged: the org's system Client role cannot be placed (tickBills holds the flag, tells nobody). */
export class ChamberClientUnplaced extends Error {
    constructor() {
        super('unvotedChamber: the Client role cannot be placed');
        this.name = 'ChamberClientUnplaced';
    }
}

/**
 * Who a stalled bill is told to: the members on LIVE seats of the offices that vote on
 * legislation, who have not voted on it, never a Client. Every read exact and org-scoped.
 */
export async function unvotedChamber(organizationId: string, legislationId: number, nowIso: string): Promise<number[]> {
    if (!organizationId) throw new Error('unvotedChamber: organizationId is required');
    const offices = await readExactly<{ id: number }>("the chamber's offices", CHAMBER_OFFICE_CAP,
        () => supabase.from('government_positions').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('can_vote_legislation', true),
        (from, to) => supabase.from('government_positions').select('id')
            .eq('organization_id', organizationId).eq('can_vote_legislation', true)
            .order('id', { ascending: true }).range(from, to));
    if (offices.length === 0) return [];

    const seated = new Set<number>();
    for (const ids of chunksOf(offices.map((o) => o.id))) {
        const seats = await readExactly<{ id: number; user_id: number }>("the chamber's seats", CHAMBER_SEAT_CAP,
            () => liveSeatFilter(supabase.from('government_position_holders').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('position_id', ids), nowIso),
            (from, to) => liveSeatFilter(supabase.from('government_position_holders').select('id, user_id')
                .eq('organization_id', organizationId).in('position_id', ids)
                .order('id', { ascending: true }).range(from, to), nowIso));
        for (const s of seats) seated.add(s.user_id);
    }
    if (seated.size === 0) return [];

    const voters = await readExactly<{ id: number; user_id: number }>("the bill's votes", BILL_VOTER_CAP,
        () => supabase.from('government_legislation_votes').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('legislation_id', legislationId),
        (from, to) => supabase.from('government_legislation_votes').select('id, user_id')
            .eq('organization_id', organizationId).eq('legislation_id', legislationId)
            .order('id', { ascending: true }).range(from, to));
    for (const v of voters) seated.delete(v.user_id);
    if (seated.size === 0) return [];

    // Live, non-Client members only. The Client test is the system Client ROLE ID, never a name; a Client role that
    // cannot be placed throws (the bill is not told on a guess; tickBills un-flags it and retries it hourly).
    const clientRoleId = (await getSystemRoles(organizationId))?.client?.id ?? null;
    if (clientRoleId === null) throw new ChamberClientUnplaced();
    const out: number[] = [];
    for (const ids of chunksOf([...seated].sort((a, b) => a - b))) {
        const members = await readExactly<{ id: number; role_id: number | null }>("the chamber's members", ids.length,
            () => supabase.from('users').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('id', ids).is('deleted_at', null),
            (from, to) => supabase.from('users').select('id, role_id')
                .eq('organization_id', organizationId).in('id', ids).is('deleted_at', null)
                .order('id', { ascending: true }).range(from, to));
        for (const m of members) if (m.role_id !== clientRoleId) out.push(m.id);
    }
    return out.sort((a, b) => a - b);
}

// ── Orders ─────────────────────────────────────────────────────

/** The order scan's due predicate: active, its expiry come. ONE definition, the scan's and the tick's check. */
export const ORDER_EXPIRY_DUE = (nowIso: string): DuePredicate => [
    { col: 'status', op: 'eq', val: 'active' }, { col: 'expires_at', op: 'not_null' }, { col: 'expires_at', op: 'lte', val: nowIso },
];

/** The order slice's one question (its scan is its probe): the tick's gov_clock_due check. */
export const ORDER_DUE_CHECK = (nowIso: string): DueCheck => ({ table: 'government_orders', predicates: [ORDER_EXPIRY_DUE(nowIso)] });

/** Active orders whose expiry has come are recorded `expired`. The readers already show them so. */
export async function tickOrders(t: GovTick): Promise<GovTickResult> {
    const org = orgOf(t, 'tickOrders');
    const outOfTime = deadlineGuard(t, ORDER_SUBJECT);
    // The tick's verdict said no order is due: the scan (this slice's only read when idle) is not sent.
    if (knownIdle(t, 'government_orders')) return { changed: false };

    const { data: due, error } = await applyDue(supabase.from('government_orders')
        .select('id')
        .eq('organization_id', org), ORDER_EXPIRY_DUE(t.nowIso))
        .order('expires_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(PER_TICK);
    handleSupabaseError({ error, message: 'Could not read the orders due to expire.' });
    const ids = ((due ?? []) as Array<{ id: string }>).map((o) => o.id);
    if (ids.length === 0 || outOfTime()) return { changed: false };

    const { data: expired, error: writeError } = await supabase.from('government_orders')
        .update({ status: 'expired', updated_at: t.nowIso })
        .eq('organization_id', org)
        .in('id', ids)
        .eq('status', 'active')
        .lte('expires_at', t.nowIso)
        .select('id');
    handleSupabaseError({ error: writeError, message: 'Could not record the expired orders.' });
    const won = ((expired ?? []) as Array<{ id: string }>).map((o) => o.id);
    for (const id of won) t.log({ subject: ORDER_SUBJECT, recordId: String(id), outcome: 'expired' });
    return { changed: won.length > 0 };
}

// ── Terms (the hourly job) ───────────────────────────────────────────────────────────────────────

/** Lapses recorded, departed holders' seats closed, then the 14-day warnings told. */
export async function tickTerms(t: GovTick): Promise<GovTickResult> {
    const org = orgOf(t, 'tickTerms');
    const outOfTime = deadlineGuard(t, HOLDER_SUBJECT);
    // The members whose seats this tick ended: a bill has no clock, so one left with no voting seat is released from the
    // bill votes it owed (./notices.ts releaseBillVotesOf; never fails the tick). The same seats, by office, tell their
    // members' clients that the office grants ended (never fails the tick).
    const unseated: SeatChange[] = [];
    const lapsed = await recordLapses(t, org, outOfTime, unseated);
    const vacated = outOfTime() ? false : await closeDepartedSeats(t, org, outOfTime, unseated);
    if (unseated.length > 0) {
        await releaseBillVotesOf(org, unseated.map((s) => s.userId));
        // A judge whose seat lapsed or closed leaves the bench it sat them on, and the case is redrawn (never fails).
        await releaseBenchSeatsOf(org, unseated.map((s) => s.userId));
        // A judgment's owed unseat of a seat this tick ended is settled (never fails the tick; loaded on use).
        await (await import('./justice/settle.js')).settleSeatActionsOf(org, unseated.map((s) => s.userId), new Date(t.nowIso));
        await fanOutSeatChanges(org, unseated);
    }
    if (!outOfTime()) await warnEndingTerms(t, org, outOfTime);
    return { changed: lapsed || vacated };
}

// ── The terms job's pre-read ─────────────────────────────────────────────────────

/** Rows one pre-read answers at most. A read that matched more (or that the server cut) walks its whole chunk. */
const TERMS_PRE_READ_ROWS = 1000;

/** An org with a live watch line, as the terms job hands it to its pre-read. */
export interface TermsLine {
    organizationId: string;
    /** The org's v16 line: a permanent ban placed before it keeps the holder seated. */
    firstWatchedAt: string;
}

/** Every row the read matched, or a throw: an error, or fewer rows than its exact count (the server's cut, or the limit). */
async function readWhole<T>(what: string, read: PromiseLike<{ data: unknown; error: unknown; count?: number | null }>): Promise<T[]> {
    const { data, error, count } = await read;
    if (error) throw new Error(`could not read ${what}`, { cause: error });
    const rows = Array.isArray(data) ? (data as T[]) : [];
    if (typeof count !== 'number' || rows.length !== count) throw new Error(`${what}: not every row came back`);
    return rows;
}

/**
 * The orgs of one chunk (≤ 100) that hold terms work at `nowIso`: a superset of the orgs whose tickTerms would read a row.
 *   1. a lapse or a warning due: a seat not ended whose term ends by the warning horizon, and has ended (recordLapses) or
 *      has not been warned (warnEndingTerms: liveSeatFilter, unwarned, ending within TERM_WARNING_DAYS);
 *   2. the live seats (liveSeatFilter, as closeDepartedSeats reads them), and for the orgs not already named,
 *   3. their holders who left (users, the org's own, deleted), holder ids 100 at a time, and
 *   4. their permanent bans not lifted, floored at the earliest v16 line among those orgs, each judged against its own org's
 *      line (a ban whose instant cannot be read counts).
 * An org with a seat whose holder left or was banned so is named. Every read is org-scoped (`in` the chunk) and exact: a read
 * that fails or comes back short throws, and the caller walks the whole chunk.
 */
async function termsDueInChunk(chunk: readonly TermsLine[], nowIso: string): Promise<Set<string>> {
    const ids = chunk.map((l) => l.organizationId);
    const lineOf = new Map(chunk.map((l) => [l.organizationId, l.firstWatchedAt]));
    const named = new Set<string>();
    const warnBy = isoPlus(nowIso, TERM_WARNING_DAYS * DAY_MS);

    const due = await readWhole<{ organization_id: string }>('the terms due', supabase.from('government_position_holders')
        .select('organization_id', { count: 'exact' })
        .in('organization_id', ids)
        .is('ended_at', null)
        .lte('term_ends_at', warnBy)
        .or(`term_ends_at.lte."${nowIso}",term_warned_at.is.null`)
        .order('organization_id', { ascending: true })
        .limit(TERMS_PRE_READ_ROWS));
    for (const r of due) if (lineOf.has(r.organization_id)) named.add(r.organization_id);

    const seats = await readWhole<{ organization_id: string; user_id: number }>('the open seats', liveSeatFilter(supabase.from('government_position_holders')
        .select('organization_id, user_id', { count: 'exact' })
        .in('organization_id', ids)
        .order('organization_id', { ascending: true })
        .order('id', { ascending: true })
        .limit(TERMS_PRE_READ_ROWS), nowIso));
    const seated = seats.filter((s) => lineOf.has(s.organization_id) && !named.has(s.organization_id));
    if (seated.length === 0) return named;

    const holderIds = [...new Set(seated.map((s) => s.user_id))].sort((a, b) => a - b);
    const lines = [...new Set(seated.map((s) => s.organization_id))].map((o) => lineOf.get(o) as string);
    // The earliest line among them; one that cannot be read leaves the bans unfloored (more rows, never fewer).
    const floor = lines.every((l) => Number.isFinite(Date.parse(l)))
        ? lines.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a))
        : null;
    const gone = new Set<string>();
    for (const hs of chunksOf(holderIds)) {
        const left = await readWhole<{ organization_id: string; id: number }>('the office holders who left', supabase.from('users')
            .select('organization_id, id', { count: 'exact' })
            .in('organization_id', ids)
            .in('id', hs)
            .not('deleted_at', 'is', null)
            .order('id', { ascending: true })
            .limit(hs.length));
        for (const u of left) gone.add(`${u.organization_id}:${u.id}`);

        let bans = supabase.from('organization_bans')
            .select('organization_id, user_id, banned_at', { count: 'exact' })
            .in('organization_id', ids)
            .in('user_id', hs)
            .is('lifted_at', null)
            .is('expires_at', null);
        if (floor !== null) bans = bans.gte('banned_at', floor);
        const banned = await readWhole<{ organization_id: string; user_id: number | null; banned_at: string }>("the office holders' permanent bans",
            bans.order('id', { ascending: true }).limit(TERMS_PRE_READ_ROWS));
        for (const b of banned) {
            const line = lineOf.get(b.organization_id);
            if (b.user_id === null || line === undefined) continue;
            // closeDepartedSeats keeps a ban placed before the org's own line; a millisecond reading never drops one it keeps.
            const at = Date.parse(b.banned_at);
            const since = Date.parse(line);
            if (!Number.isFinite(at) || !Number.isFinite(since) || at >= since) gone.add(`${b.organization_id}:${b.user_id}`);
        }
    }
    for (const s of seated) if (gone.has(`${s.organization_id}:${s.user_id}`)) named.add(s.organization_id);
    return named;
}

/**
 * The terms job's one question, before its first org: for each org with a live line, whether it holds terms work (true) or
 * none (false), 100 orgs to a chunk. A chunk whose pre-reads fail or come back short answers nothing, and its orgs each run
 * tickTerms as before (could not tell is never "nothing due"). Never throws.
 */
export async function termsDueOrgs(lines: readonly TermsLine[], nowIso: string): Promise<Map<string, boolean>> {
    const out = new Map<string, boolean>();
    for (const chunk of chunksOf(lines)) {
        try {
            const named = await termsDueInChunk(chunk, nowIso);
            for (const l of chunk) out.set(l.organizationId, named.has(l.organizationId));
        } catch (err) {
            log.warn('government terms: a pre-read failed; each of its orgs is walked', { orgs: chunk.length, err });
        }
    }
    return out;
}

/** A seat past its recorded end is ended AT that end, 'term_ended'. Legacy (NULL) terms never lapse. */
async function recordLapses(t: GovTick, org: string, outOfTime: () => boolean, unseated: SeatChange[]): Promise<boolean> {
    const { data: due, error } = await supabase.from('government_position_holders')
        .select('id, term_ends_at')
        .eq('organization_id', org)
        .is('ended_at', null)
        .not('term_ends_at', 'is', null)
        .lte('term_ends_at', t.nowIso)
        .order('term_ends_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(PER_TICK);
    handleSupabaseError({ error, message: 'Could not read the terms that ended.' });
    let changed = false;
    for (const s of (due ?? []) as Array<{ id: number; term_ends_at: string | null }>) {
        if (outOfTime()) break;
        if (!s.term_ends_at) continue;
        const recordId = String(s.id);
        try {
            const { data: won, error: writeError } = await supabase.from('government_position_holders')
                .update({ ended_at: s.term_ends_at, end_reason: 'term_ended' })
                .eq('id', s.id)
                .eq('organization_id', org)
                .is('ended_at', null)
                .lte('term_ends_at', t.nowIso)
                .select('id, user_id, position_id');
            handleSupabaseError({ error: writeError, message: 'Could not record the end of a term.' });
            if (won && won.length > 0) {
                changed = true;
                for (const w of won as Array<{ user_id?: number | null; position_id?: number | null }>) {
                    if (typeof w.user_id === 'number') unseated.push({ userId: w.user_id, positionId: w.position_id ?? null });
                }
                t.log({ subject: HOLDER_SUBJECT, recordId, outcome: 'lapsed' });
            }
        } catch (err) {
            log.warn('government terms: a lapse was not recorded; it retries', { organizationId: org, holderId: s.id, err });
            t.log({ subject: HOLDER_SUBJECT, recordId, outcome: 'failed' });
        }
    }
    return changed;
}

type OpenSeat = { id: number; user_id: number; position_id: number | null; started_at: string };

/**
 * The backstop for a vacate that did not happen at the departure (a failed best-effort vacate, or
 * a departure on the old build between the uplift and the deploy): a live seat of a soft-deleted
 * member closes at the deletion, 'org_left'; of a member under an active PERMANENT ban placed on
 * or after the org's v16 line, at the ban, 'removed'. Oldest seat first, PER_TICK at most.
 */
async function closeDepartedSeats(t: GovTick, org: string, outOfTime: () => boolean, unseated: SeatChange[]): Promise<boolean> {
    const seats = await readExactly<OpenSeat>("the org's open seats", OPEN_SEAT_CAP,
        () => liveSeatFilter(supabase.from('government_position_holders').select('id', { count: 'exact', head: true })
            .eq('organization_id', org), t.nowIso),
        (from, to) => liveSeatFilter(supabase.from('government_position_holders').select('id, user_id, position_id, started_at')
            .eq('organization_id', org)
            .order('id', { ascending: true }).range(from, to), t.nowIso));
    if (seats.length === 0) return false;

    const holderIds = [...new Set(seats.map((s) => s.user_id))].sort((a, b) => a - b);
    const leftAt = new Map<number, string>();
    const bannedAt = new Map<number, string>();
    for (const ids of chunksOf(holderIds)) {
        const gone = await readExactly<{ id: number; deleted_at: string }>('the office holders who left', ids.length,
            () => supabase.from('users').select('id', { count: 'exact', head: true })
                .eq('organization_id', org).in('id', ids).not('deleted_at', 'is', null),
            (from, to) => supabase.from('users').select('id, deleted_at')
                .eq('organization_id', org).in('id', ids).not('deleted_at', 'is', null)
                .order('id', { ascending: true }).range(from, to));
        for (const u of gone) if (u.deleted_at) leftAt.set(u.id, u.deleted_at);

        const bans = await readExactly<{ id: number; user_id: number | null; banned_at: string }>("the office holders' permanent bans", BAN_CAP,
            () => supabase.from('organization_bans').select('id', { count: 'exact', head: true })
                .eq('organization_id', org).in('user_id', ids)
                .is('lifted_at', null).is('expires_at', null).gte('banned_at', t.firstWatchedAt),
            (from, to) => supabase.from('organization_bans').select('id, user_id, banned_at')
                .eq('organization_id', org).in('user_id', ids)
                .is('lifted_at', null).is('expires_at', null).gte('banned_at', t.firstWatchedAt)
                .order('id', { ascending: true }).range(from, to));
        for (const b of bans) {
            if (b.user_id === null) continue;
            const seen = bannedAt.get(b.user_id);
            if (!seen || Date.parse(b.banned_at) < Date.parse(seen)) bannedAt.set(b.user_id, b.banned_at);
        }
    }

    let changed = false;
    let done = 0;
    for (const seat of [...seats].sort((a, b) => a.id - b.id)) {
        const left = leftAt.get(seat.user_id);
        const banned = bannedAt.get(seat.user_id);
        if (!left && !banned) continue;
        if (done >= PER_TICK || outOfTime()) break;
        done++;
        const recordId = String(seat.id);
        const endedAt = laterOf(left ?? banned ?? t.nowIso, seat.started_at);
        const reason = left ? 'org_left' : 'removed';
        try {
            const { data: won, error } = await liveSeatFilter(supabase.from('government_position_holders')
                .update({ ended_at: endedAt, end_reason: reason })
                .eq('id', seat.id)
                .eq('organization_id', org)
                .eq('user_id', seat.user_id), t.nowIso)
                .select('id');
            handleSupabaseError({ error, message: 'Could not close a departed holder\'s seat.' });
            if (won && won.length > 0) {
                changed = true;
                unseated.push({ userId: seat.user_id, positionId: seat.position_id ?? null });
                t.log({ subject: HOLDER_SUBJECT, recordId, outcome: 'vacated' });
            }
        } catch (err) {
            log.warn('government terms: a departed holder\'s seat was not closed; it retries', { organizationId: org, holderId: seat.id, err });
            t.log({ subject: HOLDER_SUBJECT, recordId, outcome: 'failed' });
        }
    }
    return changed;
}

/**
 * A live seat whose recorded term ends within TERM_WARNING_DAYS is told once (`term_warned_at`),
 * to the people who can refill it. A seat with no recorded end is never warned.
 */
async function warnEndingTerms(t: GovTick, org: string, outOfTime: () => boolean): Promise<void> {
    const warnBy = isoPlus(t.nowIso, TERM_WARNING_DAYS * DAY_MS);
    const ending = supabase.from('government_position_holders')
        .select('id, position_id')
        .eq('organization_id', org)
        .is('term_warned_at', null)
        .lte('term_ends_at', warnBy)
        .order('term_ends_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(PER_TICK);
    const { data: due, error } = await liveSeatFilter(ending, t.nowIso);
    handleSupabaseError({ error, message: 'Could not read the terms ending soon.' });
    const seats = (due ?? []) as Array<{ id: number; position_id: number }>;
    if (seats.length === 0) return;

    const positionIds = [...new Set(seats.map((s) => s.position_id))].sort((a, b) => a - b);
    const { data: offices, error: officeError } = await supabase.from('government_positions')
        .select('id, fill_method')
        .eq('organization_id', org)
        .in('id', positionIds)
        .order('id', { ascending: true })
        .limit(positionIds.length);
    handleSupabaseError({ error: officeError, message: 'Could not read the offices whose terms end.' });
    const elected = new Set(((offices ?? []) as Array<{ id: number; fill_method: string | null }>)
        .filter((o) => o.fill_method === PositionFillMethod.Elected).map((o) => o.id));

    for (const seat of seats) {
        if (outOfTime()) break;
        const recordId = String(seat.id);
        try {
            const { data: claimed, error: claimError } = await liveSeatFilter(supabase.from('government_position_holders')
                .update({ term_warned_at: t.nowIso })
                .eq('id', seat.id)
                .eq('organization_id', org)
                .is('term_warned_at', null), t.nowIso)
                .select('id');
            handleSupabaseError({ error: claimError, message: 'Could not claim a term warning.' });
            if (!claimed || claimed.length === 0) continue;

            const unclaim = async () => {
                const { error: unclaimError } = await supabase.from('government_position_holders')
                    .update({ term_warned_at: null })
                    .eq('id', seat.id)
                    .eq('organization_id', org)
                    .eq('term_warned_at', t.nowIso);
                if (unclaimError) log.warn('government terms: a warning claim was not released', { organizationId: org, holderId: seat.id, code: unclaimError.code });
            };

            const notice = {
                organizationId: org,
                kind: 'fyi' as const,
                category: 'work' as const,
                source: 'government',
                sourceId: positionSubjectId(seat.position_id),
                type: 'gov_term_ending',
                title: TERM_ENDING_TITLE,
                body: TERM_ENDING_BODY,
                link: officeLink(seat.position_id),
            };
            let recipients: number;
            try {
                // The people who can refill the seat: an election for an Elected seat, an
                // appointment for any other.
                const told = elected.has(seat.position_id)
                    ? await notify({ ...notice, to: { permission: 'gov:electoral_officer' } })
                    : await notify({ ...notice, to: { permission: 'gov:manage' } });
                recipients = told.recipientIds.length;
            } catch (err) {
                await unclaim();
                log.warn('government terms: a term warning failed; it retries', { organizationId: org, holderId: seat.id, err });
                t.log({ subject: HOLDER_SUBJECT, recordId, outcome: 'failed' });
                continue;
            }
            if (recipients === 0) {
                await unclaim();
                t.log({ subject: HOLDER_SUBJECT, recordId, outcome: 'told_nobody' });
                continue;
            }
            t.log({ subject: HOLDER_SUBJECT, recordId, outcome: 'warned', count: recipients });
        } catch (err) {
            log.warn('government terms: a term warning was not sent; it retries', { organizationId: org, holderId: seat.id, err });
            t.log({ subject: HOLDER_SUBJECT, recordId, outcome: 'failed' });
        }
    }
}
