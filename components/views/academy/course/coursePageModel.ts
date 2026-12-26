import { ACADEMY_DELIVERIES, courseDuration, type CourseDuration } from '../../../../lib/academy';
import type {
    AcademyBlock, AcademyCourseRecord, AcademyCourseYou, AcademyIntake, AcademyMeets, AcademyRemedy,
} from '../../../../lib/academyReads';
import type { PositionRequirement, RequirementGap } from '../../../../lib/structure/requirements';
import { serviceWords } from '../../peopleOps/openings/openingsModel';
import { durationShortWords, isPerson } from '../learning/learningModel';

/**
 * The course page, the pure half: the record landed in its own shape (a band that is not its shape is that band
 * Unavailable), the requirement lines, and what each intake offers the viewer. A requirement never takes a seat or an
 * ask away (the server's academyRequirementsAdvise): only who may take a seat (the course's access) and where the viewer
 * already stands decide the button. No React.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isMinutes = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
const isRef = (v: unknown): v is { id: number; name: string } => isObj(v) && isId(v.id) && isStr(v.name);

function band<T>(raw: unknown, shaped: (data: unknown) => data is T): AcademyBlock<T> {
    if (isObj(raw) && raw.state === 'ok' && shaped(raw.data)) return { state: 'ok', data: raw.data };
    return { state: 'unavailable' };
}

const DURATION_KINDS = ['summed', 'partial', 'unknown', 'no_lessons', 'assessment'];
function isDuration(v: unknown): v is CourseDuration {
    if (!isObj(v) || !DURATION_KINDS.includes(v.kind as string)) return false;
    if (v.kind === 'summed') return isCount(v.minutes);
    if (v.kind === 'partial') return isCount(v.minutes) && isCount(v.untimed);
    if (v.kind === 'unknown') return isCount(v.untimed);
    return true;
}
function isIntake(v: unknown): v is AcademyIntake {
    return isObj(v) && isStr(v.sessionId) && isStr(v.title) && isStrOrNull(v.startsAt ?? null) && isStrOrNull(v.endsAt ?? null)
        && isStrOrNull(v.location ?? null) && (v.seatsLeft === null || isCount(v.seatsLeft));
}
function isRequirement(v: unknown): v is PositionRequirement {
    if (!isObj(v)) return false;
    if (v.kind === 'certification') return isId(v.certificationId);
    if (v.kind === 'specialisation') return isId(v.specialisationId);
    if (v.kind === 'tenure_days') return isCount(v.days);
    return false;
}
function isMeets(v: unknown): v is AcademyMeets {
    return isObj(v) && isCount(v.met) && isCount(v.of) && Array.isArray(v.gaps) && v.gaps.every((g) => isObj(g) && isStr(g.kind));
}
export function isRemedy(v: unknown): v is AcademyRemedy {
    return isObj(v) && isId(v.certificationId) && isStr(v.courseId) && isStr(v.courseTitle) && (v.nextIntake === null || isIntake(v.nextIntake));
}
type AwardData = { certificate: { id: number; name: string }; holders: number; positions: Array<{ id: number; name: string }> } | null;
function isAward(v: unknown): v is AwardData {
    return v === null || (isObj(v) && isRef(v.certificate) && isCount(v.holders) && Array.isArray(v.positions) && v.positions.every(isRef));
}
type TaughtByData = AcademyCourseRecord['taughtBy'] extends AcademyBlock<infer T> ? T : never;
function isTaughtBy(v: unknown): v is TaughtByData {
    return Array.isArray(v) && v.every((t) => isObj(t) && isPerson(t.person) && isCount(t.runs) && isCount(t.certified));
}
function isYou(v: unknown): v is AcademyCourseYou {
    if (!isObj(v)) return false;
    const e = v.enrolment;
    if (e !== null && !(isObj(e) && isStr(e.id) && isStr(e.sessionId) && isStr(e.status))) return false;
    const s = v.selfPaced;
    if (s !== null && !(isObj(s) && isStr(s.sessionId))) return false;
    return Array.isArray(v.asked) && v.asked.every(isStr) && typeof v.watching === 'boolean';
}
function isOutline(v: unknown): v is AcademyCourseRecord['outline'] {
    return Array.isArray(v) && v.every((m) => isObj(m) && isId(m.id) && isStr(m.title) && Array.isArray(m.lessons)
        && m.lessons.every((l) => isObj(l) && isId(l.id) && isStr(l.title) && isMinutes(l.minutes ?? null) && isMinutes(l.requiredMinutes ?? null)));
}
function isCompetencies(v: unknown): v is AcademyCourseRecord['competencies'] {
    return Array.isArray(v) && v.every((c) => isObj(c) && isId(c.id) && isStr(c.title) && isStrOrNull(c.description ?? null) && typeof c.required === 'boolean');
}

/** `academy_course`'s answer: the record with each band landed on its own; null when it is not the record at all. */
/** The record's requirement names, kept only in their shape (else left out, and the lines say their plain words). */
function isRequirementNames(v: unknown): v is NonNullable<AcademyCourseRecord['requirements']['names']> {
    return isObj(v) && Array.isArray(v.certifications) && v.certifications.every(isRef) && Array.isArray(v.specialisations) && v.specialisations.every(isRef);
}

