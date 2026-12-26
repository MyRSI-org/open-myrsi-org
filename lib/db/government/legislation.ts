
import { supabase, handleSupabaseError } from '../common.js';
import { assertIdsInOrg } from '../assertIds.js';
import { assertWroteRow, auditId, recordGoneDenial } from '../recordGone.js';
import { SecurityDenial, RenderableDenial } from '../../errors.js';
import { sanitizeTiptapJson } from '../../tiptapValidate.js';
import { normalizeDocMediaForStorage, assertDocImageCap, bindDocMediaToSaver, LEGISLATION_MEDIA } from '../../orgMediaDocs.js';
import { resolveNotifications } from '../notifications.js';
import { formatResolvedBy, parseResolvedBy, type ResolvedBy } from '../../notificationSpine.js';
import { MOTION_CLOSE_MAX_HOURS, MOTION_CLOSE_MIN_HOURS } from '../../governmentClock.js';
import { motionClosesAt, motionVoteHours } from '../../governmentReadTime.js';
import {
    MotionStatus,
    GovernmentLegislation,
    GovernmentLegislationComment,
    GovernmentMotion,
} from '../../../types.js';
import {
    broadcastGovernmentUpdate,
    toGovernmentLegislation,
    toGovernmentLegislationComment,
    toGovernmentMotion,
    computeVoterHash,
    liveSeatFilter,
    log,
    type GovActor,
} from './internal.js';
import { assertSeatPower, assertMayRaiseMotion, seatDenial, SEAT_POWER_WORDS } from './seatAuthority.js';
import { resolveOwnVote, resolveVoteEnded, motionSubject } from './notices.js';
import { GOV_REASON_MAX } from '../../governmentClock.js';
import { assertGovDocSize, assertGovText } from './textLimits.js';
import { REPEAL_CLEARED, isRepealReasonMissing } from './repealReason.js';

// Explicit column lists (no wildcard selects). Base lists match the columns the
// mappers read; comment/vote embeds drop organization_id (mappers never read it).
const LEGISLATION_COLS = 'id, organization_id, title, body, summary, status, author_id, sponsor_position_id, parent_legislation_id, is_constitutional_amendment, voting_start, voting_end, votes_for, votes_against, votes_abstain, passed_at, vetoed_at, vetoed_by_id, veto_reason, repealed_at, repealed_by_legislation_id, stalled_flagged_at, created_at, updated_at';
const MOTION_COLS = 'id, organization_id, title, description, status, created_by_id, restricted_to_position_ids, voting_start, voting_end, votes_for, votes_against, votes_abstain, is_secret_ballot, concluded_at, closes_at, concluded_by, flagged_at, created_at, updated_at';
const LEG_COMMENT_COLS = 'id, legislation_id, user_id, content, created_at';

// Motion creation input. Mirrors the MotionData RPC payload in
// api/actions/government.ts (plus the server-injected userId); lib/db cannot
// import from the action layer.
interface MotionInput {
    title?: string;
    description?: unknown;
    restrictedToPositionIds?: number[];
    isSecretBallot?: boolean;
    userId?: number;
}

/** What a conclusion hands back to its handler: enough for the notice, only when it really happened. */
export interface ConcludedRecord {
    id: number;
    title: string;
    status: string;
}

/** The notification subject of a motion (one definition, ./notices.ts). */
export const motionSubjectId = motionSubject;

/** What a status-guarded bill write hands its handler: the bill it changed, or null when it changed nothing. */
export interface ChangedBill { id: number; title: string; status: string }

/** What a bill does to its parent act. NULL with a parent reads as amends (legacy). */
export type ParentAction = 'amends' | 'repeals';
const PARENT_ACTIONS: readonly ParentAction[] = ['amends', 'repeals'];
/** An act in force: what a bill may amend or repeal, and what a direct repeal takes out of force. */
const IN_FORCE: readonly string[] = ['Passed', 'Amended'];

/** A refusal about a bill's state, in words (409 unless said): never a 500 for a refusal. */
function billRefusal(words: string, clientCode: string, fields: Record<string, unknown>, httpStatus = 409): RenderableDenial {
    return new RenderableDenial(words, { auditEvent: 'government.bill.refused', outcome: 'refused', clientCode, httpStatus, fields });
}

/** A second vote by one member (sent twice at once, or again after a vote whose answer was lost): never a 500. */
export const ALREADY_VOTED_WORDS = {
    motion: 'You have already voted on this motion.',
    bill: 'You have already voted on this bill.',
} as const;

function alreadyVotedOn(kind: keyof typeof ALREADY_VOTED_WORDS, fields: Record<string, unknown>): RenderableDenial {
    return new RenderableDenial(ALREADY_VOTED_WORDS[kind], { auditEvent: 'government.vote.refused', outcome: 'refused', clientCode: 'ALREADY_VOTED', httpStatus: 409, fields });
}

/** The one-vote keys (a bill's and a public motion's (vote, user), a secret motion's registry and its ballot): 23505. */
const isVoteKeyClash = (error: { code?: string } | null | undefined): boolean => error?.code === '23505';

/** What a conclusion or a veto says when the act it names could not be marked: nothing was decided. */
export const ACT_WORDS = Object.freeze({
    notMarked: 'The act this bill names could not be updated, so nothing was decided. Try again.',
});

// ---------------------------------------------------------------------------
// The repeal reason (the rules are ./repealReason.ts).
// ---------------------------------------------------------------------------

/**
 * An UPDATE whose patch names `repeal_reason` only to CLEAR it (a repeal by a bill, a restoration). On a database without
 * 023 the same write runs again without the key: there is no reason there to clear.
 */
async function updateClearingReason(
    patch: Record<string, unknown>,
    run: (patch: Record<string, unknown>) => PromiseLike<{ error: unknown }>,
): Promise<{ error: unknown }> {
    const first = await run(patch);
    if (!isRepealReasonMissing(first.error) || patch.repeal_reason !== null) return first;
    const { repeal_reason: _gone, ...without } = patch;
    log.warn('government_legislation.repeal_reason is missing (migration 023 not applied); written without it');
    return run(without);
}

/** What a direct repeal says when the reason has nowhere to go: nothing was changed. */
export const REPEAL_NOT_RECORDED_WORDS = 'The reason could not be recorded, so the act was not repealed. Try again later.';

// ---------------------------------------------------------------------------
// Exact tallies. The cached votes_for / votes_against / votes_abstain used to be recounted from
// `select('vote')`, which PostgREST trims at 1,000 rows — a large vote counted wrong and
// concluded on the wrong number. Each value is now its own head count (exact, never trimmed),
// org-scoped. `castUpTo` seals a count at an instant: a ballot cast after a close does not count.
// ---------------------------------------------------------------------------

const VOTE_VALUES = ['for', 'against', 'abstain'] as const;
type VoteValue = typeof VOTE_VALUES[number];
type VoteCounts = Record<VoteValue, number>;
type HeadCount = PromiseLike<{ count: number | null; error: unknown }>;

async function exactVoteCounts(what: string, countOf: (vote: VoteValue) => HeadCount): Promise<VoteCounts> {
    const counted = await Promise.all(VOTE_VALUES.map((v) => countOf(v)));
    const out: VoteCounts = { for: 0, against: 0, abstain: 0 };
    VOTE_VALUES.forEach((v, i) => {
        const { count, error } = counted[i];
        if (error) throw new Error(`Could not count the ${what} votes.`, { cause: error });
        if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) throw new Error(`Could not count the ${what} votes.`);
        out[v] = count;
    });
    return out;
}

function legislationVoteCounts(legislationId: number, organizationId: string, castUpTo?: string): Promise<VoteCounts> {
    return exactVoteCounts('bill', (vote) => {
        const q = supabase.from('government_legislation_votes')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('legislation_id', legislationId)
            .eq('vote', vote);
        return castUpTo ? q.lte('cast_at', castUpTo) : q;
    });
}

function motionVoteCounts(motionId: number, organizationId: string, castUpTo?: string): Promise<VoteCounts> {
    return exactVoteCounts('motion', (vote) => {
        const q = supabase.from('government_motion_votes')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('motion_id', motionId)
            .eq('vote', vote);
        return castUpTo ? q.lte('cast_at', castUpTo) : q;
    });
}

