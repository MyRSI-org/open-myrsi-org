// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The cold limit (lib/db/alliances/inbox.ts assertMayWrite)
// =============================================================================
// The REAL writer (lib/db/diplomacy.ts sendDiplomaticMessage) against the two-org row store: an org with no live
// relationship may write once a day, counted on the RECIPIENT's copy, only where the recipient is listed and accepts
// approaches; a live relationship of any standing overrides both; a Pending request overrides nothing. Every refusal
// comes before anything is written.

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

const { resetAllianceWorld, world, ORG_A, ORG_B, U } = await import('./fixtures/allianceWorld');
const alliances = await import('../lib/db/alliances');
const diplomacy = await import('../lib/db/diplomacy');

beforeEach(() => { resetAllianceWorld(); });

const table = (t: string) => world.store.tables[t] ?? [];
const fromA = (content = 'Hello from A') => diplomacy.sendDiplomaticMessage(ORG_A, ORG_B, U.aSender, 'Envoy', content);
const fromB = (content = 'Hello from B') => diplomacy.sendDiplomaticMessage(ORG_B, ORG_A, U.bManager, 'Liaison', content);
const profileOf = (org: string) => table('org_directory_profiles').find((p) => p.organization_id === org)!;
const HOUR = 3_600_000;

async function refused(p: Promise<unknown>, code: 'COLD_TODAY' | 'NOT_ACCEPTING', status: number): Promise<void> {
    const before = table('diplomatic_messages').length;
    const notices = table('notifications').length;
    await expect(p).rejects.toMatchObject({ clientCode: code, httpStatus: status });
    expect(table('diplomatic_messages')).toHaveLength(before);
    expect(table('notifications')).toHaveLength(notices);
}

describe('once a day, counted on the recipient\'s copy', () => {
    it('with no relationship: the first message goes, a second inside 24 hours is COLD_TODAY (429) and writes nothing', async () => {
        await fromA();
        expect(table('diplomatic_messages')).toHaveLength(2);
        await refused(fromA('Again'), 'COLD_TODAY', 429);
    });

    it('our message on their copy older than 24 hours no longer counts', async () => {
        await fromA();
        for (const m of table('diplomatic_messages')) m.created_at = new Date(Date.now() - 25 * HOUR).toISOString();
        await fromA('A day later');
        expect(table('diplomatic_messages')).toHaveLength(4);
    });

    it('it is THEIR copy that counts: our own delete never resets it, theirs does', async () => {
        await fromA();
        const conv = table('diplomatic_messages')[0].conversation_id as string;
        await diplomacy.deleteConversation(ORG_A, conv, U.aSender);
        await refused(fromA('After we deleted ours'), 'COLD_TODAY', 429);
        await diplomacy.deleteConversation(ORG_B, conv, U.bManager);
        await fromA('After they deleted theirs');
        expect(table('diplomatic_messages').filter((m) => m.organization_id === ORG_B)).toHaveLength(1);
    });

    it('their messages to us never count against our one', async () => {
        await fromB();
        await fromA('Our first today');
        expect(table('diplomatic_messages').filter((m) => m.sender_org_id === ORG_A)).toHaveLength(2);
    });

    it('each direction has its own one a day', async () => {
        await fromA();
        await fromB();
        await refused(fromA('Again'), 'COLD_TODAY', 429);
        await refused(fromB('Again'), 'COLD_TODAY', 429);
    });
});

describe('consent: listed and accepting approaches', () => {
    it('a recipient that does not accept approaches is NOT_ACCEPTING (409) and nothing is written', async () => {
        profileOf(ORG_B).accepts_diplomatic_messages = false;
        await refused(fromA(), 'NOT_ACCEPTING', 409);
    });

    it('a recipient that accepts approaches but is not listed takes none (as v15)', async () => {
        profileOf(ORG_B).is_listed = false;
        await refused(fromA(), 'NOT_ACCEPTING', 409);
    });

    it('a recipient with no profile at all takes none', async () => {
        world.store.tables.org_directory_profiles = table('org_directory_profiles').filter((p) => p.organization_id !== ORG_B);
        await refused(fromA(), 'NOT_ACCEPTING', 409);
    });
});

