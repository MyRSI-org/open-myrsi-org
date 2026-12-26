import { ACADEMY_DELIVERIES } from '../../../../lib/academy';
import { YOUTUBE_EMBED_HOST, isAllowedIframeSrc } from '../../../../lib/embedHosts';
import type { AcademyAct, AcademyBlock, AcademyEnrolmentRecord, AcademyPerson, AcademyVerdictLine } from '../../../../lib/academyReads';
import { judgedTrackWords, readTrackWords } from '../../../shared/ui/surface/academyMeasure';
import { isListMeta, isPerson } from '../learning/learningModel';

/**
 * The player, the pure half: the enrolment landed in its own shape, whose it is, the two tracks counted apart, the ending
 * ladder's three steps named (you read it, an instructor judges it, a Learning Manager certifies it), and the lesson's
 * video as an allowlisted embed. No React.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isMinutes = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
const isRef = (v: unknown): v is { id: number; name: string } => isObj(v) && isId(v.id) && isStr(v.name);
/** A signed act (who and when), or none. The training record lands its acts with it. */
export const isAct = (v: unknown): v is AcademyAct | null => v === null || (isObj(v) && (v.by === null || isPerson(v.by)) && isStr(v.at));
const VERDICTS = [null, 'competent', 'not_yet_competent'];

/** One competency's verdict line (the player's and the training record's). */
export function isVerdictLine(v: unknown): v is AcademyVerdictLine {
    return isObj(v) && isId(v.outcomeId) && isStr(v.title) && typeof v.required === 'boolean' && VERDICTS.includes(v.verdict as string | null)
        && (v.assessor === null || isPerson(v.assessor)) && isStrOrNull(v.at ?? null) && isStrOrNull(v.note ?? null);
}
function isIssuers(v: unknown): v is AcademyBlock<{ people: AcademyPerson[]; more: boolean }> {
    if (!isObj(v)) return false;
    if (v.state === 'unavailable') return true;
    return v.state === 'ok' && isObj(v.data) && Array.isArray(v.data.people) && v.data.people.every(isPerson) && typeof v.data.more === 'boolean';
}
function isMine(v: unknown): v is NonNullable<AcademyEnrolmentRecord['mine']> {
    return isObj(v) && Array.isArray(v.notes) && v.notes.every((n) => isObj(n) && isId(n.lessonId) && isStr(n.body) && isStr(n.updatedAt))
        && Array.isArray(v.told) && v.told.every((t) => isObj(t) && typeof t.id === 'number' && isStr(t.type) && isStr(t.title) && isStr(t.at))
        && isListMeta(v.toldMeta);
}