// ---------------------------------------------------------------------------
// Legislation CRUD
// ---------------------------------------------------------------------------

// Confirm client-supplied government FKs are in the caller's org before writing
// them onto legislation/motions. The service-role client bypasses RLS, so without
// this a member could sponsor with another org's position (its id/name/icon leaks
// via the sponsor_position embed) or reference another org's legislation (dangling
// cross-org rows). ONLY null/undefined/absent mean "none" — an empty string or a
// numeric string is now REFUSED with a SecurityDenial. Normalise to null at the
// caller if some future entry point sends '', or it books a false
// authz.cross_org.denied audit record against an actor who did nothing cross-org.
//
// Delegates to the shared assertIdsInOrg (lib/db/assertIds.ts). Callers MUST
// persist the returned ids.
async function assertGovPositionsInOrg(positionIds: Array<unknown> | null | undefined, organizationId: string, fnName: string): Promise<number[]> {
    return assertIdsInOrg('government_positions', positionIds, organizationId, {
        fn: fnName,
        message: 'That office does not belong to this organization.',
        field: 'positionId',
    });
}

async function assertGovLegislationInOrg(legislationId: number | null | undefined, organizationId: string, fnName: string): Promise<void> {
    if (legislationId == null) return;
    const { data } = await supabase.from('government_legislation').select('id')
        .eq('id', legislationId).eq('organization_id', organizationId).maybeSingle();
    // Security stage 1 (LOW 9): another org's law and a missing one get the ONE 404, never a function name.
    if (!data) throw recordGoneDenial(organizationId, { fn: fnName, legislationId: typeof legislationId === 'number' ? legislationId : null });
}

/**
 * A bill is drafted by a member in a live seat that can propose. A sponsor office, when named, is one of the author's
 * own proposing seats (the office the bill speaks for), never any office in the org.
 */
async function assertProposer(organizationId: string, userId: number | undefined, sponsorPositionId: number | null | undefined): Promise<number> {
    if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId <= 0) {
        throw new SecurityDenial('Unauthorized.', { auditEvent: 'authz.denied', fields: { organizationId } });
    }
    await assertSeatPower(organizationId, userId, 'propose', sponsorPositionId ?? undefined);
    return userId;
}

export async function createLegislation(data: Partial<GovernmentLegislation> & { userId?: number }, organizationId: string): Promise<GovernmentLegislation | null> {
    if (!organizationId) throw new Error('createLegislation: organizationId is required');
    assertGovText(organizationId, 'title', 'The title', data.title);
    assertGovText(organizationId, 'billSummary', 'The summary', data.summary);
    // Persist the VALIDATED id, not data.sponsorPositionId — the raw value is what
    // used to carry an unchecked numeric string into the int4 FK.
    const [validSponsorPositionId] = await assertGovPositionsInOrg([data.sponsorPositionId], organizationId, 'createLegislation');
    await assertProposer(organizationId, data.userId, validSponsorPositionId ?? null);
    await assertGovLegislationInOrg(data.parentLegislationId ?? null, organizationId, 'createLegislation');
    // A bill that names a parent amends or repeals an act IN FORCE (a passed one, or one already amended), and says
    // which; once it passes it marks the parent (concludeLegislationVote).
    const parentAction = await parentActionFor(organizationId, data.parentLegislationId ?? null, (data as { parentAction?: unknown }).parentAction);
    // #14: legislation body is edited via the WikiEditor (Tiptap JSON) — sanitize on save.
    const safeBody = data.body && typeof data.body === 'object'
        // The legislation folder only, and a picture only when the author uploaded it.
        ? bindDocMediaToSaver(organizationId, normalizeDocMediaForStorage(organizationId, sanitizeTiptapJson(data.body, 'wiki'), LEGISLATION_MEDIA), data.userId)
        : (data.body || '');
    assertDocImageCap(safeBody);
    assertGovDocSize(organizationId, 'The bill', safeBody);
    const payload = {
        organization_id: organizationId,
        title: data.title,
        body: safeBody,
        summary: data.summary || null,
        status: 'Draft',
        author_id: data.userId,
        sponsor_position_id: validSponsorPositionId ?? null,
        parent_legislation_id: data.parentLegislationId || null,
        parent_action: parentAction,
        is_constitutional_amendment: data.isConstitutionalAmendment ?? false,
    };
    const { data: result, error } = await supabase.from('government_legislation')
        .insert(payload).select(LEGISLATION_COLS).single();
    handleSupabaseError({ error, message: 'Failed to create legislation' });
    // A Draft is its author's alone (reads/lists.ts): its id never rides the staff topic, as a draft order's.
    broadcastGovernmentUpdate(organizationId, 'bill', null);
    return result ? toGovernmentLegislation(result) : null;
}

/**
 * Edit a bill: the author's own Draft only. The author and the status ride the write as well as the read, so a bill
 * proposed in between is not touched. A new sponsor office is one of the author's own live proposing seats.
 */
export async function updateLegislation(legislationId: number, updates: Partial<GovernmentLegislation>, organizationId: string, userId: number) {
    if (!organizationId) throw new Error('updateLegislation: organizationId is required');
    assertGovText(organizationId, 'title', 'The title', updates.title);
    assertGovText(organizationId, 'billSummary', 'The summary', updates.summary);
    const { data: leg, error: readError } = await supabase.from('government_legislation')
        .select('status, author_id, body').eq('id', legislationId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: readError, message: 'Could not read the bill.' });
    if (!leg) {
        throw new RenderableDenial('That bill is no longer available.', {
            auditEvent: 'government.bill.not_available', outcome: 'refused', clientCode: 'BILL_GONE', httpStatus: 404,
            fields: { organizationId, legislationId },
        });
    }
    if (leg.author_id !== userId) {
        throw seatDenial('Only the author can edit this bill.', 'NOT_AUTHOR', { organizationId, userId, legislationId }, 'authz.ownership.denied');
    }
    if (leg.status !== 'Draft') throw new Error('Only a draft can be edited. Once a bill is proposed it stays as it was put.');

    // null stays a legal "clear the sponsor"; a supplied id is validated and the
    // VALIDATED value is what gets written below.
    let validSponsorPositionId: number | null = null;
    if (updates.sponsorPositionId != null) {
        [validSponsorPositionId] = await assertGovPositionsInOrg([updates.sponsorPositionId], organizationId, 'updateLegislation');
        await assertProposer(organizationId, userId, validSponsorPositionId ?? null);
    }

    const dbUpdates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (updates.title !== undefined) dbUpdates.title = updates.title;
    if (updates.body !== undefined) {
        const safeBody = updates.body && typeof updates.body === 'object'
            // The legislation folder only, and a picture new to the bill only when the author uploaded it.
            ? bindDocMediaToSaver(organizationId, normalizeDocMediaForStorage(organizationId, sanitizeTiptapJson(updates.body, 'wiki'), LEGISLATION_MEDIA), userId, leg.body)
            : updates.body;
        assertDocImageCap(safeBody);
        assertGovDocSize(organizationId, 'The bill', safeBody);
        dbUpdates.body = safeBody;
    }
    if (updates.summary !== undefined) dbUpdates.summary = updates.summary;
    if (updates.sponsorPositionId !== undefined) dbUpdates.sponsor_position_id = validSponsorPositionId;
    if (updates.isConstitutionalAmendment !== undefined) dbUpdates.is_constitutional_amendment = updates.isConstitutionalAmendment;

    const { data: written, error } = await supabase.from('government_legislation')
        .update(dbUpdates).eq('id', legislationId).eq('organization_id', organizationId)
        .eq('author_id', userId).eq('status', 'Draft')
        .select('id');
    handleSupabaseError({ error, message: 'Failed to update legislation' });
    if (!written || written.length === 0) throw new Error('This bill is no longer a draft.');
    // Still a Draft: no id on the staff topic.
    broadcastGovernmentUpdate(organizationId, 'bill', null);
}

/**
 * The parent act a new bill names, and what it does to it: null without a parent; otherwise the parent must be an act in
 * force in this org (asserted in-org by the caller), and the action one of amends / repeals (amends when none is given).
 */
