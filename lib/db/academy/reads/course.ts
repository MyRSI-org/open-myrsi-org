// `academy_course?id=`: academy:view in the map (the floor); the reader decides the rest, and answers ONE 404 (null
// here) to everyone it does not admit: a course missing or another org's, and a course not published to anyone but its
// authors (the course's instructors, holding academy:instruct) and Learning Managers.
//   - Every reader of a published course: its duration, award and its worth (live non-Client holders, exact; the
//     positions that ask for it), requirements with the viewer's meets and each certificate gap's remedy, the next open
//     intakes, the outline's titles, the competencies, and who teaches it with their runs and certified counts.
//   - Where the viewer stands on it (`you`, their own rows alone): their newest enrolment on a run of it that is not
//     withdrawn, the runs they asked to join and wait on, their course-wide reminder, and a self-paced course's one
//     hidden run while it takes people (the seat a member takes or asks for there).
//   - Its authors and Learning Managers also read Build (the lesson links, the five checks, the settings, the review
//     history keyset-paged at ACADEMY_REVIEW_PAGE with listMetaOf), Run (its runs) and Record (exact counts).
import { supabase } from '../../common.js';
import { signScalarMediaOne } from '../../../orgMediaScalar.js';
import { readExactly } from '../../exactReads.js';
import { listMetaOf } from '../../../listMeta.js';
import { quoteFilterValue } from '../../../pgrest.js';
import type { AcademyDelivery } from '../../../academy.js';
import type { PositionRequirement } from '../../../structure/requirements.js';
import {
    ACADEMY_INTAKES_MAX, ACADEMY_PAGE_MAX, ACADEMY_REVIEW_PAGE, type AcademyCourseRecord, type AcademyCourseYou, type AcademyIntake, type AcademyPerson, type AcademyRef,
} from '../../../academyReads.js';
import { clientRoleIdOf } from '../../structureMeets.js';
import { readPublishChecks } from '../build.js';
import { isCourseStaff } from './courseGate.js';
import { meetsFor } from './catalogue.js';
import { requiredReadingMinutes } from '../../wikiReading.js';
import { RUN_COLS, runRowsOf, type RunRow } from './runs.js';
import {
    FAN_OUT_CAP, barOf, block, certRef, countOf, durationOf, lessonIdsOf, encodeCursor, fanOut, isId, isUuid, liveNonClientCount, oneOf,
    personOf, readCertRefs, readCourseRequirements, readNextIntakes, readOutlines, readPeople, readRemedies, readTeachable, requireOrg, rowsOf,
    type AcademyViewer, type CourseOutline, type FanOutQuery,
} from './common.js';

const COURSE_COLS = 'id, title, description, icon, image_url, status, delivery, access, certification_id, unit_id, min_rank_id, created_by, published_at';
interface CourseRow {
    id: string; title: string; description: string | null; icon: string | null; image_url: string | null; status: string;
    delivery: string; access: string; certification_id: number | null; unit_id: number | null; min_rank_id: number | null; created_by: number;
    published_at: string | null;
}

async function refOf(organizationId: string, table: 'units' | 'ranks', id: number | null): Promise<AcademyRef | null> {
    if (!isId(id)) return null;
    const row = oneOf<{ id: number; name: string }>(await supabase.from(table as 'units').select('id, name')
        .eq('organization_id', organizationId).eq('id', id).maybeSingle(), `the ${table === 'units' ? 'unit' : 'rank'}`);
    return row ? { id: row.id, name: row.name } : null;
}

/**
 * The names of the certificates and specialisations a course asks for (this org's rows only), so its requirement lines
 * name them for every reader, not only one whose own data carries the org's lists ("Holds a certificate").
 */
async function readRequirementNames(organizationId: string, items: readonly PositionRequirement[]): Promise<{ certifications: AcademyRef[]; specialisations: AcademyRef[] }> {
    const certIds = [...new Set(items.flatMap((r) => (r.kind === 'certification' ? [r.certificationId] : [])))];
    const specIds = [...new Set(items.flatMap((r) => (r.kind === 'specialisation' ? [r.specialisationId] : [])))];
    const certs = certIds.length > 0 ? [...(await readCertRefs(organizationId, certIds)).values()].map((c) => ({ id: c.id, name: c.name })) : [];
    const specs = specIds.length > 0
        ? rowsOf<{ id: number; name: string }>(await supabase.from('specialization_tags').select('id, name')
            .eq('organization_id', organizationId).in('id', specIds).order('id', { ascending: true }).limit(specIds.length), 'the specialisations')
        : [];
    return { certifications: certs, specialisations: specs.map((s) => ({ id: s.id, name: s.name })) };
}

