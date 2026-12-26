// =============================================================================
// What every Academy read shares (lib/academyReads.ts is the contract)
// =============================================================================
// STRICT: a failed or cut read throws (the caller answers 500, or its band `unavailable`), never [] or 0. Every query is
// org-scoped, or reached through a parent row this org's query already returned (modules, lessons, competencies,
// instructors, progress and verdicts carry no organization_id of their own). Every `.in()` fan-out is chunked (chunksOf)
// and each chunk read exactly (a head count, then pages: readExactly), so PostgREST's 1,000-row cut never shortens one
// silently. Plain selects with explicit row types at this module's edges.
import { supabase } from '../../common.js';
import { readExactly, countExactly, chunksOf } from '../../exactReads.js';
import { log as baseLog } from '../../../log.js';
import { quoteFilterValue } from '../../../pgrest.js';
import { rowsOrThrow } from '../../search/text.js';
import { CURSOR_TIMESTAMP_RE } from '../../../requestStates.js';
import { memberLabel, notClientFilter } from '../../structureMeets.js';
import { permissionSatisfied } from '../../../permissionImplications.js';
import { usersHoldingPermission } from '../../permissionHolders.js';
import { FORMER_MEMBER_UNNUMBERED } from '../../../memberChip.js';
import { courseDuration, type AcademyDelivery, type CourseDuration } from '../../../academy.js';
import { certCurrency, certDueAt, type RefreshInterval } from '../../../certCurrency.js';
import type { PositionBar, PositionRequirement } from '../../../structure/requirements.js';
import type { WikiViewerCtx } from '../../wikiGate.js';
import type { AcademyAct, AcademyBlock, AcademyCertRef, AcademyHeldCert, AcademyIntake, AcademyPerson, AcademyRemedy } from '../../../academyReads.js';

export const log = baseLog.child({ module: 'db.academy.reads' });

/** The ceiling on one exact fan-out read (the rows a page's ids can name). */
export const FAN_OUT_CAP = 20_000;

export function requireOrg(fn: string, organizationId: string): void {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
}

export const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

/** The rows of a list read, or a throw naming them (never a database message to a client). */
export function rowsOf<T>(r: { data: unknown; error: unknown }, what: string): T[] {
    if (r.error) throw new Error(`could not read ${what}`, { cause: r.error });
    return (Array.isArray(r.data) ? r.data : []) as T[];
}
/** One row (maybeSingle), or null; a failed read throws. */
export function oneOf<T>(r: { data: unknown; error: unknown }, what: string): T | null {
    if (r.error) throw new Error(`could not read ${what}`, { cause: r.error });
    return (r.data ?? null) as T | null;
}

/** A band: its data, or `unavailable` (logged) when any read under it failed. */
export async function block<T>(organizationId: string, what: string, read: () => Promise<T>): Promise<AcademyBlock<T>> {
    try {
        return { state: 'ok', data: await read() };
    } catch (err) {
        log.warn('academy read unavailable', { organizationId, what, err });
        return { state: 'unavailable' };
    }
}

/** An exact head count. */
export const countOf = (what: string, count: () => PromiseLike<{ count: number | null; error: unknown }>): Promise<number> =>
    countExactly(what, count as never);

/** The rows of a query over a list of ids, every chunk read exactly. `query(chunk)` applies the filters; ordered by a unique key. */
export async function fanOut<T>(
    what: string,
    ids: readonly (string | number)[],
    select: string,
    query: (chunk: Array<string | number>, cols: string, head: boolean) => FanOutQuery,
    orderBy: readonly string[],
    cap: number = FAN_OUT_CAP,
): Promise<T[]> {
    const out: T[] = [];
    for (const chunk of chunksOf([...new Set(ids)])) {
        out.push(...await readExactly<T>(what, cap,
            () => query(chunk, 'id', true) as never,
            (from, to) => {
                let q = query(chunk, select, false);
                for (const col of orderBy) q = q.order(col, { ascending: true });
                return q.range(from, to) as never;
            }));
        if (out.length > cap) throw new Error(`${what}: more than ${cap} rows`);
    }
    return out;
}
/** The builder fanOut drives (PostgREST's, kept structural so no select string is typed twice). */
export interface FanOutQuery {
    order(col: string, opts?: { ascending?: boolean }): FanOutQuery;
    range(from: number, to: number): unknown;
}

