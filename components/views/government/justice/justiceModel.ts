import { CASE_STAGES, isCaseKind, isCasePart, isCaseStage, isCaseSubject, isJudgmentListFinding, isJusticeUuid } from '../../../../lib/justiceReads';
import type {
    CasePart, CaseStage, GovCaseRecord, GovCaseRow, GovCaseSubject, GovJudgmentRecord, GovJudgmentRow, GovMyCaseRow, JudgmentListFinding,
} from '../../../../lib/justiceReads';
import type { JusticeCaseKind, StatementRole } from '../../../../lib/justice';
import type { GovPerson } from '../../../../lib/governmentReads';
import type { GovernmentUpdateDetail } from '../../../../lib/governmentRealtime';
import type { MemberChipData } from '../../../../types';
import type { ChipTone } from '../../../shared/ui';
import { electionTarget, officeTarget, orderTarget, type GovTarget } from '../shell/govTargets';

/**
 * Pure: no React. A list page or a record lands only when it has the shape the screen reads: anything else is "could not
 * be read", never a partial list or a guessed field. These words are theirs to refine.
 */

export const KIND_WORDS: Readonly<Record<JusticeCaseKind, string>> = Object.freeze({
    contested_conduct: 'Contested conduct',
    member_dispute: 'Member dispute',
    order_or_election: 'Order or election challenge',
    office_removal: 'Removal from office',
});

export const STAGE_WORDS: Readonly<Record<CaseStage, string>> = Object.freeze({
    hearing: 'Hearing',
    decided: 'Decided',
    concluded: 'Concluded',
    lapsed: 'Lapsed',
    ended: 'Withdrawn or ended',
});

export const FINDING_WORDS: Readonly<Record<JudgmentListFinding, string>> = Object.freeze({
    not_proven: 'Not proven',
    proven: 'Proven',
    proven_no_sanction: 'Proven, no sanction',
    lapsed: 'Lapsed',
});

/** A statement's role chip, in the hearing's words. */
export const ROLE_WORDS: Readonly<Record<StatementRole, string>> = Object.freeze({
    case: 'Putting the case',
    member: 'The member',
    advocate: 'The Advocate',
    called: 'Called to speak',
    reply: 'Reply',
    bench: 'The bench',
    answer: 'The answer',
    proceed: 'The bench proceeded',
});
/** The viewer's own part on a row of Your cases, in the hearing's words. */
export const CASE_PART_WORDS: Readonly<Record<CasePart, string>> = Object.freeze({
    accused: 'Accused',
    respondent: 'Respondent',
    other_party: 'Other party',
    advocate: 'Advocate',
    called: 'Called to speak',
    bench: 'Bench',
    putter: 'Putting the case',
    referrer: 'Referred by you',
});

/** The member's own side of a hearing: their answer, and their Advocate speaking for them. */
export const MEMBER_SIDE: ReadonlySet<StatementRole> = new Set<StatementRole>(['member', 'advocate']);

/** Justice's relay for a list: either list re-reads page 1 on either kind (an entry moves a case's stage; an answer moves
 *  a judgment's), with an id or none (a closed hearing's carries none). */
export const justiceListRelayed = (d: GovernmentUpdateDetail): boolean => !d.kind || d.kind === 'case' || d.kind === 'judgment';

/** What a challenge or a removal is about, in words: the order (its number, then its title), the election, the office. */
export function subjectWords(s: GovCaseSubject): string {
    if (s.kind === 'order') return s.number ? `${s.number} · ${s.title}` : s.title;
    if (s.kind === 'election') return s.title;
    return s.office.abolished ? `${s.office.name} (abolished)` : s.office.name;
}

/** The subject's label beside it (24s's mono provenance line). */
export const SUBJECT_LABEL: Readonly<Record<GovCaseSubject['kind'], string>> = Object.freeze({
    order: 'The order', election: 'The election', office: 'The office',
});

