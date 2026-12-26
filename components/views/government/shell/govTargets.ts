import type { GovernmentPage, GovernmentRecord } from '../../../../lib/addressable';
import type { GovDecided, GovOwedVote } from '../../../../lib/governmentReads';

/**
 * Where a Government row opens: one record address per kind, shared by the Overview, the office record and the home strip,
 * so a row and a notice about one record open the same page. Pure: no React.
 */
export interface GovTarget {
    page: GovernmentPage;
    record: GovernmentRecord | null;
}

/** A bill's page: the Statute book once it passed (and what became of it), else Bills (they never list the same bill). */
const STATUTE_WORDS: ReadonlySet<string> = new Set(['Passed', 'Repealed', 'Amended']);

export const electionTarget = (id: number): GovTarget => ({ page: 'elections', record: { kind: 'election', id: String(id) } });
export const billTarget = (id: number, status?: string | null): GovTarget =>
    ({ page: status && STATUTE_WORDS.has(status) ? 'statute' : 'bills', record: { kind: 'bill', id: String(id) } });
export const motionTarget = (id: number): GovTarget => ({ page: 'motions', record: { kind: 'motion', id: String(id) } });
/** An order in force opens on In force; a revoked or expired one on All orders. */
export const orderTarget = (id: string, inForce = true): GovTarget => ({ page: inForce ? 'orders' : 'all-orders', record: { kind: 'order', id } });
export const officeTarget = (id: number): GovTarget => ({ page: 'overview', record: { kind: 'office', id: String(id) } });
/** A court case and a judgment, each on its own page (lib/governmentLinks.ts caseLink / judgmentLink). */
export const caseTarget = (id: string): GovTarget => ({ page: 'cases', record: { kind: 'case', id } });
export const judgmentTarget = (id: string): GovTarget => ({ page: 'judgments', record: { kind: 'judgment', id } });

/** A decision's record. */
export function decidedTarget(d: Pick<GovDecided, 'kind' | 'id' | 'outcome'>): GovTarget | null {
    if (d.kind === 'order') return typeof d.id === 'string' ? orderTarget(d.id, d.outcome !== 'Revoked') : null;
    const id = typeof d.id === 'number' ? d.id : Number(d.id);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    if (d.kind === 'election') return electionTarget(id);
    if (d.kind === 'bill') return billTarget(id, d.outcome);
    return motionTarget(id);
}

/** An owed vote's record (its booth or its division). */
export function owedTarget(v: Pick<GovOwedVote, 'kind' | 'id'>): GovTarget {
    if (v.kind === 'election') return electionTarget(v.id);
    if (v.kind === 'bill') return billTarget(v.id, 'Voting');
    return motionTarget(v.id);
}

export type DecidedTone = 'ok' | 'risk' | 'mute';

/** A decision in words ("passed", "vetoed") and the hue of its outcome: passed ok, defeated risk, a change to an act quiet. */
export function decidedWords(d: Pick<GovDecided, 'kind' | 'outcome'>): { verb: string; tone: DecidedTone } {
    switch (d.outcome) {
        case 'Concluded': return { verb: 'certified', tone: 'ok' };
        case 'Void': return { verb: 'voided', tone: 'risk' };
        case 'Passed': return { verb: 'passed', tone: 'ok' };
        case 'Failed': return { verb: 'failed', tone: 'risk' };
        case 'Vetoed': return { verb: 'vetoed', tone: 'risk' };
        case 'Repealed': return { verb: 'repealed', tone: 'mute' };
        case 'Amended': return { verb: 'amended', tone: 'mute' };
        case 'Issued': return { verb: 'issued', tone: 'ok' };
        case 'Revoked': return { verb: 'revoked', tone: 'risk' };
        default: return { verb: d.outcome.toLowerCase(), tone: 'mute' };
    }
}

/** What each kind of decision is called beside its title when the title does not say ("Order", "Election"). */
export const DECIDED_KIND_WORD: Readonly<Record<GovDecided['kind'], string>> = Object.freeze({
    election: 'Election', bill: 'Bill', motion: 'Motion', order: 'Order',
});

/**
 * A decision as one line, the Overview's and the home strip's. A title reads before its verb ("Fuel Act passed"); one worded
 * as a sentence (a motion's "That the quarter budget is approved.") leads with its kind instead, so a verb never trails a
 * full stop ("Motion passed: That the quarter budget is approved"); a question or an exclamation keeps its own mark there
 * ("Motion passed: Shall the fleet disband?"). No title: the kind alone ("Order revoked").
 */
export function decidedLine(d: Pick<GovDecided, 'kind' | 'title' | 'outcome'>): string {
    const verb = decidedWords(d).verb;
    const raw = (d.title ?? '').trim();
    const title = raw.replace(/[.!?]+$/, '').trim();
    if (!title) return `${DECIDED_KIND_WORD[d.kind]} ${verb}`;
    if (/[.!?]$/.test(raw) || /^that\s/i.test(raw)) return `${DECIDED_KIND_WORD[d.kind]} ${verb}: ${raw.replace(/\.+$/, '').trim()}`;
    return `${title} ${verb}`;
}
