import { describe, it, expect } from 'vitest';

// =============================================================================
// FYI only, release 16.0, a registered tag that follows the Finances switch, counts and a link, past tense,
// never a name; written only where they are true (Finances on and the Member set reading the ledger; an active
// account with no alt). Run as a dry plan over the guarded read handle: nothing is written.
// =============================================================================

import {
    openBooksStep, altNameStep, openBooksNotice, altNameNotice, OPEN_BOOKS_PERMISSION, FINANCES_RULES_LINK, systemMemberRoleId,
} from '../lib/db/uplift/steps/finances';
import { guardDb } from '../lib/db/uplift/context';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeDraftProblems, releaseNoticeTagReach } from '../lib/releaseNotices';
import { makeRowStore, orgRow, systemRoleRows } from './fixtures/upliftRowStore';
import type { Row } from './fixtures/upliftRowStore';

const ORG = '00000000-0000-4000-8000-0000000000f1';
const OTHER = '00000000-0000-4000-8000-0000000000f2';
const org: UpliftOrg = { id: ORG, slug: 'fin-org', name: 'Fin Org', suspended: false };
const VIEW = 970;

const user = (id: number, organizationId: string, roleId: number, over: Row = {}): Row => ({ id, organization_id: organizationId, role_id: roleId, deleted_at: null, ...over });
const account = (id: number, organizationId: string, over: Row = {}): Row => ({ id, organization_id: organizationId, is_active: true, game_handle: null, ...over });

/** ORG: Client 11 · Member 12 · Dispatcher 13 · Admin 14. Four live members on the Member set read the ledger. */
const seed = (over: { finances?: boolean; memberReads?: boolean } = {}): Record<string, Row[]> => ({
    organizations: [{ ...orgRow(ORG, 'fin-org'), features: { finances: { enabled: over.finances ?? true } } }, { ...orgRow(OTHER, 'other'), features: {} }],
    permissions: [{ id: VIEW, name: OPEN_BOOKS_PERMISSION }],
    roles: [...systemRoleRows(ORG, 11), ...systemRoleRows(OTHER, 21)],
    role_permissions: over.memberReads === false ? [{ role_id: 22, permission_id: VIEW }] : [{ role_id: 12, permission_id: VIEW }, { role_id: 22, permission_id: VIEW }],
    users: [user(101, ORG, 12), user(102, ORG, 12), user(103, ORG, 12), user(104, ORG, 12), user(105, ORG, 12, { deleted_at: '2020-01-01T00:00:00.000Z' }),
        user(106, ORG, 11), user(201, OTHER, 22), user(202, OTHER, 22)],
    organization_bans: [],
    treasury_accounts: [account(1, ORG, { game_handle: 'LYRAR_BANK' }), account(2, ORG), account(3, ORG), account(4, ORG, { is_active: false }), account(5, OTHER)],
    release_notices: [],
    notifications: [],
});

const plan = (step: typeof openBooksStep, s: Record<string, Row[]>) => {
    const store = makeRowStore(s);
    return { store, out: step.plan({ org, db: guardDb(store.client, 'read', 't') }) };
};

describe('the Member role the open-books notice reads', () => {
    it('is found the way getSystemRoles finds it: the seeded four out of id order never name the Client', () => {
        const r = (id: number, name: string, is_system = true) => ({ id, name, is_system });
        expect(systemMemberRoleId([r(1, 'Member'), r(2, 'Client'), r(3, 'Dispatcher'), r(4, 'Admin')])).toBe(1);
        expect(systemMemberRoleId([r(1, 'Client'), r(2, 'Member'), r(3, 'Dispatcher'), r(4, 'Admin')])).toBe(2);
        // No Client placed and no role named Member: no slot, never the second role on a guess.
        expect(systemMemberRoleId([r(1, 'a', false), r(2, 'b', false), r(3, 'c', false)])).toBeNull();
    });
});

describe('finances.open_books', () => {
    it('tells the people who manage permission sets how many members could read the ledger, in past tense, no names', async () => {
        const { store, out } = plan(openBooksStep, seed());
        const { notices } = await out;
        expect(notices).toEqual([{
            module: 'finances', key: 'open_books', priority: 20, audiencePermission: 'admin:config:roles',
            title: 'Every member could read your treasury',
            body: 'When v16 arrived, 4 members could read every treasury entry, including who was paid what. That was the default. **Nothing changed with v16.** You can choose who sees the money in Finances › Accounts & rules.',
            link: FINANCES_RULES_LINK, linkLabel: 'Have a look →',
        }]);
        expect(releaseNoticeDraftProblems(notices[0])).toEqual([]);
        expect(store.calls.filter((c) => c.verb !== 'select')).toEqual([]);
    });

    it('is not written while Finances is off, or where the Member set does not read the ledger', async () => {
        expect((await plan(openBooksStep, seed({ finances: false })).out).notices).toEqual([]);
        expect((await plan(openBooksStep, seed({ memberReads: false })).out).notices).toEqual([]);
        expect(openBooksNotice(0)).toBeNull();
        expect(openBooksNotice(1)?.body).toContain('1 member could read');
    });
});

describe('finances.alt_name', () => {
    it('counts this org\'s ACTIVE accounts that name no alt', async () => {
        const { notices } = await plan(altNameStep, seed()).out;
        expect(notices).toEqual([expect.objectContaining({
            module: 'finances', key: 'alt_name', audiencePermission: 'finance:manage',
            title: '2 treasury accounts had no in-game alt',
            body: 'Members see the alt when they record a deposit. Add it in Finances › Accounts & rules.',
        })]);
        expect(releaseNoticeDraftProblems(notices[0])).toEqual([]);
        expect(altNameNotice(1)?.title).toBe('1 treasury account had no in-game alt');
        expect(altNameNotice(0)).toBeNull();
    });
});

describe('both steps', () => {
    it('owe nothing, belong to 16.0, write nothing, ride the module-reach finances tag, and are registered', () => {
        for (const step of [openBooksStep, altNameStep]) {
            expect(step.release).toBe('16.0');
            expect(step.owedSources).toEqual([]);
            expect(step.apply).toBeUndefined();
            expect(releaseNoticeTagReach(step.module)).toEqual(expect.objectContaining({ kind: 'module' }));
        }
        const ids = UPLIFT_STEPS.map((s) => s.id);
        expect(ids).toContain('finances.open_books');
        expect(ids).toContain('finances.alt_name');
    });
});
