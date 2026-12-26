// Government's notices, tiered.
//
// Every Government notice goes through the spine's notify() from HERE: a prefixed subject (`election:`, `bill:`, `motion:`,
// `order:`, `position:`), a GENERIC body (no title, name, reason or figure: a push lands on a lock screen), and a deep link
// to the record's address (lib/governmentLinks.ts). The tiering is fixed, never per org.
//
//   event                         audience                                            delivery
//   election called, by-election, gov:participate                                     bell, no push, fyi
//     cancelled; candidacy open
//   election voting open          gov:participate                                     push, ACTION per voter
//   certified                     gov:view                                            push, fyi
//   count void                    gov:electoral_officer                               push, fyi (the clock's)
//   order issued                  applies to all ? gov:view : the scoped units'       push, fyi
//                                 members who hold gov:view
//   bill proposed, vetoed         live seats that can vote (holding gov:view)         push, fyi
//   bill vote open                the same                                            push, ACTION per seat holder
//   motion vote open              its restricted seats, else gov:participate          push, ACTION per voter
//   concluded, repealed, amended, cancelled (bill/motion), revoked, a motion raised, phase moves, edits: nothing.
//
// THE ORG'S CHANNELS. A pushed notice to a WHOLE permission's holders also posts its fixed title and its link in the org's
// channel for its kind (notify()'s `room`, the group it was drawn from): voting open and an open motion's vote, a result
// certified and an order that applies to all (gov:view, Org business). Nothing drawn narrower posts: a bill's chamber, a
// restricted motion's seats, a unit-scoped order, the electoral officers' count void, the bell-only notices, and every
// Justice notice below.
//
// The member who did the act is never told of it (an fyi's `actorId`); owed work is never withheld from them.
//
// OWED VOTES: "voting is open" is owed work — one action row per voter, never grouped. It is resolved `user:<id>` for that
// voter alone (scope self) when they cast, QUIETLY (no realtime signal: the base channel's `notification_update` would tell
// every member's socket who just voted; the voter's own client reads its inbox again), and `system:<reason>` for everyone
// (scope group) when the vote ends, by EVERY path: the polls close (the clock or a person), an election is cancelled or
// voided, its office is abolished or deleted, the government is restructured or switched off; a bill is concluded or
// vetoed; a motion is closed (the button or the clock's closeMotion), cancelled, or flagged after its close time ran out
// unwatched. The end's signal names the subject's WHOLE audience (resolved or not: the spine's `signal: 'audience'`), never
// the rows it closed, which are exactly the members who did not vote. A bill has no clock, so a member whose last voting
// seat ends (resigned, removed, lapsed, left, banned for good, ousted by a certified result, or their office stops voting)
// is released from its open bill votes (`system:withdrawn`, releaseBillVotesOf), the signal naming that member whatever was
// open. Switched back on, a bill or motion still at the vote is owed again (reopenOwedVotes). The row types below are the
// vote rows alone, so a resolve never touches an officer's flag or certify row on the same subject.
//
// Nothing here throws to its caller: a notice is best-effort (the mutation already happened); a failure is logged.

import { supabase } from '../common.js';
import { notify, resolveNotifications, type NotifyInput } from '../notifications.js';
import { usersHoldingPermission, userHoldsPermission } from '../permissionHolders.js';
import { grantingPolicyMemo } from '../officeGrants.js';
import { MAX_RECIPIENTS } from '../notificationAudience.js';
import { readExactly, chunksOf } from '../exactReads.js';
import { electionLink, billLink, motionLink, orderLink, caseLink, judgmentLink } from '../../governmentLinks.js';
import { standsInCount } from '../../governmentReadTime.js';
import { liveSeatFilter, log } from './internal.js';
import { SANCTION_NOTICE_SOURCE, SANCTION_OWED_NOTICE_TYPE } from '../../peopleOpsContract.js';
import { SANCTION_OWED_WORDS, sanctionDeskOf, type SanctionKind } from '../../sanctions.js';

/** Every Government notice's source word (the spine's module noun). */
export const GOV_SOURCE = 'government';

export const electionSubject = (id: number): string => `election:${id}`;
export const billSubject = (id: number): string => `bill:${id}`;
export const motionSubject = (id: number): string => `motion:${id}`;
export const orderSubject = (id: string): string => `order:${id}`;
export const positionSubject = (id: number): string => `position:${id}`;

/** The owed-vote row types: the ONLY rows a vote's own resolves touch. */
export const ELECTION_VOTE_TYPE = 'election_voting_open';
export const BILL_VOTE_TYPE = 'bill_vote_open';
export const MOTION_VOTE_TYPE = 'motion_vote_open';
export type VoteKind = 'election' | 'bill' | 'motion';
const VOTE_TYPE: Readonly<Record<VoteKind, string>> = Object.freeze({ election: ELECTION_VOTE_TYPE, bill: BILL_VOTE_TYPE, motion: MOTION_VOTE_TYPE });
const VOTE_SUBJECT: Readonly<Record<VoteKind, (id: number) => string>> = Object.freeze({ election: electionSubject, bill: billSubject, motion: motionSubject });

// ── The words (generic: nothing about which record, whose, or why) ─────────────────────────────────

export const GOV_NOTICE_WORDS = Object.freeze({
    electionCalled: { title: 'An election was called', body: 'Open it to see when you can stand and vote.' },
    byElectionCalled: { title: 'A by-election was called', body: 'Open it to see when you can stand and vote.' },
    electionCancelled: { title: 'An election was cancelled', body: 'Nobody will be seated from it.' },
    candidacyOpen: { title: 'Candidacy is open', body: 'You can stand in an election.' },
    electionVotingOpen: { title: 'Voting is open', body: 'Cast your vote in an election.' },
    certified: { title: 'A result was certified', body: 'Open it to see who was seated.' },
    countVoid: { title: 'An election ended with no result', body: 'Nobody will be seated from it.' },
    orderIssued: { title: 'An order applies to you', body: 'It is in force. Open it to read it.' },
    billProposed: { title: 'A bill was proposed', body: 'It is on the floor of your chamber.' },
    billVoteOpen: { title: 'A bill is open for your vote', body: "Cast your seat's vote." },
    billVetoed: { title: 'A bill was vetoed', body: 'Open it to read the record.' },
    motionVoteOpen: { title: 'A motion is open for your vote', body: 'Cast your vote before it closes.' },
});