async function parentActionFor(organizationId: string, parentId: number | null | undefined, raw: unknown): Promise<ParentAction | null> {
    if (parentId == null) {
        if (raw !== undefined && raw !== null) throw billRefusal('Choose the act this bill amends or repeals.', 'PARENT_REQUIRED', { organizationId });
        return null;
    }
    if (raw !== undefined && raw !== null && !(PARENT_ACTIONS as readonly unknown[]).includes(raw)) {
        throw billRefusal('A bill either amends or repeals the act it names.', 'PARENT_ACTION_UNKNOWN', { organizationId });
    }
    const action: ParentAction = raw === 'repeals' ? 'repeals' : 'amends';
    const { data, error } = await supabase.from('government_legislation').select('status')
        .eq('id', parentId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Could not read the act.' });
    if (!data || !IN_FORCE.includes((data as { status: string }).status)) {
        throw billRefusal('A bill can amend or repeal only an act in force.', 'PARENT_NOT_IN_FORCE', { organizationId, parentLegislationId: parentId });
    }
    return action;
}

/** What proposing a bill refuses with, in words. */
export const PROPOSE_WORDS = Object.freeze({
    gone: 'That bill is no longer available.',
    notAuthor: 'Only the author can propose this bill.',
    notDraft: 'This bill has already been proposed.',
});

/**
 * Put a Draft on the floor: its AUTHOR alone, from a live seat that can propose. The row is read first, so a missing or
 * another org's bill is ONE 404, another member's Draft is a 403 in words (NOT_AUTHOR), and a bill that is no longer a
 * Draft says so (409); nothing is written on any refusal. The author and the status ride the write as well. Returns the
 * bill THIS call proposed; a race that moved it between the read and the guarded write is the same 409 as a bill already
 * proposed (never a 200 that changed nothing), so the chamber is told only of a real change.
 */
export async function proposeLegislation(legislationId: number, organizationId: string, userId: number): Promise<ChangedBill> {
    if (!organizationId) throw new Error('proposeLegislation: organizationId is required');
    const { data: leg, error: readError } = await supabase.from('government_legislation')
        .select('status, author_id').eq('id', legislationId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: readError, message: 'Could not read the bill.' });
    if (!leg) {
        throw new RenderableDenial(PROPOSE_WORDS.gone, {
            auditEvent: 'government.bill.not_available', outcome: 'refused', clientCode: 'BILL_GONE', httpStatus: 404,
            fields: { organizationId, legislationId },
        });
    }
    if ((leg as { author_id: number }).author_id !== userId) {
        throw seatDenial(PROPOSE_WORDS.notAuthor, 'NOT_AUTHOR', { organizationId, userId, legislationId }, 'authz.ownership.denied');
    }
    if ((leg as { status: string }).status !== 'Draft') throw billRefusal(PROPOSE_WORDS.notDraft, 'BILL_NOT_DRAFT', { organizationId, legislationId });
    await assertProposer(organizationId, userId, null);
    const { data, error } = await supabase.from('government_legislation')
        .update({ status: 'Proposed', updated_at: new Date().toISOString() })
        .eq('id', legislationId).eq('organization_id', organizationId).eq('status', 'Draft').eq('author_id', userId)
        .select('id, title, status')
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to propose legislation' });
    if (!data) throw billRefusal(PROPOSE_WORDS.notDraft, 'BILL_NOT_DRAFT', { organizationId, legislationId });
    broadcastGovernmentUpdate(organizationId, 'bill', legislationId);
    return { id: data.id, title: data.title, status: data.status };
}

/** What discarding a draft bill refuses with, in words. */
export const DISCARD_WORDS = Object.freeze({
    gone: 'That bill is no longer available.',
    notDraft: 'Only a draft can be discarded. Once a bill is proposed it stays on the record.',
});

/**
 * gov:discard_legislation: the author deletes their own Draft, as an order's author deletes a draft order. A Draft is its
 * author's alone, so a missing bill, another org's, an id of the wrong type or another member's Draft is the ONE 404
 * (BILL_GONE); a bill no longer a Draft is 409 (BILL_NOT_DRAFT). The author and the Draft status ride the DELETE as well as
 * the read, so a bill proposed in between is never deleted. Its comments and votes go with it (ON DELETE CASCADE); a bill
 * or order that named it keeps its row with the link cleared (ON DELETE SET NULL).
 */
export async function discardLegislation(legislationId: unknown, organizationId: string, userId: number): Promise<{ discarded: true }> {
    if (!organizationId) throw new Error('discardLegislation: organizationId is required');
    const gone = () => new RenderableDenial(DISCARD_WORDS.gone, {
        auditEvent: 'government.bill.not_available', outcome: 'refused', clientCode: 'BILL_GONE', httpStatus: 404,
        fields: { organizationId, legislationId: typeof legislationId === 'number' ? legislationId : null },
    });
    if (typeof legislationId !== 'number' || !Number.isSafeInteger(legislationId) || legislationId <= 0) throw gone();
    const read = async () => {
        const { data, error } = await supabase.from('government_legislation')
            .select('status, author_id').eq('id', legislationId).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error, message: 'Could not read the bill.' });
        return data as { status: string; author_id: number | null } | null;
    };
    const decide = (row: { status: string; author_id: number | null } | null): RenderableDenial | null => {
        if (!row || (row.status === 'Draft' && row.author_id !== userId)) return gone();
        if (row.status !== 'Draft') return billRefusal(DISCARD_WORDS.notDraft, 'BILL_NOT_DRAFT', { organizationId, legislationId });
        return null;
    };
    const refused = decide(await read());
    if (refused) throw refused;
    const { data, error } = await supabase.from('government_legislation').delete()
        .eq('id', legislationId).eq('organization_id', organizationId).eq('author_id', userId).eq('status', 'Draft')
        .select('id');
    handleSupabaseError({ error, message: 'Failed to discard the draft' });
    // Moved between the read and the delete: proposed is the 409, discarded elsewhere the 404.
    if (!data || data.length === 0) throw decide(await read()) ?? billRefusal(DISCARD_WORDS.notDraft, 'BILL_NOT_DRAFT', { organizationId, legislationId });
    // Only a Draft is discarded, and a Draft's id never rides the staff topic.
    broadcastGovernmentUpdate(organizationId, 'bill', null);
    return { discarded: true };
}

/** What withdrawing a proposed bill refuses with, in words. */
export const WITHDRAW_BILL_WORDS = Object.freeze({
    gone: 'That bill is no longer available.',
    notProposed: 'Only a proposed bill can be withdrawn. Once its debate or vote has opened it stays with the chamber.',
});

/**
 * gov:withdraw_legislation: the author takes their own Proposed bill off the floor. Status Withdrawn, kept on the record
 * (it was proposed, so the chamber saw it; never deleted). A bill is withdrawn by its author alone, so a missing bill,
 * another org's, an id of the wrong type or another member's bill is the ONE 404 (BILL_GONE); the author's bill in any
 * other status is 409 (BILL_NOT_PROPOSED). The author and the Proposed status ride the UPDATE as well as the read, so a
 * bill the chamber took to debate in between is never withdrawn. Returns the bill THIS call withdrew.
 */
export async function withdrawLegislation(legislationId: unknown, organizationId: string, userId: number): Promise<ChangedBill> {
    if (!organizationId) throw new Error('withdrawLegislation: organizationId is required');
    const gone = () => new RenderableDenial(WITHDRAW_BILL_WORDS.gone, {
        auditEvent: 'government.bill.not_available', outcome: 'refused', clientCode: 'BILL_GONE', httpStatus: 404,
        fields: { organizationId, legislationId: typeof legislationId === 'number' ? legislationId : null },
    });
    if (typeof legislationId !== 'number' || !Number.isSafeInteger(legislationId) || legislationId <= 0) throw gone();
    const read = async () => {
        const { data, error } = await supabase.from('government_legislation')
            .select('status, author_id').eq('id', legislationId).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error, message: 'Could not read the bill.' });
        return data as { status: string; author_id: number | null } | null;
    };
    const decide = (row: { status: string; author_id: number | null } | null): RenderableDenial | null => {
        if (!row || row.author_id !== userId) return gone();
        if (row.status !== 'Proposed') return billRefusal(WITHDRAW_BILL_WORDS.notProposed, 'BILL_NOT_PROPOSED', { organizationId, legislationId });
        return null;
    };
    const refused = decide(await read());
    if (refused) throw refused;
    const { data, error } = await supabase.from('government_legislation')
        .update({ status: 'Withdrawn', updated_at: new Date().toISOString() })
        .eq('id', legislationId).eq('organization_id', organizationId).eq('author_id', userId).eq('status', 'Proposed')
        .select('id, title, status');
    handleSupabaseError({ error, message: 'Failed to withdraw the bill' });
    const row = Array.isArray(data) ? (data[0] as ChangedBill | undefined) : undefined;
    // Moved between the read and the write: debated or voted is the 409, gone the 404.
    if (!row) throw decide(await read()) ?? billRefusal(WITHDRAW_BILL_WORDS.notProposed, 'BILL_NOT_PROPOSED', { organizationId, legislationId });
    // A Proposed bill owes no vote yet (owed votes open with the vote); any row left of its subject is closed the way an ended
    // vote's are, never failing the withdrawal.
    await resolveVoteEnded(organizationId, 'bill', legislationId, 'cancelled');
    broadcastGovernmentUpdate(organizationId, 'bill', legislationId);
    return { id: row.id, title: row.title, status: row.status };
}