export function landCourse(raw: unknown): AcademyCourseRecord | null {
    const c = isObj(raw) ? raw.academyCourse : null;
    if (!isObj(c)) return null;
    const r = c.requirements;
    if (!isStr(c.id) || !isStr(c.title) || !isStr(c.status) || !(ACADEMY_DELIVERIES as readonly unknown[]).includes(c.delivery) || !isStr(c.access)
        || !isDuration(c.duration) || !isObj(r) || !(r.unit === null || isRef(r.unit)) || !(r.minRank === null || isRef(r.minRank))
        || !Array.isArray(r.items) || !r.items.every(isRequirement) || !Array.isArray(r.remedies) || !r.remedies.every(isRemedy)
        || !(r.meets === undefined || isMeets(r.meets)) || !Array.isArray(c.intakes) || !c.intakes.every(isIntake) || !isCount(c.intakesOpen)
        || !isOutline(c.outline) || !isCompetencies(c.competencies)) return null;
    const record: AcademyCourseRecord = {
        id: c.id, title: c.title, description: isStr(c.description) ? c.description : null, icon: isStr(c.icon) ? c.icon : null,
        imageUrl: isStr(c.imageUrl) ? c.imageUrl : null, status: c.status, delivery: c.delivery as AcademyCourseRecord['delivery'],
        access: c.access, duration: c.duration,
        award: band(c.award, isAward),
        requirements: {
            unit: r.unit as AcademyCourseRecord['requirements']['unit'], minRank: r.minRank as AcademyCourseRecord['requirements']['minRank'],
            items: r.items, remedies: r.remedies,
            ...(isRequirementNames(r.names) ? { names: r.names } : {}),
        },
        intakes: c.intakes, intakesOpen: c.intakesOpen, outline: c.outline, competencies: c.competencies,
        taughtBy: band(c.taughtBy, isTaughtBy),
        you: band(c.you, isYou),
    };
    if (r.meets !== undefined) record.requirements.meets = r.meets as AcademyMeets;
    return record;
}

// ── The requirement lines ───────────────────────────────────────────────────────────────────

export interface RequirementNames {
    certifications: ReadonlyMap<number, string>;
    specialisations: ReadonlyMap<number, string>;
}

export type Remedy =
    | { kind: 'course'; courseId: string; courseTitle: string; nextIntake: AcademyIntake | null }
    | { kind: 'words'; words: string };

export interface CourseRequirementLine {
    key: string;
    label: string;
    state: 'met' | 'short';
    remedy: Remedy | null;
}

const DAY_MS = 86_400_000;
const dayWords = (ms: number): string => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

function remedyOf(gap: RequirementGap, remedies: readonly AcademyRemedy[], now: number): Remedy | null {
    switch (gap.kind) {
        case 'certification': {
            if (gap.stale === true) return { kind: 'words', words: 'Needs review: an awarder can confirm you still hold it.' };
            const r = remedies.find((x) => x.certificationId === gap.certificationId);
            return r ? { kind: 'course', courseId: r.courseId, courseTitle: r.courseTitle, nextIntake: r.nextIntake } : { kind: 'words', words: 'No course awards it yet.' };
        }
        case 'rank': return { kind: 'words', words: 'Comes with promotion.' };
        case 'specialisation': return { kind: 'words', words: 'People Ops records it on your record.' };
        case 'tenure_days':
            return gap.served === null
                ? { kind: 'words', words: 'Your service start is not recorded.' }
                : { kind: 'words', words: `You reach it on ${dayWords(now + Math.max(gap.days - gap.served, 0) * DAY_MS)}.` };
        default: return null;
    }
}

/**
 * Each part of the course's bar by name, met or short, a shortfall with what would close it. None when the course asks
 * nothing (`meets` absent); the server's gaps say which part is short, never the client's guess.
 */