// ── Keysets ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `stamp?`: an instant, or '' for a row whose stamp is null (a run with no date yet). */
export type CursorPart = 'text' | 'uuid' | 'int' | 'stamp' | 'stamp?';

/** An opaque cursor: the keyset's values, in order. */
export function encodeCursor(parts: ReadonlyArray<string | number>): string {
    return Buffer.from(JSON.stringify(parts), 'utf8').toString('base64url');
}

/** A cursor back, every part checked against its shape; null for anything else (the dispatcher's 400). */
export function decodeCursor(raw: string, shape: readonly CursorPart[]): Array<string | number> | null {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 1200 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    } catch {
        return null;
    }
    if (!Array.isArray(parsed) || parsed.length !== shape.length) return null;
    for (let i = 0; i < shape.length; i++) {
        const v = parsed[i];
        switch (shape[i]) {
            case 'text': if (typeof v !== 'string' || v.length > 300) return null; break;
            case 'uuid': if (!isUuid(v)) return null; break;
            case 'int': if (!isId(v)) return null; break;
            case 'stamp': if (typeof v !== 'string' || !CURSOR_TIMESTAMP_RE.test(v) || Number.isNaN(Date.parse(v))) return null; break;
            case 'stamp?': if (v !== '' && (typeof v !== 'string' || !CURSOR_TIMESTAMP_RE.test(v) || Number.isNaN(Date.parse(v)))) return null; break;
        }
    }
    return parsed as Array<string | number>;
}

/** A value inside a logic tree: a number as itself, anything else quoted (nothing typed closes the term). */
const filterValue = (v: string | number): string => (typeof v === 'number' ? String(v) : quoteFilterValue(v));

/**
 * The rows strictly after a keyset position, as one `or` tree: (a > x) or (a = x and b > y) or ... Each column runs
 * in its own direction (`asc` false reads "before").
 */
export function keysetAfter(cols: ReadonlyArray<{ col: string; asc: boolean; value: string | number }>): string {
    const terms: string[] = [];
    for (let i = 0; i < cols.length; i++) {
        const eqs = cols.slice(0, i).map((c) => `${c.col}.eq.${filterValue(c.value)}`);
        const c = cols[i];
        const cmp = `${c.col}.${c.asc ? 'gt' : 'lt'}.${filterValue(c.value)}`;
        terms.push(eqs.length === 0 ? cmp : `and(${[...eqs, cmp].join(',')})`);
    }
    return terms.join(',');
}

// ── People ──────────────────────────────────────────────────────────────────────────────────────────────────────────

interface PersonRow { id: number; name: string | null; display_name: string | null; avatar_url: string | null; deleted_at: string | null }

/** The members these ids name, IN THIS ORG, as MemberChip hydrates them (a departed member under their label). */
/**
 * Who may be picked to teach a course or a run, the members who hold academy:instruct (role, ladder or office), by id; null
 * when that could not be told (a failed or cut read), so the picker offers every member and the server's CANT_TEACH refuses
 * the rest. Never throws.
 */
export async function readTeachable(organizationId: string): Promise<number[] | null> {
    try {
        const { ids, saturated } = await usersHoldingPermission(organizationId, 'academy:instruct');
        return saturated ? null : ids;
    } catch {
        return null;
    }
}