/** The certificate's live non-Client holders (exact) and the positions of this org that ask for it. */
async function readAwardWorth(organizationId: string, certificationId: number): Promise<{ holders: number; positions: AcademyRef[] }> {
    const holders = await readExactly<{ user_id: number }>('the certificate\'s holders', FAN_OUT_CAP,
        () => supabase.from('user_certifications').select('user_id', { count: 'exact', head: true }).eq('certification_id', certificationId),
        (from, to) => supabase.from('user_certifications').select('user_id').eq('certification_id', certificationId)
            .order('user_id', { ascending: true }).range(from, to));
    const clientRoleId = await clientRoleIdOf(organizationId);
    const asks = rowsOf<{ position_id: number }>(await supabase.from('position_requirements').select('position_id')
        .eq('organization_id', organizationId).eq('kind', 'certification').eq('certification_id', certificationId)
        .order('position_id', { ascending: true }).limit(1_000), 'the positions that ask for it');
    if (asks.length >= 1_000) throw new Error('the positions that ask for it: more than one page');
    const positions = await fanOut<{ id: number; name: string }>('the positions', asks.map((a) => a.position_id), 'id, name',
        (chunk, cols, head) => supabase.from('personnel_positions').select(cols, head ? { count: 'exact', head: true } : undefined)
            .eq('organization_id', organizationId).in('id', chunk) as unknown as FanOutQuery, ['id']);
    return {
        holders: await liveNonClientCount(organizationId, clientRoleId, holders.map((h) => h.user_id)),
        positions: positions.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id).map((p) => ({ id: p.id, name: p.name })),
    };
}

/** Who teaches it: each course instructor, with the runs of it they hold (dated, not cancelled) and the completions on those runs. */
async function readTaughtBy(organizationId: string, courseId: string): Promise<Array<{ person: AcademyPerson; runs: number; certified: number }>> {
    const instructors = rowsOf<{ user_id: number }>(await supabase.from('academy_course_instructors').select('user_id')
        .eq('course_id', courseId).order('user_id', { ascending: true }).limit(1_000), 'the course\'s instructors');
    if (instructors.length >= 1_000) throw new Error('the course\'s instructors: more than one page');
    const runs = await readExactly<{ id: string }>('the course\'s runs', FAN_OUT_CAP,
        () => supabase.from('academy_sessions').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('course_id', courseId).eq('is_implicit', false).neq('status', 'cancelled'),
        (from, to) => supabase.from('academy_sessions').select('id')
            .eq('organization_id', organizationId).eq('course_id', courseId).eq('is_implicit', false).neq('status', 'cancelled')
            .order('id', { ascending: true }).range(from, to));
    const runIds = runs.map((r) => r.id);
    const [teaching, completions, people] = await Promise.all([
        fanOut<{ id: number; session_id: string; user_id: number }>('who taught the runs', runIds, 'id, session_id, user_id',
            (chunk, cols, head) => supabase.from('academy_session_instructors').select(cols, head ? { count: 'exact', head: true } : undefined)
                .in('session_id', chunk) as unknown as FanOutQuery, ['id']),
        fanOut<{ id: string; session_id: string }>('the completions', runIds, 'id, session_id',
            (chunk, cols, head) => supabase.from('academy_enrollments').select(cols, head ? { count: 'exact', head: true } : undefined)
                .eq('organization_id', organizationId).in('session_id', chunk).eq('status', 'completed') as unknown as FanOutQuery, ['id']),
        readPeople(organizationId, instructors.map((i) => i.user_id)),
    ]);
    return instructors.flatMap((i) => {
        const person = personOf(people, i.user_id);
        if (!person) return [];
        const held = new Set(teaching.filter((t) => t.user_id === i.user_id).map((t) => t.session_id));
        return [{ person, runs: held.size, certified: completions.filter((c) => held.has(c.session_id)).length }];
    });
}

