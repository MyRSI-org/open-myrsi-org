// The week's `onboarding`: an open onboarding track's review on the day it ends, under the People Ops switch and never a
// Client. Mine is the member record's onboarding read (subset `personnel_record`; lib/db/memberRecord.ts readWeekOnboarding
// on readRecordOnboarding's predicate): the member's own track always; a track they sponsor only where the record would
// send them its end (a staff view and a probation reader), so a plain-member sponsor gets no row. The record reads the
// People Ops switch itself, so this kind does: off is ABSENT, unread `failed`. The org (subset `people_onboarding`:
// hr:recruiter) through the Onboarding page's reader (lib/db/peopleOpsReads/onboarding.ts readWeekOrgOnboarding). A row:
// "Onboarding review", the member as a MemberChip where it is not the viewer's own. Never the verdict reason, checklist
// notes or an extension reason.

import { readWeekOnboarding } from '../../memberRecord.js';
import { readWeekOrgOnboarding } from '../../peopleOpsReads/onboarding.js';
import { moduleSwitchOf } from '../../common.js';
import type { WeekAdapter } from '../registry.js';
import type { WeekRow, WeekScope } from '../../../week/kinds.js';

export const ONBOARDING_WEEK_WORDS = Object.freeze({ review: 'Onboarding review' });

/** The member's record (the viewer's own resolves to `me` on the page). */
export const memberRecordWeekLink = (memberId: number): string => `?view=member-record&member=${memberId}`;
/** People Ops › Onboarding: The org's row. */
export const ONBOARDING_WEEK_LINK = '?view=people-ops&page=onboarding';

const MINE: readonly WeekScope[] = ['mine'];
const ORG: readonly WeekScope[] = ['org'];

export const onboardingWeekAdapter: WeekAdapter = {
    kind: 'onboarding',
    parts: [
        { key: 'record', mirrors: { subset: 'personnel_record' }, scopes: MINE },
        { key: 'all', mirrors: { subset: 'people_onboarding' }, scopes: ORG },
    ],
    scopes: ['mine', 'org'],
    statements: 1,
    async read({ organizationId, viewer, scope, window, parts, cap, clientRoleId }) {
        const ask = { from: window.from, to: window.to, cap };
        if (scope === 'org') {
            if (!parts.includes('all')) return { rows: [], more: false, partial: false };
            const got = await readWeekOrgOnboarding(organizationId, ask);
            return {
                rows: got.rows.map((t): WeekRow => ({
                    kind: 'onboarding',
                    id: t.id,
                    title: ONBOARDING_WEEK_WORDS.review,
                    sub: '',
                    at: t.endsAt,
                    endsAt: null,
                    link: ONBOARDING_WEEK_LINK,
                    mine: t.userId === viewer.id || t.sponsorUserId === viewer.id,
                    people: [t.userId],
                })),
                more: got.more,
                partial: false,
            };
        }
        if (!parts.includes('record')) return { rows: [], more: false, partial: false };
        // The record's own switch read (memberRecord.ts peopleOpsSwitch): off leaves the kind out, unread fails it.
        const on = await moduleSwitchOf(organizationId, 'hr');
        if (on === false) return { rows: [], more: false, partial: false, absent: true };
        if (on !== true) throw new Error('the People Ops switch could not be read');
        const got = await readWeekOnboarding(organizationId, viewer.id, viewer.permissions, clientRoleId, ask);
        return {
            rows: got.rows.map((t): WeekRow => {
                const row: WeekRow = {
                    kind: 'onboarding',
                    id: t.id,
                    title: ONBOARDING_WEEK_WORDS.review,
                    sub: '',
                    at: t.endsAt,
                    endsAt: null,
                    link: memberRecordWeekLink(t.memberId),
                    mine: true,
                };
                if (!t.own) row.people = [t.memberId];
                return row;
            }),
            more: got.more,
            partial: false,
        };
    },
};