/** A status write on a record that matched no row: it is this org's (in a state the write does not move), else the one 404. */
async function assertGovRecordHere(table: 'government_legislation' | 'government_motions', id: number, organizationId: string): Promise<void> {
    const { data, error } = await supabase.from(table).select('id').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: table === 'government_motions' ? 'Could not read the motion.' : 'Could not read the bill.' });
    if (!data) throw recordGoneDenial(organizationId, table === 'government_motions' ? { motionId: auditId(id) } : { legislationId: auditId(id) });
}

/** What opening a bill's debate refuses with, in words. */
export const DEBATE_WORDS = Object.freeze({
    notProposed: 'Only a proposed bill can be opened for debate.',
});

export async function startLegislationDebate(legislationId: number, organizationId: string) {
    const { data: moved, error } = await supabase.from('government_legislation')
        .update({ status: 'Debate', updated_at: new Date().toISOString() })
        .eq('id', legislationId).eq('organization_id', organizationId).eq('status', 'Proposed')
        .select('id');
    handleSupabaseError({ error, message: 'Failed to start debate' });
    // A missing or another org's bill is the one 404; a bill of ours that is not Proposed is refused in the state words.
    // Neither is signalled.
    if (!Array.isArray(moved) || moved.length === 0) {
        await assertGovRecordHere('government_legislation', legislationId, organizationId);
        throw billRefusal(DEBATE_WORDS.notProposed, 'BILL_NOT_PROPOSED', { organizationId, legislationId });
    }
    broadcastGovernmentUpdate(organizationId, 'bill', legislationId);
}

/** Open a bill's vote. Returns the bill when THIS call opened it, null when it was not in a state to open. */
export async function startLegislationVote(legislationId: number, organizationId: string): Promise<ChangedBill | null> {
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('government_legislation')
        .update({ status: 'Voting', voting_start: now, updated_at: now })
        .eq('id', legislationId).eq('organization_id', organizationId)
        .in('status', ['Proposed', 'Debate'])
        .select('id, title, status')
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to start vote' });
    if (!data) {
        // null is "not in a state to open", said only of a bill of THIS org; a missing or another org's is the one 404.
        await assertGovRecordHere('government_legislation', legislationId, organizationId);
        return null;
    }
    broadcastGovernmentUpdate(organizationId, 'bill', legislationId);
    return { id: data.id, title: data.title, status: data.status };
}

export async function castLegislationVote(
    legislationId: number,
    userId: number,
    positionId: number,
    vote: 'for' | 'against' | 'abstain',
    organizationId: string
) {
    if (!organizationId) throw new Error('castLegislationVote: organizationId is required');
    // Verify legislation is in Voting status
    const { data: leg } = await supabase.from('government_legislation')
        .select('status').eq('id', legislationId).eq('organization_id', organizationId).single();
    if (!leg || leg.status !== 'Voting') throw new Error('Legislation is not in voting phase');

    // The vote is the SEAT's — a live seat in `positionId` whose office can vote, in this org, not abolished. A seat
    // past its recorded term end votes nothing, whether or not the clock has recorded the lapse.
    if (typeof positionId !== 'number' || !Number.isSafeInteger(positionId) || positionId <= 0) {
        throw seatDenial(SEAT_POWER_WORDS.vote, 'SEAT_REQUIRED', { organizationId, userId, legislationId });
    }
    await assertSeatPower(organizationId, userId, 'vote', positionId);

    const { error } = await supabase.from('government_legislation_votes').insert({
        organization_id: organizationId,
        legislation_id: legislationId,
        user_id: userId,
        position_id: positionId,
        vote,
    });
    if (isVoteKeyClash(error)) throw alreadyVotedOn('bill', { organizationId, userId, legislationId });
    handleSupabaseError({ error, message: 'Failed to cast legislation vote' });

    // Update vote counts
    await refreshLegislationTally(legislationId, organizationId);
    // The voter's owed vote is cleared by their own cast.
    await resolveOwnVote(organizationId, 'bill', legislationId, userId);
    broadcastGovernmentUpdate(organizationId, 'bill', legislationId);
}

/**
 * The running tally a bill in Voting shows. Exact, org-scoped; a count that fails leaves the
 * cached numbers as they were (never zeros). Written only while the bill is still in Voting, so a
 * recount racing the conclusion can never overwrite the sealed result.
 */
async function refreshLegislationTally(legislationId: number, organizationId: string) {
    let counts: VoteCounts;
    try {
        counts = await legislationVoteCounts(legislationId, organizationId);
    } catch (err) {
        log.warn('bill tally not refreshed', { organizationId, legislationId, err });
        return;
    }
    const { error } = await supabase.from('government_legislation').update({
        votes_for: counts.for,
        votes_against: counts.against,
        votes_abstain: counts.abstain,
        updated_at: new Date().toISOString(),
    }).eq('id', legislationId).eq('organization_id', organizationId).eq('status', 'Voting');
    if (error) log.warn('bill tally not written', { organizationId, legislationId, code: error.code });
}

/**
 * Conclude a bill's vote. Only a bill IN Voting: the status rides the write, so a Draft cannot be
 * "concluded" and a Vetoed or Repealed bill cannot be re-concluded back to Passed (which erased
 * the veto). The result is decided on an exact count sealed at this instant and written with it.
 * Returns the bill when this call concluded it, null when it was not (or no longer) in Voting.
 */
export async function concludeLegislationVote(legislationId: number, organizationId: string): Promise<ConcludedRecord | null> {
    if (!organizationId) throw new Error('concludeLegislationVote: organizationId is required');
    const { data: leg, error: readError } = await supabase.from('government_legislation')
        .select('id, status')
        .eq('id', legislationId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: readError, message: 'Could not read the bill.' });
    if (!leg) throw recordGoneDenial(organizationId, { legislationId: auditId(legislationId) });
    if (leg.status !== 'Voting') return null;

    const now = new Date().toISOString();
    const counts = await legislationVoteCounts(legislationId, organizationId, now);
    const passed = counts.for > counts.against;
    const { data, error } = await supabase.from('government_legislation').update({
        status: passed ? 'Passed' : 'Failed',
        passed_at: passed ? now : null,
        voting_end: now,
        votes_for: counts.for,
        votes_against: counts.against,
        votes_abstain: counts.abstain,
        updated_at: now,
    })
        .eq('id', legislationId)
        .eq('organization_id', organizationId)
        .eq('status', 'Voting')
        .select('id, title, status')
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to conclude vote' });
    if (!data) return null;
    // A passed bill marks the act it names as part of the same decision. When that write fails the conclusion is
    // taken back (the bill is in Voting again, nothing decided) and the officer is told in words, so the statute book
    // never says a bill passed while the act it repeals stays in force.
    if (passed) {
        try {
            await actOnParent(organizationId, legislationId, now);
        } catch (err) {
            log.warn('a passed bill did not mark the act it names; the conclusion is taken back', { organizationId, legislationId, err });
            await takeBack(organizationId, legislationId, { status: 'Voting', passed_at: null, voting_end: null }, 'Passed', 'passed_at', now);
            throw billRefusal(ACT_WORDS.notMarked, 'ACT_NOT_MARKED', { organizationId, legislationId }, 503);
        }
    }
    await resolveVoteEnded(organizationId, 'bill', legislationId, 'closed');
    broadcastGovernmentUpdate(organizationId, 'bill', legislationId);
    return { id: data.id, title: data.title, status: data.status };
}

