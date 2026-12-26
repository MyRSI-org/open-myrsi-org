// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
    academyV16Step, academyCensus, academyV16Notices, publishChecksBody, PUBLISH_CHECKS_KEY, REFRESH_INTERVALS_KEY, REFRESH_INTERVALS_BODY,
    COURSES_LINK, CONSOLE_LINK,
} from '../lib/db/uplift/steps/academyV16';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import type { StepOutcome, UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeDraftProblems, releaseNoticeTagReach, releaseBodyPlain } from '../lib/releaseNotices';
import { isNotificationLink } from '../lib/notificationSpine';
import { permissionSatisfied } from '../lib/permissionImplications';
import { parseAddress } from '../lib/addressable';
import { makeRowStore, orgRow, type Row } from './fixtures/upliftRowStore';

// =============================================================================
// The Academy uplift step (lib/db/uplift/steps/academyV16.ts)
// =============================================================================
// Registered last, for 16.0, owing nothing. apply() returns every course waiting for review to a draft (frozen in review,
// it could never gain the lesson links check 4 asks for); two notices, only where the Academy is on: the publish checks
// (academy:instruct, so the authors and, by the ladder, the Learning Managers read the in-review count) and the refresh
// interval (admin:config:certifications). Counts and a link, past tense, never a title or a name.

const ORG = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';
const org: UpliftOrg = { id: ORG, slug: 'school', name: 'School', suspended: false };
const cid = (i: number) => `00000000-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`;
const course = (i: number, status: string, over: Row = {}): Row => ({
    id: cid(i), organization_id: ORG, status, title: `Secret course ${i}`, updated_at: '2026-10-01T00:00:00.000Z', created_by: 7, ...over,
});

const seed = (opts: { on?: boolean; certs?: number } = {}): Record<string, Row[]> => ({
    organizations: [
        { ...orgRow(ORG, 'school'), features: { academy: { enabled: opts.on ?? true } } },
        { ...orgRow(OTHER, 'other'), features: { academy: { enabled: true } } },
    ],
    academy_courses: [
        course(11, 'draft'), course(12, 'draft'), course(13, 'draft'),
        course(21, 'pending_approval'), course(22, 'pending_approval'),
        course(31, 'published'), course(41, 'archived'),
        course(51, 'pending_approval', { organization_id: OTHER }), course(52, 'draft', { organization_id: OTHER }),
    ],
    certifications: [
        ...Array.from({ length: opts.certs ?? 2 }, (_, i) => ({ id: 100 + i, organization_id: ORG, name: `Cert ${i}` })),
        { id: 900, organization_id: OTHER, name: 'Theirs' },
    ],
    release_notices: [],
});
const read = (store: ReturnType<typeof makeRowStore>) => guardDb(store.client, 'read', 't');
const write = (store: ReturnType<typeof makeRowStore>) => guardDb(store.client, 'step', 't');
const noPlan: StepOutcome = { notices: [], carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } };
const statusOf = (store: ReturnType<typeof makeRowStore>, i: number) => store.tables.academy_courses.find((c) => c.id === cid(i))?.status;
const keys = (out: StepOutcome) => out.notices.map((n) => [n.key, n.audiencePermission]);

describe('the step', () => {
    it('is registered last, for 16.0, under the academy tag (module reach), owing nothing', () => {
        expect(UPLIFT_STEPS.at(-11)).toBe(academyV16Step);
        expect(academyV16Step).toMatchObject({ id: 'academy.v16', release: '16.0', module: 'academy', owedSources: [] });
        expect(releaseNoticeTagReach('academy')).toEqual({ kind: 'module', moduleKey: 'academy' });
    });
});

describe('the census and the dry run', () => {
    it('counts this org only, exactly, and writes nothing', async () => {
        const store = makeRowStore(seed());
        expect(await academyCensus(read(store), ORG)).toEqual({ on: true, drafts: 3, inReview: 2, certificates: 2 });
        expect(store.writes()).toEqual([]);
    });

    it('plan (the dry run) returns nothing, and its notices count what apply would return', async () => {
        const store = makeRowStore(seed());
        const out = await academyV16Step.plan({ org, db: read(store) });
        expect(store.writes()).toEqual([]);
        expect(statusOf(store, 21)).toBe('pending_approval');
        expect(keys(out)).toEqual([[PUBLISH_CHECKS_KEY, 'academy:instruct'], [REFRESH_INTERVALS_KEY, 'admin:config:certifications']]);
        expect(out.defaulted).toEqual([{ what: expect.stringContaining('2 courses'), rule: 'D-140' }]);
    });

    it('a census it cannot read fails the step, never a zero', async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.table === 'academy_courses' ? { code: 'XX000', message: 'down' } : null);
        await expect(academyV16Step.plan({ org, db: read(store) })).rejects.toThrow(/could not count the org's draft courses/);
    });
});