/** Above these an exact read refuses (lib/db/exactReads.ts); below them it pages past the row cap. */
const OFFICE_CAP = 1000;
const SEAT_CAP = 5000;
const MEMBER_CAP = MAX_RECIPIENTS;
const BILL_CAP = 1000;
/** Who has voted, read once right after a vote opens (a handful in practice); a roll past this is not settled early. */
const EARLY_VOTER_CAP = 20_000;
/** A status read that fails is tried again this many times before the settle gives up (logged; the end still resolves). */
const STATUS_ATTEMPTS = 3;

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** The actor left out of an fyi about their own act (never out of owed work). */
const actorOut = (actorId: number | null | undefined): Pick<NotifyInput, 'excludeUserIds'> =>
    (isId(actorId) ? { excludeUserIds: [actorId] } : {});

/** notify(), never failing the caller: how many were told, and whether the write failed part-way (rows may exist). */
async function trySend(input: NotifyInput, what: string, fields: Record<string, unknown>): Promise<{ told: number; failed: boolean }> {
    try {
        return { told: (await notify(input)).recipientIds.length, failed: false };
    } catch (err) {
        log.warn(`government notice failed: ${what}`, { organizationId: input.organizationId, ...fields, err });
        return { told: 0, failed: true };
    }
}

async function send(input: NotifyInput, what: string, fields: Record<string, unknown>): Promise<number> {
    return (await trySend(input, what, fields)).told;
}

/**
 * The ids among `ids` that hold `permission` (the gate's answer: live, non-Client, the ladder). The permission is one of
 * the two literals its callers pass (the type refuses anything else). A holder list cut at the recipient cap is not
 * trusted to say no: each id it does not name is asked directly (the seat holders are few).
 */
async function holdingOf(organizationId: string, permission: 'gov:view' | 'gov:participate', ids: readonly number[]): Promise<number[]> {
    if (ids.length === 0) return [];
    const wanted = [...new Set(ids)].sort((a, b) => a - b);
    const { ids: holders, saturated } = await usersHoldingPermission(organizationId, permission, { cap: MAX_RECIPIENTS });
    const held = new Set(holders);
    if (!saturated) return wanted.filter((id) => held.has(id));
    const out: number[] = [];
    const grantingPolicy = grantingPolicyMemo(); // the office policy read once for the walk, never per member
    for (const id of wanted) {
        if (held.has(id) || await userHoldsPermission(organizationId, id, permission, { grantingPolicy })) out.push(id);
    }
    return out;
}

/** The members on LIVE seats of these offices (never an abolished office), in this org. Exact; throws on a failed read. */
async function liveHoldersOf(organizationId: string, officeIds: readonly number[], nowIso: string): Promise<number[]> {
    const out = new Set<number>();
    for (const ids of chunksOf([...new Set(officeIds)].sort((a, b) => a - b))) {
        const seats = await readExactly<{ id: number; user_id: number }>("the offices' seats", SEAT_CAP,
            () => liveSeatFilter(supabase.from('government_position_holders').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('position_id', ids), nowIso),
            (from, to) => liveSeatFilter(supabase.from('government_position_holders').select('id, user_id')
                .eq('organization_id', organizationId).in('position_id', ids)
                .order('id', { ascending: true }).range(from, to), nowIso));
        for (const s of seats) out.add(s.user_id);
    }
    return [...out].sort((a, b) => a - b);
}

/** This org's live (not abolished) offices that can vote on bills. */
async function votingOffices(organizationId: string): Promise<number[]> {
    const rows = await readExactly<{ id: number }>('the offices that vote on bills', OFFICE_CAP,
        () => supabase.from('government_positions').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('can_vote_legislation', true).is('archived_at', null),
        (from, to) => supabase.from('government_positions').select('id')
            .eq('organization_id', organizationId).eq('can_vote_legislation', true).is('archived_at', null)
            .order('id', { ascending: true }).range(from, to));
    return rows.map((r) => r.id);
}

/** Who votes on a bill: members on live seats that can vote, who can reach the bill (gov:view). */
export async function billVoters(organizationId: string, nowIso: string = new Date().toISOString()): Promise<number[]> {
    if (!organizationId) throw new Error('billVoters: organizationId is required');
    const offices = await votingOffices(organizationId);
    if (offices.length === 0) return [];
    return holdingOf(organizationId, 'gov:view', await liveHoldersOf(organizationId, offices, nowIso));
}

/** The members of these units (users.unit_id) who can read the order (gov:view). Exact; throws on a failed read. */
export async function unitReaders(organizationId: string, unitIds: readonly number[]): Promise<number[]> {
    if (!organizationId) throw new Error('unitReaders: organizationId is required');
    const members = new Set<number>();
    for (const ids of chunksOf([...new Set(unitIds)].sort((a, b) => a - b))) {
        const rows = await readExactly<{ id: number }>("the units' members", MEMBER_CAP,
            () => supabase.from('users').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('unit_id', ids).is('deleted_at', null),
            (from, to) => supabase.from('users').select('id')
                .eq('organization_id', organizationId).in('unit_id', ids).is('deleted_at', null)
                .order('id', { ascending: true }).range(from, to));
        for (const r of rows) members.add(r.id);
    }
    return holdingOf(organizationId, 'gov:view', [...members]);
}

// ── Elections ──────────────────────────────────────────────────────────────────────────────────────

/** An election (or a by-election) was called: a bell row to everyone who may stand and vote, no push. */
export function noticeElectionCalled(organizationId: string, electionId: number, byElection = false, actorId?: number | null): Promise<number> {
    const words = byElection ? GOV_NOTICE_WORDS.byElectionCalled : GOV_NOTICE_WORDS.electionCalled;
    return send({
        organizationId, to: { permission: 'gov:participate' }, kind: 'fyi', category: 'org_business',
        source: GOV_SOURCE, sourceId: electionSubject(electionId), type: byElection ? 'by_election_called' : 'election_called',
        title: words.title, body: words.body, link: electionLink(electionId), push: false, ...actorOut(actorId),
    }, 'election called', { electionId });
}