export async function readPeople(organizationId: string, ids: readonly unknown[]): Promise<Map<number, AcademyPerson>> {
    requireOrg('readPeople', organizationId);
    const wanted = [...new Set(ids.filter(isId))];
    const out = new Map<number, AcademyPerson>();
    for (const chunk of chunksOf(wanted)) {
        const rows = rowsOf<PersonRow>(await supabase.from('users')
            .select('id, name, display_name, avatar_url, deleted_at')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), 'the members named');
        for (const r of rows) {
            const person: AcademyPerson = { id: r.id, name: memberLabel(r), avatarUrl: r.avatar_url ?? null };
            if (r.deleted_at) {
                person.former = true;
                person.avatarUrl = null;
            }
            out.set(r.id, person);
        }
    }
    return out;
}

/** A person from the map; an id it does not hold (never this org's) reads as a former member, never a blank. */
export function personOf(people: ReadonlyMap<number, AcademyPerson>, id: unknown): AcademyPerson | null {
    if (!isId(id)) return null;
    return people.get(id) ?? { id, name: FORMER_MEMBER_UNNUMBERED, avatarUrl: null, former: true };
}

/** A signed act, or null when it never happened. */
export function actOf(people: ReadonlyMap<number, AcademyPerson>, by: unknown, at: string | null | undefined): AcademyAct | null {
    return typeof at === 'string' && at !== '' ? { by: personOf(people, by), at } : null;
}

// ── Certificates, bars, durations, intakes, remedies ────────────────────────────────────────────────────────────────

/** This org's certificates these ids name. */
export async function readCertRefs(organizationId: string, ids: readonly unknown[]): Promise<Map<number, AcademyCertRef & RefreshInterval>> {
    requireOrg('readCertRefs', organizationId);
    const out = new Map<number, AcademyCertRef & RefreshInterval>();
    for (const chunk of chunksOf([...new Set(ids.filter(isId))])) {
        const rows = rowsOf<{ id: number; name: string; refresh_months: number | null; refresh_set_at: string | null }>(await supabase.from('certifications')
            .select('id, name, refresh_months, refresh_set_at')
            .eq('organization_id', organizationId).in('id', chunk)
            .order('id', { ascending: true }).limit(chunk.length), 'the certificates');
        for (const r of rows) out.set(r.id, { id: r.id, name: r.name, refreshMonths: r.refresh_months ?? null, refreshSetAt: r.refresh_set_at ?? null });
    }
    return out;
}

export const certRef = (c: (AcademyCertRef & Partial<RefreshInterval>) | undefined): AcademyCertRef | null => (c ? { id: c.id, name: c.name } : null);

interface RequirementRow { course_id: string; kind: string; certification_id: number | null; specialisation_id: number | null; tenure_days: number | null }

/** The requirement rows of these courses (this org's), as the checker reads them. */
export async function readCourseRequirements(organizationId: string, courseIds: readonly string[]): Promise<Map<string, PositionRequirement[]>> {
    requireOrg('readCourseRequirements', organizationId);
    const rows = await fanOut<RequirementRow & { id: string }>('the courses\' requirements', courseIds,
        'id, course_id, kind, certification_id, specialisation_id, tenure_days',
        (chunk, cols, head) => supabase.from('academy_course_requirements').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId).in('course_id', chunk) as unknown as FanOutQuery,
        ['course_id', 'id']);
    const out = new Map<string, PositionRequirement[]>();
    for (const r of rows) {
        let req: PositionRequirement | null = null;
        if (r.kind === 'certification' && isId(r.certification_id)) req = { kind: 'certification', certificationId: r.certification_id };
        else if (r.kind === 'specialisation' && isId(r.specialisation_id)) req = { kind: 'specialisation', specialisationId: r.specialisation_id };
        else if (r.kind === 'tenure_days' && typeof r.tenure_days === 'number') req = { kind: 'tenure_days', days: r.tenure_days };
        if (!req) continue;
        const list = out.get(r.course_id) ?? [];
        list.push(req);
        out.set(r.course_id, list);
    }
    return out;
}

/** A course's bar (unit, minimum rank, requirement rows); null when it asks nothing. */
export function barOf(course: { unit_id: number | null; min_rank_id: number | null }, requirements: readonly PositionRequirement[] | undefined): PositionBar | null {
    const bar: PositionBar = { unitId: course.unit_id ?? null, minRankId: course.min_rank_id ?? null, requirements: requirements ?? [] };
    return bar.unitId === null && bar.minRankId === null && bar.requirements.length === 0 ? null : bar;
}

