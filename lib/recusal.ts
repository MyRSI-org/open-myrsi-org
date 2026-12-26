// Recusal, pure: ONE list for People Ops and Justice. A candidate is recused from a case when they are its subject; its
// complainant; gave a statement on it or are named in one; are in the subject's chain of command, either way (units.leader_id
// up the parent_unit_id tree, cycle-safe, strict); or made the decision being appealed. No same-unit rule: sharing a unit with
// the subject recuses nobody. A caller adds its own relations through `extra` (Justice passes the court's there). The override
// (hr:case:override_recusal) never covers a PARTY (the subject or the complainant); it covers everything else. This file never
// reads an override or a break glass: lib/db/recusal.ts reads the units and members strictly and calls recusalReasons; the
// frozen signature is lib/peopleOpsContract.ts's RecusalOf.
//
// The chain's reach is the relations' `scope` (lib/recusalWords.ts): `chain` (the default, and what anything but 'direct'
// reads as) walks every unit up both ways; `direct` takes only the subject's direct lead, and the subject only over a
// candidate whose direct lead they are. A member's direct lead is the nearest ACTIVE lead above them: the walk starts at
// their own unit, or, when they lead any unit in their own chain, at the unit above the highest one they lead, and passes
// over a unit with no lead or with a lead who is not a current member (`leadStanding`: left, deleted, a Client, banned for
// good, not in the org), never the case's own subject; none for a member in no unit or with no active lead above. Every
// other reason stands under both. People Ops reads its org's scope (lib/db/recusal.ts caseRecusalOf); Justice's recusalOf
// never passes one, so the bench runs the whole chain.

import { parentIdOf, type UnitLink } from './unitTree.js';
import { recusalScopeOf, type RecusalScope, type RecusedWhy } from './recusalWords.js';

export type { RecusalScope } from './recusalWords.js';

/** Who and what a case names (the Justice contract's RecusalContext, frozen in lib/peopleOpsContract.ts). */
export interface RecusalContext {
    subjectId: number;
    complainantId?: number;
    statementAuthorIds: number[];
    namedIds: number[];
    appealedDeciderId?: number;
    extra?: { memberId: number; reason: string }[];
}

/** Each reason, in the order a candidate's list carries them. */
export const RECUSAL_CODES = [
    'subject', 'complainant', 'statement_author', 'named', 'commands_subject', 'commanded_by_subject', 'appealed_decider', 'extra',
] as const;
export type RecusalCode = typeof RECUSAL_CODES[number];

/** The parties: being one outranks every permission, the override included. */
export const PARTY_CODES = ['subject', 'complainant'] as const;

/**
 * One reason. `unitId` names the unit whose lead makes the chain (the candidate's lead seat over the subject, or the
 * subject's over the candidate); `note` is an `extra` relation's reason, as the caller wrote it.
 */
export interface RecusalReason {
    code: RecusalCode;
    unitId?: number;
    note?: string;
}

/**
 * What the chain is read from: the org's units (id, parent, lead) and each member's unit. `unitOf` MUST hold the
 * subject and every candidate (null for a member in no unit), and `units` every unit their chains reach (their own and
 * each parent up the walk): a missing entry throws, because a chain that could not be read is never drawn as "not recused".
 */
