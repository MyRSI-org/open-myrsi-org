import {
    ACCEPT_FOLLOW_UPS, ACCEPT_PLACEMENT_PARTS, ACCEPT_PLACEMENT_PERMISSIONS, SPONSOR_NOT_CARRIED, SPONSOR_NOT_CARRIED_WORDS, acceptNotAppliedWords,
    clearanceGrantable, type AcceptFollowUp, type AcceptPlacementPart, type CaseDecideFacts, type SponsorNotCarried,
} from '../../../../lib/hireFollowUps';
import { dateWords } from './recruitmentModel';

/**
 * The accept and the decline, as the case file's Decide box and Recruitment's dialogs both send and say them: one payload,
 * one confirm line, one reading of the answer. Pure, so both screens and their tests share it.
 */

const DAY_MS = 86_400_000;

/** The permission each placement part needs on top of hr:recruiter (the server's own, lib/hireFollowUps.ts). */
export const PLACEMENT_PERMS = ACCEPT_PLACEMENT_PERMISSIONS;

/** What the viewer may place a joining member in: the unit and the rank together, the clearance on its own. */
export interface PlacementPerms { unitRank: boolean; clearance: boolean }
export const placementPermsOf = (can: (p: string) => boolean): PlacementPerms => ({ unitRank: can(PLACEMENT_PERMS.unitRank), clearance: can(PLACEMENT_PERMS.clearance) });

/** The placement chosen in the form, each an id as the select holds it ('' = left blank). */
export interface PlacementChoice { unitId: string; rankId: string; clearanceId: string }
export const NO_PLACEMENT: PlacementChoice = Object.freeze({ unitId: '', rankId: '', clearanceId: '' });

/** The applicant the accept is about, as the form needs them. */
export interface AcceptSubject {
    caseId: string;
    /** The stage the decider saw (the compare-and-set's base). */
    stageId: string | null;
    internal: boolean;
    hasAccount: boolean;
}

/** Placement is offered only to a joining applicant with an account (the server refuses it on an internal move or with none). */
export const placementOffered = (s: Pick<AcceptSubject, 'internal' | 'hasAccount'>): boolean => !s.internal && s.hasAccount;

/**
 * The accept's payload: the case and its stage; for an internal move the position they leave, if one was chosen; for a
 * joining applicant each placement part chosen that the viewer may set. A part left blank is left out, never sent empty.
 */
export function acceptPayloadOf(s: AcceptSubject, choice: { vacate: string; placement: PlacementChoice; perms: PlacementPerms }): Record<string, unknown> {
    const out: Record<string, unknown> = { caseId: s.caseId, baseStageId: s.stageId };
    if (s.internal) {
        if (choice.vacate) out.vacatePositionId = Number(choice.vacate);
        return out;
    }
    if (!s.hasAccount) return out;
    const { placement: p, perms } = choice;
    if (perms.unitRank && p.unitId) out.unitId = Number(p.unitId);
    if (perms.unitRank && p.rankId) out.rankId = Number(p.rankId);
    if (perms.clearance && p.clearanceId) out.clearanceLevelId = Number(p.clearanceId);
    return out;
}

/** The decline's payload, as both screens send it. */
export const declinePayloadOf = (s: Pick<AcceptSubject, 'caseId' | 'stageId'>, reason: string, shown: string): Record<string, unknown> => ({
    caseId: s.caseId, reason: reason.trim(), shown: shown.trim() || null, baseStageId: s.stageId,
});

/** The probation the accept starts, said where its length is not known (the Decide facts not read). */
export const PROBATION_STARTS_WORDS = 'Their probation starts today.';

/** The probation the accept starts, as one sentence: "Their 30-day probation starts today and ends 11 Jan 2027." */
export function probationWords(days: number, now: number): string {
    return `Their ${days.toLocaleString('en-GB')}-day probation starts today and ends ${dateWords(now + days * DAY_MS)}.`;
}

/** The placement as a clause: "in Medical Wing as Recruit at Level 1" (each part only when chosen; '' for none). */
export function placementClause(names: { unit: string | null; rank: string | null; clearance: string | null }): string {
    return [names.unit ? `in ${names.unit}` : '', names.rank ? `as ${names.rank}` : '', names.clearance ? `at ${names.clearance}` : ''].filter(Boolean).join(' ');
}