/** Where the viewer stands on a course: their own enrolments, asks and reminder on it, and a self-paced course's way in. */
async function readYou(organizationId: string, viewerId: number, courseId: string, delivery: string): Promise<AcademyCourseYou> {
    const runs = await readExactly<{ id: string; is_implicit: boolean | null; status: string; enrollment_open: boolean | null }>('the course\'s runs', FAN_OUT_CAP,
        () => supabase.from('academy_sessions').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('course_id', courseId),
        (from, to) => supabase.from('academy_sessions').select('id, is_implicit, status, enrollment_open')
            .eq('organization_id', organizationId).eq('course_id', courseId).order('id', { ascending: true }).range(from, to));
    const runIds = runs.map((r) => r.id);
    const [enrolments, asks, watch] = await Promise.all([
        fanOut<{ id: string; session_id: string; status: string; enrolled_at: string }>('your enrolments on it', runIds, 'id, session_id, status, enrolled_at',
            (chunk, cols, head) => supabase.from('academy_enrollments').select(cols, head ? { count: 'exact', head: true } : undefined)
                .eq('organization_id', organizationId).eq('student_id', viewerId).neq('status', 'withdrawn').in('session_id', chunk) as unknown as FanOutQuery, ['id']),
        fanOut<{ id: string; session_id: string }>('your asks on it', runIds, 'id, session_id',
            (chunk, cols, head) => supabase.from('academy_enrollment_requests').select(cols, head ? { count: 'exact', head: true } : undefined)
                .eq('organization_id', organizationId).eq('student_id', viewerId).eq('status', 'pending').in('session_id', chunk) as unknown as FanOutQuery, ['id']),
        supabase.from('academy_course_watches').select('id').eq('organization_id', organizationId).eq('user_id', viewerId)
            .eq('course_id', courseId).is('session_id', null).limit(1)
            .then((r) => rowsOf<{ id: string }>(r, 'your reminder')),
    ]);
    const newest = [...enrolments].sort((a, b) => String(b.enrolled_at).localeCompare(String(a.enrolled_at)) || b.id.localeCompare(a.id))[0];
    const implicit = delivery === 'self_paced'
        ? runs.find((r) => r.is_implicit === true && r.enrollment_open === true && r.status !== 'completed' && r.status !== 'cancelled')
        : undefined;
    return {
        enrolment: newest ? { id: newest.id, sessionId: newest.session_id, status: newest.status } : null,
        asked: [...new Set(asks.map((a) => a.session_id))].sort(),
        watching: watch.length > 0,
        selfPaced: implicit ? { sessionId: implicit.id } : null,
    };
}

export async function readAcademyCourse(
    organizationId: string, viewer: AcademyViewer, courseId: string,
    opts: { reviewsBefore: [string, number] | null } = { reviewsBefore: null }, nowMs: number = Date.now(),
): Promise<AcademyCourseRecord | null> {
    requireOrg('readAcademyCourse', organizationId);
    if (!isUuid(courseId)) return null;
    const course = oneOf<CourseRow>(await supabase.from('academy_courses').select(COURSE_COLS)
        .eq('organization_id', organizationId).eq('id', courseId).maybeSingle(), 'the course');
    if (!course) return null;
    const staff = await isCourseStaff(viewer, course.id);
    if (course.status !== 'published' && !staff) return null;

    const [outlines, outcomes, requirements, unit, minRank] = await Promise.all([
        readOutlines([course.id]),
        supabase.from('academy_outcomes').select('id, title, description, required').eq('course_id', course.id)
            .order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(1_000)
            .then((r) => rowsOf<{ id: number; title: string; description: string | null; required: boolean | null }>(r, 'the competencies')),
        readCourseRequirements(organizationId, [course.id]),
        refOf(organizationId, 'units', course.unit_id),
        refOf(organizationId, 'ranks', course.min_rank_id),
    ]);
    if (outcomes.length >= 1_000) throw new Error('the competencies: more than one page');
    const outline = outlines.get(course.id);
    // Each lesson's required reading, over the pages this reader may read.
    const required = await requiredReadingMinutes(organizationId, viewer.reader ?? null, lessonIdsOf([outline]));
    const items = requirements.get(course.id) ?? [];
    const bar = barOf(course, items);
    const meets = (await meetsFor(organizationId, viewer.userId, new Map([[course.id, bar]]), nowMs)).get(course.id);
    const gapCerts = (meets?.gaps ?? []).flatMap((g) => (g.kind === 'certification' ? [g.certificationId] : []));
    const [remedies, intakes, award, taughtBy, you, names] = await Promise.all([
        readRemedies(organizationId, gapCerts),
        // A course not published takes no one (enrol and ask both refuse it): none open.
        course.status === 'published' ? readNextIntakes(organizationId, [course.id], ACADEMY_INTAKES_MAX)
            : Promise.resolve({ next: new Map<string, AcademyIntake[]>(), open: new Map<string, number>() }),
        block(organizationId, 'the award and its worth', async () => {
            if (!isId(course.certification_id)) return null;
            const cert = certRef((await readCertRefs(organizationId, [course.certification_id])).get(course.certification_id));
            if (!cert) return null;
            return { certificate: cert, ...await readAwardWorth(organizationId, cert.id) };
        }),
        block(organizationId, 'who teaches it', () => readTaughtBy(organizationId, course.id)),
        block(organizationId, 'your place on it', () => readYou(organizationId, viewer.userId, course.id, course.delivery)),
        // A failed read leaves the names out: each line falls back to its plain words, never a wrong name.
        items.some((r) => r.kind !== 'tenure_days') ? block(organizationId, 'the requirement names', () => readRequirementNames(organizationId, items)) : null,
    ]);

    // A cover of ours is its key, signed for this gated read (lib/orgMediaScalar.ts).
    const cover = (await signScalarMediaOne(organizationId, 'academy', course, (c) => c.image_url, (c, image_url) => ({ ...c, image_url }))).image_url;
    const record: AcademyCourseRecord = {
        id: course.id, title: course.title, description: course.description ?? null, icon: course.icon ?? null, imageUrl: cover ?? null,
        status: course.status, delivery: course.delivery as AcademyDelivery, access: course.access, duration: durationOf(course.delivery, outline, required),
        award,
        requirements: {
            unit, minRank, items, remedies: gapCerts.flatMap((id) => { const r = remedies.get(id); return r && r.courseId !== course.id ? [r] : []; }),
            ...(names?.state === 'ok' ? { names: names.data } : {}),
        },
        intakes: intakes.next.get(course.id) ?? [],
        intakesOpen: intakes.open.get(course.id) ?? 0,
        outline: (outline?.modules ?? []).map((m) => ({
            id: m.id, title: m.title, lessons: m.lessons.map((l) => ({ id: l.id, title: l.title, minutes: l.estimated_minutes ?? null, requiredMinutes: required.get(l.id) ?? null })),
        })),
        competencies: outcomes.map((o) => ({ id: o.id, title: o.title, description: o.description ?? null, required: o.required !== false })),
        taughtBy,
        you,
    };
    if (meets) record.requirements.meets = meets;
    if (staff) record.staff = await readStaffSide(organizationId, viewer, course, outline, opts.reviewsBefore);
    return record;
}

