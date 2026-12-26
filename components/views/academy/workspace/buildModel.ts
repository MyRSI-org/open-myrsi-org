import { ACADEMY_WORDS, courseDuration, type AcademyDelivery } from '../../../../lib/academy';
import { isSafeImageUrl } from '../../../../lib/imageUrl';
import type { PositionRequirement } from '../../../../lib/structure/requirements';
import { TENURE_DAYS_MAX, TENURE_DAYS_MIN } from '../../../../lib/structure/requirements';
import { accessWords, durationShortWords } from '../learning/learningModel';
import type { CourseStaff, WorkspaceRecord } from './workspaceModel';

/**
 * Build's editors, the pure half: the order a drag or an arrow asks for (always the WHOLE order, so a failure part-way
 * cannot leave two rows claiming one place), which lessons prepare for each competency ("nothing teaches this yet" where
 * none does), whether how the course runs is still changeable (until the first person enrols or asks), the two access
 * sentences, and the bounds the forms check before they send. No React.
 */

/** The order with the row at `from` moved to `to`; null when nothing moves or either place is not in the list. */
export function moveId(ids: readonly number[], from: number, to: number): number[] | null {
    if (from === to || from < 0 || to < 0 || from >= ids.length || to >= ids.length) return null;
    const next = [...ids];
    const [row] = next.splice(from, 1);
    next.splice(to, 0, row);
    return next;
}

/** The order after `dragged` is dropped on `target`'s place; null when it is dropped on itself or either is not here. */
export function dropOrder(ids: readonly number[], dragged: number, target: number): number[] | null {
    return moveId(ids, ids.indexOf(dragged), ids.indexOf(target));
}

/** Each lesson's competencies, by lesson id, kept to this course's own (a link to another course's competency teaches nothing here). */
export function linksByLesson(links: CourseStaff['build']['links'], competencyIds: readonly number[]): Map<number, number[]> {
    const own = new Set(competencyIds);
    return new Map(links.map((l) => [l.lessonId, l.outcomeIds.filter((id) => own.has(id))]));
}

/** The workspace act key of one lesson's link to one competency (`link_lesson_outcome`). */
export const linkKey = (lessonId: number, outcomeId: number): string => `link-${lessonId}-${outcomeId}`;

/**
 * The links as they show: the read's, with each link or unlink still painted laid over it (keyed by `linkKey`, true for
 * linked): an unlinked chip goes from its place, a linked one joins the end (in the course's competency order). A painted
 * competency that is not this course's teaches nothing here. With nothing painted it is the read itself.
 */
export function paintedLinks(read: ReadonlyMap<number, readonly number[]>, painted: ReadonlyMap<string, boolean>, competencyIds: readonly number[]): ReadonlyMap<number, readonly number[]> {
    const touched = new Map<number, Map<number, boolean>>();
    for (const [key, linked] of painted) {
        const m = /^link-(\d+)-(\d+)$/.exec(key);
        if (!m) continue;
        const lessonId = Number(m[1]);
        touched.set(lessonId, (touched.get(lessonId) ?? new Map<number, boolean>()).set(Number(m[2]), linked));
    }
    if (touched.size === 0) return read;
    const out = new Map(read);
    for (const [lessonId, marks] of touched) {
        const base = read.get(lessonId) ?? [];
        out.set(lessonId, [
            ...base.filter((id) => marks.get(id) !== false),
            ...competencyIds.filter((id) => marks.get(id) === true && !base.includes(id)),
        ]);
    }
    return out;
}

/** How many of the outline's lessons prepare for each competency, by competency id (0 where nothing teaches it). */
export function coverage(record: Pick<WorkspaceRecord, 'outline' | 'competencies'>, byLesson: ReadonlyMap<number, readonly number[]>): Map<number, number> {
    const out = new Map(record.competencies.map((c) => [c.id, 0]));
    for (const m of record.outline) {
        for (const l of m.lessons) {
            for (const id of byLesson.get(l.id) ?? []) if (out.has(id)) out.set(id, (out.get(id) ?? 0) + 1);
        }
    }
    return out;
}

/** 1i's line under a competency. */
export function coverageWords(n: number): string {
    if (n === 0) return 'nothing teaches this yet';
    return `${n.toLocaleString('en-GB')} ${n === 1 ? 'lesson covers' : 'lessons cover'} this`;
}

