// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A member leaving releases their Alliances work (lib/db/alliances/gone.ts allianceMemberGone)
// =============================================================================
// The REAL module against the two-org row store (tests/fixtures/allianceWorld.ts): their claims released (theirs only,
// in this org only), each claimed conversation's row owed again, their own copy of every other owed row closed
// `system:closed` while everyone else owed it keeps theirs, and a message whose last open row was theirs owed again.
// Which wires call it is tests/allianceGoneWires.test.ts's; the claimer re-owed and either org gone sit with every other
// resolve path.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/allianceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/allianceWorld')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/allianceWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/allianceWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
        usersHoldingPermission: w.holdersOf,
        userHoldsPermission: w.holdsPermission,
        liveMembersOnRoles: w.membersOnRoles,
    };
});
vi.mock('../lib/crypto.js', () => ({ encryptSecret: (v: string) => `enc:${v}`, decryptSecret: (v: string) => v, SENSITIVE_FIELDS: {} }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAllianceWorld, world, rowsOf, openOwed, owedTo, ORG_A, ORG_B, ROLE, U } = await import('./fixtures/allianceWorld');
const { allianceMemberGone } = await import('../lib/db/alliances/gone');

beforeEach(() => { resetAllianceWorld(); });

const table = (t: string) => world.store.tables[t];
const user = (id: number) => table('users').find((u) => u.id === id)!;

describe('their claims', () => {
    it('only the leaver\'s claims go, only in this org; a claimed conversation with no open row is not owed again', async () => {
        table('diplomatic_conversation_claims').push(
            { organization_id: ORG_B, conversation_id: 'c-theirs', claimed_by: U.bClaimer },
            { organization_id: ORG_B, conversation_id: 'c-other', claimed_by: U.bManager },
            { organization_id: ORG_A, conversation_id: 'c-theirs', claimed_by: U.aSender },
        );
        user(U.bClaimer).role_id = ROLE.clientB;
        const r = await allianceMemberGone(ORG_B, U.bClaimer);
        expect(r).toMatchObject({ claimsReleased: 1, reowed: 0 });
        expect(table('diplomatic_conversation_claims').map((c) => `${c.organization_id === ORG_A ? 'A' : 'B'}:${c.claimed_by}`).sort())
            .toEqual([`A:${U.aSender}`, `B:${U.bManager}`].sort());
        expect(rowsOf('alliance_message', 'c-theirs')).toEqual([]);
        // An id-only signal for the conversation whose claim went.
        expect(world.broadcasts).toEqual([{ org: ORG_B, event: 'diplomacy_update', payload: { conversationId: 'c-theirs', kind: 'conversation' } }]);
    });
});
