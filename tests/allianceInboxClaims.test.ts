// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The inbox's claims, hands and per-member reads (lib/db/alliances/inbox.ts)
// =============================================================================
// The REAL writers against the two-org row store. A claim takes an unclaimed conversation (claim-first: one winner); a
// hand gives one to a live alliance:view holder of ours, never a Client (by ROLE ID), a banned member, someone without
// alliance:view or another org's member; reads are per member. Every conversation id from the wire is asserted in the
// caller's org first: another org's conversation is ONE 404 and nothing is written.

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
vi.mock('../lib/crypto.js', () => ({
    encryptSecret: (v: string) => `enc:${v}`,
    decryptSecret: (v: string) => (v.startsWith('enc:') ? v.slice(4) : v),
    SENSITIVE_FIELDS: {},
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAllianceWorld, world, owedTo, banPermanently, ORG_A, ORG_B, U } = await import('./fixtures/allianceWorld');
const diplomacy = await import('../lib/db/diplomacy');
const { claimConversation, handConversation, markReadBy } = await import('../lib/db/alliances/inbox');
const { SecurityDenial } = await import('../lib/errors');

const table = (t: string) => world.store.tables[t] ?? [];

/** A writes to B over a live pair; returns the conversation id (B holds a copy, and so does A). */
async function conversation(): Promise<string> {
    table('org_alliances').push({ id: 'live-ab', org_a_id: ORG_A, org_b_id: ORG_B, type: 'Alliance', status: 'Active', initiated_by: ORG_A });
    await diplomacy.sendDiplomaticMessage(ORG_A, ORG_B, U.aSender, 'Envoy', 'Hello');
    return table('diplomatic_messages')[0].conversation_id as string;
}
/** A conversation only ORG_A holds a copy of (A's with a third org): never B's to touch. */
const A_ONLY = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';

let conv: string;
beforeEach(async () => {
    resetAllianceWorld();
    conv = await conversation();
    table('diplomatic_messages').push({
        id: 'a-only', conversation_id: A_ONLY, organization_id: ORG_A, partner_org_id: '33333333-3333-4333-8333-333333333333',
        sender_org_id: ORG_A, sender_user_id: U.aSender, sender_display_name: 'Envoy', content: 'Elsewhere', is_read: true, created_at: '2026-10-22T00:00:00.000Z',
    });
});

const claims = () => table('diplomatic_conversation_claims').map((c) => `${c.organization_id === ORG_A ? 'A' : 'B'}:${String(c.conversation_id).slice(0, 4)}:${c.claimed_by}`);

async function goneFor(p: Promise<unknown>): Promise<void> {
    const writes = world.store.writes().length;
    const e = await p.then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(SecurityDenial);
    expect(e).toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404, auditEvent: 'authz.cross_org.denied' });
    expect(world.store.writes()).toHaveLength(writes);
}

describe('the conversation id is asserted in the caller\'s org before any use', () => {
    it('another org\'s conversation, a malformed id or none at all is ONE 404 for a claim, a hand and a read, and nothing is written', async () => {
        for (const id of [A_ONLY, 'not-a-uuid', '00000000-0000-4000-8000-000000000000', undefined]) {
            await goneFor(claimConversation(ORG_B, id, U.bManager));
            await goneFor(handConversation(ORG_B, id, U.bViewer, U.bManager));
            await goneFor(markReadBy(ORG_B, id, U.bManager));
        }
        expect(table('diplomatic_conversation_claims')).toEqual([]);
        expect(table('diplomatic_reads')).toEqual([]);
    });

    it('v15\'s mark_read is per member through the same assert (another org\'s conversation is the 404, its org-wide bit untouched)', async () => {
        await goneFor(diplomacy.markConversationRead(ORG_B, A_ONLY, U.bManager));
        expect(table('diplomatic_messages').find((m) => m.id === 'a-only')!.is_read).toBe(true);
        await diplomacy.markConversationRead(ORG_B, conv, U.bManager);
        expect(table('diplomatic_reads').map((r) => `${r.organization_id === ORG_B ? 'B' : 'A'}:${r.user_id}`)).toEqual([`B:${U.bManager}`]);
    });
});