/** Undo this call's own decision (its instant rides the write, so another's later decision is never undone). Logged. */
async function takeBack(organizationId: string, legislationId: number, patch: Record<string, unknown>, fromStatus: string, stampColumn: string, stamp: string): Promise<void> {
    const { error } = await supabase.from('government_legislation').update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', legislationId).eq('organization_id', organizationId).eq('status', fromStatus).eq(stampColumn, stamp);
    if (error) log.warn('a decision whose act could not be marked was not taken back', { organizationId, legislationId, code: error.code });
}

/**
 * A passed bill with a parent acts on it: `repeals` takes the parent out of force (Repealed, by this act); `amends` (or
 * a legacy bill with no action) marks it Amended. Only an act still in force is touched. Throws on a failed read or
 * write (the caller takes its decision back).
 */
async function actOnParent(organizationId: string, legislationId: number, nowIso: string): Promise<void> {
    const { data: bill, error } = await supabase.from('government_legislation').select('parent_legislation_id, parent_action')
        .eq('id', legislationId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Could not read the bill.' });
    const parentId = (bill as { parent_legislation_id?: number | null } | null)?.parent_legislation_id ?? null;
    if (parentId == null || parentId === legislationId) return;
    const repeals = (bill as { parent_action?: string | null }).parent_action === 'repeals';
    // A repeal by a passed bill carries no reason of its own: the bill is the reason.
    const patch: Record<string, unknown> = repeals
        ? { status: 'Repealed', repealed_at: nowIso, repealed_by_legislation_id: legislationId, repeal_reason: null, updated_at: nowIso }
        : { status: 'Amended', updated_at: nowIso };
    const { error: writeError } = await updateClearingReason(patch, (p) => supabase.from('government_legislation').update(p)
        .eq('id', parentId).eq('organization_id', organizationId).in('status', [...IN_FORCE]));
    handleSupabaseError({ error: writeError, message: 'Could not mark the act.' });
    broadcastGovernmentUpdate(organizationId, 'bill', parentId);
}

/** Does another bill IN FORCE (Passed, or itself since Amended) amend this act? */
async function amendedByAnother(organizationId: string, parentId: number, legislationId: number): Promise<boolean> {
    const { count, error } = await supabase.from('government_legislation').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('parent_legislation_id', parentId).in('status', [...IN_FORCE])
        .neq('id', legislationId).or('parent_action.is.null,parent_action.eq.amends');
    handleSupabaseError({ error, message: 'Could not read the act\'s amendments.' });
    return (count ?? 0) > 0;
}

/**
 * A veto undoes what the vetoed bill did to its parent: a repeal BY THIS ACT puts the act back in force, as Amended when
 * another bill in force amends it, else Passed; an act marked Amended goes back to Passed when no other bill in force
 * amends it. Throws on a failed read or write (the caller takes the veto back).
 */
async function undoParentAct(organizationId: string, legislationId: number, nowIso: string): Promise<void> {
    const { data: bill, error } = await supabase.from('government_legislation').select('parent_legislation_id, parent_action')
        .eq('id', legislationId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Could not read the bill.' });
    const parentId = (bill as { parent_legislation_id?: number | null } | null)?.parent_legislation_id ?? null;
    if (parentId == null) return;
    const amended = await amendedByAnother(organizationId, parentId, legislationId);
    if ((bill as { parent_action?: string | null }).parent_action === 'repeals') {
        // Back in force: the repeal's reason goes with its date (023's CHECK holds a reason to a repealed act).
        const { error: e2 } = await updateClearingReason({ status: amended ? 'Amended' : 'Passed', ...REPEAL_CLEARED, updated_at: nowIso },
            (p) => supabase.from('government_legislation').update(p)
                .eq('id', parentId).eq('organization_id', organizationId).eq('status', 'Repealed').eq('repealed_by_legislation_id', legislationId));
        handleSupabaseError({ error: e2, message: 'Could not restore the act.' });
    } else if (!amended) {
        const { error: e4 } = await supabase.from('government_legislation').update({ status: 'Passed', updated_at: nowIso })
            .eq('id', parentId).eq('organization_id', organizationId).eq('status', 'Amended');
        handleSupabaseError({ error: e4, message: 'Could not restore the act.' });
    }
    broadcastGovernmentUpdate(organizationId, 'bill', parentId);
}

/** What a veto refuses with, in words. */
export const VETO_WORDS = Object.freeze({
    reason: 'Give a reason for vetoing it.',
    reasonTooLong: `Keep the reason to ${GOV_REASON_MAX} characters.`,
});

/** The veto's reason: required, trimmed, refused (never cut) past GOV_REASON_MAX. */
export function vetoReasonOf(raw: unknown): string {
    const text = typeof raw === 'string' ? raw.trim() : '';
    // A missing or over-long reason is a bad request (400), as for a repeal: the bill's state has nothing to do with it.
    if (!text) throw billRefusal(VETO_WORDS.reason, 'REASON_REQUIRED', {}, 400);
    if (text.length > GOV_REASON_MAX) throw billRefusal(VETO_WORDS.reasonTooLong, 'REASON_TOO_LONG', {}, 400);
    return text;
}

/**
 * Veto a passed bill. Returns the bill when THIS call vetoed it, null when it was not (or no longer) Passed, so the
 * chamber is told only of a real veto. A veto undoes what the bill did to its parent act (undoParentAct). The reason is
 * required and kept on the bill (vetoReasonOf), refused in words before anything is read or written.
 */
export async function vetoLegislation(legislationId: number, userId: number, reason: unknown, organizationId: string): Promise<ChangedBill | null> {
    if (!organizationId) throw new Error('vetoLegislation: organizationId is required');
    const text = vetoReasonOf(reason);
    // A live seat whose office has a veto, in this org, not abolished. A seat past its recorded term end vetoes
    // nothing, recorded or not. A read that fails refuses.
    await assertSeatPower(organizationId, userId, 'veto');

    const now = new Date().toISOString();
    const { data, error } = await supabase.from('government_legislation').update({
        status: 'Vetoed',
        vetoed_at: now,
        vetoed_by_id: userId,
        veto_reason: text,
        updated_at: now,
    }).eq('id', legislationId).eq('organization_id', organizationId).eq('status', 'Passed')
        .select('id, title, status')
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to veto legislation' });
    if (!data) {
        // null is "not (or no longer) Passed", said only of a bill of THIS org; a missing or another org's is the one 404.
        await assertGovRecordHere('government_legislation', legislationId, organizationId);
        return null;
    }
    // The veto and the act's restoration are one decision: a restoration that fails takes the veto back, said in words.
    try {
        await undoParentAct(organizationId, legislationId, now);
    } catch (err) {
        log.warn('a vetoed bill did not put back the act it named; the veto is taken back', { organizationId, legislationId, err });
        await takeBack(organizationId, legislationId, { status: 'Passed', vetoed_at: null, vetoed_by_id: null, veto_reason: null }, 'Vetoed', 'vetoed_at', now);
        throw billRefusal(ACT_WORDS.notMarked, 'ACT_NOT_MARKED', { organizationId, legislationId }, 503);
    }
    await resolveVoteEnded(organizationId, 'bill', legislationId, 'closed');
    broadcastGovernmentUpdate(organizationId, 'bill', legislationId);
    return { id: data.id, title: data.title, status: data.status };
}

/** What a direct repeal refuses with, in words. */
export const REPEAL_WORDS = Object.freeze({
    reason: 'Give a reason for repealing it.',
    reasonTooLong: `Keep the reason to ${GOV_REASON_MAX} characters.`,
    notInForce: 'Only an act in force can be repealed.',
    repealerNotInForce: 'The repealing act must be an act in force.',
    self: 'An act cannot repeal itself.',
});

/** The repeal's reason: required, trimmed, refused (never cut) past GOV_REASON_MAX. */
export function repealReasonOf(raw: unknown): string {
    const text = typeof raw === 'string' ? raw.trim() : '';
    // A missing or over-long reason is a bad request (400), as for a revoke: the act's state has nothing to do with it.
    if (!text) throw billRefusal(REPEAL_WORDS.reason, 'REASON_REQUIRED', {}, 400);
    if (text.length > GOV_REASON_MAX) throw billRefusal(REPEAL_WORDS.reasonTooLong, 'REASON_TOO_LONG', {}, 400);
    return text;
}

/**
 * The direct repeal (gov:repeal_legislation, gov:manage): an act IN FORCE (Passed or Amended) leaves force with a required
 * reason, optionally naming the act that repealed it (in this org, never itself). Refused in words (409) otherwise; a
 * repeal that found the act no longer in force says so. The reason is kept on the act (`repeal_reason`), shown on its
 * record to every gov:view holder; only its length reaches the log.
 */
export async function repealLegislation(legislationId: number, repealingLegislationId: number | null, organizationId: string, reason?: unknown): Promise<ChangedBill> {
    if (!organizationId) throw new Error('repealLegislation: organizationId is required');
    const text = repealReasonOf(reason);
    if (repealingLegislationId != null && repealingLegislationId === legislationId) {
        throw billRefusal(REPEAL_WORDS.self, 'REPEAL_SELF', { organizationId, legislationId });
    }
    await assertGovLegislationInOrg(legislationId, organizationId, 'repealLegislation');
    await assertGovLegislationInOrg(repealingLegislationId, organizationId, 'repealLegislation');
    // The repealing act, when named, is an act in force: a draft, a failed or a vetoed bill repeals nothing.
    if (repealingLegislationId != null) {
        const { data: repealer, error: repealerError } = await supabase.from('government_legislation').select('status')
            .eq('id', repealingLegislationId).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error: repealerError, message: 'Could not read the repealing act.' });
        if (!repealer || !IN_FORCE.includes((repealer as { status: string }).status)) {
            throw billRefusal(REPEAL_WORDS.repealerNotInForce, 'REPEALER_NOT_IN_FORCE', { organizationId, legislationId, repealingLegislationId });
        }
    }
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('government_legislation').update({
        status: 'Repealed',
        repealed_at: now,
        repealed_by_legislation_id: repealingLegislationId || null,
        repeal_reason: text,
        updated_at: now,
    }).eq('id', legislationId).eq('organization_id', organizationId).in('status', [...IN_FORCE])
        .select('id, title, status')
        .maybeSingle();
    if (isRepealReasonMissing(error)) {
        log.warn('a direct repeal was refused: government_legislation.repeal_reason is missing (migration 023 not applied)', { organizationId, legislationId });
        throw billRefusal(REPEAL_NOT_RECORDED_WORDS, 'REPEAL_NOT_RECORDED', { organizationId, legislationId }, 503);
    }
    handleSupabaseError({ error, message: 'Failed to repeal legislation' });
    if (!data) throw billRefusal(REPEAL_WORDS.notInForce, 'NOT_IN_FORCE', { organizationId, legislationId });
    log.info('an act was repealed', { organizationId, legislationId, repealingLegislationId: repealingLegislationId ?? null, reasonLength: text.length });
    broadcastGovernmentUpdate(organizationId, 'bill', legislationId);
    return { id: data.id, title: data.title, status: data.status };
}