interface ModuleRow { id: number; course_id: string; title: string; sort_order: number }
interface LessonRow { id: number; module_id: number; title: string; sort_order: number; estimated_minutes: number | null }
export interface CourseOutline { modules: Array<ModuleRow & { lessons: LessonRow[] }> }

/** The outlines of these courses (already read in this org), modules and lessons in order. */
export async function readOutlines(courseIds: readonly string[]): Promise<Map<string, CourseOutline>> {
    const mods = await fanOut<ModuleRow>('the courses\' modules', courseIds, 'id, course_id, title, sort_order',
        (chunk, cols, head) => supabase.from('academy_modules').select(cols, head ? { count: 'exact', head: true } : undefined)
            .in('course_id', chunk) as unknown as FanOutQuery,
        ['id']);
    const lessons = await fanOut<LessonRow>('the courses\' lessons', mods.map((m) => m.id), 'id, module_id, title, sort_order, estimated_minutes',
        (chunk, cols, head) => supabase.from('academy_lessons').select(cols, head ? { count: 'exact', head: true } : undefined)
            .in('module_id', chunk) as unknown as FanOutQuery,
        ['id']);
    const bySort = <T extends { sort_order: number; id: number }>(a: T, b: T) => (a.sort_order - b.sort_order) || (a.id - b.id);
    const out = new Map<string, CourseOutline>();
    for (const id of courseIds) out.set(id, { modules: [] });
    for (const m of [...mods].sort(bySort)) {
        out.get(m.course_id)?.modules.push({ ...m, lessons: lessons.filter((l) => l.module_id === m.id).sort(bySort) });
    }
    return out;
}

/**
 * A course's length from its outline (an untimed lesson is counted as untimed, never as 0), each lesson's required reading
 * added (`required`, lib/db/wikiReading.ts requiredReadingMinutes, over the pages the reader may read).
 */
export const durationOf = (delivery: string, outline: CourseOutline | undefined, required?: ReadonlyMap<number, number>): CourseDuration =>
    courseDuration(delivery as AcademyDelivery, (outline?.modules ?? []).flatMap((m) => m.lessons.map((l) => ({
        estimatedMinutes: l.estimated_minutes, requiredMinutes: required?.get(l.id) ?? null,
    }))));

/** Every lesson id of these outlines. */
export const lessonIdsOf = (outlines: Iterable<CourseOutline | undefined>): number[] =>
    [...outlines].flatMap((o) => (o?.modules ?? []).flatMap((m) => m.lessons.map((l) => l.id)));

/** How many live (not withdrawn) places each run holds, exact. */
export async function placesTaken(organizationId: string, sessionIds: readonly string[]): Promise<Map<string, number>> {
    requireOrg('placesTaken', organizationId);
    const rows = await fanOut<{ id: string; session_id: string }>('the runs\' places', sessionIds, 'id, session_id',
        (chunk, cols, head) => supabase.from('academy_enrollments').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId).in('session_id', chunk).neq('status', 'withdrawn') as unknown as FanOutQuery,
        ['id']);
    const out = new Map<string, number>(sessionIds.map((id) => [id, 0]));
    for (const r of rows) out.set(r.session_id, (out.get(r.session_id) ?? 0) + 1);
    return out;
}

interface IntakeRow { id: string; course_id: string; title: string; starts_at: string | null; ends_at: string | null; location: string | null; capacity: number | null }
/** An open intake's columns (the course page's and the week's, read parity). */
const INTAKE_COLS = 'id, course_id, title, starts_at, ends_at, location, capacity';
/** The run statuses an open intake, and a dated run on Learning, is in (not finished or cancelled). */
export const OPEN_INTAKE_STATUSES = ['scheduled', 'in_progress'] as const;
/** The enrolment statuses Learning's dates read (lib/db/academy/reads/learning.ts). */
export const LEARNING_ACTIVE_ENROLMENTS = ['enrolled', 'in_progress'] as const;
/** The enrolments of one member a read of Learning holds. */
export const LEARNING_OWN_CAP = 1_000;

