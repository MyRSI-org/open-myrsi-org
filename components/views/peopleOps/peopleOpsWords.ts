import { CASE_KINDS, type CaseKind, type CaseTier } from '../../../lib/peopleOps';

/**
 * People Ops' screen words, pure: a case kind and its ladder stage as a member says them, a tier as the register's
 * access word, and an age in the register's short form. The words are the stored state, never a relabel.
 */

export const CASE_KIND_WORDS: Readonly<Record<CaseKind, string>> = Object.freeze({
    application: 'Application', transfer: 'Transfer', vetting: 'Vetting', conduct: 'Conduct', ban_appeal: 'Ban appeal',
});
export const caseKindWord = (kind: string): string => ((CASE_KINDS as readonly string[]).includes(kind) ? CASE_KIND_WORDS[kind as CaseKind] : 'Case');

const LADDER_WORDS: Readonly<Record<string, string>> = Object.freeze({
    requested: 'Requested', losing_unit: 'Losing unit', gaining_unit: 'Gaining unit',
    references_out: 'References out', panel: 'Panel', sign_off: 'Sign-off',
    reported: 'Reported', statement_taken: 'Statement taken', finding: 'Finding', with_court: 'With the court',
    submitted: 'Submitted', in_review: 'In review',
});

/** An open case's stage in words: referred to command, its ladder rung, or (an application) the recruitment funnel. */
export function caseStageWords(row: { kind: string; ladderStage: string | null; outcome: string | null }): string {
    if (row.outcome === 'referred_command') return 'Referred to command';
    if (row.ladderStage && LADDER_WORDS[row.ladderStage]) return LADDER_WORDS[row.ladderStage];
    if (row.kind === 'application') return 'In recruitment';
    return 'Not staged';
}

/** What an open case holds up until it moves (Needs you's "what it blocks", 15b). */
export const CASE_BLOCKS: Readonly<Record<CaseKind, string>> = Object.freeze({
    application: 'Their application', transfer: "The member's move", vetting: 'Their clearance', conduct: 'The finding', ban_appeal: 'The appeal',
});
export const caseBlocksWords = (kind: string): string => ((CASE_KINDS as readonly string[]).includes(kind) ? CASE_BLOCKS[kind as CaseKind] : 'The case');

/** The register's access column: the tier's word (Routine is neutral; Restricted and Sealed are registered alert words). */
export const TIER_WORDS: Readonly<Record<CaseTier, string>> = Object.freeze({ routine: 'Routine', restricted: 'Restricted', sealed: 'Sealed' });
export const tierWord = (tier: string): string => (tier === 'sealed' ? 'Sealed' : tier === 'restricted' ? 'Restricted' : 'Routine');

const DAY_MS = 86_400_000;

/** Whole days from an instant to now (0 for today or a date that cannot be read). */
export function daysSince(iso: string | null | undefined, now: number): number {
    const at = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / DAY_MS)) : 0;
}

/** An age in the short form the register draws: "today", "5d". */
export const ageWords = (days: number): string => (days <= 0 ? 'today' : `${days}d`);

/** How far past its due date an open case is: "+4d" (at least one day once it is past). */
export function overdueWords(dueIso: string | null | undefined, now: number): string {
    const due = dueIso ? Date.parse(dueIso) : NaN;
    if (!Number.isFinite(due)) return 'Overdue';
    return `+${Math.max(1, Math.floor((now - due) / DAY_MS))}d`;
}

/** A list whose scan ran out before it could tell whether more rows follow. */
export const COULD_NOT_TELL_MORE = 'Could not tell if there are more';