describe('claims', () => {
    it('a claim takes an unclaimed conversation for the caller; the claimer owes the next message alone', async () => {
        await diplomacy.sendDiplomaticMessage(ORG_B, ORG_A, U.bManager, 'Liaison', 'Reply');
        await expect(claimConversation(ORG_B, conv, U.bClaimer)).resolves.toEqual({ conversationId: conv, claimedBy: U.bClaimer });
        expect(claims()).toEqual([`B:${conv.slice(0, 4)}:${U.bClaimer}`]);
        await diplomacy.sendDiplomaticMessage(ORG_A, ORG_B, U.aSender, 'Envoy', 'Next');
        expect(owedTo('alliance_message', conv, ORG_B)).toEqual([`B:${U.bClaimer}`]);
    });

    it('a claim leaves what is already owed with whoever holds it (only a reply, a hand or a gone path moves it)', async () => {
        await claimConversation(ORG_B, conv, U.bClaimer);
        expect(owedTo('alliance_message', conv, ORG_B)).toEqual([`B:${U.bSigner}`, `B:${U.bSigner2}`, `B:${U.bManager}`]);
    });

    it('someone else\'s claim is refused CLAIMED (409) and kept; the claimer claiming again is a no-op', async () => {
        await claimConversation(ORG_B, conv, U.bClaimer);
        await expect(claimConversation(ORG_B, conv, U.bManager)).rejects.toMatchObject({ clientCode: 'CLAIMED', httpStatus: 409 });
        await expect(claimConversation(ORG_B, conv, U.bClaimer)).resolves.toEqual({ conversationId: conv, claimedBy: U.bClaimer });
        expect(claims()).toEqual([`B:${conv.slice(0, 4)}:${U.bClaimer}`]);
    });

    it('two members claiming at once: one claim, one CLAIMED (claim-first on the claim\'s key)', async () => {
        const settled = await Promise.allSettled([claimConversation(ORG_B, conv, U.bClaimer), claimConversation(ORG_B, conv, U.bManager)]);
        expect(settled.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected']);
        expect(table('diplomatic_conversation_claims')).toHaveLength(1);
    });

    it('a claim is per org: A claiming its own copy of the same conversation leaves B\'s unclaimed', async () => {
        await claimConversation(ORG_A, conv, U.aSigner);
        expect(claims()).toEqual([`A:${conv.slice(0, 4)}:${U.aSigner}`]);
        await claimConversation(ORG_B, conv, U.bManager);
        expect(claims()).toHaveLength(2);
    });
});

describe('hands: only to a live alliance:view holder of ours', () => {
    it('a hand moves the claim to the target, claimed or not, and refuses the one who already has it', async () => {
        await handConversation(ORG_B, conv, U.bViewer, U.bManager);
        expect(claims()).toEqual([`B:${conv.slice(0, 4)}:${U.bViewer}`]);
        await handConversation(ORG_B, conv, U.bClaimer, U.bViewer);
        expect(claims()).toEqual([`B:${conv.slice(0, 4)}:${U.bClaimer}`]);
        await expect(handConversation(ORG_B, conv, U.bClaimer, U.bManager)).rejects.toMatchObject({ clientCode: 'ALREADY_THEIRS', httpStatus: 409 });
    });

    it('another org\'s member (or no member id) is a cross-org SecurityDenial, and nothing is written', async () => {
        for (const to of [U.aSigner, 999_999, 'x', undefined]) {
            const writes = world.store.writes().length;
            const e = await handConversation(ORG_B, conv, to, U.bManager).then(() => null, (x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied', message: 'That member is not in this organisation.' });
            expect(world.store.writes()).toHaveLength(writes);
        }
        expect(table('diplomatic_conversation_claims')).toEqual([]);
    });

    it.each([
        ['a Client (by role id, whatever their grants)', U.bClient, (): void => undefined],
        ['a member without alliance:view', U.bRoleNoView, (): void => undefined],
        ['a departed member', U.bViewer, (): void => { table('users').find((u) => u.id === U.bViewer)!.deleted_at = '2026-10-22T00:00:00.000Z'; }],
        ['a permanently banned member', U.bViewer, (): void => banPermanently(ORG_B, U.bViewer)],
    ] as const)('%s is refused CANNOT_ANSWER (409), and nothing is written', async (_w, to, arrange) => {
        arrange();
        const writes = world.store.writes().length;
        await expect(handConversation(ORG_B, conv, to, U.bManager)).rejects.toMatchObject({ clientCode: 'CANNOT_ANSWER', httpStatus: 409 });
        expect(world.store.writes()).toHaveLength(writes);
    });

    it('a claim that moved after the hand read it matches nothing: CHANGED (409), the newer claim kept', async () => {
        await claimConversation(ORG_B, conv, U.bClaimer);
        world.store.fail = (call) => {
            // Between the hand's read of the claim and its claim-first write, someone else takes it.
            if (call.table === 'diplomatic_conversation_claims' && call.verb === 'update') {
                table('diplomatic_conversation_claims')[0].claimed_by = U.bManager;
            }
            return null;
        };
        await expect(handConversation(ORG_B, conv, U.bViewer, U.bSigner)).rejects.toMatchObject({ clientCode: 'CHANGED', httpStatus: 409 });
        expect(claims()).toEqual([`B:${conv.slice(0, 4)}:${U.bManager}`]);
    });
});

describe('reads are per member', () => {
    it('each member\'s read is their own row; reading again moves only its time', async () => {
        await markReadBy(ORG_B, conv, U.bManager);
        await markReadBy(ORG_B, conv, U.bViewer);
        const first = table('diplomatic_reads').find((r) => r.user_id === U.bManager)!.read_at as string;
        await new Promise((r) => setTimeout(r, 5));
        await markReadBy(ORG_B, conv, U.bManager);
        expect(table('diplomatic_reads').map((r) => r.user_id).sort()).toEqual([U.bManager, U.bViewer].sort());
        expect(table('diplomatic_reads').every((r) => r.organization_id === ORG_B && r.conversation_id === conv)).toBe(true);
        expect(Date.parse(table('diplomatic_reads').find((r) => r.user_id === U.bManager)!.read_at as string)).toBeGreaterThan(Date.parse(first));
    });
});