/**
 * Each course's next open intakes (a dated run taking enrolments, not finished or cancelled), soonest first, at most
 * `perCourse`; and how many it has open in all (every open intake is read exactly, so the total is exact).
 */
export async function readNextIntakes(
    organizationId: string, courseIds: readonly string[], perCourse: number,
): Promise<{ next: Map<string, AcademyIntake[]>; open: Map<string, number> }> {
    requireOrg('readNextIntakes', organizationId);
    const rows = await fanOut<IntakeRow>('the open intakes', courseIds, INTAKE_COLS,
        (chunk, cols, head) => supabase.from('academy_sessions').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId).in('course_id', chunk).eq('enrollment_open', true).eq('is_implicit', false)
            .in('status', [...OPEN_INTAKE_STATUSES]) as unknown as FanOutQuery,
        ['id']);
    rows.sort((a, b) => String(a.starts_at ?? '￿').localeCompare(String(b.starts_at ?? '￿')) || a.id.localeCompare(b.id));
    const kept = new Map<string, IntakeRow[]>();
    const open = new Map<string, number>();
    for (const r of rows) {
        const list = kept.get(r.course_id) ?? [];
        if (list.length < perCourse) list.push(r);
        kept.set(r.course_id, list);
        open.set(r.course_id, (open.get(r.course_id) ?? 0) + 1);
    }
    const taken = await placesTaken(organizationId, [...kept.values()].flat().map((r) => r.id));
    const out = new Map<string, AcademyIntake[]>();
    for (const [courseId, list] of kept) {
        out.set(courseId, list.map((r) => ({
            sessionId: r.id, title: r.title, startsAt: r.starts_at ?? null, endsAt: r.ends_at ?? null, location: r.location ?? null,
            seatsLeft: r.capacity == null ? null : Math.max(0, r.capacity - (taken.get(r.id) ?? 0)),
        })));
    }
    return { next: out, open };
}

/**
 * Per certificate, the published course that awards it (the one with the soonest open intake, else the first by
 * title) and that intake; absent when no published course awards it.
 */
export async function readRemedies(organizationId: string, certificationIds: readonly number[]): Promise<Map<number, AcademyRemedy>> {
    requireOrg('readRemedies', organizationId);
    const certs = [...new Set(certificationIds.filter(isId))];
    if (certs.length === 0) return new Map();
    const courses = await fanOut<{ id: string; title: string; certification_id: number }>('the courses that award', certs, 'id, title, certification_id',
        (chunk, cols, head) => supabase.from('academy_courses').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId).eq('status', 'published').in('certification_id', chunk) as unknown as FanOutQuery,
        ['id'], 1_000);
    const intakes = (await readNextIntakes(organizationId, courses.map((c) => c.id), 1)).next;
    const out = new Map<number, AcademyRemedy>();
    const sorted = [...courses].sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    for (const certId of certs) {
        const awarding = sorted.filter((c) => c.certification_id === certId);
        if (awarding.length === 0) continue;
        const withIntake = awarding
            .map((c) => ({ c, next: intakes.get(c.id)?.[0] ?? null }))
            .sort((a, b) => (a.next ? 0 : 1) - (b.next ? 0 : 1) || String(a.next?.startsAt ?? '').localeCompare(String(b.next?.startsAt ?? '')));
        const pick = withIntake[0];
        out.set(certId, { certificationId: certId, courseId: pick.c.id, courseTitle: pick.c.title, nextIntake: pick.next });
    }
    return out;
}

interface HoldingRow { certification_id: number; awarded_at: string; awarded_by: number | null; reviewed_at: string | null; announced_at: string | null }