/**
 * Whether how the course runs can still change: `locked` once anyone has enrolled (the course's people, every status,
 * from the record's exact counts), `unknown` when those counts could not be read. An ask alone also locks it; the
 * read carries no ask count, so the server's refusal says that case in the same words.
 */
export type DeliveryLock = 'open' | 'locked' | 'unknown';
export function deliveryLock(staff: Pick<CourseStaff, 'record'>): DeliveryLock {
    if (staff.record.state !== 'ok') return 'unknown';
    const r = staff.record.data;
    return r.inFlight + r.completed + r.withdrawn > 0 ? 'locked' : 'open';
}
export const DELIVERY_LOCKED_WORDS = ACADEMY_WORDS.DELIVERY_LOCKED.words;

/** 1m's two answers to who can get on it, never the data's `open` and `gated`. */
export const ACCESS_CHOICE_WORDS: Readonly<Record<'open' | 'gated', { title: string; sentence: string }>> = Object.freeze({
    open: { title: 'Anyone can take a seat', sentence: 'Members enrol themselves while an intake has room and enrolment is open.' },
    gated: { title: 'We pick who goes on it', sentence: 'Staff add members. A member can still ask to join, and a decline carries a reason.' },
});
export const accessChoice = (access: string): 'open' | 'gated' => (access === 'open' ? 'open' : 'gated');

/** The delivery change dialog's line: the change never writes access. */
export const accessStaysWords = (access: string): string => `Who can get on it stays: ${accessWords(access)}.`;

/**
 * What refuses a delivery change before it is sent, in the server's words; null when it may be sent. `academy_set_delivery`
 * refuses an assessment while a module exists (has_modules) and self-paced while a dated run is not cancelled (has_runs,
 * a finished one too). The runs are the reader's page of them: a run past that page is left to the server's same words.
 */
export function deliveryChangeProblem(to: AcademyDelivery, record: Pick<WorkspaceRecord, 'outline'>, runs: readonly { status: string }[]): string | null {
    if (to === 'assessment' && record.outline.length > 0) return ACADEMY_WORDS.DELIVERY_HAS_MODULES.words;
    if (to === 'self_paced' && runs.some((r) => r.status !== 'cancelled')) return ACADEMY_WORDS.DELIVERY_HAS_RUNS.words;
    return null;
}

/** A module, lesson or competency name's most characters. */
export const OUTLINE_TITLE_MAX = 200;
/** A competency's line on how it is judged. */
export const COMPETENCY_DESCRIPTION_MAX = 1000;
/** A lesson's minutes: a whole number in this range, or none. */
export const LESSON_MINUTES_MAX = 1440;

/** The minutes field as sent: null for none; 'bad' when it is not a whole number from 1 to LESSON_MINUTES_MAX. */
export function minutesValue(raw: string): number | null | 'bad' {
    const s = raw.trim();
    if (s === '') return null;
    if (!/^[0-9]+$/.test(s)) return 'bad';
    const n = Number(s);
    return n >= 1 && n <= LESSON_MINUTES_MAX ? n : 'bad';
}
export const MINUTES_PROBLEM = `A whole number of minutes from 1 to ${LESSON_MINUTES_MAX.toLocaleString('en-GB')}, or leave it empty.`;

/** The service-time field as sent: 'bad' when it is not a whole number of days in the server's range. */
export function tenureValue(raw: string): number | 'bad' {
    const s = raw.trim();
    if (!/^[0-9]+$/.test(s)) return 'bad';
    const n = Number(s);
    return n >= TENURE_DAYS_MIN && n <= TENURE_DAYS_MAX ? n : 'bad';
}
export const TENURE_PROBLEM = `A whole number of days from ${TENURE_DAYS_MIN} to ${TENURE_DAYS_MAX.toLocaleString('en-GB')}.`;

/** A requirement's identity: one certificate, one specialisation, one service time asked once each. */
export const requirementKey = (r: PositionRequirement): string =>
    r.kind === 'certification' ? `certification:${r.certificationId}` : r.kind === 'specialisation' ? `specialisation:${r.specialisationId}` : 'tenure_days';

/** The list with `r` added, or replacing the one it shares an identity with (a second service time replaces the first). */
export function withRequirement(list: readonly PositionRequirement[], r: PositionRequirement): PositionRequirement[] {
    const key = requirementKey(r);
    return [...list.filter((x) => requirementKey(x) !== key), r];
}