/** `academy_enrolment`'s answer; null when it is not the record (a failed read, never an empty player). */
export function landEnrolment(raw: unknown): AcademyEnrolmentRecord | null {
    const e = isObj(raw) ? raw.academyEnrolment : null;
    if (!isObj(e)) return null;
    const c = e.course;
    const r = e.run;
    if (!isStr(e.id) || !isStr(e.status) || !isStr(e.source) || !isStr(e.enrolledAt) || !isPerson(e.learner)) return null;
    if (!isObj(c) || !isStr(c.id) || !isStr(c.title) || !(ACADEMY_DELIVERIES as readonly unknown[]).includes(c.delivery) || !(c.certificate === null || isRef(c.certificate))) return null;
    if (!isObj(r) || !isStr(r.id) || !isStr(r.title) || !isStr(r.status) || typeof r.isImplicit !== 'boolean' || !isStrOrNull(r.startsAt ?? null) || !isStrOrNull(r.endsAt ?? null)) return null;
    if (!Array.isArray(e.lessons) || !e.lessons.every((l) => isObj(l) && isId(l.moduleId) && isStr(l.moduleTitle) && isId(l.id) && isStr(l.title)
        && isMinutes(l.minutes ?? null) && isMinutes(l.requiredMinutes ?? null) && isStrOrNull(l.tickedAt ?? null) && isStrOrNull(l.content ?? null) && isStrOrNull(l.videoUrl ?? null))) return null;
    if (!Array.isArray(e.competencies) || !e.competencies.every(isVerdictLine)) return null;
    if (!isAct(e.recommended ?? null) || !isAct(e.completed ?? null) || !isAct(e.awarded ?? null)) return null;
    const na = e.notAwarded ?? null;
    if (na !== null && !(isObj(na) && isIssuers(na.issuers))) return null;
    if (e.mine !== undefined && !isMine(e.mine)) return null;
    const lessons = (e.lessons as Array<Record<string, unknown>>).map((l) => ({
        moduleId: l.moduleId as number, moduleTitle: l.moduleTitle as string, id: l.id as number, title: l.title as string,
        minutes: (l.minutes ?? null) as number | null, requiredMinutes: (l.requiredMinutes ?? null) as number | null, tickedAt: (l.tickedAt ?? null) as string | null,
        content: (l.content ?? null) as string | null, videoUrl: (l.videoUrl ?? null) as string | null,
    }));
    const record: AcademyEnrolmentRecord = {
        id: e.id, status: e.status, source: e.source, enrolledAt: e.enrolledAt, learner: e.learner,
        course: { id: c.id, title: c.title, delivery: c.delivery as AcademyEnrolmentRecord['course']['delivery'], certificate: (c.certificate ?? null) as AcademyEnrolmentRecord['course']['certificate'] },
        run: { id: r.id, title: r.title, status: r.status, isImplicit: r.isImplicit, startsAt: (r.startsAt ?? null) as string | null, endsAt: (r.endsAt ?? null) as string | null },
        answer: (e.answer === 'yes' || e.answer === 'no' ? e.answer : null),
        attendance: (isStr(e.attendance) ? e.attendance : null) as AcademyEnrolmentRecord['attendance'],
        presentMinutes: typeof e.presentMinutes === 'number' ? e.presentMinutes : null,
        lessons, competencies: e.competencies,
        recommended: (e.recommended ?? null) as AcademyAct | null, completed: (e.completed ?? null) as AcademyAct | null, awarded: (e.awarded ?? null) as AcademyAct | null,
        notAwarded: na as AcademyEnrolmentRecord['notAwarded'],
    };
    if (e.mine !== undefined) record.mine = e.mine as AcademyEnrolmentRecord['mine'];
    return record;
}

// ── Whose it is, and what it counts ──────────────────────────────────────────────────────────────────────────────

/** Your own enrolment: you are its learner AND the server answered your side of it. Reading 14: the told list only here. */
export const isOwnEnrolment = (e: AcademyEnrolmentRecord, viewerId: number | null | undefined): boolean =>
    viewerId != null && e.learner.id === viewerId && e.mine !== undefined;

/** Lessons and ticks go on while the enrolment is live (neither finished nor withdrawn). */
export const isLive = (e: AcademyEnrolmentRecord): boolean => e.status === 'enrolled' || e.status === 'in_progress';

/** The two tracks, apart: lessons ticked of the lessons; competencies with a verdict of either word, of them all. */
export function tracksOf(e: AcademyEnrolmentRecord): { read: { done: number; total: number }; judged: { done: number; total: number } } {
    return {
        read: { done: e.lessons.filter((l) => l.tickedAt !== null).length, total: e.lessons.length },
        judged: { done: e.competencies.filter((c) => c.verdict !== null).length, total: e.competencies.length },
    };
}

/** The first lesson not ticked, in outline order, else the first lesson; null for a course with none. */
export function resumeLessonId(e: AcademyEnrolmentRecord): number | null {
    return e.lessons.find((l) => l.tickedAt === null)?.id ?? e.lessons[0]?.id ?? null;
}

/** The lesson after this one that is not ticked, else simply the next one; null at the end. */
export function nextLessonId(e: AcademyEnrolmentRecord, fromId: number): number | null {
    const at = e.lessons.findIndex((l) => l.id === fromId);
    if (at < 0) return null;
    const rest = e.lessons.slice(at + 1);
    return rest.find((l) => l.tickedAt === null)?.id ?? rest[0]?.id ?? null;
}

// ── How this ends (13a's three acts) ────────────────────────────────────────────────────────────────────────────

export type StepState = 'done' | 'now' | 'waiting' | 'warn';
export interface LadderStep {
    key: 'read' | 'judged' | 'certified';
    label: string;
    state: StepState;
    words: string;
    /** Who signed this step and when. */
    act?: AcademyAct | null;
    /** A NOT AWARDED completion: who can issue the certificate (or Unavailable). */
    issuers?: AcademyBlock<{ people: AcademyPerson[]; more: boolean }>;
}

