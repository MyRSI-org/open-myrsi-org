// What v16 did to the Academy. Registered LAST (the registry is append-only). FYI only (`owedSources: []`): it owes nobody
// anything, so the registry's owed-work tripwire stays untouched; old pending asks get no owed row (Instruction lists them).
//
//   plan()   counts, never names: whether the Academy is on for the org, its drafts, its courses waiting for review and its
//            certificates. A dry run writes nothing.
//   apply()  RETURNS every course waiting for review to a draft (status `pending_approval` → `draft`), guarded on the status
//            it read: a course in review is frozen, so it cannot gain the lesson links check 4 now asks for, and only its
//            authors can add them. In every org, Academy on or off (the rule is the data's). No review row is written (a
//            review names its reviewer, and nobody reviewed it); no owed row is resolved (the uplift runs before the v16
//            deploy, so no course carries v16's review owed row, and the runner owns notifications).
//
// RELEASE NOTICES (tag `academy`, module reach: dropped while the Academy is off; written only for an org with the Academy
// on): academy_publish_checks academy:instruct drafts + courses in review > 0: courses began needing every lesson linked
//                                                before they publish; N drafts and M courses waiting for review were
//                                                affected, the M returned to their authors. A release notice names one
//                                                permission, never a person: academy:instruct reaches every instructor (the
//                                                authors among them) and, by the ladder, every Learning Manager, once.
//                                                Links Courses.
//   academy_refresh_intervals  admin:config:certifications  the org has a certificate: certificates gained a refresh interval,
//                                                none was set, so nobody's lapsed. Links the console (a release link
//                                                cannot name `structure.credentials`: the spine refuses a dot in a value).

import { academyPageLink } from '../../../academyLinks.js';
import { moduleOn } from '../../../modules.js';
import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import { countExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep, UpliftWriteCtx } from '../types.js';
import { UpliftStepError } from '../types.js';

/** The five checks refuse on Submit and on Publish alike; check 4 is "every lesson teaches a competency". */
export const ACADEMY_V16_RULE = 'D-140';
/** The tag (lib/modules.ts `academy`, module reach). */
export const ACADEMY_NOTICE_MODULE = 'academy';
export const PUBLISH_CHECKS_KEY = 'academy_publish_checks';
export const REFRESH_INTERVALS_KEY = 'academy_refresh_intervals';
/** Who builds courses: every instructor, and every Learning Manager through the ladder (academy:manage implies it). */
export const PUBLISH_CHECKS_AUDIENCE = 'academy:instruct';
export const REFRESH_INTERVALS_AUDIENCE = 'admin:config:certifications';
export const COURSES_LINK = academyPageLink('courses');
export const COURSES_LINK_LABEL = 'Open Courses →';
export const CONSOLE_LINK = 'admin';
export const CONSOLE_LINK_LABEL = 'Open the console →';

const IN_REVIEW = 'pending_approval';
const DRAFT = 'draft';

export interface AcademyCensus {
    /** The Academy switch (lib/modules.ts moduleOn: on only when `enabled === true`). */
    on: boolean;
    drafts: number;
    inReview: number;
    certificates: number;
}

const n = (count: number, one: string, many: string): string => `${count.toLocaleString('en-GB')} ${count === 1 ? one : many}`;

async function academyOn(db: UpliftDb, organizationId: string): Promise<boolean> {
    const { data, error } = await db.from('organizations').select('features').eq('id', organizationId).maybeSingle();
    if (error) throw new UpliftStepError("could not read the org's module switches", { cause: error });
    if (!data) throw new UpliftStepError('the organisation row was not found');
    const raw = (data as { features?: unknown }).features;
    const features = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, { enabled?: boolean } | undefined> : {};
    return moduleOn(features, 'academy');
}

const countCourses = (db: UpliftDb, organizationId: string, status: string, what: string) =>
    countExactly(what, () => db.from('academy_courses').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('status', status));

/** The org's Academy as v16 finds it: counts only, every one exact. Org-scoped: throws without an org. */
export async function academyCensus(db: UpliftDb, organizationId: string): Promise<AcademyCensus> {
    if (!organizationId) throw new Error('academyCensus: organizationId is required');
    const on = await academyOn(db, organizationId);
    const drafts = await countCourses(db, organizationId, DRAFT, "the org's draft courses");
    const inReview = await countCourses(db, organizationId, IN_REVIEW, "the org's courses waiting for review");
    const certificates = on
        ? await countExactly("the org's certificates", () => db.from('certifications').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId))
        : 0;
    return { on, drafts, inReview, certificates };
}

