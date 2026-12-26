import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The HR officer and interviewer pickers offer an office-granted recruiter
// =============================================================================
// The gate admits a member an office gives hr:recruiter, so lib/db/hr.ts getEligibleHROfficers lists them too: the
// office half of "who holds" (lib/db/officeGrants.ts officeHoldersOf) with the scope's EXACT list, never the ladder, never
// a Client. An office half that cannot be read leaves the role holders (a picker that lists fewer, never an error).

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
    users: [] as Row[],
    office: { state: 'none' } as { state: 'none' } | { state: 'unread' } | { state: 'ok'; members: Array<{ id: number; roleId: number }>; saturated: boolean },
    asked: [] as unknown[],
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const chain = () => {
        const b: Record<string, unknown> = {};
        for (const k of ['select', 'eq', 'is', 'order', 'limit']) b[k] = () => b;
        // The read is keyset-paged; every user is on the first page, so a page after a cursor is empty.
        let afterCursor = false;
        b.gt = () => { afterCursor = true; return b; };
        b.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: afterCursor ? [] : h.users, error: null }).then(resolve);
        return b;
    };
    return { ...actual, supabase: { from: () => chain() } };
});
vi.mock('../lib/db/officeGrants', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/officeGrants')>()),
    officeHoldersOf: async (org: string, permission: string, match: unknown, cap: number) => {
        h.asked.push({ org, permission, match, cap });
        return h.office;
    },
}));

const { getEligibleHROfficers } = await import('../lib/db/hr');

const ORG = 'org-1';
const row = (id: number, name: string, grants: string[]): Row => ({
    id, name, display_name: null, avatar_url: null,
    role: { role_permissions: grants.map((n) => ({ permission: { name: n } })) },
});

beforeEach(() => {
    h.users = [row(1, 'Recruiter by role', ['hr:recruiter']), row(2, 'Manager by role', ['hr:manager']), row(3, 'Recruits through an office', ['gov:view']), row(4, 'Plain', ['gov:view'])];
    h.office = { state: 'ok', members: [{ id: 3, roleId: 2 }], saturated: false };
    h.asked = [];
});

describe('getEligibleHROfficers and the office half', () => {
    it('the officer scope offers the member an office makes a recruiter, beside the role holders', async () => {
        // In name order (the pickers' order): Manager, Recruiter, Recruits.
        expect((await getEligibleHROfficers(ORG, 'officer')).map((u) => u.id)).toEqual([2, 1, 3]);
        expect(h.asked).toEqual([{ org: ORG, permission: 'hr:recruiter', match: { anyOf: ['hr:recruiter', 'hr:admin', 'hr:manager'] }, cap: 10000 }]);
    });

    it('the interviewer scope asks the office half with its own exact list (never the ladder)', async () => {
        expect((await getEligibleHROfficers(ORG, 'interviewer')).map((u) => u.id)).toEqual([1, 3]);
        expect(h.asked).toEqual([{ org: ORG, permission: 'hr:recruiter', match: { anyOf: ['hr:recruiter', 'hr:admin'] }, cap: 10000 }]);
    });

    it('an office half that cannot be read leaves the role holders, never an error', async () => {
        h.office = { state: 'unread' };
        expect((await getEligibleHROfficers(ORG, 'officer')).map((u) => u.id)).toEqual([2, 1]);
    });

    it('an office holder outside this org\'s live roster is never named (only rows the org-scoped read returned)', async () => {
        h.office = { state: 'ok', members: [{ id: 99, roleId: 2 }], saturated: false };
        expect((await getEligibleHROfficers(ORG, 'officer')).map((u) => u.id)).toEqual([2, 1]);
    });
});