/** An election was cancelled: a bell row, no push. */
export function noticeElectionCancelled(organizationId: string, electionId: number, actorId?: number | null): Promise<number> {
    return send({
        organizationId, to: { permission: 'gov:participate' }, kind: 'fyi', category: 'org_business',
        source: GOV_SOURCE, sourceId: electionSubject(electionId), type: 'election_cancelled',
        title: GOV_NOTICE_WORDS.electionCancelled.title, body: GOV_NOTICE_WORDS.electionCancelled.body,
        link: electionLink(electionId), push: false, ...actorOut(actorId),
    }, 'election cancelled', { electionId });
}

/** Candidacy opened (the clock or a person): a bell row, no push. */
export function noticeCandidacyOpen(organizationId: string, electionId: number, actorId?: number | null): Promise<number> {
    return send({
        organizationId, to: { permission: 'gov:participate' }, kind: 'fyi', category: 'org_business',
        source: GOV_SOURCE, sourceId: electionSubject(electionId), type: 'election_candidacy_open',
        title: GOV_NOTICE_WORDS.candidacyOpen.title, body: GOV_NOTICE_WORDS.candidacyOpen.body,
        link: electionLink(electionId), push: false, ...actorOut(actorId),
    }, 'candidacy open', { electionId });
}

/**
 * Voting opened: OWED WORK, one action row per member who can vote, pushed. Then the early voters (who cast between
 * the opening and these rows) are cleared, and if the vote has already ended every row is.
 */
export async function noticeElectionVotingOpen(organizationId: string, electionId: number): Promise<number> {
    const { told, failed } = await trySend({
        organizationId, to: { permission: 'gov:participate' }, kind: 'action', category: 'work',
        source: GOV_SOURCE, sourceId: electionSubject(electionId), type: ELECTION_VOTE_TYPE,
        title: GOV_NOTICE_WORDS.electionVotingOpen.title, body: GOV_NOTICE_WORDS.electionVotingOpen.body,
        link: electionLink(electionId), push: { tag: `gov-election-${electionId}` }, room: { group: 'gov:participate', category: 'org_business' },
    }, 'voting open', { electionId });
    // A write that failed part-way may have left rows: they are settled like any others.
    if (told > 0 || failed) await settleAfterOpening(organizationId, 'election', electionId);
    return told;
}

/** A result was certified: once, to everyone who can see Government, pushed. */
export function noticeCertified(organizationId: string, electionId: number, actorId?: number | null): Promise<number> {
    return send({
        organizationId, to: { permission: 'gov:view' }, kind: 'fyi', category: 'org_business',
        source: GOV_SOURCE, sourceId: electionSubject(electionId), type: 'election_certified',
        title: GOV_NOTICE_WORDS.certified.title, body: GOV_NOTICE_WORDS.certified.body, link: electionLink(electionId),
        room: { group: 'gov:view' }, ...actorOut(actorId),
    }, 'certified', { electionId });
}

/** The count found no result (Void): the electoral officers are told, nobody else. */
export function noticeCountVoid(organizationId: string, electionId: number): Promise<number> {
    return send({
        organizationId, to: { permission: 'gov:electoral_officer' }, kind: 'fyi', category: 'org_business',
        source: GOV_SOURCE, sourceId: electionSubject(electionId), type: 'election_void',
        title: GOV_NOTICE_WORDS.countVoid.title, body: GOV_NOTICE_WORDS.countVoid.body, link: electionLink(electionId),
    }, 'count void', { electionId });
}

// ── Bills ──────────────────────────────────────────────────────────────────────────────────────────

async function toChamber(organizationId: string, billId: number, input: Omit<NotifyInput, 'organizationId' | 'to'>, what: string): Promise<{ told: number; failed: boolean }> {
    let voters: number[];
    try {
        voters = await billVoters(organizationId);
    } catch (err) {
        log.warn(`government notice failed: ${what}`, { organizationId, billId, err });
        return { told: 0, failed: false };
    }
    if (voters.length === 0) return { told: 0, failed: false };
    return trySend({ organizationId, to: { users: voters }, ...input }, what, { billId });
}

/** A bill was put on the floor: the seats that will vote on it, pushed (its proposer is not told of their own act). */
export async function noticeBillProposed(organizationId: string, billId: number, actorId?: number | null): Promise<number> {
    return (await toChamber(organizationId, billId, {
        kind: 'fyi', category: 'org_business', source: GOV_SOURCE, sourceId: billSubject(billId), type: 'bill_proposed',
        title: GOV_NOTICE_WORDS.billProposed.title, body: GOV_NOTICE_WORDS.billProposed.body, link: billLink(billId),
        ...actorOut(actorId),
    }, 'bill proposed')).told;
}

/** How an owed vote is (re)opened: pushed when the vote opens, never when Government comes back on (the vote is not new). */
export interface VoteOpenOptions { push?: boolean }

/** A bill's vote opened: OWED WORK for every live seat that can vote, pushed. */
export async function noticeBillVoteOpen(organizationId: string, billId: number, opts: VoteOpenOptions = {}): Promise<number> {
    const { told, failed } = await toChamber(organizationId, billId, {
        kind: 'action', category: 'work', source: GOV_SOURCE, sourceId: billSubject(billId), type: BILL_VOTE_TYPE,
        title: GOV_NOTICE_WORDS.billVoteOpen.title, body: GOV_NOTICE_WORDS.billVoteOpen.body, link: billLink(billId),
        push: opts.push === false ? false : { tag: `gov-bill-${billId}` },
    }, 'bill vote open');
    if (told > 0 || failed) await settleAfterOpening(organizationId, 'bill', billId);
    return told;
}

/** A passed bill was vetoed: the chamber, pushed (the member who vetoed it is not told). */
export async function noticeBillVetoed(organizationId: string, billId: number, actorId?: number | null): Promise<number> {
    return (await toChamber(organizationId, billId, {
        kind: 'fyi', category: 'org_business', source: GOV_SOURCE, sourceId: billSubject(billId), type: 'bill_vetoed',
        title: GOV_NOTICE_WORDS.billVetoed.title, body: GOV_NOTICE_WORDS.billVetoed.body, link: billLink(billId),
        ...actorOut(actorId),
    }, 'bill vetoed')).told;
}

// ── Motions ────────────────────────────────────────────────────────────────────────────────────────

/**
 * A motion's vote opened: OWED WORK, pushed. A restricted motion is owed by the members on live seats of its offices who
 * may vote (gov:participate, the cast's gate); an open one by every gov:participate holder.
 */