/** A holding's columns, as every Academy read of a member's certificates reads them. */
export const HOLDING_COLS = 'certification_id, awarded_at, awarded_by, reviewed_at, announced_at';

/** A held certificate as the server reads it: who issued it (an id) and when it was announced, both the reader's to project. */
export type HeldCertRow = AcademyHeldCert & { awardedBy: number | null; announcedAt: string | null };

/** One member's held certificates of this org, each with its currency at `nowMs`. */
export async function readHeldCertificates(organizationId: string, memberId: number, nowMs: number): Promise<HeldCertRow[]> {
    requireOrg('readHeldCertificates', organizationId);
    const rows = rowsOf<HoldingRow>(await supabase.from('user_certifications')
        .select(HOLDING_COLS)
        .eq('user_id', memberId)
        .order('certification_id', { ascending: true }).limit(1_000), 'the certificates held');
    if (rows.length >= 1_000) throw new Error('the certificates held: more than one page');
    // user_certifications carries no organization_id: a certificate is this org's only when the org's certificates say so.
    const certs = await readCertRefs(organizationId, rows.map((r) => r.certification_id));
    const now = new Date(nowMs);
    const out: HeldCertRow[] = [];
    for (const r of rows) {
        const c = certs.get(r.certification_id);
        if (!c) continue;
        const interval: RefreshInterval = { refreshMonths: c.refreshMonths, refreshSetAt: c.refreshSetAt };
        const holding = { awardedAt: r.awarded_at, reviewedAt: r.reviewed_at ?? null };
        out.push({
            certificate: { id: c.id, name: c.name }, awardedAt: r.awarded_at, reviewedAt: r.reviewed_at ?? null,
            currency: certCurrency(holding, interval, now), dueAt: certDueAt(holding, interval)?.toISOString() ?? null,
            awardedBy: r.awarded_by ?? null, announcedAt: r.announced_at ?? null,
        });
    }
    return out;
}

// ── Runs, courses and ticks by id ─────────────────────────────────────────────────────────────────────────────────

export interface SessionRow { id: string; course_id: string; title: string; starts_at: string | null; ends_at: string | null; location: string | null; status: string; is_implicit: boolean; capacity: number | null }

/** These runs (this org's), by id. */
export async function readRunsById(organizationId: string, ids: readonly string[]): Promise<Map<string, SessionRow>> {
    const rows = await fanOut<SessionRow>('the runs', ids, 'id, course_id, title, starts_at, ends_at, location, status, is_implicit, capacity',
        (chunk, cols, head) => supabase.from('academy_sessions').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId).in('id', chunk) as unknown as FanOutQuery,
        ['id']);
    return new Map(rows.map((r) => [r.id, r]));
}

export interface CourseTitleRow { id: string; title: string; status: string; delivery: string; certification_id: number | null; unit_id: number | null; min_rank_id: number | null }

/** These courses (this org's), by id: title, phase, delivery, the certificate each awards and its unit and rank bar. */
export async function readCoursesById(organizationId: string, ids: readonly string[]): Promise<Map<string, CourseTitleRow>> {
    const rows = await fanOut<CourseTitleRow>('the courses', ids, 'id, title, status, delivery, certification_id, unit_id, min_rank_id',
        (chunk, cols, head) => supabase.from('academy_courses').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId).in('id', chunk) as unknown as FanOutQuery,
        ['id']);
    return new Map(rows.map((r) => [r.id, r]));
}

// ── The week: the dated runs inside one week ──────────────────

/** A dated run as the week names it: its course's title, its own title and place, its window and status. */
export interface WeekRunRow { id: string; courseId: string; courseTitle: string; title: string; startsAt: string; endsAt: string | null; location: string | null; status: string }

/** The week's ends as instants a logic tree may carry (an ISO instant holds no comma or parenthesis). */
export function weekRunWindow(ask: { from: string; to: string }): { from: string; to: string; fromMs: number; toMs: number } {
    const at = (v: unknown, what: string): number => {
        const ms = typeof v === 'string' ? Date.parse(v) : NaN;
        if (!Number.isFinite(ms)) throw new Error(`the week's ${what} is not an instant`);
        return ms;
    };
    const fromMs = at(ask.from, 'start');
    const toMs = at(ask.to, 'end');
    return { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), fromMs, toMs };
}