/** Every course waiting for review goes back to a draft, guarded on the status it read. Returns how many went back. */
export async function returnCoursesInReview(db: UpliftDb, organizationId: string, nowIso: string): Promise<number> {
    if (!organizationId) throw new Error('returnCoursesInReview: organizationId is required');
    const { data, error } = await db.from('academy_courses')
        .update({ status: DRAFT, updated_at: nowIso })
        .eq('organization_id', organizationId)
        .eq('status', IN_REVIEW)
        .select('id');
    if (error) throw new UpliftStepError('could not return the courses waiting for review', { cause: error });
    return ((data ?? []) as Array<{ id: string }>).length;
}

export const PUBLISH_CHECKS_TITLE = 'Courses need every lesson linked before they publish';
export function publishChecksBody(drafts: number, inReview: number): string {
    const lead = 'When v16 arrived, a course began needing every lesson linked to what it teaches before it publishes.';
    if (inReview === 0) return `${lead} ${n(drafts, 'draft was', 'drafts were')} affected.`;
    const back = inReview === 1 ? '**went back to its authors** to be linked' : '**went back to their authors** to be linked';
    if (drafts === 0) return `${lead} ${n(inReview, 'course waiting for review was', 'courses waiting for review were')} affected, and ${back}.`;
    const waiting = n(inReview, 'course waiting for review', 'courses waiting for review');
    return `${lead} ${n(drafts, 'draft', 'drafts')} and ${waiting} were affected; ${inReview === 1 ? 'the course waiting' : 'the courses waiting'} ${back}.`;
}

export const REFRESH_INTERVALS_TITLE = 'Certificates can need a refresh';
export const REFRESH_INTERVALS_BODY = "When v16 arrived, a certificate could carry a refresh interval. None was set, so nobody's certificate lapsed. The clock starts on the day one is set.";

/** The step's notices for a census and what went back (pure, so the tests read the words the run writes). */
export function academyV16Notices(c: AcademyCensus, returned: number): ReleaseNoticeDraft[] {
    if (!c.on) return [];
    const out: ReleaseNoticeDraft[] = [];
    if (c.drafts + returned > 0) {
        out.push({
            module: ACADEMY_NOTICE_MODULE, key: PUBLISH_CHECKS_KEY, priority: 52, audiencePermission: PUBLISH_CHECKS_AUDIENCE,
            title: PUBLISH_CHECKS_TITLE, body: publishChecksBody(c.drafts, returned), link: COURSES_LINK, linkLabel: COURSES_LINK_LABEL,
        });
    }
    if (c.certificates > 0) {
        out.push({
            module: ACADEMY_NOTICE_MODULE, key: REFRESH_INTERVALS_KEY, priority: 58, audiencePermission: REFRESH_INTERVALS_AUDIENCE,
            title: REFRESH_INTERVALS_TITLE, body: REFRESH_INTERVALS_BODY, link: CONSOLE_LINK, linkLabel: CONSOLE_LINK_LABEL,
        });
    }
    return out;
}

const outcome = (returned: number, verb: string, notices: ReleaseNoticeDraft[]): StepOutcome => ({
    notices,
    carried: 0,
    defaulted: returned > 0 ? [{ what: `courses waiting for review, ${verb} to their authors as drafts: ${n(returned, 'course', 'courses')}`, rule: ACADEMY_V16_RULE }] : [],
    unmatched: { count: 0, ids: [] },
});

export const academyV16Step: UpliftStep = Object.freeze({
    id: 'academy.v16',
    // The v16.0 step, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: ACADEMY_NOTICE_MODULE,
    rule: ACADEMY_V16_RULE,
    owedSources: Object.freeze([]),
    async plan(ctx: UpliftReadCtx): Promise<StepOutcome> {
        if (!ctx.org.id) throw new Error('academy.v16 plan: organizationId is required');
        const c = await academyCensus(ctx.db, ctx.org.id);
        return outcome(c.inReview, 'to go back (a dry run returns nothing)', academyV16Notices(c, c.inReview));
    },
    async apply(ctx: UpliftWriteCtx): Promise<StepOutcome> {
        if (!ctx.org.id) throw new Error('academy.v16 apply: organizationId is required');
        const c = await academyCensus(ctx.db, ctx.org.id);
        // Nothing in review, nothing written: a re-run (or an org with none) sends no write at all.
        const returned = c.inReview > 0 ? await returnCoursesInReview(ctx.write, ctx.org.id, new Date().toISOString()) : 0;
        return outcome(returned, 'gone back', academyV16Notices(c, returned));
    },
});