/** The three steps, each named with whose it is and where it stands; never one bar's 100%. */
export function endingLadder(e: AcademyEnrolmentRecord): LadderStep[] {
    const t = tracksOf(e);
    const cert = e.course.certificate;
    const notYet = e.competencies.filter((c) => c.verdict === 'not_yet_competent').length;
    const required = e.competencies.filter((c) => c.required).length;
    const outstanding = e.competencies.filter((c) => c.required && c.verdict !== 'competent').length;
    const read: LadderStep = {
        key: 'read', label: 'You work through the lessons',
        state: t.read.total === 0 || t.read.done >= t.read.total ? 'done' : 'now',
        words: readTrackWords(t.read.done, t.read.total),
    };
    const judged: LadderStep = {
        key: 'judged', label: 'An instructor judges the competencies',
        state: t.judged.total === 0 || (outstanding === 0 && (required > 0 || t.judged.done === t.judged.total)) ? 'done'
            : notYet > 0 ? 'warn' : t.judged.done > 0 ? 'now' : 'waiting',
        words: notYet > 0
            ? `${judgedTrackWords(t.judged.done, t.judged.total)} · ${notYet.toLocaleString('en-GB')} not yet`
            : judgedTrackWords(t.judged.done, t.judged.total),
    };
    let certified: LadderStep;
    if (e.awarded) {
        certified = { key: 'certified', label: 'A Learning Manager certifies you', state: 'done', words: cert ? `${cert.name} is on your record` : 'Certified', act: e.awarded };
    } else if (e.status === 'completed' && e.notAwarded) {
        certified = { key: 'certified', label: 'A Learning Manager certifies you', state: 'warn', words: 'Completed, not awarded', act: e.completed, issuers: e.notAwarded.issuers };
    } else if (e.status === 'completed') {
        certified = { key: 'certified', label: cert ? 'A Learning Manager certifies you' : 'A Learning Manager signs it off', state: 'done', words: 'Completed', act: e.completed };
    } else if (e.recommended) {
        certified = { key: 'certified', label: cert ? 'A Learning Manager certifies you' : 'A Learning Manager signs it off', state: 'now', words: 'Recommended, with a Learning Manager', act: e.recommended };
    } else {
        certified = { key: 'certified', label: cert ? 'A Learning Manager certifies you' : 'A Learning Manager signs it off', state: 'waiting', words: cert ? `That puts ${cert.name} on your record` : 'Not yet' };
    }
    return [read, judged, certified];
}

// ── The lesson's video ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * A YouTube or Vimeo watch link as an embed the frame allowlist takes (CSP frame-src), else null: never an arbitrary frame.
 * YouTube plays from its no-cookie host, the one the Wiki's embeds use (`YOUTUBE_EMBED_HOST`).
 */
export function embedUrlOf(raw: string | null | undefined): string | null {
    if (!raw) return null;
    let url: URL;
    try { url = new URL(raw); } catch { return null; }
    const host = url.hostname.toLowerCase();
    let embed: string | null = null;
    if (host === 'youtu.be') {
        const id = url.pathname.slice(1).split('/')[0];
        if (id) embed = `https://${YOUTUBE_EMBED_HOST}/embed/${encodeURIComponent(id)}`;
    } else if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
        const id = url.searchParams.get('v') || (url.pathname.startsWith('/embed/') ? url.pathname.slice('/embed/'.length) : '');
        if (id) embed = `https://${YOUTUBE_EMBED_HOST}/embed/${encodeURIComponent(id)}`;
    } else if (host === 'vimeo.com' || host.endsWith('.vimeo.com')) {
        const id = url.pathname.split('/').filter(Boolean)[0];
        if (id && /^\d+$/.test(id)) embed = `https://player.vimeo.com/video/${encodeURIComponent(id)}`;
    }
    return embed && isAllowedIframeSrc(embed) ? embed : null;
}

/** Before the click: what withdrawing keeps and what it drops. */
export const WITHDRAW_WORDS = 'Rejoining this run, or a self-paced course, keeps your ticks and your record: what you finished and how you were marked.';