export async function noticeMotionVoteOpen(organizationId: string, motionId: number, restrictedTo: readonly number[] | null, opts: VoteOpenOptions = {}): Promise<number> {
    let to: NotifyInput['to'];
    const restricted = !!restrictedTo && restrictedTo.length > 0;
    if (restrictedTo && restricted) {
        let voters: number[];
        try {
            voters = await holdingOf(organizationId, 'gov:participate', await liveHoldersOf(organizationId, restrictedTo, new Date().toISOString()));
        } catch (err) {
            log.warn('government notice failed: motion vote open', { organizationId, motionId, err });
            return 0;
        }
        if (voters.length === 0) return 0;
        to = { users: voters };
    } else {
        to = { permission: 'gov:participate' };
    }
    const { told, failed } = await trySend({
        organizationId, to, kind: 'action', category: 'work', source: GOV_SOURCE, sourceId: motionSubject(motionId), type: MOTION_VOTE_TYPE,
        title: GOV_NOTICE_WORDS.motionVoteOpen.title, body: GOV_NOTICE_WORDS.motionVoteOpen.body, link: motionLink(motionId),
        push: opts.push === false ? false : { tag: `gov-motion-${motionId}` },
        // An open motion's pushed vote posts (gov:participate); a restricted one's seats, or a vote owed again, never.
        ...(!restricted && opts.push !== false ? { room: { group: 'gov:participate', category: 'org_business' as const } } : {}),
    }, 'motion vote open', { motionId });
    if (told > 0 || failed) await settleAfterOpening(organizationId, 'motion', motionId);
    return told;
}

// ── Orders ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * An order went into force: to everyone who can read Government when it applies to all, else to the members of its units
 * who can (never wider than the order's own scope: an order scoped to units that reach nobody tells nobody). The member
 * who put it in force is not told.
 */
export async function noticeOrderIssued(organizationId: string, orderId: string, scope: { appliesToAll: boolean; unitIds: readonly number[] }, actorId?: number | null): Promise<number> {
    let to: NotifyInput['to'];
    if (scope.appliesToAll) {
        to = { permission: 'gov:view' };
    } else {
        let readers: number[];
        try {
            readers = scope.unitIds.length === 0 ? [] : await unitReaders(organizationId, scope.unitIds);
        } catch (err) {
            log.warn('government notice failed: order issued', { organizationId, orderId, err });
            return 0;
        }
        if (readers.length === 0) return 0;
        to = { users: readers };
    }
    return send({
        organizationId, to, kind: 'fyi', category: 'org_business', source: GOV_SOURCE, sourceId: orderSubject(orderId), type: 'order_issued',
        title: GOV_NOTICE_WORDS.orderIssued.title, body: GOV_NOTICE_WORDS.orderIssued.body, link: orderLink(orderId),
        // An order for all posts (gov:view); a unit-scoped one, read by its units' members alone, never.
        ...(scope.appliesToAll ? { room: { group: 'gov:view' } } : {}),
        ...actorOut(actorId),
    }, 'order issued', { orderId });
}

// ── Owed votes: the resolves ───────────────────────────────────────────────────────────────────────

/**
 * The voter's own owed-vote row: cleared by their cast (`user:<id>`, scope self), QUIETLY — the spine's signal would tell
 * every member's socket that this member just voted (an election ballot and a secret motion emit nothing). The voter's own
 * client reads its inbox again after the cast. Stamped at the time the vote was owed, never the cast's moment (stampOwedTime).
 * Never fails the cast.
 */
export async function resolveOwnVote(organizationId: string, kind: VoteKind, id: number, userId: number): Promise<void> {
    try {
        await resolveNotifications({
            organizationId, source: GOV_SOURCE, sourceId: VOTE_SUBJECT[kind](id),
            resolvedBy: { by: 'user', userId }, scope: 'self', userId, types: [VOTE_TYPE[kind]], signal: 'none', stampOwedTime: true,
        });
    } catch (err) {
        log.warn('owed vote not resolved for its voter', { organizationId, kind, id, err });
    }
}

/**
 * Every voter's owed-vote row, when the vote ended (`system:<reason>`, scope group). The signal names the vote's whole
 * audience, the rows already resolved included: the rows this closes are exactly the members who did NOT vote, so naming
 * them would tell every socket on the base channel who did. Never fails the caller.
 */
export async function resolveVoteEnded(organizationId: string, kind: VoteKind, id: number, reason: 'closed' | 'cancelled' | 'expired'): Promise<void> {
    try {
        await resolveNotifications({
            organizationId, source: GOV_SOURCE, sourceId: VOTE_SUBJECT[kind](id),
            resolvedBy: { by: 'system', reason }, scope: 'group', types: [VOTE_TYPE[kind]], signal: 'audience',
        });
    } catch (err) {
        log.warn('owed votes not resolved at the end of the vote', { organizationId, kind, id, reason, err });
    }
}

/**
 * Is the vote still open (the status the cast requires)? A read that fails is tried again; one that never answers THROWS
 * (the settle is then skipped, logged): "open" and "ended" are both guesses a failed read cannot make.
 */
async function stillOpen(organizationId: string, kind: VoteKind, id: number): Promise<boolean> {
    const table = kind === 'election' ? 'government_elections' : kind === 'bill' ? 'government_legislation' : 'government_motions';
    let last: unknown = null;
    for (let attempt = 0; attempt < STATUS_ATTEMPTS; attempt++) {
        const { data, error } = await supabase.from(table).select('status').eq('id', id).eq('organization_id', organizationId).maybeSingle();
        if (!error) return (data as { status?: string } | null)?.status === 'Voting';
        last = error;
    }
    throw new Error('could not read whether the vote is still open', { cause: last });
}

/** Who has already voted (their user ids), exactly: the registry for an election or a secret motion, the votes for the rest. */
async function votersSoFar(organizationId: string, kind: VoteKind, id: number): Promise<number[]> {
    const out = new Set<number>();
    const add = (rows: Array<{ user_id: number | null }>) => { for (const r of rows) if (typeof r.user_id === 'number') out.add(r.user_id); };
    if (kind === 'election') {
        add(await readExactly<{ user_id: number | null }>('who has voted', EARLY_VOTER_CAP,
            () => supabase.from('government_election_voter_registry').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).eq('election_id', id),
            (from, to) => supabase.from('government_election_voter_registry').select('user_id')
                .eq('organization_id', organizationId).eq('election_id', id).order('id', { ascending: true }).range(from, to)));
    } else if (kind === 'bill') {
        add(await readExactly<{ user_id: number | null }>('who has voted', EARLY_VOTER_CAP,
            () => supabase.from('government_legislation_votes').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).eq('legislation_id', id),
            (from, to) => supabase.from('government_legislation_votes').select('user_id')
                .eq('organization_id', organizationId).eq('legislation_id', id).order('id', { ascending: true }).range(from, to)));
    } else {
        add(await readExactly<{ user_id: number | null }>('who has voted', EARLY_VOTER_CAP,
            () => supabase.from('government_motion_voter_registry').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).eq('motion_id', id),
            (from, to) => supabase.from('government_motion_voter_registry').select('user_id')
                .eq('organization_id', organizationId).eq('motion_id', id).order('id', { ascending: true }).range(from, to)));
        add(await readExactly<{ user_id: number | null }>('who has voted', EARLY_VOTER_CAP,
            () => supabase.from('government_motion_votes').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).eq('motion_id', id).not('user_id', 'is', null),
            (from, to) => supabase.from('government_motion_votes').select('user_id')
                .eq('organization_id', organizationId).eq('motion_id', id).not('user_id', 'is', null)
                .order('id', { ascending: true }).range(from, to)));
    }
    return [...out].sort((a, b) => a - b);
}

