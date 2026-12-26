// An owed unit transfer goes to the People Ops managers who could post it. It is posted at full on the member's transfer
// case, so a manager that case would refuse (the lead of the member's unit, by the recusal scope) is not owed it; none
// left, the whole desk is, told nobody can act on it yet (no case yet, so no Override to offer). Every other kind keeps
// its desk. Driven through the real tracker and its owed notice, over the row store.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/sanctionsWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/sanctionsWorld')).mockStructure(await o()));

const { W, ORG, U, HELD, JUDGMENT, resetSanctionsWorld, owedNotices } = await import('./fixtures/sanctionsWorld');
const S_ = await import('../lib/db/sanctions');
const { OWED_ROUTE_WORDS } = await import('../lib/db/owedRouting');
const { SANCTION_OWED_WORDS } = await import('../lib/sanctions');

const COURT = { kind: 'court' as const, id: U.owner };
const JSRC = { kind: 'judgment' as const, id: JUDGMENT };
const owesTransfer = () => S_.applySanctions(ORG, COURT, JSRC, [
    { key: 'unit_transfer', kind: 'unit_transfer', mode: 'owes', targetUserId: U.subject, params: { to_unit_id: 100 } },
]);

beforeEach(() => {
    resetSanctionsWorld();
    W.db.tables.settings = [];
    // Two People Ops managers: one outside the member's chain, and the lead of the member's unit (recused by scope).
    HELD[U.worker] = ['hr:manager'];
    HELD[U.lead] = ['hr:manager'];
    delete HELD[U.subject];
    delete HELD[U.complainant];
});

describe('an owed unit transfer goes to who can post it', () => {
    it('to the managers a transfer case would not refuse: never the lead of the member\'s unit, never the member', async () => {
        await owesTransfer();
        const sent = owedNotices();
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ to: { users: [U.worker] }, body: SANCTION_OWED_WORDS.body });
    });

    it('none left: the whole desk, told nobody can act on it yet, the member left out', async () => {
        delete HELD[U.worker];
        await owesTransfer();
        const sent = owedNotices();
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ to: { permission: 'hr:manager' }, excludeUserIds: [U.subject], body: OWED_ROUTE_WORDS.nobody });
    });
});