describe('apply: the courses waiting for review go back to their authors', () => {
    it('returns this org\'s courses in review to drafts, and nothing else; the notice counts what went back', async () => {
        const store = makeRowStore(seed());
        const out = await academyV16Step.apply!({ org, db: read(store), write: write(store) }, noPlan);
        expect([21, 22].map((i) => statusOf(store, i))).toEqual(['draft', 'draft']);
        expect([11, 31, 41].map((i) => statusOf(store, i))).toEqual(['draft', 'published', 'archived']);
        expect(statusOf(store, 51)).toBe('pending_approval');          // another org's course is not touched
        expect(store.writes().map((w) => [w.verb, w.table])).toEqual([['update', 'academy_courses']]);
        expect(releaseBodyPlain(out.notices[0].body)).toBe(
            'When v16 arrived, a course began needing every lesson linked to what it teaches before it publishes. 3 drafts and 2 courses waiting for review were affected; the courses waiting went back to their authors to be linked.',
        );
        // A re-run finds none in review: it sends no write, and the notice counts the drafts it left.
        const again = await academyV16Step.apply!({ org, db: read(store), write: write(store) }, out);
        expect(again.defaulted).toEqual([]);
        expect(store.writes()).toHaveLength(1);                         // nothing in review: no write is sent at all
        expect(releaseBodyPlain(again.notices[0].body)).toMatch(/5 drafts were affected\.$/);
    });

    it('with the Academy off it still returns them, and says nothing', async () => {
        const store = makeRowStore(seed({ on: false }));
        const out = await academyV16Step.apply!({ org, db: read(store), write: write(store) }, noPlan);
        expect(statusOf(store, 21)).toBe('draft');
        expect(out.notices).toEqual([]);
        expect(store.calls.some((c) => c.table === 'certifications')).toBe(false);
    });
});

describe('the notices', () => {
    it('the in-review count reaches the authors: an instructor and a Learning Manager read it, a learner does not', async () => {
        const store = makeRowStore(seed());
        const out = await academyV16Step.plan({ org, db: read(store) });
        const checks = out.notices.find((n) => n.key === PUBLISH_CHECKS_KEY)!;
        expect(releaseBodyPlain(checks.body)).toContain('2 courses waiting for review');
        // The briefing reader's own audience rule (lib/db/releaseNotices.ts): permissionSatisfied over the held set.
        expect(permissionSatisfied(['academy:view', 'academy:instruct'], checks.audiencePermission!)).toBe(true);
        expect(permissionSatisfied(['academy:manage'], checks.audiencePermission!)).toBe(true);
        expect(permissionSatisfied(['academy:view'], checks.audiencePermission!)).toBe(false);
        expect(permissionSatisfied(['admin:config:certifications'], checks.audiencePermission!)).toBe(false);
        // It opens Courses, a page an author may open.
        expect(checks.link).toBe(COURSES_LINK);
        expect(parseAddress(COURSES_LINK)).toMatchObject({ view: 'academy', academyPage: 'courses' });
    });

    it('every draft is valid, generic and past tense: counts and a link, never a course title, no em dash', async () => {
        const store = makeRowStore(seed());
        const out = await academyV16Step.plan({ org, db: read(store) });
        expect(out.notices).toHaveLength(2);
        for (const d of out.notices) {
            expect(releaseNoticeDraftProblems(d)).toEqual([]);
            expect(isNotificationLink(d.link)).toBe(true);
            expect(d.body).toMatch(/^When v16 arrived, /);
            expect(`${d.title} ${d.body}`).not.toMatch(/Secret course|Cert \d|—/);
        }
        expect(out.notices[1]).toMatchObject({ body: REFRESH_INTERVALS_BODY, link: CONSOLE_LINK });
    });

    it('the publish checks say only what was affected', () => {
        expect(publishChecksBody(0, 1)).toMatch(/1 course waiting for review was affected, and \*\*went back to its authors\*\* to be linked\.$/);
        expect(publishChecksBody(1, 0)).toMatch(/1 draft was affected\.$/);
        expect(publishChecksBody(4, 1)).toMatch(/4 drafts and 1 course waiting for review were affected; the course waiting \*\*went back to its authors\*\*/);
    });

    it('nothing affected and no certificate: nothing to say', async () => {
        const store = makeRowStore({ ...seed({ certs: 0 }), academy_courses: [course(31, 'published')] });
        expect((await academyV16Step.plan({ org, db: read(store) })).notices).toEqual([]);
        expect(academyV16Notices({ on: true, drafts: 0, inReview: 0, certificates: 0 }, 0)).toEqual([]);
    });
});