/** In SQL beside `starts_at < to`: a run ending after the week starts, or one with no end starting inside it. */
export const weekRunOverlapOr = (from: string): string => `ends_at.gt.${from},and(ends_at.is.null,starts_at.gte.${from})`;

/** Held again after SQL: a dated run overlapping the week (a span), or starting inside it (no end). */
export function runInWeek(r: { starts_at: string | null; ends_at: string | null }, fromMs: number, toMs: number): boolean {
    const starts = typeof r.starts_at === 'string' ? Date.parse(r.starts_at) : NaN;
    if (!Number.isFinite(starts) || starts >= toMs) return false;
    const ends = typeof r.ends_at === 'string' ? Date.parse(r.ends_at) : NaN;
    return Number.isFinite(ends) ? ends > fromMs : starts >= fromMs;
}

/** A week run row, field by field. */
export function weekRunRowOf(r: { id: string; course_id: string; title: string; starts_at: string | null; ends_at: string | null; location: string | null; status: string }, courseTitle: string): WeekRunRow {
    return {
        id: r.id, courseId: r.course_id, courseTitle, title: r.title, startsAt: new Date(Date.parse(r.starts_at as string)).toISOString(),
        endsAt: typeof r.ends_at === 'string' && Number.isFinite(Date.parse(r.ends_at)) ? new Date(Date.parse(r.ends_at)).toISOString() : null,
        location: r.location ?? null, status: r.status,
    };
}

const byStart = (a: WeekRunRow, b: WeekRunRow): number => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id);

/**
 * Mine: the runs of the viewer's enrolments inside the week: every enrolment not withdrawn (finished ones too, so a past day
 * and a past week keep what the learner sat; exact to LEARNING_OWN_CAP: past it the read throws) on a dated run of any
 * status (a run called off is said Cancelled by the row), never implicit (a self-paced course's hidden run), overlapping the
 * week. Every row a run of this org, with whether its course is published: the Catalogue's page opens a learner only then
 * (courseReadableBy), and a course archived (only once its runs are over) or returned to draft keeps their runs here.
 */
export async function readWeekLearningRuns(organizationId: string, viewerId: number, ask: { from: string; to: string }): Promise<Array<WeekRunRow & { coursePublished: boolean }>> {
    requireOrg('readWeekLearningRuns', organizationId);
    if (!isId(viewerId)) throw new Error('readWeekLearningRuns: a viewer is required');
    const w = weekRunWindow(ask);
    const own = await readExactly<{ id: string; session_id: string }>('your enrolments', LEARNING_OWN_CAP,
        () => supabase.from('academy_enrollments').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('student_id', viewerId).neq('status', 'withdrawn'),
        (from, to) => supabase.from('academy_enrollments').select('id, session_id')
            .eq('organization_id', organizationId).eq('student_id', viewerId).neq('status', 'withdrawn')
            .order('id', { ascending: true }).range(from, to));
    if (own.length === 0) return [];
    const runs = await readRunsById(organizationId, own.map((e) => e.session_id));
    const live = [...runs.values()].filter((r) => !r.is_implicit && runInWeek(r, w.fromMs, w.toMs));
    if (live.length === 0) return [];
    const courses = await readCoursesById(organizationId, live.map((r) => r.course_id));
    return live.map((r) => ({ ...weekRunRowOf(r, courses.get(r.course_id)?.title ?? ''), coursePublished: courses.get(r.course_id)?.status === 'published' })).sort(byStart);
}

/**
 * The org for a member without academy:instruct: the course page's open-intake rule (readNextIntakes: open for enrolment,
 * never implicit, scheduled or in progress) on a PUBLISHED course of this org (the Catalogue's, an inner embed),
 * overlapping the week, in SQL before the cut, at cap+1. A draft or in-review course's run never takes a place.
 */
