// @vitest-environment node
// The casework register's cursor carries the instant its first page split the bands at (overdue, then the rest), and
// every later page splits them at that instant. A case read in the rest at page one's instant that falls due before page
// two is shown once in the walk, never skipped because page two no longer reads the overdue band. A cursor without its
// instant is malformed (the handler's 400), and a sealed cursor opens for its own viewer only.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, NOW, W, actor, resetWorld } = await import('./fixtures/peopleOpsReadsWorld');
const { readCaseworkPage } = await import('../lib/db/peopleOpsReads/casework');
const { parseCaseworkCursor } = await import('../lib/peopleOpsReads');
const { openCaseHandle, sealCaseHandle } = await import('../lib/caseHandle');

beforeEach(() => { resetWorld(); });

const base = { state: 'open' as const, kind: null, tier: null, owner: null, search: null, limit: 2, after: null };
const worker = actor(U.worker, ['hr:recruiter']);
const HOUR = 3_600_000;
const caseOf = (r: { withheld: boolean; id?: string; handle?: string }) =>
    (r.withheld ? openCaseHandle({ organizationId: ORG, userId: U.worker }, 'case', r.handle) : r.id);
const opened = (next: string | null) => openCaseHandle({ organizationId: ORG, userId: U.worker }, 'casework-cursor', next);

describe('the walk splits its bands at its first page\'s instant', () => {
    it('a case that falls due between pages is listed exactly once across the walk', async () => {
        const one = await readCaseworkPage(ORG, worker, base, NOW);
        expect(one.rows.map(caseOf)).toEqual([CASE.overdue, CASE.restricted]);
        const cursor = parseCaseworkCursor(opened(one.next));
        expect(cursor).toEqual(expect.objectContaining({ band: 'r', asOf: new Date(NOW).toISOString() }));
        // The appeal's stage falls due an hour after page one; page two is read an hour after that.
        (W.db.tables.hr_applications.find((r) => r.id === CASE.appeal) as Record<string, unknown>).stage_due_at = new Date(NOW + HOUR).toISOString();
        const two = await readCaseworkPage(ORG, worker, { ...base, limit: 25, after: cursor as never }, NOW + 2 * HOUR);
        const walk = [...one.rows, ...two.rows].map(caseOf);
        expect(walk.filter((id) => id === CASE.appeal)).toHaveLength(1);
        expect(two.rows.map(caseOf)).toEqual([CASE.sealed, CASE.appeal, CASE.application, CASE.restrictedApp]);
    });

    it('a first page splits at now, as before: a case already due reads overdue', async () => {
        (W.db.tables.hr_applications.find((r) => r.id === CASE.appeal) as Record<string, unknown>).stage_due_at = new Date(NOW - HOUR).toISOString();
        const one = await readCaseworkPage(ORG, worker, { ...base, limit: 25 }, NOW);
        expect(one.rows.map(caseOf).slice(0, 2)).toEqual([CASE.overdue, CASE.appeal]);
    });

    it('a cursor without its instant, a raw or a tampered one, is malformed; another viewer\'s does not open', async () => {
        expect(parseCaseworkCursor(`r|2026-10-01T00:00:00.000Z|${CASE.sealed}`)).toBe('bad');
        expect(parseCaseworkCursor(`r|2026-10-01T00:00:00.000Z|${CASE.sealed}|not-an-instant`)).toBe('bad');
        const one = await readCaseworkPage(ORG, worker, base, NOW);
        const tampered = `${String(one.next).slice(0, -2)}${String(one.next).endsWith('AA') ? 'BB' : 'AA'}`;
        expect(opened(tampered)).toBeNull();
        expect(openCaseHandle({ organizationId: ORG, userId: U.lead }, 'casework-cursor', one.next)).toBeNull();
        // A sealed cursor of the old three-part shape opens, and is still malformed.
        expect(parseCaseworkCursor(opened(sealCaseHandle({ organizationId: ORG, userId: U.worker }, 'casework-cursor', `r|2026-10-01T00:00:00.000Z|${CASE.sealed}`)))).toBe('bad');
    });
});