// ---------------------------------------------------------------------------
// Legislation Comments
// ---------------------------------------------------------------------------

/**
 * Comment on a bill. A Draft is its author's alone on every path, so a comment on one is the author's too: a missing
 * bill, another org's, and another member's Draft are ONE 404 in the record's words (gov_bill's), with nothing written
 * and nothing broadcast. The dispatcher forces organizationId/userId but not legislationId, so the bill is read in the
 * caller's org before anything is attached (BOLA).
 */
export async function addLegislationComment(legislationId: number, userId: number, content: string, organizationId: string): Promise<GovernmentLegislationComment | null> {
    if (!organizationId) throw new Error('addLegislationComment: organizationId is required');
    assertGovText(organizationId, 'comment', 'The comment', content);
    const gone = () => new RenderableDenial(PROPOSE_WORDS.gone, {
        auditEvent: 'government.bill.not_available', outcome: 'refused', clientCode: 'BILL_GONE', httpStatus: 404,
        fields: { organizationId, legislationId: Number.isSafeInteger(legislationId) ? legislationId : null },
    });
    if (!Number.isSafeInteger(legislationId) || legislationId <= 0) throw gone();
    const { data: leg, error: readError } = await supabase.from('government_legislation')
        .select('status, author_id').eq('id', legislationId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: readError, message: 'Could not read the bill.' });
    const bill = leg as { status: string; author_id: number } | null;
    if (!bill || (bill.status === 'Draft' && bill.author_id !== userId)) throw gone();
    const { data: result, error } = await supabase.from('government_legislation_comments').insert({
        organization_id: organizationId,
        legislation_id: legislationId,
        user_id: userId,
        content,
    }).select(LEG_COMMENT_COLS).single();
    handleSupabaseError({ error, message: 'Failed to add comment' });
    // The author's own Draft is theirs alone: its id never rides the staff topic, as its create, edit and discard.
    broadcastGovernmentUpdate(organizationId, 'bill', bill.status === 'Draft' ? null : legislationId);
    return result ? toGovernmentLegislationComment(result as unknown as Parameters<typeof toGovernmentLegislationComment>[0]) : null;
}

export async function deleteLegislationComment(commentId: number, organizationId: string) {
    const { data, error } = await supabase.from('government_legislation_comments')
        .delete().eq('id', commentId).eq('organization_id', organizationId)
        .select('legislation_id');
    handleSupabaseError({ error, message: 'Failed to delete comment' });
    // Missing or another org's comment: the one 404, nothing signalled.
    assertWroteRow(data, organizationId, { commentId: auditId(commentId) });
    const billId = ((data ?? []) as Array<{ legislation_id?: number | null }>)[0]?.legislation_id ?? null;
    broadcastGovernmentUpdate(organizationId, 'bill', await billIdForSignal(billId, organizationId));
}

/**
 * The bill id a comment's signal may carry: none for a Draft (its author's alone), and none when the bill's status cannot
 * be read (an unknown status is treated as a Draft, never as a proposed bill).
 */
async function billIdForSignal(billId: number | null, organizationId: string): Promise<number | null> {
    if (billId == null) return null;
    const { data, error } = await supabase.from('government_legislation').select('status')
        .eq('id', billId).eq('organization_id', organizationId).maybeSingle();
    if (error) {
        log.warn('a comment signal went without its bill id: the bill status could not be read', { organizationId, legislationId: billId });
        return null;
    }
    const status = (data as { status?: string } | null)?.status;
    return status && status !== 'Draft' ? billId : null;
}

// ---------------------------------------------------------------------------
// Motions CRUD
// ---------------------------------------------------------------------------

/** Raise a motion: gov:manage, or a member in a live seat that can propose (./seatAuthority.ts). */
export async function createMotion(data: MotionInput, organizationId: string, actor: GovActor): Promise<GovernmentMotion | null> {
    if (!organizationId) throw new Error('createMotion: organizationId is required');
    assertGovText(organizationId, 'title', 'The title', data.title);
    const creatorId = await assertMayRaiseMotion(organizationId, actor);
    const validRestrictedPositionIds = await assertGovPositionsInOrg(data.restrictedToPositionIds || [], organizationId, 'createMotion');
    // #14: motion description is edited via the WikiEditor (Tiptap JSON) — sanitize on save.
    const safeDescription = data.description && typeof data.description === 'object'
        // The legislation folder only, and a picture only when the mover uploaded it.
        ? bindDocMediaToSaver(organizationId, normalizeDocMediaForStorage(organizationId, sanitizeTiptapJson(data.description, 'wiki'), LEGISLATION_MEDIA), creatorId)
        : (data.description || null);
    assertDocImageCap(safeDescription);
    assertGovDocSize(organizationId, 'The explanation', safeDescription);
    const payload = {
        organization_id: organizationId,
        title: data.title,
        description: safeDescription,
        status: 'Open',
        created_by_id: creatorId,
        // Validated ids, never the raw payload. An absent list stays null ("open to
        // everyone"); a supplied list is written as the validated, de-duplicated set.
        restricted_to_position_ids: data.restrictedToPositionIds ? validRestrictedPositionIds : null,
        is_secret_ballot: data.isSecretBallot ?? false,
    };
    const { data: result, error } = await supabase.from('government_motions')
        .insert(payload).select(MOTION_COLS).single();
    handleSupabaseError({ error, message: 'Failed to create motion' });
    broadcastGovernmentUpdate(organizationId, 'motion', (result as { id?: number } | null)?.id ?? null);
    return result ? toGovernmentMotion(result) : null;
}