export async function readWeekIntakes(organizationId: string, ask: { from: string; to: string; cap: number }): Promise<{ rows: WeekRunRow[]; more: boolean }> {
    requireOrg('readWeekIntakes', organizationId);
    const w = weekRunWindow(ask);
    const cap = Math.min(Math.max(Math.trunc(ask.cap) || 1, 1), 999);
    type Row = IntakeRow & { status: string; is_implicit: boolean; enrollment_open: boolean; course: unknown };
    const rows = rowsOrThrow<Row>(await supabase.from('academy_sessions')
        .select(`${INTAKE_COLS}, status, is_implicit, enrollment_open, course:academy_courses!inner(id, title, status, organization_id)`)
        .eq('organization_id', organizationId).eq('enrollment_open', true).eq('is_implicit', false).in('status', [...OPEN_INTAKE_STATUSES])
        .eq('course.status', 'published').eq('course.organization_id', organizationId)
        .not('starts_at', 'is', null).lt('starts_at', w.to).or(weekRunOverlapOr(w.from))
        .order('starts_at', { ascending: true }).order('id', { ascending: true }).limit(cap + 1), "the week's open intakes");
    const out: WeekRunRow[] = [];
    for (const r of rows.slice(0, cap)) {
        const course = (Array.isArray(r.course) ? r.course[0] : r.course) as { id?: unknown; title?: unknown; status?: unknown; organization_id?: unknown } | null | undefined;
        // Held again after SQL: an implicit, closed or finished run, another org's or an unpublished course, outside the week.
        if (r.is_implicit !== false || r.enrollment_open !== true || !(OPEN_INTAKE_STATUSES as readonly string[]).includes(r.status)) continue;
        if (!course || course.id !== r.course_id || course.status !== 'published' || course.organization_id !== organizationId) continue;
        if (!runInWeek(r, w.fromMs, w.toMs)) continue;
        out.push(weekRunRowOf(r, typeof course.title === 'string' ? course.title : ''));
    }
    return { rows: out, more: rows.length > cap };
}

/** The lessons an enrolment has ticked, with when (an enrolment's own rows, its org asserted by the caller's read). */
export async function readTicks(enrollmentIds: readonly string[]): Promise<Array<{ id: number; enrollment_id: string; lesson_id: number; completed_at: string }>> {
    return fanOut('the lessons ticked', enrollmentIds, 'id, enrollment_id, lesson_id, completed_at',
        (chunk, cols, head) => supabase.from('academy_lesson_progress').select(cols, head ? { count: 'exact', head: true } : undefined)
            .in('enrollment_id', chunk) as unknown as FanOutQuery,
        ['id']);
}

// ── The viewer ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Who is reading: the caller as resolved by the dispatcher (their id and RESOLVED permissions), never a client value.
 * `reader`, the same acting member as the Wiki's gate reads them (clearance as it reads, held caveats, role), for a
 * lesson's links and required reading; absent, every link reads withheld and no reading is counted (fail closed).
 */
export interface AcademyViewer { userId: number; permissions: readonly string[]; reader?: WikiViewerCtx | null }
/** The ladder's answer (manage ⊇ instruct ⊇ view), as every gate reads it. */
export const holds = (viewer: AcademyViewer, permission: string): boolean => permissionSatisfied(viewer.permissions as string[], permission);

/** Of these member ids, how many are live (not departed) members of this org off the Client role (by its ROLE ID). Exact. */
export async function liveNonClientCount(organizationId: string, clientRoleId: number, ids: readonly number[]): Promise<number> {
    requireOrg('liveNonClientCount', organizationId);
    let n = 0;
    for (const chunk of chunksOf([...new Set(ids.filter(isId))])) {
        n += await countOf('the live members named', () => supabase.from('users').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).in('id', chunk).is('deleted_at', null).or(notClientFilter(clientRoleId)));
    }
    return n;
}
