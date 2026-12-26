import type { AcademySignoff } from '../../../../lib/academyReads';
import { band, isListMeta, isPerson } from '../learning/learningModel';
import { isCheck } from '../workspace/workspaceModel';

/**
 * Sign-off, the pure half: `academy_signoff` landed band by band, what each certify sends for whoever is signing, and the
 * bulk's per-row answer in words. No React.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isCert = (v: unknown): boolean => isObj(v) && isId(v.id) && isStr(v.name);
const isAct = (v: unknown): boolean => isObj(v) && (v.by === null || isPerson(v.by)) && isStr(v.at);

type Curricula = Extract<AcademySignoff['curricula'], { state: 'ok' }>['data'];
type Recommended = Extract<AcademySignoff['recommended'], { state: 'ok' }>['data'];
type NotAwarded = Extract<AcademySignoff['notAwarded'], { state: 'ok' }>['data'];
export type RecommendedRow = Recommended['rows'][number];

const isCurricula = (v: unknown): v is Curricula => isObj(v) && isListMeta(v.meta) && Array.isArray(v.rows) && v.rows.every((r) => isObj(r)
    && isStr(r.courseId) && isStr(r.title) && isStr(r.submittedAt) && Array.isArray(r.authors) && r.authors.every(isPerson)
    && Array.isArray(r.checks) && r.checks.every(isCheck));
const isRecommended = (v: unknown): v is Recommended => isObj(v) && isListMeta(v.meta) && Array.isArray(v.rows) && v.rows.every((r) => isObj(r)
    && isStr(r.enrollmentId) && isPerson(r.learner) && isStr(r.courseId) && isStr(r.courseTitle) && isStr(r.sessionId) && isStr(r.runTitle)
    && isAct(r.recommended) && (r.certificate === null || isCert(r.certificate)));
const isNotAwarded = (v: unknown): v is NotAwarded => isObj(v) && typeof v.canAward === 'boolean' && Array.isArray(v.rows) && v.rows.every((r) => isObj(r)
    && isStr(r.enrollmentId) && isPerson(r.learner) && isStr(r.courseId) && isStr(r.courseTitle) && isCert(r.certificate)
    && (r.completed === null || isAct(r.completed)));
const isManagers = (v: unknown): v is { count: number } => isObj(v) && isCount(v.count);

/** `academy_signoff`'s answer, each band landed on its own; null when the answer is not the read at all. */
export function landSignoff(raw: unknown): AcademySignoff | null {
    const r = isObj(raw) ? raw.academySignoff : null;
    if (!isObj(r)) return null;
    return {
        curricula: band(r.curricula, isCurricula),
        recommended: band(r.recommended, isRecommended),
        notAwarded: band(r.notAwarded, isNotAwarded),
        managers: band(r.managers, isManagers),
    };
}

/**
 * Whether the viewer awards a certificate when they certify: the server's own answer (`canAward`, the not-awarded band)
 * when it was read, else their resolved permissions say (admin:award:certification, the gate both writers hold).
 */
export const awarderOf = (s: AcademySignoff, holdsAward: boolean): boolean => (s.notAwarded.state === 'ok' ? s.notAwarded.data.canAward : holdsAward);

/** One recommended learner's verb, and the `award` it sends: an awarder certifies and awards; anyone else completes it NOT AWARDED. */
export function certifyVerb(row: Pick<RecommendedRow, 'certificate'>, awarder: boolean): { label: string; award: boolean } {
    if (row.certificate === null) return { label: 'Certify', award: false };
    return awarder ? { label: 'Certify and award', award: true } : { label: 'Complete without awarding', award: false };
}

/** For a manager without the award: who can issue it, said where the row is. */
export const issuerWords = (certificate: string): string =>
    `Completes the course without ${certificate}. A member with Award Certification issues it.`;

/** The bulk verb: "Certify the 3 selected" for an awarder; anyone else completes without awarding. */
export function bulkWords(n: number, awarder: boolean): string {
    const count = n.toLocaleString('en-GB');
    return awarder ? `Certify the ${count} selected` : `Complete the ${count} selected without awarding`;
}

/** `certify_enrollments_bulk`'s answer: each row refused, in the server's words; null when it is not that shape. */
export function refusalsOf(raw: unknown): { completed: number; refused: Array<{ enrollmentId: string; words: string }> } | null {
    if (!isObj(raw) || !Array.isArray(raw.results) || !isCount(raw.completed)) return null;
    const refused: Array<{ enrollmentId: string; words: string }> = [];
    for (const r of raw.results) {
        if (!isObj(r) || !isStr(r.enrollmentId)) return null;
        if ('refused' in r) refused.push({ enrollmentId: r.enrollmentId, words: isStr(r.words) && r.words ? r.words : "Couldn't complete this one. Try again." });
    }
    return { completed: raw.completed, refused };
}

/** "2 curricula" / "1 curriculum"; a list that reached the reader's cap says "at least". */
export function countWords(n: number, one: string, many: string, saturated: boolean): string {
    return `${saturated ? 'At least ' : ''}${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
}
