// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A member who holds academy:view alone is off the staff stream that carries academy_update, so the catalogue has a BASE
// signal of its own, `academy_catalogue_update`, naming nothing: sent when a course is published, archived from
// published, restored to published, or a published course's details are edited; never for a draft's edit. A course
// archived while published keeps its published_at, and Restore brings it back published while its five checks still pass;
// one archived from any other stage loses the mark and comes back a draft. The REAL writers against the row store
// (tests/fixtures/academyWorld.ts).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/academyWorld')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return { ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()), usersHoldingPermission: w.holdersOf, userHoldsPermission: w.holdsPermission };
});
vi.mock('../lib/db/system.js', () => ({ awardCertification: async () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAcademyWorld, world, seedPassingOutline, ORG, C1, U } = await import('./fixtures/academyWorld');
const academy = await import('../lib/db/academy');
const { isStaffEvent } = await import('../lib/db/common');

const t = () => world.store.tables;
const course = () => t().academy_courses[0];
const catalogueSignals = () => world.broadcasts.filter((b) => b.event === 'academy_catalogue_update');

beforeEach(() => {
    resetAcademyWorld();
    seedPassingOutline();
    // No dated run left scheduled, so the course may be archived.
    t().academy_sessions[0].status = 'completed';
    course().published_at = '2026-11-01T00:00:00.000Z';
});

describe('The catalogue signal', () => {
    it('is a base event naming nothing', async () => {
        expect(isStaffEvent('academy_catalogue_update')).toBe(false);
        await academy.setCourseArchived(ORG, C1, true);
        expect(catalogueSignals()).toEqual([{ event: 'academy_catalogue_update', payload: {} }]);
    });

    it('a published course edited, published and restored: sent each time; a draft edited: not sent', async () => {
        await academy.updateCourse(ORG, C1, U.manager, true, { title: 'Renamed' });
        expect(catalogueSignals()).toHaveLength(1);
        course().status = 'draft';
        await academy.updateCourse(ORG, C1, U.manager, true, { title: 'Renamed again' });
        expect(catalogueSignals()).toHaveLength(1);
        course().status = 'pending_approval';
        await academy.approveCourse(ORG, C1, U.manager);
        expect(catalogueSignals()).toHaveLength(2);
        await academy.setCourseArchived(ORG, C1, true);
        await academy.setCourseArchived(ORG, C1, false);
        expect(catalogueSignals()).toHaveLength(4);
    });
});

describe('Restore brings a published course back published', () => {
    it('archived while published: back published, its published_at kept', async () => {
        await academy.setCourseArchived(ORG, C1, true);
        expect(course().status).toBe('archived');
        expect(course().published_at).toBe('2026-11-01T00:00:00.000Z');
        await academy.setCourseArchived(ORG, C1, false);
        expect(course().status).toBe('published');
    });

    it('archived from a draft: the mark goes, and it comes back a draft', async () => {
        course().status = 'draft';
        await academy.setCourseArchived(ORG, C1, true);
        expect(course().published_at).toBeNull();
        await academy.setCourseArchived(ORG, C1, false);
        expect(course().status).toBe('draft');
        expect(catalogueSignals()).toEqual([]);
    });

    it('archived while published but failing a check now: back a draft, never published unchecked', async () => {
        await academy.setCourseArchived(ORG, C1, true);
        t().academy_lesson_outcomes.length = 0;
        const guard = { id: C1, organizationId: ORG, title: 'x', status: 'archived', access: 'gated', delivery: 'cohort', certificationId: null, createdBy: U.instructor };
        expect(await academy.restoresPublished(ORG, guard)).toBe(false);
        await academy.setCourseArchived(ORG, C1, false);
        expect(course().status).toBe('draft');
    });
});
