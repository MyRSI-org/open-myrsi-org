// The week's `run`: an Academy run's dates inside the week, the Academy switch and never a Client on every part. Mine:
// Learning's dates (subset `academy_learning`: academy:view; the viewer's live enrolments on dated runs,
// lib/db/academy/reads/common.ts readWeekLearningRuns) and the runs they hold (subset `academy_runs`: academy:instruct;
// lib/db/academy/reads/runs.ts readWeekHeldRuns), each its own part: one unread makes the kind partial beside the other, both
// unread `failed`. The org: every dated run for academy:instruct (`academy_runs`, readWeekRuns), else (`otherwise`) the
// course page's open intakes on published courses. One row: the course's title, the run's title and place, "Teaching",
// "Enrolled" or "Open intake" (Cancelled when called off). A row links what opens for this viewer: the run where its record
// does (a holder, a Learning Manager), else its course where published, else the Runs page that lists it (The org) or
// Learning (a learner's). Never an implicit run, a draft or in-review course's run to a non-holder, a roster, verdicts or
// attendance.

import { readWeekLearningRuns, readWeekIntakes, type WeekRunRow } from '../../academy/reads/common.js';
import { readWeekHeldRuns, readWeekRuns } from '../../academy/reads/runs.js';
import { academyCourseLink, academyPageLink, academyRunLink } from '../../../academyLinks.js';
import { pgCodeOf } from '../../search/text.js';
import { log as baseLog } from '../../../log.js';
import type { WeekAdapter } from '../registry.js';
import type { WeekRow, WeekScope } from '../../../week/kinds.js';

const log = baseLog.child({ module: 'db.week' });

export const RUN_WEEK_WORDS = Object.freeze({
    teaching: 'Teaching',
    enrolled: 'Enrolled',
    intake: 'Open intake',
    cancelled: 'Cancelled',
});

/** How the viewer stands to the run: teaching it opens the run; a learner and an intake open the course. */
export type RunWeekRole = 'teaching' | 'enrolled' | 'intake' | 'all';

/**
 * Where a row of The org's runs (academy:instruct) leads: the run where its record opens for this viewer (readAcademyRun:
 * a Learning Manager, or the run held), else its course where the Catalogue's page opens (published), else the Runs page,
 * which lists it. Never a record that answers this viewer its ONE not-found.
 */
export function orgRunLink(r: { id: string; courseId: string; opensRun: boolean; coursePublished: boolean }): string {
    if (r.opensRun) return academyRunLink(r.id);
    return r.coursePublished ? academyCourseLink(r.courseId) : academyPageLink('runs');
}

/**
 * Where a learner's row leads: its course where the Catalogue's page opens for them (published: courseReadableBy), else
 * Learning, which lists what they take. A course archived (only ever once its runs are over) or returned to draft answers a
 * learner its ONE not-found.
 */
export function learnerRunLink(r: { courseId: string; coursePublished: boolean }): string {
    return r.coursePublished ? academyCourseLink(r.courseId) : academyPageLink('learning');
}

/** A week row of one run, field by field; `link` given for The org's runs (orgRunLink) and a learner's (learnerRunLink), else by the role. */
export function runWeekRow(r: WeekRunRow, role: RunWeekRole, scope: WeekScope, link?: string): WeekRow {
    const place = typeof r.location === 'string' && r.location.trim() !== '' ? ` · ${r.location}` : '';
    const row: WeekRow = {
        kind: 'run',
        id: r.id,
        title: r.courseTitle,
        sub: `${r.title}${place}`,
        at: r.startsAt,
        endsAt: r.endsAt,
        link: link ?? (role === 'enrolled' || role === 'intake' ? academyCourseLink(r.courseId) : academyRunLink(r.id)),
        mine: scope === 'mine',
    };
    if (r.status === 'cancelled') row.status = RUN_WEEK_WORDS.cancelled;
    else if (role !== 'all') row.status = RUN_WEEK_WORDS[role];
    return row;
}

const MINE: readonly WeekScope[] = ['mine'];
const ORG: readonly WeekScope[] = ['org'];

/** One part's read, alone, or null when it did not answer (logged by its code, never its words). */
async function part<T>(organizationId: string, key: string, read: () => Promise<T>): Promise<T | null> {
    try {
        return await read();
    } catch (err) {
        log.warn('week: a part did not answer', { organizationId, kind: 'run', part: key, code: pgCodeOf(err) });
        return null;
    }
}

export const runWeekAdapter: WeekAdapter = {
    kind: 'run',
    parts: [
        { key: 'learning', mirrors: { subset: 'academy_learning' }, scopes: MINE },
        { key: 'held', mirrors: { subset: 'academy_runs' }, scopes: MINE },
        { key: 'all', mirrors: { subset: 'academy_runs' }, scopes: ORG },
        { key: 'intakes', mirrors: { subset: 'academy_course' }, otherwise: true, scopes: ORG },
    ],
    scopes: ['mine', 'org'],
    statements: 1,
    async read({ organizationId, viewer, scope, window, parts, cap }) {
        const ask = { from: window.from, to: window.to, cap };
        if (scope === 'org') {
            if (parts.includes('all')) {
                const got = await readWeekRuns(organizationId, { userId: viewer.id, permissions: viewer.permissions ?? [] }, ask);
                return { rows: got.rows.map((r) => runWeekRow(r, 'all', scope, orgRunLink(r))), more: got.more, partial: false };
            }
            if (parts.includes('intakes')) {
                const got = await readWeekIntakes(organizationId, ask);
                return { rows: got.rows.map((r) => runWeekRow(r, 'intake', scope)), more: got.more, partial: false };
            }
            return { rows: [], more: false, partial: false };
        }
        const rows: WeekRow[] = [];
        let more = false;
        let asked = 0;
        let unread = 0;
        // A run the viewer holds reads as Teaching even when they are also enrolled on it.
        if (parts.includes('held')) {
            asked++;
            const got = await part(organizationId, 'held', () => readWeekHeldRuns(organizationId, viewer.id, ask));
            if (got === null) unread++;
            else {
                for (const r of got.rows) rows.push(runWeekRow(r, 'teaching', scope));
                if (got.more) more = true;
            }
        }
        if (parts.includes('learning')) {
            asked++;
            const got = await part(organizationId, 'learning', () => readWeekLearningRuns(organizationId, viewer.id, ask));
            if (got === null) unread++;
            else for (const r of got) if (!rows.some((x) => x.id === r.id)) rows.push(runWeekRow(r, 'enrolled', scope, learnerRunLink(r)));
        }
        if (asked > 0 && unread === asked) throw new Error('the run parts did not answer');
        return { rows, more, partial: unread > 0 };
    },
};