/**
 * Open a motion's vote with a close time. `durationHours` is the client's choice, held to
 * MOTION_CLOSE_MIN/MAX_HOURS (default 24 when nothing is sent); anything that is not a number is
 * refused. The close time is written by the same status-guarded UPDATE that opens the vote.
 * Returns the motion when this call opened it, null when it was not Open.
 */
export async function startMotionVote(
    motionId: number,
    organizationId: string,
    durationHours?: unknown,
): Promise<(ConcludedRecord & { closesAt: string; restrictedTo: number[] | null }) | null> {
    if (!organizationId) throw new Error('startMotionVote: organizationId is required');
    const hours = motionVoteHours(durationHours);
    if (hours === null) throw new Error(`Choose a vote length of ${MOTION_CLOSE_MIN_HOURS} to ${MOTION_CLOSE_MAX_HOURS} hours.`);
    const startMs = Date.now();
    const now = new Date(startMs).toISOString();
    const closesAt = motionClosesAt(startMs, hours);
    const { data, error } = await supabase.from('government_motions')
        .update({ status: 'Voting', voting_start: now, closes_at: closesAt, updated_at: now })
        .eq('id', motionId).eq('organization_id', organizationId).eq('status', 'Open')
        .select('id, title, status, closes_at, restricted_to_position_ids')
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to start motion vote' });
    if (!data) {
        // null is "not Open", said only of a motion of THIS org; a missing or another org's is the one 404.
        await assertGovRecordHere('government_motions', motionId, organizationId);
        return null;
    }
    broadcastGovernmentUpdate(organizationId, 'motion', motionId);
    const restricted = Array.isArray(data.restricted_to_position_ids) && data.restricted_to_position_ids.length > 0 ? data.restricted_to_position_ids : null;
    return { id: data.id, title: data.title, status: data.status, closesAt: data.closes_at ?? closesAt, restrictedTo: restricted };
}

export async function castMotionVote(
    motionId: number,
    userId: number,
    vote: 'for' | 'against' | 'abstain',
    organizationId: string
) {
    const { data: motion } = await supabase.from('government_motions')
        .select('status, is_secret_ballot, restricted_to_position_ids, closes_at')
        .eq('id', motionId).eq('organization_id', organizationId).single();
    if (!motion || motion.status !== 'Voting') throw new Error('Motion is not in voting phase');
    // The vote closes at its close time, concluded or not. The conclusion seals its count on
    // cast_at <= its close. A public ballot's cast_at is THIS instant (not the database's clock at
    // insert time), so a ballot accepted here is a ballot counted. A secret ballot keeps no instant
    // (063: the database writes the motion's own created_at, before any close), so a secret ballot
    // in the table when the close counts is counted.
    const nowIso = new Date().toISOString();
    if (motion.closes_at && !(Date.parse(motion.closes_at) > Date.parse(nowIso))) throw new Error('Voting has closed.');

    // Check position restriction — held through a LIVE seat.
    if (motion.restricted_to_position_ids && motion.restricted_to_position_ids.length > 0) {
        const seats = supabase.from('government_position_holders')
            .select('id', { count: 'exact', head: true })
            .eq('user_id', userId).eq('organization_id', organizationId)
            .in('position_id', motion.restricted_to_position_ids);
        const { count } = await liveSeatFilter(seats, nowIso);
        if (!count || count === 0) {
            throw new SecurityDenial('You do not hold a required position to vote on this motion', {
                auditEvent: 'authz.permission_denied',
                fields: { organizationId, userId, motionId },
            });
        }
    }

    if (motion.is_secret_ballot) {
        // REGISTRY FIRST, then the ballot — mirroring castElectionVote, and for the
        // same two reasons.
        //
        // (1) THE REGISTRY IS THE REAL DOUBLE-VOTE GUARD. Until now this path had none:
        // its only guard was `idx_gov_motion_votes_secret UNIQUE (motion_id, voter_hash)`,
        // which compares a stored hash against a freshly computed one. Since the hash
        // became a KEYED HMAC, rotating SECRETS_ENCRYPTION_KEY changes it for the same
        // member, the index stops recognising them, and they can vote again with both
        // ballots counted. Elections were immune because they have this table.
        //
        // (2) THE ORDER FAILS CLOSED. These are two statements with no transaction
        // between them. Ballot-then-registry fails OPEN — a failed registry insert
        // leaves a counted ballot behind AND leaves "have you voted?" answering no.
        // This order costs a voter their vote on a failed ballot insert but records
        // that they voted: recoverable by an officer, and it cannot inflate a tally.
        const { count: alreadyVoted } = await supabase.from('government_motion_voter_registry')
            .select('id', { count: 'exact', head: true })
            .eq('motion_id', motionId).eq('user_id', userId);
        if (alreadyVoted && alreadyVoted > 0) throw alreadyVotedOn('motion', { organizationId, userId, motionId });

        // Neither row carries a time this writer chose: 063's trigger writes the motion's created_at
        // on both, and a random negative id on the ballot, so no time and no id order joins a ballot
        // back to its voter.
        const { error: regError } = await supabase.from('government_motion_voter_registry').insert({
            organization_id: organizationId,
            motion_id: motionId,
            user_id: userId,
        });
        if (isVoteKeyClash(regError)) throw alreadyVotedOn('motion', { organizationId, userId, motionId });
        handleSupabaseError({ error: regError, message: 'Failed to record vote participation' });

        const voterHash = computeVoterHash('motion', motionId, userId, organizationId);
        const { error } = await supabase.from('government_motion_votes').insert({
            organization_id: organizationId,
            motion_id: motionId,
            voter_hash: voterHash,
            vote,
        });
        if (isVoteKeyClash(error)) throw alreadyVotedOn('motion', { organizationId, userId, motionId });
        handleSupabaseError({ error, message: 'Failed to cast motion vote' });
    } else {
        const { error } = await supabase.from('government_motion_votes').insert({
            organization_id: organizationId,
            motion_id: motionId,
            user_id: userId,
            vote,
            cast_at: nowIso,
        });
        if (isVoteKeyClash(error)) throw alreadyVotedOn('motion', { organizationId, userId, motionId });
        handleSupabaseError({ error, message: 'Failed to cast motion vote' });
    }

    // Update counts
    await refreshMotionTally(motionId, organizationId);
    // The voter's owed vote is cleared by their own cast.
    await resolveOwnVote(organizationId, 'motion', motionId, userId);
    broadcastGovernmentUpdate(organizationId, 'motion', motionId);
}

/**
 * The running tally a motion in Voting shows. Exact, org-scoped; a count that fails leaves the
 * cached numbers as they were (never zeros). Written only while the motion is still in Voting, so
 * a recount racing the close can never overwrite the sealed result.
 */
async function refreshMotionTally(motionId: number, organizationId: string) {
    let counts: VoteCounts;
    try {
        counts = await motionVoteCounts(motionId, organizationId);
    } catch (err) {
        log.warn('motion tally not refreshed', { organizationId, motionId, err });
        return;
    }
    const { error } = await supabase.from('government_motions').update({
        votes_for: counts.for,
        votes_against: counts.against,
        votes_abstain: counts.abstain,
        updated_at: new Date().toISOString(),
    }).eq('id', motionId).eq('organization_id', organizationId).eq('status', 'Voting');
    if (error) log.warn('motion tally not written', { organizationId, motionId, code: error.code });
}

/** Clear a motion's open `motion_flag` actions (the clock raised it; a person settled it). Never fails the caller. */
async function resolveMotionFlag(organizationId: string, motionId: number, resolvedBy: ResolvedBy): Promise<void> {
    try {
        await resolveNotifications({
            organizationId,
            source: 'government',
            sourceId: motionSubjectId(motionId),
            scope: 'group',
            resolvedBy,
            types: ['motion_flag'],
        });
    } catch (err) {
        log.warn('motion flag not resolved', { organizationId, motionId, err });
    }
}

/** The clock's extra guard on a close (govClock.ts tickMotions): due, unflagged, and due while it was watching. */
export interface MotionClockGuard {
    nowIso: string;
    watchingSince: string;
}

