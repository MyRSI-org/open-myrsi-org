import { ACADEMY_ATTENDANCE, ATTENDANCE_WORDS, minutesWords, type AcademyAttendance } from '../../../../lib/academy';
import type { AcademyAct, AcademyPerson, AcademyTranscript, AcademyTranscriptEnrolment, AcademyVerdictLine } from '../../../../lib/academyReads';
import { isPerson } from '../learning/learningModel';
import { isAct, isVerdictLine } from '../player/playerModel';

/**
 * The training record, the pure half: `academy_transcript` landed in its own shape, and each enrolment's attributed lines
 * in the order they happened: attendance, each verdict, the recommendation, the award.
 *
 * The record says only what the reader sent. Attendance is a line only where the reader put one; nothing is counted or
 * inferred in the browser. A withdrawn enrolment carries no verdicts and its line says Withdrawn; the reader sends no
 * date for it, so none is drawn. No React.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isMinutes = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
const CURRENCIES = ['no_interval', 'current', 'due_soon', 'stale'];

const isMark = (v: unknown): v is AcademyAttendance | null => v === null || (ACADEMY_ATTENDANCE as readonly unknown[]).includes(v);

function isCertificate(v: unknown): v is AcademyTranscript['certificates'][number] {
    return isObj(v) && isObj(v.certificate) && isId(v.certificate.id) && isStr(v.certificate.name) && isStr(v.awardedAt)
        && isStrOrNull(v.reviewedAt ?? null) && CURRENCIES.includes(v.currency as string) && isStrOrNull(v.dueAt ?? null)
        && (v.awardedBy === null || isPerson(v.awardedBy)) && (v.announcedAt === undefined || isStrOrNull(v.announcedAt));
}
function isWithdrawnCertificate(v: unknown): v is AcademyTranscript['withdrawnCertificates'][number] {
    return isObj(v) && isStr(v.name) && isStr(v.at) && (v.by === null || isPerson(v.by));
}
function isAttendance(v: unknown): v is NonNullable<AcademyTranscriptEnrolment['attendance']> {
    return isObj(v) && isMark(v.mark ?? null) && isMinutes(v.minutes ?? null) && isStrOrNull(v.at ?? null);
}
function isEnrolment(v: unknown): v is AcademyTranscriptEnrolment {
    return isObj(v) && isStr(v.enrollmentId) && isStr(v.courseId) && isStr(v.courseTitle) && isStr(v.sessionId) && isStr(v.runTitle)
        && typeof v.isImplicit === 'boolean' && isStr(v.status) && isStr(v.enrolledAt)
        && (v.attendance === undefined || isAttendance(v.attendance))
        && Array.isArray(v.verdicts) && v.verdicts.every(isVerdictLine)
        && isAct(v.recommended) && isAct(v.completed) && isAct(v.awarded);
}

/** `academy_transcript`'s answer in its shape; null when it is not (a failed read). */
export function landTranscript(raw: unknown): AcademyTranscript | null {
    const t = isObj(raw) ? raw.academyTranscript : null;
    if (!isObj(t) || !isPerson(t.member) || typeof t.attendanceEverywhere !== 'boolean') return null;
    if (!Array.isArray(t.certificates) || !t.certificates.every(isCertificate)) return null;
    if (!Array.isArray(t.withdrawnCertificates) || !t.withdrawnCertificates.every(isWithdrawnCertificate)) return null;
    if (!Array.isArray(t.enrolments) || !t.enrolments.every(isEnrolment)) return null;
    return t as unknown as AcademyTranscript;
}

/** One attributed line of an enrolment: what happened, when (null: the reader sent no time), and by whom. */
export interface RecordLine {
    key: string;
    kind: 'attendance' | 'verdict' | 'recommended' | 'completed' | 'awarded' | 'withdrawn';
    label: string;
    at: string | null;
    words: string;
    by: AcademyPerson | null;
    /** A verdict's note. */
    note?: string;
    /** A not yet with no note: assessed before notes were kept. */
    beforeNotes?: true;
}

const VERDICT_WORDS = { competent: 'Competent', not_yet_competent: 'Not yet' } as const;

/** The attendance line's words: the mark, and the minutes present beside a present or late one. */
export function attendanceLineWords(a: NonNullable<AcademyTranscriptEnrolment['attendance']>): string {
    if (a.mark === null) return 'Not marked';
    const mark = ATTENDANCE_WORDS[a.mark];
    return a.minutes !== null && (a.mark === 'present' || a.mark === 'late') ? `${mark} · present for ${minutesWords(a.minutes)}` : mark;
}

const actLine = (key: string, kind: RecordLine['kind'], label: string, act: AcademyAct, words: string): RecordLine =>
    ({ key, kind, label, at: act.at, words, by: act.by });

/**
 * Attendance only where the enrolment carries it; a verdict only where one was given; the award as Certified, or
 * Completed, not awarded; a completion signed apart from its award keeps its own line.
 */
export function enrolmentLines(e: AcademyTranscriptEnrolment): RecordLine[] {
    const lines: RecordLine[] = [];
    if (e.attendance) {
        lines.push({ key: 'attendance', kind: 'attendance', label: 'Attendance', at: e.attendance.at, words: attendanceLineWords(e.attendance), by: null });
    }
    for (const v of e.verdicts) {
        if (v.verdict === null) continue;
        const line: RecordLine = { key: `verdict-${v.outcomeId}`, kind: 'verdict', label: 'Verdict', at: v.at, words: `${VERDICT_WORDS[v.verdict]} · ${v.title}`, by: v.assessor };
        if (v.note) line.note = v.note;
        if (v.beforeNotes) line.beforeNotes = true;
        lines.push(line);
    }
    if (e.recommended) lines.push(actLine('recommended', 'recommended', 'Recommended', e.recommended, 'Recommended for certification'));
    const { completed, awarded } = e;
    if (completed && !awarded) lines.push(actLine('completed', 'completed', 'Completed', completed, 'Completed, not awarded'));
    if (completed && awarded && (completed.at !== awarded.at || (completed.by?.id ?? null) !== (awarded.by?.id ?? null))) {
        lines.push(actLine('completed', 'completed', 'Completed', completed, 'Completed'));
    }
    if (awarded) lines.push(actLine('awarded', 'awarded', 'Certified', awarded, 'Certified'));
    if (e.status === 'withdrawn') lines.push({ key: 'withdrawn', kind: 'withdrawn', label: 'Withdrawn', at: null, words: 'No verdicts while withdrawn', by: null });
    return lines;
}

/** The competencies on a live enrolment the reader sent without a verdict yet: named once, never a line each. */
export const notAssessed = (e: AcademyTranscriptEnrolment): AcademyVerdictLine[] => (e.status === 'withdrawn' ? [] : e.verdicts.filter((v) => v.verdict === null));

/** Where an enrolment stands, in words. */
export function enrolmentStatusWords(status: string): string {
    switch (status) {
        case 'enrolled': return 'Enrolled';
        case 'in_progress': return 'In progress';
        case 'completed': return 'Completed';
        case 'withdrawn': return 'Withdrawn';
        default: return 'On the course';
    }
}
