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
const alliances = await import('../lib/db/alliances');
const diplomacy = await import('../lib/db/diplomacy');
const { allianceMemberGone } = await import('../lib/db/alliances/gone');

beforeEach(() => { resetAllianceWorld(); });

const table = (t: string) => world.store.tables[t];
const user = (id: number) => table('users').find((u) => u.id === id)!;
/** A writes to B; B's conversation id. */
async function write(content: string): Promise<string> {
    await diplomacy.sendDiplomaticMessage(ORG_A, ORG_B, U.aSender, 'Envoy', content);
    return table('diplomatic_messages').filter((m) => m.organization_id === ORG_B).at(-1)!.conversation_id as string;
}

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

describe('their other owed rows', () => {
    it('their own copy of a request and a message closes system:closed; everyone else owed them keeps theirs; nothing new is owed', async () => {
        await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', null, U.aSender);
        const id = table('org_alliances')[0].id as string;
        const conv = await write('Hello');
        user(U.bSigner).deleted_at = '2026-10-22T00:00:00.000Z';
        const r = await allianceMemberGone(ORG_B, U.bSigner);
        expect(r.resolved).toBe(2);
        expect(rowsOf('alliance_request', id).find((x) => x.user_id === U.bSigner)!.resolved_by).toBe('system:closed');
        expect(owedTo('alliance_request', id)).toEqual([`B:${U.bSigner2}`]);
        expect(rowsOf('alliance_message', conv).find((x) => x.user_id === U.bSigner)!.resolved_by).toBe('system:closed');
        expect(owedTo('alliance_message', conv)).toEqual([`B:${U.bSigner2}`, `B:${U.bManager}`]);
        expect(rowsOf('alliance_message', conv)).toHaveLength(3);
    });

    it('a message whose last open row was theirs is owed again to the inbox\'s audience (owed until someone replies)', async () => {
        // Only the manager can answer it when it arrives; then the org names a diplomacy role.
        world.grants[U.bSigner] = ['alliance:sign'];
        world.grants[U.bSigner2] = ['alliance:sign'];
        const conv = await write('Hello');
        expect(owedTo('alliance_message', conv)).toEqual([`B:${U.bManager}`]);
        table('settings').push({ organization_id: ORG_B, key: 'alliancesConfig', value: { diplomacyRoleId: ROLE.diplomacyB } });
        user(U.bManager).role_id = ROLE.clientB;
        await allianceMemberGone(ORG_B, U.bManager);
        expect(owedTo('alliance_message', conv)).toEqual([`B:${U.bViewer}`]);
    });

    it('rows in the other org, fyi rows and other modules\' rows are never touched', async () => {
        table('notifications').push(
            { id: 9001, organization_id: ORG_B, user_id: U.bManager, type: 'alliance_request_nudged', kind: 'fyi', source: 'alliances', source_id: 'x', resolved_at: null },
            { id: 9002, organization_id: ORG_B, user_id: U.bManager, type: 'wiki_stale', kind: 'action', source: 'wiki', source_id: 'y', resolved_at: null },
        );
        await diplomacy.sendDiplomaticMessage(ORG_B, ORG_A, U.bManager, 'Liaison', 'To A');
        user(U.bManager).role_id = ROLE.clientB;
        await allianceMemberGone(ORG_B, U.bManager);
        expect(table('notifications').filter((n) => n.id === 9001 || n.id === 9002).map((n) => n.resolved_at)).toEqual([null, null]);
        expect(openOwed('alliance_message', table('diplomatic_messages').find((m) => m.organization_id === ORG_A)!.conversation_id as string))
            .toHaveLength(2);
    });
});

describe('failing', () => {
    it('a missing org is refused; a step that fails still lets the others run, then throws for the caller to log', async () => {
        await expect(allianceMemberGone(undefined as unknown as string, U.bSigner)).rejects.toThrow(/organizationId is required/);
        await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', null, U.aSender);
        const id = table('org_alliances')[0].id as string;
        world.store.fail = (call) => (call.table === 'diplomatic_conversation_claims' ? { code: 'XX000', message: 'boom' } : null);
        await expect(allianceMemberGone(ORG_B, U.bSigner)).rejects.toThrow(/1 step\(s\) failed/);
        expect(owedTo('alliance_request', id)).toEqual([`B:${U.bSigner2}`]);
    });
});
