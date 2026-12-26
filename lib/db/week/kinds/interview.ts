// The week's `interview`: an interview's slot inside the week, under the People Ops switch and never a Client. Mine, two
// parts read one after the other: the seats (subset `people_interviews`, any panellist: readMyInterviewRows' seat gate, so
// a recused seat, a party, the subject and a candidate on their own panel read none; lib/db/peopleOpsReads/interviews.ts
// readWeekMyInterviews) and the viewer's own applications' interviews (the `hr` bundle's self projection, hr:view;
// lib/db/hr.ts readWeekOwnInterviews); one unread is partial beside the other, both unread `failed`. The org
// (`people_interviews` scope all: hr:recruiter, mirrored by `people_recruitment`, the same gate and switch) at full access
// only (readWeekAllInterviews). A row: "Interview" and the opening's title, or "Your interview" with its protocol and its
// lead as a MemberChip. A seat's row links Recruitment › Interviews only where that page opens (a caseworker), else People
// Ops, where the seat's own notice goes. Never the candidate's name, a withheld slot, answers, scores, notes or a case the
// viewer cannot read.

import { readWeekAllInterviews, readWeekMyInterviews, type WeekInterviewRow } from '../../peopleOpsReads/interviews.js';
import { readWeekOwnInterviews, type WeekOwnInterview } from '../../hr.js';
import { PEOPLE_OPS_CASEWORK_PERMISSION } from '../../../peopleOps.js';
import { permissionSatisfied } from '../../../permissionImplications.js';
import { pgCodeOf } from '../../search/text.js';
import { log as baseLog } from '../../../log.js';
import type { WeekAdapter } from '../registry.js';
import type { WeekRow, WeekScope } from '../../../week/kinds.js';

const log = baseLog.child({ module: 'db.week' });

export const INTERVIEW_WEEK_WORDS = Object.freeze({
    interview: 'Interview',
    yours: 'Your interview',
});

/** Recruitment › Interviews (People Ops): an officer's row, and a seat's where that page opens for the viewer. */
export const INTERVIEWS_WEEK_LINK = '?view=people-ops&page=recruitment&tab=interviews';
/** People Ops itself: a seat's row for a panellist who is no caseworker (the seat's notice's place; no page lists their seats). */
export const PEOPLE_OPS_WEEK_LINK = '?view=people-ops';
/** The member's own record's Requests: an own application's row. */
export const OWN_REQUESTS_WEEK_LINK = '?view=me&tab=requests';

/** Whether Recruitment › Interviews opens for these permissions: its page's own gate (lib/moduleNav.ts HR_CASEWORK). */
export function interviewsPageOpens(permissions: readonly string[]): boolean {
    return permissionSatisfied(permissions, PEOPLE_OPS_CASEWORK_PERMISSION) || permissionSatisfied(permissions, 'hr:admin');
}

/** A seat's or an officer's row: when, and the opening; never who the candidate is. `link`: where it opens for this viewer. */
export function interviewWeekRow(r: WeekInterviewRow, scope: WeekScope, link: string = INTERVIEWS_WEEK_LINK): WeekRow {
    return {
        kind: 'interview',
        id: r.id,
        title: INTERVIEW_WEEK_WORDS.interview,
        sub: r.openingTitle ?? '',
        at: r.scheduledAt,
        endsAt: null,
        link,
        mine: scope === 'mine',
    };
}

/** An own application's row: when, which protocol, who leads (the self projection's three). */
export function ownInterviewWeekRow(r: WeekOwnInterview): WeekRow {
    const row: WeekRow = {
        kind: 'interview',
        id: r.id,
        title: INTERVIEW_WEEK_WORDS.yours,
        sub: r.protocol ?? '',
        at: r.scheduledAt,
        endsAt: null,
        link: OWN_REQUESTS_WEEK_LINK,
        mine: true,
    };
    if (r.leadId !== null) row.people = [r.leadId];
    return row;
}

const MINE: readonly WeekScope[] = ['mine'];
const ORG: readonly WeekScope[] = ['org'];

/** One part's read, alone, or null when it did not answer (logged by its code, never its words). */
async function part<T>(organizationId: string, key: string, read: () => Promise<T>): Promise<T | null> {
    try {
        return await read();
    } catch (err) {
        log.warn('week: a part did not answer', { organizationId, kind: 'interview', part: key, code: pgCodeOf(err) });
        return null;
    }
}

export const interviewWeekAdapter: WeekAdapter = {
    kind: 'interview',
    parts: [
        { key: 'seats', mirrors: { subset: 'people_interviews' }, scopes: MINE },
        { key: 'own', mirrors: { subset: 'hr' }, scopes: MINE },
        { key: 'all', mirrors: { subset: 'people_recruitment' }, scopes: ORG },
    ],
    scopes: ['mine', 'org'],
    statements: 1,
    async read({ organizationId, viewer, scope, window, parts, cap }) {
        const ask = { from: window.from, to: window.to, cap };
        const actor = { userId: viewer.id, permissions: viewer.permissions ?? [] };
        if (scope === 'org') {
            if (!parts.includes('all')) return { rows: [], more: false, partial: false };
            const got = await readWeekAllInterviews(organizationId, actor, ask);
            return { rows: got.rows.map((r) => interviewWeekRow(r, scope)), more: got.more, partial: got.partial };
        }
        const rows: WeekRow[] = [];
        let more = false;
        let partial = false;
        let asked = 0;
        let unread = 0;
        if (parts.includes('seats')) {
            asked++;
            const got = await part(organizationId, 'seats', () => readWeekMyInterviews(organizationId, actor, ask));
            if (got === null) unread++;
            else {
                const link = interviewsPageOpens(actor.permissions) ? INTERVIEWS_WEEK_LINK : PEOPLE_OPS_WEEK_LINK;
                for (const r of got.rows) rows.push(interviewWeekRow(r, scope, link));
                if (got.more) more = true;
                if (got.partial) partial = true;
            }
        }
        if (parts.includes('own')) {
            asked++;
            const got = await part(organizationId, 'own', () => readWeekOwnInterviews(organizationId, viewer.id, ask));
            if (got === null) unread++;
            else {
                for (const r of got.rows) if (!rows.some((x) => x.id === r.id)) rows.push(ownInterviewWeekRow(r));
                if (got.more) more = true;
            }
        }
        if (asked > 0 && unread === asked) throw new Error('the interview parts did not answer');
        return { rows, more, partial: partial || unread > 0 };
    },
};