/**
 * The race between opening a vote and writing its rows: a member who cast in between ran their own resolve before their
 * row existed, and a vote that ended in between ran its group resolve before any. Both are settled here, once the rows
 * exist (an early voter's quietly, like their cast). Never fails the caller.
 */
async function settleAfterOpening(organizationId: string, kind: VoteKind, id: number): Promise<void> {
    try {
        if (!(await stillOpen(organizationId, kind, id))) {
            await resolveVoteEnded(organizationId, kind, id, 'closed');
            return;
        }
        for (const userId of await votersSoFar(organizationId, kind, id)) await resolveOwnVote(organizationId, kind, id, userId);
    } catch (err) {
        log.warn('owed votes not settled after the opening', { organizationId, kind, id, err });
    }
}

// ── A seat that ended: the bill votes it owed ──────────────────────────────────────────────────────

/** This org's bills open for a vote. */
async function billsInVoting(organizationId: string): Promise<number[]> {
    const rows = await readExactly<{ id: number }>('the bills open for a vote', BILL_CAP,
        () => supabase.from('government_legislation').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('status', 'Voting'),
        (from, to) => supabase.from('government_legislation').select('id')
            .eq('organization_id', organizationId).eq('status', 'Voting')
            .order('id', { ascending: true }).range(from, to));
    return rows.map((r) => r.id);
}

/** Which of `userIds` still hold a live seat in an office that votes on bills. Exact; throws on a failed read. */
async function stillSeatedVoters(organizationId: string, userIds: readonly number[], nowIso: string): Promise<Set<number>> {
    const out = new Set<number>();
    const offices = await votingOffices(organizationId);
    if (offices.length === 0) return out;
    for (const users of chunksOf([...userIds])) {
        for (const ids of chunksOf(offices)) {
            const seats = await readExactly<{ user_id: number }>("the members' voting seats", SEAT_CAP,
                () => liveSeatFilter(supabase.from('government_position_holders').select('id', { count: 'exact', head: true })
                    .eq('organization_id', organizationId).in('user_id', users).in('position_id', ids), nowIso),
                (from, to) => liveSeatFilter(supabase.from('government_position_holders').select('user_id')
                    .eq('organization_id', organizationId).in('user_id', users).in('position_id', ids)
                    .order('id', { ascending: true }).range(from, to), nowIso));
            for (const s of seats) out.add(s.user_id);
        }
    }
    return out;
}

/**
 * A seat ended (resigned, removed, its term recorded as lapsed, its holder gone or banned for good, ousted by a certified
 * result) or its office stopped voting on bills: a member left with NO live seat that votes on bills owes no bill vote any
 * more, and a bill has no clock to end it, so their open bill-vote rows close as `system:withdrawn`. A member still seated
 * elsewhere keeps theirs. Each released member's tab is told once, whatever was open (a signal only when a row closed
 * would say which bills they had not voted on). Never fails the caller.
 */
export async function releaseBillVotesOf(organizationId: string, userIds: readonly number[]): Promise<void> {
    const ids = [...new Set(userIds.filter(isId))].sort((a, b) => a - b);
    if (!organizationId || ids.length === 0) return;
    try {
        const bills = await billsInVoting(organizationId);
        if (bills.length === 0) return;
        const seated = await stillSeatedVoters(organizationId, ids, new Date().toISOString());
        for (const userId of ids) {
            if (seated.has(userId)) continue;
            for (let i = 0; i < bills.length; i++) {
                await resolveNotifications({
                    organizationId, source: GOV_SOURCE, sourceId: billSubject(bills[i]),
                    resolvedBy: { by: 'system', reason: 'withdrawn' }, scope: 'self', userId, types: [BILL_VOTE_TYPE],
                    // The member's one signal rides the last bill's resolve (scope self: it names them, whatever closed).
                    signal: i === bills.length - 1 ? 'audience' : 'none',
                });
            }
        }
    } catch (err) {
        log.warn('owed bill votes not released after a seat ended', { organizationId, members: ids.length, err });
    }
}

/**
 * An office stopped voting on bills (gov:update_position): its live holders are released from the bill votes they owed,
 * unless another live seat of theirs still votes. Never fails the caller.
 */
export async function releaseBillVotesOfOffice(organizationId: string, positionId: number): Promise<void> {
    if (!organizationId || !isId(positionId)) return;
    let holders: number[];
    try {
        holders = await liveHoldersOf(organizationId, [positionId], new Date().toISOString());
    } catch (err) {
        log.warn("owed bill votes not released: the office's holders could not be read", { organizationId, positionId, err });
        return;
    }
    await releaseBillVotesOf(organizationId, holders);
}

// ── Government back on: the owed votes its switch-off closed ───────────────────────────────────────