export function courseRequirementLines(record: AcademyCourseRecord, names: RequirementNames, now: number): CourseRequirementLine[] {
    const meets = record.requirements.meets;
    if (!meets) return [];
    const { unit, minRank, items, remedies } = record.requirements;
    const gapFor = (pred: (g: RequirementGap) => boolean) => meets.gaps.find(pred) ?? null;
    const line = (key: string, label: string, gap: RequirementGap | null): CourseRequirementLine => ({
        key, label, state: gap ? 'short' : 'met', remedy: gap ? remedyOf(gap, remedies, now) : null,
    });
    const lines: CourseRequirementLine[] = [];
    if (unit) lines.push(line(`unit-${unit.id}`, `In ${unit.name}`, gapFor((g) => g.kind === 'unit')));
    if (minRank) lines.push(line(`rank-${minRank.id}`, `${minRank.name} or above`, gapFor((g) => g.kind === 'rank')));
    for (const r of items) {
        if (r.kind === 'certification') {
            lines.push(line(`cert-${r.certificationId}`, `Holds ${names.certifications.get(r.certificationId) ?? 'a certificate'}`,
                gapFor((g) => g.kind === 'certification' && g.certificationId === r.certificationId)));
        } else if (r.kind === 'specialisation') {
            lines.push(line(`spec-${r.specialisationId}`, `Has ${names.specialisations.get(r.specialisationId) ?? 'a specialisation'}`,
                gapFor((g) => g.kind === 'specialisation' && g.specialisationId === r.specialisationId)));
        } else {
            lines.push(line(`tenure-${r.days}`, serviceWords(r.days), gapFor((g) => g.kind === 'tenure_days' && g.days === r.days)));
        }
    }
    return lines;
}

// ── What the viewer may do ───────────────────────────────────────────────────────────────────────────────────────

const LIVE = ['enrolled', 'in_progress'];
/** The viewer is on the course now (not finished, not withdrawn). */
export const isOnIt = (you: AcademyCourseYou): boolean => you.enrolment !== null && LIVE.includes(you.enrolment.status);

/**
 * What one intake offers the viewer: their own place on it, the ask they are waiting on, a seat (anyone may take one), an
 * ask (we pick who goes on it), or full (no seat left on a course anyone may take). Nothing while they are on another run
 * of it. Never decided by a requirement.
 */
export type IntakeOffer = 'mine' | 'finished' | 'asked' | 'seat' | 'ask' | 'full' | 'none';
export function intakeOffer(record: AcademyCourseRecord, you: AcademyCourseYou, intake: AcademyIntake): IntakeOffer {
    // The run they finished, still taking people: theirs, but never "You're on it" under "You finished this course."
    if (you.enrolment !== null && you.enrolment.sessionId === intake.sessionId) return isOnIt(you) ? 'mine' : 'finished';
    if (isOnIt(you)) return 'none';
    if (you.asked.includes(intake.sessionId)) return 'asked';
    if (record.access === 'open') return intake.seatsLeft === 0 ? 'full' : 'seat';
    return 'ask';
}

/** The most characters a member may say with an ask to join (the server's MAX_REQUEST_MESSAGE). */
export const ASK_MESSAGE_MAX = 500;

/**
 * A self-paced course's way in: its one hidden run, offered as a start (anyone) or an ask (we pick), or none. None while
 * the viewer holds a place on that run already, finished included: the server refuses a second seat or ask on a run
 * whose row is not withdrawn (`academy_claim_seat`, requestEnrollment), so the page never offers one.
 */
export type StartOffer = 'start' | 'ask' | 'asked' | 'none';
export function startOffer(record: AcademyCourseRecord, you: AcademyCourseYou): StartOffer {
    if (record.delivery !== 'self_paced' || you.selfPaced === null || isOnIt(you)) return 'none';
    if (you.enrolment !== null && you.enrolment.sessionId === you.selfPaced.sessionId) return 'none';
    if (you.asked.includes(you.selfPaced.sessionId)) return 'asked';
    return record.access === 'open' ? 'start' : 'ask';
}

/** "Remind me" belongs to a published course with nothing open to join, for a viewer not on it. */
export function remindShown(record: AcademyCourseRecord, you: AcademyCourseYou): boolean {
    if (record.status !== 'published' || isOnIt(you)) return false;
    return record.delivery === 'self_paced' ? you.selfPaced === null : record.intakesOpen === 0;
}

/** A module's line: how many lessons and how long (an untimed lesson said, never a 0), each lesson's required reading counted (1q). */
export function moduleWords(lessons: ReadonlyArray<{ minutes: number | null; requiredMinutes?: number | null }>): string {
    const n = lessons.length;
    const count = `${n.toLocaleString('en-GB')} ${n === 1 ? 'lesson' : 'lessons'}`;
    if (n === 0) return count;
    return `${count} · ${durationShortWords(courseDuration('cohort', lessons.map((l) => ({ estimatedMinutes: l.minutes, requiredMinutes: l.requiredMinutes ?? null }))))}`;
}

/** Seats left on an intake, in words; null when the run sets no limit. */
export function seatsWords(seatsLeft: number | null): string | null {
    if (seatsLeft === null) return null;
    if (seatsLeft === 0) return 'No seats left';
    return `${seatsLeft.toLocaleString('en-GB')} ${seatsLeft === 1 ? 'seat' : 'seats'} left`;
}