/**
 * Who may be added as a teacher: live members off the Client role (by its ROLE ID; without it there is nobody to offer, fail
 * closed), not already teaching it, matching the search by name or handle, by name, at most `cap`. `canTeach`, when the record
 * could say who holds academy:instruct, keeps only those (null: it could not tell, and the server refuses the rest).
 */
/** A record's `teachable` as the pickers take it: the ids, or null when the record could not tell (absent, or not ids). */
export function teachableSet(v: unknown): ReadonlySet<number> | null {
    return Array.isArray(v) && v.every((x) => typeof x === 'number' && Number.isSafeInteger(x) && x > 0) ? new Set(v as number[]) : null;
}

export function teacherCandidates<U extends { id: number; name: string; rsiHandle?: string | null; roleId?: number | null }>(
    members: readonly U[], clientRoleId: number | null, teaching: ReadonlySet<number>, query: string, cap: number,
    canTeach: ReadonlySet<number> | null = null,
): { rows: U[]; more: number } {
    if (clientRoleId === null) return { rows: [], more: 0 };
    const q = query.trim().toLowerCase();
    const all = members
        .filter((u) => u.roleId !== clientRoleId && !teaching.has(u.id) && (canTeach === null || canTeach.has(u.id)))
        .filter((u) => q === '' || u.name.toLowerCase().includes(q) || (u.rsiHandle ?? '').toLowerCase().includes(q))
        .sort((a, b) => a.name.localeCompare(b.name, 'en-GB'));
    return { rows: all.slice(0, cap), more: Math.max(0, all.length - cap) };
}

/**
 * Archive is a manager's, on a course not in review; Restore on an archived one (it comes back a draft). While a dated run
 * is scheduled or under way the server refuses it (assertArchivable, ARCHIVE_RUNS_OPEN), so `runs_open` says so in place
 * of the button. `liveRuns` counts the reader's page; a run past it is left to the server's same words.
 */
export function archiveOffer(status: string, canManage: boolean, liveRuns: number): 'archive' | 'restore' | 'runs_open' | null {
    if (!canManage) return null;
    if (status === 'archived') return 'restore';
    if (status !== 'draft' && status !== 'published') return null;
    return liveRuns > 0 ? 'runs_open' : 'archive';
}
export const ARCHIVE_RUNS_OPEN_WORDS = ACADEMY_WORDS.ARCHIVE_RUNS_OPEN.words;

/** Delete is its staff's, on a draft or an archived course (deleteCourse), never one in review or published. */
export const mayDelete = (status: string): boolean => status === 'draft' || status === 'archived';

/** The outline's line (1i): "4 modules · 11 lessons · 2h 40m", the time summed from the lessons that give one. */
export function outlineWords(outline: ReadonlyArray<{ lessons: ReadonlyArray<{ minutes: number | null }> }>): string {
    const lessons = outline.flatMap((m) => m.lessons);
    const n = (v: number, one: string, many: string) => `${v.toLocaleString('en-GB')} ${v === 1 ? one : many}`;
    const head = `${n(outline.length, 'module', 'modules')} · ${n(lessons.length, 'lesson', 'lessons')}`;
    if (lessons.length === 0) return head;
    return `${head} · ${durationShortWords(courseDuration('cohort', lessons.map((l) => ({ estimatedMinutes: l.minutes }))))}`;
}

/** Which modules are open (1i): the first module and any with no lessons, until the viewer opens or closes one. */
export function moduleOpen(id: number, lessons: number, firstId: number | null, chosen: ReadonlyMap<number, boolean>): boolean {
    return chosen.get(id) ?? (id === firstId || lessons === 0);
}

/**
 * One field of a course's details as `academy:update_course` takes it: the field's own key and nothing else (the server
 * writes only the keys sent), the text trimmed, an empty line or cover as null. A blank name is the problem, never sent;
 * so is a cover the server would store as no cover (its `sanitizeImageUrl` turns any address it refuses into null, which
 * would wipe the cover the course has).
 */