/** Is any owed-vote row of this vote still open? An exact head count; throws on a failed read. */
async function hasOpenVoteRow(organizationId: string, kind: VoteKind, id: number): Promise<boolean> {
    const { count, error } = await supabase.from('notifications').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('source', GOV_SOURCE).eq('source_id', VOTE_SUBJECT[kind](id))
        .eq('kind', 'action').eq('type', VOTE_TYPE[kind]).is('resolved_at', null);
    if (error) throw new Error('could not read whether the vote is still owed', { cause: error });
    return (count ?? 0) > 0;
}

type VotingMotion = { id: number; closes_at: string | null; restricted_to_position_ids: number[] | null };

/** This org's motions open for a vote, with what reopening one needs. Exact; throws on a failed read. */
function motionsInVoting(organizationId: string): Promise<VotingMotion[]> {
    return readExactly<VotingMotion>('the motions open for a vote', BILL_CAP,
        () => supabase.from('government_motions').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('status', 'Voting'),
        (from, to) => supabase.from('government_motions').select('id, closes_at, restricted_to_position_ids')
            .eq('organization_id', organizationId).eq('status', 'Voting')
            .order('id', { ascending: true }).range(from, to));
}

/**
 * Government came back on (the switch moved to on). Its switch-off closed every owed vote (a cast is refused while it is
 * off), and nothing else would ask again: a bill has no clock, and a motion's clock only closes it. So each bill at the
 * vote, and each motion at the vote whose close time is still ahead, with no open vote row (a vote the switch-off did not
 * close keeps its rows), is opened again for the members who owe it NOW: to the whole audience, as at the opening (a list
 * that left out the members who voted would name them on the channel), with no push (the vote is not new); the members
 * who voted are then settled quietly, as after any opening. An election at the vote needs none: the bell computes its
 * "Cast your vote" while no row is open. Never fails the caller.
 */
export async function reopenOwedVotes(organizationId: string): Promise<{ bills: number; motions: number }> {
    const out = { bills: 0, motions: 0 };
    if (!organizationId) return out;
    try {
        for (const billId of await billsInVoting(organizationId)) {
            if (await hasOpenVoteRow(organizationId, 'bill', billId)) continue;
            await noticeBillVoteOpen(organizationId, billId, { push: false });
            out.bills += 1;
        }
    } catch (err) {
        log.warn('owed bill votes not reopened after Government came back on', { organizationId, err });
    }
    try {
        const nowMs = Date.now();
        for (const m of await motionsInVoting(organizationId)) {
            // Past its close time (or a time that cannot be read): a cast is refused, and the clock flags it.
            if (m.closes_at !== null && !(Date.parse(m.closes_at) > nowMs)) continue;
            if (await hasOpenVoteRow(organizationId, 'motion', m.id)) continue;
            await noticeMotionVoteOpen(organizationId, m.id, m.restricted_to_position_ids, { push: false });
            out.motions += 1;
        }
    } catch (err) {
        log.warn('owed motion votes not reopened after Government came back on', { organizationId, err });
    }
    return out;
}

// ── Justice ──────────────────────────────────────────
//
// Every court notice names its case (`case:<uuid>`) and links to it (lib/governmentLinks.ts caseLink); the words are generic
// (no reference, kind, name or allegation: a push lands on a lock screen). Each goes to named members (`{ users }`), so it is
// QUIET: no signal at write or resolve, because the base channel's `notification_update` would tell every socket who is in
// which case and when it moved; a tab in the case reads its inbox again on the case relay, any other on its next read. Parties
// hear `about_me`, the bench `work` (quiet hours hold the push).
//
//   event                       kind · category · push       to                         resolved by
//   case opened                 fyi · about_me · push        the accused, other party   (fyi)
//   your answer is due          action · about_me · push     the accused                a statement in the turn (theirs or
//                                                                                       their advocate's), proceed-past, the end
//   your turn                   action · about_me · bell     the turn's holder          the same
//   asked to be the advocate    action · about_me · bell     the named member           accept, decline, renamed, the end
//   a turn's time passed        action · work · bell         the live bench             the same as a turn
//   judgment due                action · work · bell         the live bench, when the   the entry, that judge leaving the
//                                                            bench's turn opens (a      bench, the end
//                                                            Court's 5th) or the last
//                                                            turn is heard
//   sign or dissent (Tribunal)  action · work · bell         the panel less the drafter their sign or dissent, a new version
//                                                                                       (raised again), the entry, the end
//   judgment entered            fyi · about_me · push        the parties, the referrer  (fyi; the entering judge is not told)
//   appeal lodged               fyi · work · bell            the first bench (who       (fyi; the appellant is not told;
//                                                            signed or dissented), the  it links the appealed judgment)
//                                                            other side
//   an owed sanction: a seat with a
//   power and an order to gov:admin, an election to the electoral officers less its standing candidates, a reseat
//   to gov:manage (a title-only seat) or gov:admin; the member it is about never told of their own (bell, work).
//
// Nothing here throws to its caller.

export const caseSubject = (id: string): string => `case:${id}`;

export const CASE_NOTICE_TYPES = Object.freeze({
    opened: 'case_opened',
    answerDue: 'case_answer_due',
    turn: 'case_turn',
    advocateAsked: 'case_advocate_asked',
    proceedDue: 'case_proceed_due',
    judgmentDue: 'case_judgment_due',
    signDue: 'case_sign_due',
    entered: 'judgment_entered',
    appealed: 'case_appealed',
    lapsed: 'case_lapsed',
});
/** The owed rows a turn's end resolves: the holder's, the accused's answer and the bench's "proceed or wait". */
const TURN_ROW_TYPES: readonly string[] = [CASE_NOTICE_TYPES.turn, CASE_NOTICE_TYPES.answerDue, CASE_NOTICE_TYPES.proceedDue];

export const CASE_NOTICE_WORDS = Object.freeze({
    opened: { title: 'A case names you', body: 'Open it to read the case and your rights in it.' },
    answerDue: { title: 'Your answer is due', body: 'Open the case to answer it.' },
    turn: { title: "It's your turn in a case", body: 'Open the case to add your statement.' },
    advocateAsked: { title: 'You were asked to be an advocate', body: 'Open the case to accept or decline.' },
    proceedDue: { title: "A turn's time has passed", body: 'Open the case to move on or wait.' },
    judgmentDue: { title: 'A judgment is due', body: 'Every turn has been heard. Open the case.' },
    signDue: { title: 'A judgment needs your signature', body: 'Open the case to sign it or record a dissent.' },
    entered: { title: 'A judgment was entered', body: 'Open it to read the judgment.' },
    appealed: { title: 'A judgment was appealed', body: 'Open the judgment to read the appeal.' },
    lapsed: { title: 'A case lapsed', body: 'It was not decided in time. Open the judgment to read what that means.' },
});