/**
 * The confirm line's sentences, naming exactly what the accept does. `lead` is the first sentence without its full stop: the
 * caller ends it, with the sponsor (a chip) when `sponsorCarried`; a sponsor named who is not carried is its own sentence here.
 */
export function acceptConfirmWords(o: {
    name: string; subject: Pick<AcceptSubject, 'internal' | 'hasAccount'>; vacateName: string | null;
    placed: { unit: string | null; rank: string | null; clearance: string | null };
    decide: CaseDecideFacts | null; now: number;
}): { lead: string; sponsorCarried: boolean; rest: string[] } {
    if (o.subject.internal) {
        return {
            lead: `${o.name} moves into the opening now`, sponsorCarried: false,
            rest: [o.vacateName ? `They leave ${o.vacateName}, and you are asked next whether to advertise it.` : 'They keep every position they hold.'],
        };
    }
    if (!o.subject.hasAccount) {
        return { lead: `${o.name} is accepted now`, sponsorCarried: false, rest: ['They have no account here yet, so no onboarding opens and no probation starts.'] };
    }
    const d = o.decide;
    const sponsorCarried = d?.sponsor?.carried === true;
    const rest: string[] = [];
    if (d?.sponsor && !d.sponsor.carried && d.sponsor.notCarried) rest.push(SPONSOR_NOT_CARRIED_WORDS[d.sponsor.notCarried]);
    if (d && !d.opensTrack) rest.push('No onboarding opens, so no probation starts.');
    else if (d && d.probationDays !== null) rest.push(probationWords(d.probationDays, o.now));
    // The facts not read (still reading, or the read failed): a joining member with an account still starts it, so it is said.
    else rest.push(PROBATION_STARTS_WORDS);
    const placed = placementClause(o.placed);
    return { lead: `${o.name} becomes a member now${placed ? `, ${placed}` : ''}`, sponsorCarried, rest };
}

// ── The answer ─────────────────────────────────────────────────────────────────────