export interface RecusalRelations {
    units: readonly UnitLink[];
    unitOf: ReadonlyMap<number, number | null>;
    /** The chain's reach; absent or anything but 'direct' is the whole chain (the stricter rule). */
    scope?: RecusalScope;
    /**
     * Under `direct` only: each unit lead's standing, true while they are a current member of the org (lib/db/recusal.ts
     * readLeadStanding). It MUST hold every lead a direct walk weighs (chainLeadIds): a missing entry throws, because a lead
     * whose standing could not be read is never drawn as gone or as active. The whole chain never reads it.
     */
    leadStanding?: ReadonlyMap<number, boolean>;
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

function unitOfStrict(rel: RecusalRelations, memberId: number): number | null {
    if (!rel.unitOf.has(memberId)) throw new Error(`recusalReasons: the unit of member ${memberId} was not read`);
    const u = rel.unitOf.get(memberId);
    return isId(u) ? u : null;
}

/**
 * The unit and each unit above it, nearest first; none for a member in no unit. Cycle-safe: the walk ends at the first
 * unit already walked. Strict: the unit, and every parent the walk reaches, must be in `units`, or it throws.
 */
function chainStrict(byId: ReadonlyMap<number, UnitLink>, unitId: number | null): UnitLink[] {
    const chain: UnitLink[] = [];
    const seen = new Set<number>();
    for (let id = unitId; id !== null && !seen.has(id);) {
        const unit = byId.get(id);
        if (!unit) throw new Error(`recusalReasons: unit ${id} was not read`);
        seen.add(id);
        chain.push(unit);
        id = parentIdOf(unit);
    }
    return chain;
}

/** Whether a lead is a current member, from `leadStanding`; a lead it does not hold throws (never guessed either way). */
function leadIsCurrentStrict(rel: RecusalRelations, leadId: number): boolean {
    const standing = rel.leadStanding?.get(leadId);
    if (standing === undefined) throw new Error(`recusalReasons: the standing of lead ${leadId} was not read`);
    return standing === true;
}

/**
 * The seat of `memberId`'s direct lead, placed in `unitId`: the nearest unit up their chain whose lead is a current member.
 * The walk starts at their own unit, or, when they lead any unit in it, at the unit above the HIGHEST one they lead (so a
 * lead placed in, or below, the unit they lead answers to the lead over that unit, never to their own subordinate), and so
 * never meets a unit they lead. A unit with no lead, or with a lead who has left, was deleted, is on the Client role, is
 * banned for good or is not in the org, is passed over; except a unit `kept` leads: the case's own subject, whose standing
 * never decides who is recused from their own case (a ban appeal's appellant is banned by definition, and the members they
 * lead stay out of it). The chain is chainStrict's (cycle-safe, strict), so the seat is one of its units (never wider than
 * the whole chain). None for a member in no unit or with no active lead above.
 */
function directSeatStrict(byId: ReadonlyMap<number, UnitLink>, rel: RecusalRelations, unitId: number | null, memberId: number, kept: number | null): UnitLink[] {
    const chain = chainStrict(byId, unitId);
    let start = 0;
    for (let i = chain.length - 1; i >= 0; i--) {
        if (chain[i].leaderId === memberId) { start = i + 1; break; }
    }
    for (let i = start; i < chain.length; i++) {
        const leadId = chain[i].leaderId;
        if (isId(leadId) && (leadId === kept || leadIsCurrentStrict(rel, leadId))) return [chain[i]];
    }
    return [];
}

/**
 * The units whose lead makes the chain for `memberId`, placed in `unitId`: under `chain` the unit and each above it
 * (chainStrict); under `direct` the one seat of their direct lead (directSeatStrict), `kept`'s standing never weighed.
 */
function seatsStrict(
    byId: ReadonlyMap<number, UnitLink>, rel: RecusalRelations, scope: RecusalScope, unitId: number | null, memberId: number, kept: number | null = null,
): UnitLink[] {
    return scope === 'direct' ? directSeatStrict(byId, rel, unitId, memberId, kept) : chainStrict(byId, unitId);
}

/**
 * Every unit lead on the chain of each member `unitOf` holds, each once, in walk order: the leads whose standing a `direct`
 * walk may weigh (lib/db/recusal.ts reads it for these). Strict as the chain: an unread unit throws.
 */
export function chainLeadIds(rel: Pick<RecusalRelations, 'units' | 'unitOf'>): number[] {
    const byId = new Map(rel.units.map((u) => [u.id, u] as const));
    const out = new Set<number>();
    for (const unitId of rel.unitOf.values()) {
        for (const u of chainStrict(byId, isId(unitId) ? unitId : null)) if (isId(u.leaderId)) out.add(u.leaderId);
    }
    return [...out];
}

/** The nearest unit in a chain (itself, then up) that `leaderId` leads, or null. */
function leadSeatIn(chain: readonly UnitLink[], leaderId: number): number | null {
    const seat = chain.find((u) => u.leaderId === leaderId);
    return seat ? seat.id : null;
}

/**
 * Each candidate's reasons, every candidate keyed once in the order given (an empty list: not recused). Throws on a
 * malformed context or an unread unit: a recusal that could not be decided is never an answer.
 */
export function recusalReasons(
    ctx: RecusalContext,
    candidateIds: readonly number[],
    rel: RecusalRelations,
): Map<number, RecusalReason[]> {
    if (!isId(ctx.subjectId)) throw new Error('recusalReasons: subjectId is required');
    return reasonsOf(ctx, candidateIds, rel);
}

/**
 * A case's own context: a case with no member subject (an external applicant's application) has `subjectId` null. The
 * Justice contract's RecusalContext keeps its required member subject; this is the case writers' and readers' form.
 */
export interface CaseRecusalContext extends Omit<RecusalContext, 'subjectId'> {
    subjectId: number | null;
}

/**
 * recusalReasons for a case. With no member subject nobody is the subject and no chain of command runs from one, so the
 * chain is neither read nor drawn; every other reason (complainant, statements, named, the appealed decider, extra)
 * stands as for any case. A subject that is not null must be a member id, or it throws.
 */
export function caseRecusalReasons(
    ctx: CaseRecusalContext,
    candidateIds: readonly number[],
    rel: RecusalRelations,
): Map<number, RecusalReason[]> {
    if (ctx.subjectId !== null && !isId(ctx.subjectId)) throw new Error('caseRecusalReasons: subjectId is not a member id');
    return reasonsOf(ctx, candidateIds, rel);
}

function reasonsOf(
    ctx: CaseRecusalContext,
    candidateIds: readonly number[],
    rel: RecusalRelations,
): Map<number, RecusalReason[]> {
    const out = new Map<number, RecusalReason[]>();
    const byId = new Map(rel.units.map((u) => [u.id, u] as const));
    const scope = recusalScopeOf(rel.scope);
    const subjectId = ctx.subjectId;
    const subjectChain = subjectId === null ? [] : seatsStrict(byId, rel, scope, unitOfStrict(rel, subjectId), subjectId);
    const statement = new Set(ctx.statementAuthorIds);
    const named = new Set(ctx.namedIds);
    for (const id of candidateIds) {
        if (!isId(id)) throw new Error('recusalReasons: a candidate id is not a member id');
        if (out.has(id)) continue;
        const reasons: RecusalReason[] = [];
        if (id === subjectId) reasons.push({ code: 'subject' });
        if (ctx.complainantId !== undefined && id === ctx.complainantId) reasons.push({ code: 'complainant' });
        if (statement.has(id)) reasons.push({ code: 'statement_author' });
        if (named.has(id)) reasons.push({ code: 'named' });
        if (subjectId !== null && id !== subjectId) {
            // The candidate leads a unit at or above the subject's (direct: the candidate is the subject's direct lead).
            const over = leadSeatIn(subjectChain, id);
            if (over !== null) reasons.push({ code: 'commands_subject', unitId: over });
            // The subject leads a unit at or above the candidate's (direct: the subject is the candidate's direct lead, the
            // subject's own standing never weighed: gone or banned, the members the units say they lead stay out).
            const under = leadSeatIn(seatsStrict(byId, rel, scope, unitOfStrict(rel, id), id, subjectId), subjectId);
            if (under !== null) reasons.push({ code: 'commanded_by_subject', unitId: under });
        }
        if (ctx.appealedDeciderId !== undefined && id === ctx.appealedDeciderId) reasons.push({ code: 'appealed_decider' });
        for (const x of ctx.extra ?? []) {
            if (x.memberId === id) reasons.push({ code: 'extra', note: x.reason });
        }
        out.set(id, reasons);
    }
    return out;
}

/** True when any reason is a party's: no permission, the override included, lifts it. */
export function isParty(reasons: readonly RecusalReason[]): boolean {
    return reasons.some((r) => (PARTY_CODES as readonly string[]).includes(r.code));
}

/** True when the override lifts this recusal: recused, and not a party. */
export function overrideCovers(reasons: readonly RecusalReason[]): boolean {
    return reasons.length > 0 && !isParty(reasons);
}

/**
 * Why a recused viewer is recused, in the words a withheld row may tell them (lib/recusalWords.ts), in reason order and
 * once each. A party's reason (the subject, the complainant) has none: the override never lifts it, so no row tells it.
 * Both chain reasons are the one `chain`: the row never says which way the chain runs or how far.
 */
export function recusedWhyOf(reasons: readonly RecusalReason[]): RecusedWhy[] {
    const out: RecusedWhy[] = [];
    const add = (w: RecusedWhy) => { if (!out.includes(w)) out.push(w); };
    for (const r of reasons) {
        switch (r.code) {
            case 'commands_subject':
            case 'commanded_by_subject': add('chain'); break;
            case 'named': add('named'); break;
            case 'statement_author': add('gave_statement'); break;
            case 'appealed_decider': add('appealed_decision'); break;
            case 'extra': add('other'); break;
            default: break;
        }
    }
    return out;
}