type CaseNotice = keyof typeof CASE_NOTICE_WORDS;

function toCaseMembers(
    organizationId: string, caseId: string, users: readonly number[], notice: CaseNotice,
    shape: { kind: 'fyi' | 'action'; category: 'about_me' | 'work'; push: boolean }, actorId?: number | null, link?: string,
): Promise<number> {
    // The actor is never told of their own act (an fyi); owed work is never withheld from them.
    const ids = [...new Set(users.filter(isId))].filter((id) => shape.kind === 'action' || id !== actorId);
    if (!organizationId || ids.length === 0) return Promise.resolve(0);
    const words = CASE_NOTICE_WORDS[notice];
    return send({
        organizationId, to: { users: ids }, kind: shape.kind, category: shape.category,
        source: GOV_SOURCE, sourceId: caseSubject(caseId), type: CASE_NOTICE_TYPES[notice],
        title: words.title, body: words.body, link: link ?? caseLink(caseId), signal: 'none',
        ...(shape.push ? {} : { push: false as const }),
    }, `case ${notice}`, { caseId });
}

/** A case was opened: the accused and the other party, never the one who brought it. */
export const noticeCaseOpened = (organizationId: string, caseId: string, parties: readonly number[], actorId: number | null): Promise<number> =>
    toCaseMembers(organizationId, caseId, parties, 'opened', { kind: 'fyi', category: 'about_me', push: true }, actorId);
/** The accused's turn to answer opened (owed; pushed). */
export const noticeAnswerDue = (organizationId: string, caseId: string, accusedId: number): Promise<number> =>
    toCaseMembers(organizationId, caseId, [accusedId], 'answerDue', { kind: 'action', category: 'about_me', push: true });
/** Another holder's turn opened: putting the case, the reply, the member called, the other side (owed; bell). */
export const noticeTurn = (organizationId: string, caseId: string, holderId: number): Promise<number> =>
    toCaseMembers(organizationId, caseId, [holderId], 'turn', { kind: 'action', category: 'about_me', push: false });
/** A member was asked to be the accused's advocate (owed; bell). */
export const noticeAdvocateAsked = (organizationId: string, caseId: string, advocateId: number): Promise<number> =>
    toCaseMembers(organizationId, caseId, [advocateId], 'advocateAsked', { kind: 'action', category: 'about_me', push: false });
/** A turn's time passed: the bench may proceed past it with a reason, or wait (owed; bell). */
export const noticeProceedDue = (organizationId: string, caseId: string, benchIds: readonly number[]): Promise<number> =>
    toCaseMembers(organizationId, caseId, benchIds, 'proceedDue', { kind: 'action', category: 'work', push: false });
/** Every turn has been heard: the judgment is due from these judges (owed; bell). */
export const noticeJudgmentDue = (organizationId: string, caseId: string, benchIds: readonly number[]): Promise<number> =>
    toCaseMembers(organizationId, caseId, benchIds, 'judgmentDue', { kind: 'action', category: 'work', push: false });
/** A Tribunal's draft was saved and signed: the rest of the panel owes a sign or a dissent on it (owed; bell). */
export const noticeSignDue = (organizationId: string, caseId: string, judgeIds: readonly number[]): Promise<number> =>
    toCaseMembers(organizationId, caseId, judgeIds, 'signDue', { kind: 'action', category: 'work', push: false });
/** A judgment was entered: the parties and whoever brought the case (pushed), never the judge who entered it. */
export const noticeJudgmentEntered = (organizationId: string, caseId: string, judgmentId: string, users: readonly number[], actorId: number): Promise<number> =>
    toCaseMembers(organizationId, caseId, users, 'entered', { kind: 'fyi', category: 'about_me', push: true }, actorId, judgmentLink(judgmentId));
/** A judgment was appealed (the appeal's case): the first bench and the other side, never the appellant; it links the judgment. */
export const noticeCaseAppealed = (organizationId: string, appealCaseId: string, appealedJudgmentId: string, users: readonly number[], actorId: number): Promise<number> =>
    toCaseMembers(organizationId, appealCaseId, users, 'appealed', { kind: 'fyi', category: 'work', push: false }, actorId, judgmentLink(appealedJudgmentId));

/**
 * A case lapsed: the parties hear it about them, the bench as work (fyi, bell). It links the lapsed judgment. Nobody
 * acted, so nobody is left out.
 */
export async function noticeCaseLapsed(organizationId: string, caseId: string, judgmentId: string, parties: readonly number[], bench: readonly number[]): Promise<number> {
    const link = judgmentLink(judgmentId);
    const told = await toCaseMembers(organizationId, caseId, parties, 'lapsed', { kind: 'fyi', category: 'about_me', push: false }, null, link);
    const partySet = new Set(parties);
    return told + await toCaseMembers(organizationId, caseId, bench.filter((id) => !partySet.has(id)), 'lapsed', { kind: 'fyi', category: 'work', push: false }, null, link);
}

async function resolveCase(
    organizationId: string, caseId: string, what: string,
    input: Pick<Parameters<typeof resolveNotifications>[0], 'resolvedBy' | 'scope' | 'userId' | 'types'>,
): Promise<void> {
    try {
        await resolveNotifications({ organizationId, source: GOV_SOURCE, sourceId: caseSubject(caseId), signal: 'none', ...input });
    } catch (err) {
        log.warn(`case notice not resolved: ${what}`, { organizationId, caseId, err });
    }
}

/** A turn ended (a statement in it, or the bench proceeding past it): its owed rows close, whoever holds them. */
export const resolveTurnEnded = (organizationId: string, caseId: string, byUserId: number): Promise<void> =>
    resolveCase(organizationId, caseId, 'turn ended', { resolvedBy: { by: 'user', userId: byUserId }, scope: 'group', types: TURN_ROW_TYPES });