async function readStaffSide(
    organizationId: string, viewer: AcademyViewer, course: CourseRow,
    outline: CourseOutline | undefined,
    reviewsBefore: [string, number] | null,
): Promise<NonNullable<AcademyCourseRecord['staff']>> {
    const lessonIds = (outline?.modules ?? []).flatMap((m) => m.lessons.map((l) => l.id));
    let reviewsQ = supabase.from('academy_course_reviews').select('id, decision, note, reviewed_by, created_at')
        .eq('organization_id', organizationId).eq('course_id', course.id);
    if (reviewsBefore) {
        const at = quoteFilterValue(reviewsBefore[0]);
        reviewsQ = reviewsQ.or(`created_at.lt.${at},and(created_at.eq.${at},id.lt.${reviewsBefore[1]})`);
    }
    const [links, checks, instructors, reviewRows, runRows, hidden] = await Promise.all([
        fanOut<{ id: string; lesson_id: number; outcome_id: number }>('the lesson links', lessonIds, 'id, lesson_id, outcome_id',
            (chunk, cols, head) => supabase.from('academy_lesson_outcomes').select(cols, head ? { count: 'exact', head: true } : undefined)
                .eq('organization_id', organizationId).in('lesson_id', chunk) as unknown as FanOutQuery, ['id']),
        readPublishChecks(organizationId, {
            id: course.id, organizationId, title: course.title, status: course.status, access: course.access, delivery: course.delivery,
            certificationId: course.certification_id ?? null, createdBy: course.created_by,
        }),
        supabase.from('academy_course_instructors').select('user_id').eq('course_id', course.id)
            .order('user_id', { ascending: true }).limit(1_000)
            .then((r) => rowsOf<{ user_id: number }>(r, 'the course\'s instructors')),
        reviewsQ.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(ACADEMY_REVIEW_PAGE + 1)
            .then((r) => rowsOf<{ id: number; decision: string; note: string | null; reviewed_by: number; created_at: string }>(r, 'the review history')),
        supabase.from('academy_sessions').select(RUN_COLS)
            .eq('organization_id', organizationId).eq('course_id', course.id).eq('is_implicit', false)
            .order('starts_at', { ascending: false, nullsFirst: false }).order('id', { ascending: false }).limit(ACADEMY_PAGE_MAX)
            .then((r) => rowsOf<RunRow>(r, 'the course\'s runs')),
        // A self-paced course's one hidden run, whatever its state: People in flight reads its roster.
        course.delivery === 'self_paced'
            ? supabase.from('academy_sessions').select('id')
                .eq('organization_id', organizationId).eq('course_id', course.id).eq('is_implicit', true)
                .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1)
                .then((r) => rowsOf<{ id: string }>(r, 'the course\'s hidden run'))
            : Promise.resolve([] as Array<{ id: string }>),
    ]);
    if (instructors.length >= 1_000) throw new Error('the course\'s instructors: more than one page');
    const reviews = reviewRows.slice(0, ACADEMY_REVIEW_PAGE);
    const people = await readPeople(organizationId, [...instructors.map((i) => i.user_id), ...reviews.map((r) => r.reviewed_by)]);
    const lastReview = reviews[reviews.length - 1];
    const byLesson = new Map<number, number[]>();
    for (const l of links) byLesson.set(l.lesson_id, [...(byLesson.get(l.lesson_id) ?? []), l.outcome_id]);
    return {
        build: {
            links: lessonIds.map((id) => ({ lessonId: id, outcomeIds: (byLesson.get(id) ?? []).sort((a, b) => a - b) })),
            checks,
            settings: {
                unitId: course.unit_id ?? null, minRankId: course.min_rank_id ?? null, certificationId: course.certification_id ?? null,
                instructors: instructors.flatMap((i) => { const p = personOf(people, i.user_id); return p ? [p] : []; }),
            },
            reviews: {
                rows: reviews.map((r) => ({ id: r.id, decision: r.decision, note: r.note ?? null, by: personOf(people, r.reviewed_by), at: r.created_at })),
                meta: listMetaOf(reviews, ACADEMY_REVIEW_PAGE, (r) => r.created_at),
                next: reviewRows.length > ACADEMY_REVIEW_PAGE && lastReview ? encodeCursor([lastReview.created_at, lastReview.id]) : null,
            },
        },
        // The first page of its runs, newest first; the Runs list (Course facet) pages further.
        runs: { rows: await runRowsOf(organizationId, viewer.userId, runRows), meta: listMetaOf(runRows, ACADEMY_PAGE_MAX), next: null },
        record: await block(organizationId, 'the course\'s record', () => readCourseCounts(organizationId, course)),
        hiddenRun: hidden[0]?.id ?? null,
        teachable: await readTeachable(organizationId),
        // What Restore brings an archived course back as (lib/db/academy.ts restoresPublished, the same rule).
        restoresTo: course.status !== 'archived' ? null
            : course.published_at && checks.every((c) => c.state !== 'fail') ? 'published' : 'draft',
    };
}