/**
 * Close a motion's vote and record the result — ONE path for the `gov:conclude_motion` button
 * (`concludedBy` = `user:<id>`) and the clock (`system:government_windows`, with `clock`).
 *
 * Only a motion IN Voting, and the status rides the write, so two closers (the button and a tick,
 * or two ticks under the fail-open lease) produce one conclusion: the loser gets null and sends
 * nothing. The count is exact and SEALED — once the close time has passed, only ballots cast up to
 * it count; a close before it (by hand) counts up to this instant. `voting_end` is that seal, so
 * "closed early" is `closes_at - voting_end`.
 *
 * With `clock`, the write also carries the clock's own predicate (due by `nowIso`, due at or after
 * `watchingSince`, not flagged): a motion that fell due while the clock was not watching is never
 * concluded here — tickMotions flags it for a person instead.
 *
 * A successful close resolves the motion's `motion_flag` actions. It broadcasts only for the
 * button; the runner broadcasts once per org for a tick. Returns the motion when this call
 * concluded it, null otherwise.
 */
export async function closeMotion(
    organizationId: string,
    motionId: number,
    concludedBy: string,
    clock?: MotionClockGuard,
): Promise<ConcludedRecord | null> {
    if (!organizationId) throw new Error('closeMotion: organizationId is required');
    const resolvedBy = parseResolvedBy(concludedBy);
    if (!resolvedBy) throw new Error('closeMotion: concludedBy must be user:<id> or system:<reason>');
    const nowIso = clock?.nowIso ?? new Date().toISOString();
    const nowMs = Date.parse(nowIso);

    const { data: motion, error: readError } = await supabase.from('government_motions')
        .select('id, status, closes_at')
        .eq('id', motionId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: readError, message: 'Could not read the motion.' });
    if (!motion) {
        if (clock) return null;
        throw recordGoneDenial(organizationId, { motionId: auditId(motionId) });
    }
    if (motion.status !== 'Voting') return null;

    const closesMs = motion.closes_at ? Date.parse(motion.closes_at) : NaN;
    const closePassed = Number.isFinite(closesMs) && closesMs <= nowMs;
    if (clock && !(closePassed && closesMs >= Date.parse(clock.watchingSince))) return null;
    const sealAt = closePassed && motion.closes_at ? motion.closes_at : nowIso;

    const counts = await motionVoteCounts(motionId, organizationId, sealAt);
    const passed = counts.for > counts.against;
    let write = supabase.from('government_motions').update({
        status: passed ? MotionStatus.Passed : MotionStatus.Failed,
        votes_for: counts.for,
        votes_against: counts.against,
        votes_abstain: counts.abstain,
        concluded_at: nowIso,
        voting_end: sealAt,
        concluded_by: concludedBy,
        updated_at: nowIso,
    })
        .eq('id', motionId)
        .eq('organization_id', organizationId)
        .eq('status', 'Voting');
    if (clock) {
        write = write
            .is('flagged_at', null)
            .lte('closes_at', nowIso)
            .gte('closes_at', clock.watchingSince);
    }
    const { data, error } = await write.select('id, title, status').maybeSingle();
    handleSupabaseError({ error, message: 'Failed to conclude motion' });
    if (!data) return null;

    await resolveMotionFlag(organizationId, motionId, resolvedBy);
    // The vote ended, for everyone who did not cast (the button's close and the clock's alike).
    await resolveVoteEnded(organizationId, 'motion', motionId, 'closed');
    if (!clock) broadcastGovernmentUpdate(organizationId, 'motion', motionId);
    return { id: data.id, title: data.title, status: data.status };
}

/** What withdrawing a motion refuses with, in words (a motion that is not the caller's is the ONE 404, recordGoneDenial). */
export const WITHDRAW_MOTION_WORDS = Object.freeze({
    notOpen: 'A motion can only be withdrawn before voting opens. This one has moved on.',
});

/**
 * gov:withdraw_motion: the mover takes their own motion off the floor while it is Open, as an author does a Proposed bill.
 * Status Withdrawn, kept on the record. A missing motion, another org's, an id of the wrong type or another member's motion
 * is the ONE 404; the mover's motion in any other status is 409 (MOTION_NOT_OPEN). The mover and the Open status ride the
 * UPDATE as well as the read, so it never overtakes a vote that opened in between. Returns the motion THIS call withdrew.
 */
export async function withdrawMotion(motionId: unknown, organizationId: string, userId: number): Promise<ConcludedRecord> {
    if (!organizationId) throw new Error('withdrawMotion: organizationId is required');
    const gone = () => recordGoneDenial(organizationId, { motionId: typeof motionId === 'number' ? auditId(motionId) : null });
    if (typeof motionId !== 'number' || !Number.isSafeInteger(motionId) || motionId <= 0) throw gone();
    const notOpen = () => new RenderableDenial(WITHDRAW_MOTION_WORDS.notOpen, {
        auditEvent: 'government.motion.refused', outcome: 'refused', clientCode: 'MOTION_NOT_OPEN', httpStatus: 409, fields: { organizationId, motionId },
    });
    /** Why it cannot be withdrawn, or null when it can. */
    const refusal = async (): Promise<RenderableDenial | null> => {
        const { data, error } = await supabase.from('government_motions')
            .select('status, created_by_id').eq('id', motionId).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error, message: 'Could not read the motion.' });
        if (!data || data.created_by_id !== userId) return gone();
        return data.status === MotionStatus.Open ? null : notOpen();
    };
    const refused = await refusal();
    if (refused) throw refused;
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('government_motions')
        .update({ status: MotionStatus.Withdrawn, concluded_at: now, concluded_by: formatResolvedBy({ by: 'user', userId }), updated_at: now })
        .eq('id', motionId).eq('organization_id', organizationId).eq('created_by_id', userId).eq('status', MotionStatus.Open)
        .select('id, title, status')
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to withdraw the motion' });
    // Moved between the read and the write: at the vote or settled is the 409, gone the 404.
    if (!data) throw (await refusal()) ?? notOpen();
    // An Open motion owes no vote and carries no flag yet (both come with the vote); any owed row left of its subject is
    // closed the way an ended vote's are, never failing the withdrawal.
    await resolveVoteEnded(organizationId, 'motion', motionId, 'cancelled');
    broadcastGovernmentUpdate(organizationId, 'motion', motionId);
    return { id: data.id, title: data.title, status: data.status };
}

/**
 * An officer's cancel (gov:manage) of a motion that is Open or in Voting. Status-guarded; records who (`concluded_by`) when
 * the handler passes the actor, and resolves the motion's `motion_flag` actions. Returns the
 * motion when this call cancelled it, null when it was already settled.
 */
export async function cancelMotion(motionId: number, organizationId: string, actorUserId?: number): Promise<ConcludedRecord | null> {
    if (!organizationId) throw new Error('cancelMotion: organizationId is required');
    const now = new Date().toISOString();
    const actor: ResolvedBy | null = typeof actorUserId === 'number' && Number.isInteger(actorUserId) && actorUserId > 0
        ? { by: 'user', userId: actorUserId }
        : null;
    const { data, error } = await supabase.from('government_motions')
        .update({
            status: 'Cancelled',
            concluded_at: now,
            updated_at: now,
            ...(actor ? { concluded_by: formatResolvedBy(actor) } : {}),
        })
        .eq('id', motionId).eq('organization_id', organizationId)
        .in('status', ['Open', 'Voting'])
        .select('id, title, status')
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to cancel motion' });
    if (!data) {
        // Security stage 1 (LOW 4): null is "already settled", said only of a motion of THIS org. Another org's id and a
        // missing one are the one 404 alike, never a success.
        const { data: here, error: hereError } = await supabase.from('government_motions').select('id')
            .eq('id', motionId).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error: hereError, message: 'Failed to cancel motion' });
        if (!here) throw recordGoneDenial(organizationId, { motionId: typeof motionId === 'number' ? motionId : null });
        return null;
    }
    await resolveMotionFlag(organizationId, motionId, actor ?? { by: 'system', reason: 'cancelled' });
    await resolveVoteEnded(organizationId, 'motion', motionId, 'cancelled');
    broadcastGovernmentUpdate(organizationId, 'motion', motionId);
    return { id: data.id, title: data.title, status: data.status };
}