/** The asked advocate accepted or declined: their own ask closes. */
export const resolveAdvocateAnswered = (organizationId: string, caseId: string, advocateId: number): Promise<void> =>
    resolveCase(organizationId, caseId, 'advocate answered', {
        resolvedBy: { by: 'user', userId: advocateId }, scope: 'self', userId: advocateId, types: [CASE_NOTICE_TYPES.advocateAsked],
    });
/** Another member was named: any earlier ask closes. */
export const resolveAdvocateRenamed = (organizationId: string, caseId: string): Promise<void> =>
    resolveCase(organizationId, caseId, 'advocate renamed', {
        resolvedBy: { by: 'system', reason: 'renamed' }, scope: 'group', types: [CASE_NOTICE_TYPES.advocateAsked],
    });
/** A judge left the bench: the bench's owed rows they held close for them alone. */
export const resolveJudgeLeft = (organizationId: string, caseId: string, judgeId: number): Promise<void> =>
    resolveCase(organizationId, caseId, 'judge left', {
        resolvedBy: { by: 'system', reason: 'withdrawn' }, scope: 'self', userId: judgeId,
        types: [CASE_NOTICE_TYPES.judgmentDue, CASE_NOTICE_TYPES.proceedDue, CASE_NOTICE_TYPES.signDue],
    });
/** The case ended (withdrawn, or the member left): every owed row about it closes. */
export const resolveCaseEnded = (organizationId: string, caseId: string, reason: 'withdrawn' | 'closed'): Promise<void> =>
    resolveCase(organizationId, caseId, 'case ended', { resolvedBy: { by: 'system', reason }, scope: 'group' });
/** A judgment was entered: every owed row about the case closes (the judgment due, the signs, a turn's), by the entering judge. */
export const resolveJudgmentEntered = (organizationId: string, caseId: string, byUserId: number): Promise<void> =>
    resolveCase(organizationId, caseId, 'judgment entered', { resolvedBy: { by: 'user', userId: byUserId }, scope: 'group' });
/** A judge signed or dissented: their own sign row closes. */
export const resolveOwnSignDue = (organizationId: string, caseId: string, judgeId: number): Promise<void> =>
    resolveCase(organizationId, caseId, 'signed', {
        resolvedBy: { by: 'user', userId: judgeId }, scope: 'self', userId: judgeId, types: [CASE_NOTICE_TYPES.signDue],
    });
/** A new version of the draft: every sign row on the old one closes (the new version raises them again). */
export const resolveSignDueAll = (organizationId: string, caseId: string): Promise<void> =>
    resolveCase(organizationId, caseId, 'new version', {
        resolvedBy: { by: 'system', reason: 'withdrawn' }, scope: 'group', types: [CASE_NOTICE_TYPES.signDue],
    });

// ── An owed sanction of a Government kind (one owed type for both sources) ──────────────────────

/** The tracker row an owed Government kind is written for (lib/db/sanctionNotices.ts OwedSanctionRow). */
export interface GovOwedSanction {
    id: string;
    kind: SanctionKind;
    target_user_id: number;
    params?: Readonly<Record<string, unknown>> | null;
    election_id?: number | null;
}

/** Those standing, and a withdrawal that raced the close. */
async function electionConflicted(organizationId: string, electionId: number): Promise<number[]> {
    const { data: election, error } = await supabase.from('government_elections')
        .select('polls_closed_at').eq('organization_id', organizationId).eq('id', electionId).maybeSingle();
    if (error) throw new Error('could not read the election', { cause: error });
    const closedAt = (election as { polls_closed_at: string | null } | null)?.polls_closed_at ?? null;
    const rows = await readExactly<{ user_id: number; withdrawn_at: string | null }>("the election's candidates", SEAT_CAP,
        () => supabase.from('government_election_candidates').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('election_id', electionId),
        (from, to) => supabase.from('government_election_candidates').select('user_id, withdrawn_at')
            .eq('organization_id', organizationId).eq('election_id', electionId)
            .order('id', { ascending: true }).range(from, to));
    return rows.filter((c) => standsInCount(c.withdrawn_at, closedAt)).map((c) => c.user_id);
}

/**
 * A Government kind of a sanction owed to its desk: one action row per holder on the tracker row's subject
 * (`sanction_action`, its id), bell only, generic words, the signal naming the desk's whole audience. A seat with a power
 * and an order go to gov:admin, an election to the electoral officers less its standing candidates, a reseat to gov:manage
 * (a title-only seat) or gov:admin. The member it is about is never told of their own owed row. Answers whether the rows
 * were written: on false the caller leaves the tracker row un-notified, so the next apply tries again (owed work is never
 * silently lost).
 */
export async function noticeSanctionOwed(organizationId: string, row: GovOwedSanction, link: string): Promise<boolean> {
    if (!organizationId || !row?.id) return false;
    const exclude = isId(row.target_user_id) ? [row.target_user_id] : [];
    const desk = sanctionDeskOf(row);
    let to: NotifyInput['to'];
    let signalAudience: NotifyInput['signalAudience'];
    if (desk === 'gov:electoral_officer') {
        if (!isId(row.election_id)) return false;
        try {
            exclude.push(...await electionConflicted(organizationId, row.election_id));
        } catch (err) {
            log.warn('government notice failed: sanction owed (the candidates could not be read)', { organizationId, sanctionId: row.id, err });
            return false;
        }
        to = { permission: 'gov:electoral_officer' };
        signalAudience = { permission: 'gov:electoral_officer' };
    } else if (desk === 'gov:manage') {
        to = { permission: 'gov:manage' };
        signalAudience = { permission: 'gov:manage' };
    } else {
        to = { permission: 'gov:admin' };
        signalAudience = { permission: 'gov:admin' };
    }
    const { failed } = await trySend({
        organizationId,
        to,
        kind: 'action',
        category: 'work',
        source: SANCTION_NOTICE_SOURCE,
        sourceId: row.id,
        type: SANCTION_OWED_NOTICE_TYPE,
        title: SANCTION_OWED_WORDS.title,
        body: SANCTION_OWED_WORDS.body,
        link,
        push: false,
        excludeUserIds: [...new Set(exclude)],
        signal: 'audience',
        signalAudience,
    }, 'sanction owed', { sanctionId: row.id });
    return !failed;
}