export function detailsPatch(courseId: string, field: 'title' | 'description' | 'imageUrl', value: string | null): Record<string, unknown> | string {
    const v = (value ?? '').trim();
    if (field === 'title') return v === '' ? NAME_PROBLEM : { courseId, title: v };
    if (field === 'imageUrl' && v !== '' && !isSafeImageUrl(v)) return UNSIGNED_UPLOAD.test(v) ? COVER_RETRY : COVER_PROBLEM;
    return { courseId, [field]: v === '' ? null : v };
}
export const NAME_PROBLEM = 'Give the course a name.';
export const COVER_PROBLEM = 'Use an https address of a PNG, JPEG, WebP, GIF or AVIF image.';
/** An upload whose preview could not be signed comes back as its bare key (`org/{org}/academy/{name}`), not an address. */
const UNSIGNED_UPLOAD = /^org\/[^/]+\/academy\/[^/]+$/;
export const COVER_RETRY = 'The picture was uploaded but could not be shown. Upload it again.';

/** Build's setup lines, in the order the card draws them. */
export type SetupKey = 'delivery' | 'access' | 'requirements' | 'award' | 'teachers';

/**
 * Whether a setup line opens for this viewer: only while Build is editable (the phase gate), and only for whoever the server
 * lets make the change. How it runs and who can get on it are a Learning Manager's, how it runs only until the first
 * enrolment; the award also needs admin:award:certification; requirements and teachers are any of its staff's.
 */
export function setupOpenable(k: SetupKey, v: { editable: boolean; canManage: boolean; canSetAward: boolean; lock: DeliveryLock }): boolean {
    if (!v.editable) return false;
    switch (k) {
        case 'delivery': return v.canManage && v.lock !== 'locked';
        case 'access': return v.canManage;
        case 'award': return v.canSetAward;
        case 'requirements':
        case 'teachers': return true;
    }
}

/** Where a failing check is fixed: the first module with no lesson in it, and the first lesson that teaches no competency. */
export function firstEmptyModule(outline: ReadonlyArray<{ id: number; lessons: readonly unknown[] }>): number | null {
    return outline.find((m) => m.lessons.length === 0)?.id ?? null;
}
export function firstUnlinkedLesson(outline: ReadonlyArray<{ id: number; lessons: ReadonlyArray<{ id: number }> }>, byLesson: ReadonlyMap<number, readonly number[]>): { moduleId: number; lessonId: number } | null {
    for (const m of outline) for (const l of m.lessons) if ((byLesson.get(l.id) ?? []).length === 0) return { moduleId: m.id, lessonId: l.id };
    return null;
}

/** The outline's three kinds of row and the name each must have. */
export type OutlineKind = 'module' | 'lesson' | 'competency';
export const OUTLINE_NAME_PROBLEM: Readonly<Record<OutlineKind, string>> = Object.freeze({
    module: 'Give the module a name.', lesson: 'Give the lesson a name.', competency: 'Give the competency a name.',
});
/** What each kind of row edits in place, as its update action takes it. */
export interface OutlineFields {
    module: { title: string };
    lesson: { title: string; estimatedMinutes: number | null; videoUrl: string; content: string };
    competency: { title: string; description: string; required: boolean };
}
const OUTLINE_UPDATE: Readonly<Record<OutlineKind, { action: string; idKey: string }>> = Object.freeze({
    module: { action: 'academy:update_module', idKey: 'moduleId' },
    lesson: { action: 'academy:update_lesson', idKey: 'lessonId' },
    competency: { action: 'academy:update_outcome', idKey: 'outcomeId' },
});

/**
 * One field of an outline row as its update action takes it: the row's id and that field's own key, nothing else (the server
 * writes only the keys sent). A name is trimmed and a blank one is the problem, never sent; an empty video or "how it is
 * judged" goes as null; a body goes as written.
 */
export function outlinePatch<K extends OutlineKind, F extends keyof OutlineFields[K] & string>(
    kind: K, id: number, field: F, value: OutlineFields[K][F],
): { action: string; payload: Record<string, unknown> } | string {
    const { action, idKey } = OUTLINE_UPDATE[kind];
    let v: unknown = value;
    if (field === 'title') {
        const t = String(value).trim();
        if (t === '') return OUTLINE_NAME_PROBLEM[kind];
        v = t;
    } else if (field === 'videoUrl' || field === 'description') {
        v = String(value).trim() || null;
    }
    return { action, payload: { [idKey]: id, [field]: v } };
}
