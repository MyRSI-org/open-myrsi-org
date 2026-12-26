import type { CaseListRow, CaseRegisterEntry } from '../../../../lib/peopleOpsReads';

/**
 * The Casework register's header facts, pure: over the unfaceted open register's first page, never more than the page
 * can vouch for. The open count is exact when the page is the whole register, else a floor ("25+ open"); the overdue
 * count only when the page is the whole register and every row on it was readable (a withheld row's due date is not
 * this viewer's to count).
 */
export type CaseworkFact = string | { readonly text: string; readonly tone: 'risk' };

export const isReadableCase = (e: CaseRegisterEntry): e is CaseListRow => !e.withheld;

export function caseworkFacts(rows: readonly CaseRegisterEntry[], more: boolean): CaseworkFact[] {
    const facts: CaseworkFact[] = [`${rows.length.toLocaleString('en-GB')}${more ? '+' : ''} open`];
    const overdue = rows.filter((r) => isReadableCase(r) && r.overdue).length;
    if (!more && rows.every(isReadableCase) && overdue > 0) facts.push({ text: `${overdue.toLocaleString('en-GB')} overdue`, tone: 'risk' });
    return facts;
}