describe('a live relationship overrides both; a Pending request overrides nothing', () => {
    it.each(['alliance', 'neutral'] as const)('accepted as %s: no consent needed and no daily limit', async (as) => {
        await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', null, U.aSender);
        await alliances.respondToAllianceRequest(table('org_alliances')[0].id as string, ORG_B, as, U.bSigner);
        profileOf(ORG_B).accepts_diplomatic_messages = false;
        await fromA('One');
        await fromA('Two');
        await fromA('Three');
        expect(table('diplomatic_messages').filter((m) => m.organization_id === ORG_B)).toHaveLength(3);
    });

    it('a Pending request (ours, sent one-sidedly) is not consent and lifts no limit', async () => {
        await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', null, U.aSender);
        await fromA();
        await refused(fromA('Again'), 'COLD_TODAY', 429);
        profileOf(ORG_B).accepts_diplomatic_messages = false;
        await refused(fromA('Unwelcome'), 'NOT_ACCEPTING', 409);
    });

    it('an ended relationship is cold again', async () => {
        await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', null, U.aSender);
        const id = table('org_alliances')[0].id as string;
        await alliances.respondToAllianceRequest(id, ORG_B, 'neutral', U.bSigner);
        await fromA('One');
        await alliances.dissolveAlliance(id, ORG_A, U.aSigner);
        await refused(fromA('After the end'), 'COLD_TODAY', 429);
    });
});

describe('the limit holds for messages sent at once', () => {
    const fromASigner = (content: string) => diplomacy.sendDiplomaticMessage(ORG_A, ORG_B, U.aSigner, 'Envoy', content);
    const onTheirCopy = () => table('diplomatic_messages').filter((m) => m.organization_id === ORG_B && m.sender_org_id === ORG_A);
    const onOurCopy = () => table('diplomatic_messages').filter((m) => m.organization_id === ORG_A && m.sender_org_id === ORG_A);

    it('another send landing between our count and our write: ours is withdrawn from both copies and refused COLD_TODAY, nothing owed', async () => {
        // The other send (same pair, same day) commits its two copies while ours is past its count: the interleaving
        // a check-then-write lets through.
        let raced = false;
        world.store.fail = (call) => {
            if (!raced && call.table === 'diplomatic_messages' && call.verb === 'insert') {
                raced = true;
                const at = new Date().toISOString();
                world.store.tables.diplomatic_messages.push(
                    { id: 'other-ours', conversation_id: 'c-other', organization_id: ORG_A, partner_org_id: ORG_B, sender_org_id: ORG_A, content: 'other', is_read: true, created_at: at },
                    { id: 'other-theirs', conversation_id: 'c-other', organization_id: ORG_B, partner_org_id: ORG_A, sender_org_id: ORG_A, content: 'other', is_read: false, created_at: at },
                );
            }
            return null;
        };
        await expect(fromA('Ours')).rejects.toMatchObject({ clientCode: 'COLD_TODAY', httpStatus: 429 });
        expect(raced).toBe(true);
        expect(table('notifications')).toEqual([]);
        expect(onTheirCopy().map((m) => m.id)).toEqual(['other-theirs']);
        expect(onOurCopy().map((m) => m.id)).toEqual(['other-ours']);
    });

    it.each([2, 5])('%i cold messages at once: no more than one stays on their copy, each refused one leaves neither copy and owes nothing', async (n) => {
        const results = await Promise.allSettled(Array.from({ length: n }, (_x, i) => (i % 2 ? fromASigner : fromA)(`At once ${i}`)));
        const landed = results.filter((r) => r.status === 'fulfilled').length;
        expect(onTheirCopy().length).toBeLessThanOrEqual(1);
        expect(onTheirCopy()).toHaveLength(landed);
        expect(onOurCopy()).toHaveLength(landed);
        for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject({ clientCode: 'COLD_TODAY', httpStatus: 429 });
        const conversations = new Set(table('diplomatic_messages').map((m) => m.conversation_id));
        expect(table('notifications').filter((x) => !conversations.has(x.source_id))).toEqual([]);
    });

    it('a pair with a live relationship is never re-counted: messages at once all land', async () => {
        await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', null, U.aSender);
        await alliances.respondToAllianceRequest(table('org_alliances')[0].id as string, ORG_B, 'neutral', U.bSigner);
        const results = await Promise.allSettled([fromA('One'), fromASigner('Two'), fromA('Three')]);
        expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
        expect(onTheirCopy()).toHaveLength(3);
    });

    it('a count after the write that fails withdraws the message and says it failed (never COLD_TODAY for could not tell)', async () => {
        let counts = 0;
        world.store.fail = (call) => (call.table === 'diplomatic_messages' && call.verb === 'select' && call.head && ++counts === 2
            ? { code: 'XX000', message: 'boom' } : null);
        const err = await fromA('Ours').then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toBe('Failed to send diplomatic message');
        expect((err as { clientCode?: string }).clientCode).toBeUndefined();
        expect(table('diplomatic_messages')).toEqual([]);
        expect(table('notifications')).toEqual([]);
    });
});
