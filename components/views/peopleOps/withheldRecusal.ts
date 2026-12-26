import { CASE_KINDS, type CaseKind } from '../../../lib/peopleOps';
import type { WithheldRecusal } from '../../../lib/peopleOpsReads';
import { RECUSED_WHY, recusedWhyWords, type RecusedWhy } from '../../../lib/recusalWords';
import { caseKindWord, caseStageWords } from './peopleOpsWords';

/**
 * Who hidden, why shown: what a withheld row carries for the ONE viewer the override would lift (`recusal`,
 * lib/peopleOpsReads.ts), landed through an allowlist like the rest of the row, and its words. Its presence is the
 * Override offer; absent, the row is the plain withheld row (place, tier, age) and nothing here is drawn. Never a name, a
 * member, a unit or the case id: the server sends none, and nothing here would draw one if it arrived.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The reason keys, each once and in the order sent; an unknown key is dropped. Empty means not a reason at all. */
export function landRecusedWhy(raw: unknown): RecusedWhy[] {
    if (!Array.isArray(raw)) return [];
    const out: RecusedWhy[] = [];
    for (const k of raw) {
        if (typeof k === 'string' && (RECUSED_WHY as readonly string[]).includes(k) && !out.includes(k as RecusedWhy)) out.push(k as RecusedWhy);
    }
    return out;
}

/** A withheld case row's `recusal`, landed; null (the plain row) for anything that is not one. */
export function landWithheldRecusal(raw: unknown): WithheldRecusal | null {
    if (!isObj(raw) || !(CASE_KINDS as readonly unknown[]).includes(raw.kind)) return null;
    const why = landRecusedWhy(raw.why);
    if (why.length === 0) return null;
    return {
        kind: raw.kind as CaseKind,
        ladderStage: typeof raw.ladderStage === 'string' ? raw.ladderStage : null,
        referred: raw.referred === true,
        why,
    };
}

/** A withheld interview row's `recusal` (why alone), landed; null for anything that is not one. */
export function landInterviewRecusal(raw: unknown): { why: RecusedWhy[] } | null {
    if (!isObj(raw)) return null;
    const why = landRecusedWhy(raw.why);
    return why.length === 0 ? null : { why };
}

/** The kind as the rows say it. */
export const recusalKindWord = (r: WithheldRecusal): string => caseKindWord(r.kind);

/** The stage as a readable row of the same case says it (caseStageWords reads no other outcome than a referral). */
export const recusalStageWords = (r: WithheldRecusal): string =>
    caseStageWords({ kind: r.kind, ladderStage: r.ladderStage, outcome: r.referred ? 'referred_command' : null });

/** Why, in member words: the first reason (the row's line has room for one; the file lists them all). */
export const recusalReasonWords = (why: readonly RecusedWhy[]): string => recusedWhyWords(why[0] ?? 'other');