/** Where a case's subject opens: the order (on All orders, since a judgment may have revoked it), the election, the office. */
export function subjectTarget(s: GovCaseSubject): GovTarget {
    if (s.kind === 'order') return orderTarget(s.id, false);
    if (s.kind === 'election') return electionTarget(s.id);
    return officeTarget(s.office.id);
}

export const caseTitle = (ref: string): string => `Case ${ref}`;
export const judgmentTitle = (ref: string): string => `Judgment ${ref}`;

/** A person as the kit MemberChip takes them (the read's GovPerson: id, name, avatar). */
export const chipOf = (p: GovPerson | null | undefined): MemberChipData | null =>
    p ? { id: p.id, name: p.name, avatarUrl: p.avatarUrl } : null;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isPerson = (v: unknown): boolean => v === null || (isObj(v) && Number.isSafeInteger(v.id) && isStr(v.name));
/** What a challenge or a removal is about: none, or the shape the screens draw. */
const isSubjectOrNone = (v: unknown): boolean => v === null || v === undefined || isCaseSubject(v);

function isCaseRow(v: unknown): v is GovCaseRow {
    return isObj(v) && isJusticeUuid(v.id) && isStr(v.ref) && isCaseKind(v.kind) && isCaseStage(v.stage) && isStr(v.openedAt)
        && isPerson(v.accused ?? null) && isPerson(v.otherParty ?? null) && isSubjectOrNone(v.subject);
}
function isJudgmentRow(v: unknown): v is GovJudgmentRow {
    return isObj(v) && isJusticeUuid(v.id) && isStr(v.ref) && isCaseKind(v.kind) && isJudgmentListFinding(v.finding) && isStr(v.enteredAt)
        && isPerson(v.accused ?? null) && isPerson(v.otherParty ?? null);
}

export interface JusticePage<R> { rows: R[]; next: string | null }

function landPage<R>(raw: unknown, rowsKey: string, nextKey: string, isRow: (v: unknown) => v is R): JusticePage<R> | null {
    if (!isObj(raw)) return null;
    const rows = raw[rowsKey];
    if (!Array.isArray(rows) || !rows.every(isRow)) return null;
    const next = raw[nextKey];
    if (next !== null && next !== undefined && !isStr(next)) return null;
    return { rows: rows as R[], next: isStr(next) && next !== '' ? next : null };
}

/** One page of `gov_cases`, or null when it does not have the shape the list reads. */
export const landCasesPage = (raw: unknown): JusticePage<GovCaseRow> | null => landPage(raw, 'govCases', 'govCasesNext', isCaseRow);
/** One page of `gov_judgments`, or null. */
export const landJudgmentsPage = (raw: unknown): JusticePage<GovJudgmentRow> | null => landPage(raw, 'govJudgments', 'govJudgmentsNext', isJudgmentRow);

function isMyCaseRow(v: unknown): v is GovMyCaseRow {
    return isObj(v) && isJusticeUuid(v.id) && isStr(v.ref) && isCaseKind(v.kind) && isCaseStage(v.stage) && typeof v.yourTurn === 'boolean'
        && isCasePart(v.part) && isStr(v.openedAt) && isSubjectOrNone(v.subject);
}
/** One page of `gov_my_cases` (Your cases, the member's own record), or null. */
export const landMyCasesPage = (raw: unknown): JusticePage<GovMyCaseRow> | null => landPage(raw, 'govMyCases', 'govMyCasesNext', isMyCaseRow);
/** `gov_my_cases&after=…`: the read's page size is its own. */
export const myCasesQuery = (after: string | null): string => (after ? `gov_my_cases&after=${encodeURIComponent(after)}` : 'gov_my_cases');

/** A stage's chip hue: an open hearing in warn (24s), a decision with its actions open in accent, the ends quiet. */
export const STAGE_TONE: Readonly<Record<CaseStage, ChipTone>> = Object.freeze({ hearing: 'warn', decided: 'accent', concluded: 'ok', lapsed: 'neutral', ended: 'neutral' });