export interface AcceptAnswer {
    trackId: string | null;
    probationEndsAt: string | null;
    sponsorUserId: number | null;
    sponsorNotCarried: SponsorNotCarried | null;
    placed: AcceptPlacementPart[];
    /** Asked for and already so, nothing written (the clearance they already read at). */
    unchanged: AcceptPlacementPart[];
    notApplied: AcceptFollowUp[];
    backfill: { positionId: number; positionName: string | null } | null;
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

/** The accept's answer (inside the dispatcher's reply, already unwrapped), landed through an allowlist: anything else is none. */
export function acceptAnswerOf(raw: unknown): AcceptAnswer {
    const a = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const list = <K extends string>(v: unknown, known: readonly K[]): K[] => (Array.isArray(v) ? known.filter((k) => v.includes(k)) : []);
    const b = a.backfill && typeof a.backfill === 'object' ? a.backfill as Record<string, unknown> : null;
    const ends = typeof a.probationEndsAt === 'string' && Number.isFinite(Date.parse(a.probationEndsAt)) ? a.probationEndsAt : null;
    return {
        trackId: typeof a.trackId === 'string' && a.trackId !== '' ? a.trackId : null,
        probationEndsAt: ends,
        sponsorUserId: isId(a.sponsorUserId) ? a.sponsorUserId : null,
        sponsorNotCarried: (SPONSOR_NOT_CARRIED as readonly unknown[]).includes(a.sponsorNotCarried) ? a.sponsorNotCarried as SponsorNotCarried : null,
        placed: list(a.placed, ACCEPT_PLACEMENT_PARTS),
        unchanged: list(a.unchanged, ACCEPT_PLACEMENT_PARTS),
        notApplied: list(a.notApplied, ACCEPT_FOLLOW_UPS),
        backfill: b && isId(b.positionId) ? { positionId: b.positionId, positionName: typeof b.positionName === 'string' ? b.positionName : null } : null,
    };
}

/** What the accept did, in plain words: the placement set, the probation started; the sponsor is said by the caller (a chip). */
export function acceptAppliedWords(a: AcceptAnswer, names: { unit: string | null; rank: string | null; clearance: string | null }): string[] {
    const out: string[] = [];
    const placed = placementClause({
        unit: a.placed.includes('unit') ? names.unit : null, rank: a.placed.includes('rank') ? names.rank : null,
        clearance: a.placed.includes('clearance') ? names.clearance : null,
    });
    if (placed) out.push(`Placed ${placed}.`);
    if (a.probationEndsAt) out.push(`Their probation started today and ends ${dateWords(a.probationEndsAt)}.`);
    return out;
}

/** What the accept did not do, each in plain words: the parts that did not land, then why a named sponsor is not set. */
export function acceptMissedWords(a: AcceptAnswer): string[] {
    const out = acceptNotAppliedWords(a.notApplied);
    if (a.sponsorNotCarried) out.push(SPONSOR_NOT_CARRIED_WORDS[a.sponsorNotCarried]);
    return out;
}

/** The toast after an accept that did everything it was asked: "Accepted." and the probation's end. */
export function acceptToastWords(a: AcceptAnswer): string {
    return a.probationEndsAt ? `Accepted. Their probation started today and ends ${dateWords(a.probationEndsAt)}.` : 'Accepted.';
}

/** The decline's toast: the date they may apply again, when the server answered one. */
export function declineToastWords(answer: unknown): string {
    const after = answer && typeof answer === 'object' ? (answer as { reapplyAfter?: unknown }).reapplyAfter : undefined;
    return typeof after === 'string' ? `Declined. They may apply again from ${dateWords(after)}.` : 'Declined.';
}

/** The name an act's button says: the first word of their name, or the name itself ("Accept Kestrel"). */
export function firstNameOf(name: string): string {
    const first = name.trim().split(/\s+/)[0] ?? '';
    return first || name.trim() || 'them';
}

/** A picked item in a placement list (a unit, a rank, a clearance). */
export interface PickedItem { id: number; name: string }
/** A clearance level in the list, with its numeric level (what the grant ceiling is compared with). */
export interface ClearanceItem extends PickedItem { level: number }
export interface PlacementLists { units: readonly PickedItem[]; ranks: readonly PickedItem[]; clearances: readonly ClearanceItem[] }

/**
 * The lists as this viewer may place from them: the clearance levels only up to the ceiling the Decide facts carry (the
 * server's clamp, its system Admin exception included); none while the facts are not read, or where they grant none.
 */
export function offeredLists(lists: PlacementLists, facts: CaseDecideFacts | null): PlacementLists {
    const ceiling = facts?.clearanceCeiling ?? null;
    return { ...lists, clearances: lists.clearances.filter((c) => clearanceGrantable(c.level, ceiling)) };
}

/** The placement as offered: an id that is not in its list (now) is left blank, so it is never sent. */
export function offeredPlacement(lists: PlacementLists, p: PlacementChoice): PlacementChoice {
    const kept = (list: readonly PickedItem[], id: string) => (id !== '' && list.some((x) => String(x.id) === id) ? id : '');
    return { unitId: kept(lists.units, p.unitId), rankId: kept(lists.ranks, p.rankId), clearanceId: kept(lists.clearances, p.clearanceId) };
}

const nameIn = (list: readonly PickedItem[], id: string): string | null => (id ? list.find((x) => String(x.id) === id)?.name ?? null : null);

/** The names the placement chosen reads as, for the confirm line and the answer. */
export function placementNames(lists: { units: readonly PickedItem[]; ranks: readonly PickedItem[]; clearances: readonly PickedItem[] }, p: PlacementChoice, perms: PlacementPerms) {
    return {
        unit: perms.unitRank ? nameIn(lists.units, p.unitId) : null,
        rank: perms.unitRank ? nameIn(lists.ranks, p.rankId) : null,
        clearance: perms.clearance ? nameIn(lists.clearances, p.clearanceId) : null,
    };
}

/** A list's labels each with a key of its own: a label said twice keys by its count, never by its place. */
export function keyedLabels(labels: readonly string[]): Array<{ key: string; label: string }> {
    const seen = new Map<string, number>();
    const out: Array<{ key: string; label: string }> = [];
    for (const label of labels) {
        const n = (seen.get(label) ?? 0) + 1;
        seen.set(label, n);
        out.push({ key: `${label}#${n}`, label });
    }
    return out;
}