/** Exact counts over every run of the course, the implicit one included. */
async function readCourseCounts(organizationId: string, course: CourseRow): Promise<{ inFlight: number; completed: number; notAwarded: number; withdrawn: number }> {
    const runs = await readExactly<{ id: string }>('the course\'s runs', FAN_OUT_CAP,
        () => supabase.from('academy_sessions').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('course_id', course.id),
        (from, to) => supabase.from('academy_sessions').select('id').eq('organization_id', organizationId).eq('course_id', course.id)
            .order('id', { ascending: true }).range(from, to));
    const ids = runs.map((r) => r.id);
    const total = async (what: string, filter: (q: ReturnType<typeof enrolmentsOf>) => ReturnType<typeof enrolmentsOf>): Promise<number> => {
        let n = 0;
        for (let i = 0; i < ids.length; i += 100) {
            const chunk = ids.slice(i, i + 100);
            n += await countOf(what, () => filter(enrolmentsOf(organizationId, chunk)));
        }
        return n;
    };
    const [inFlight, completed, notAwarded, withdrawn] = await Promise.all([
        total('the learners in flight', (q) => q.in('status', ['enrolled', 'in_progress'])),
        total('the completions', (q) => q.eq('status', 'completed')),
        isId(course.certification_id) ? total('the completions not awarded', (q) => q.eq('status', 'completed').is('awarded_at', null)) : Promise.resolve(0),
        total('the withdrawals', (q) => q.eq('status', 'withdrawn')),
    ]);
    return { inFlight, completed, notAwarded, withdrawn };
}

const enrolmentsOf = (organizationId: string, sessionIds: string[]) =>
    supabase.from('academy_enrollments').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).in('session_id', sessionIds);