/** What the court cannot stop, said once at the foot of Cases and of the mode setting. */
export const SHOW_TRIAL_WORDS = 'Publicity and one appeal are the only real checks against a show trial. Recusal is enforced, but nothing here stops a leadership referring a critic to a bench it appointed.';

/** Cases' filter: the search, the stage partition ('all' or one stage) and the Kind facet. */
export interface CasesFilter { q: string; stage: CaseStage | 'all'; kind: JusticeCaseKind | null }
export const NO_CASES_FILTER: CasesFilter = Object.freeze({ q: '', stage: 'all', kind: null });
export const isCasesFiltered = (f: CasesFilter): boolean => f.q.trim() !== '' || f.stage !== 'all' || f.kind !== null;

/** `gov_cases&limit=…&after=…&q=…&stage=…&kind=…`. */
export function casesQuery(f: CasesFilter, size: number, after: string | null): string {
    const p = new URLSearchParams();
    p.set('limit', String(size));
    if (after) p.set('after', after);
    const q = f.q.trim();
    if (q) p.set('q', q);
    if (f.stage !== 'all') p.set('stage', f.stage);
    if (f.kind) p.set('kind', f.kind);
    return `gov_cases&${p.toString()}`;
}

/**
 * The partition's exact counts (the search and kind applied, not the stage), or null when the page did not carry them
 * whole: a stage with no number is never drawn as 0.
 */
export function landCaseCounts(raw: unknown): Record<CaseStage, number> | null {
    if (!isObj(raw) || !isObj(raw.govCasesCounts)) return null;
    const c = raw.govCasesCounts;
    const out = {} as Record<CaseStage, number>;
    for (const s of CASE_STAGES) {
        const n = c[s];
        if (!Number.isSafeInteger(n) || (n as number) < 0) return null;
        out[s] = n as number;
    }
    return out;
}


/** `gov_case?id=`, landed only when it is THE case asked for, with the parts the record draws. */
export function landCaseRecord(raw: unknown, id: string): GovCaseRecord | null {
    if (!isObj(raw) || !isObj(raw.case)) return null;
    const c = raw.case;
    if (c.id !== id || !isStr(c.ref) || !isCaseKind(c.kind) || !isCaseStage(c.stage) || !isStr(c.allegation) || !isSubjectOrNone(c.subject)) return null;
    if (!Array.isArray(raw.statements) || !Array.isArray(raw.bench) || !Array.isArray(raw.draws)) return null;
    if (!raw.statements.every((s) => isObj(s) && isStr(s.id) && isStr(s.role) && isStr(s.body) && isStr(s.createdAt) && isPerson(s.author ?? null))) return null;
    if (!raw.bench.every((b) => isObj(b) && isPerson(b.person ?? null))) return null;
    if (!raw.draws.every((d) => isObj(d) && Number.isSafeInteger(d.drawNo) && Number.isSafeInteger(d.eligibleCount))) return null;
    if (raw.turn !== null && raw.turn !== undefined && !(isObj(raw.turn) && isStr(raw.turn.awaiting))) return null;
    return raw as unknown as GovCaseRecord;
}

/** `gov_judgment?id=`, landed only when it is THE judgment asked for. */
export function landJudgmentRecord(raw: unknown, id: string): GovJudgmentRecord | null {
    if (!isObj(raw) || !isObj(raw.judgment)) return null;
    const j = raw.judgment;
    if (j.id !== id || !isStr(j.ref) || !isCaseKind(j.kind) || !isJudgmentListFinding(j.finding) || !isStr(j.enteredAt)) return null;
    if (j.body !== null && j.body !== undefined && !isStr(j.body)) return null;
    return raw as unknown as GovJudgmentRecord;
}

/** The newest draw's count of judges who could sit; null when there is no draw. */
export function latestEligibleCount(record: Pick<GovCaseRecord, 'draws'>): number | null {
    let best: { drawNo: number; eligibleCount: number } | null = null;
    for (const d of record.draws) if (!best || d.drawNo > best.drawNo) best = d;
    return best ? best.eligibleCount : null;
}
