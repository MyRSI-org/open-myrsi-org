// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// What an Alliance provisions
// =============================================================================
// Accept as an alliance, and agreeing to a partner's ask to become allies, mint the bidirectional feed and now.
//   - stamp every key minted with its alliance (api_keys.alliance_id), so the feed never reads it as a manual key;
//   - write BOTH sides' sharing agreements `unsigned` at NEW_AGREEMENT: nothing flows until each side's signer signs.
// Accepting as neutral mints none of it. Ending the alliance withdraws both agreements and ends every live term.
// The real writers against the two-org row store (tests/fixtures/allianceWorld.ts).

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

const { resetAllianceWorld, world, becomeAllies, ORG_A, ORG_B, U } = await import('./fixtures/allianceWorld');
const alliances = await import('../lib/db/alliances');
const { ALLIANCE_WORDS, NEW_AGREEMENT } = await import('../lib/alliances');

beforeEach(() => { resetAllianceWorld(); });

const table = (t: string) => world.store.tables[t] ?? [];
const pair = () => table('org_alliances')[0];

async function ask(type: 'Alliance' | 'Neutral' | 'Rivalry' = 'Alliance'): Promise<string> {
    await alliances.sendAllianceRequest(ORG_A, ORG_B, type, 'Fly with us', U.aSender);
    return pair().id as string;
}

/** Both agreements, each `unsigned` at NEW_AGREEMENT, one per side, each naming the other as its partner. */
function expectUnsignedAgreements(allianceId: string): void {
    const rows = table('alliance_sharing').filter((r) => r.alliance_id === allianceId);
    expect(rows.map((r) => `${r.organization_id}>${r.partner_org_id}`).sort()).toEqual([`${ORG_A}>${ORG_B}`, `${ORG_B}>${ORG_A}`].sort());
    for (const r of rows) {
        expect(r).toMatchObject({
            state: 'unsigned', inherited: false, signed_by: null, signed_at: null, withdrawn_at: null,
            send_advisories: NEW_AGREEMENT.sendAdvisories, send_reports: NEW_AGREEMENT.sendReports,
            send_bulletins: NEW_AGREEMENT.sendBulletins, send_places: NEW_AGREEMENT.sendPlaces, ceiling: NEW_AGREEMENT.ceiling,
        });
        expect(r.report_words).toEqual([...NEW_AGREEMENT.reportWords]);
    }
}

describe('accept as an alliance', () => {
    it('stamps BOTH keys it mints with the alliance, each in its own org', async () => {
        const id = await ask();
        await alliances.respondToAllianceRequest(id, ORG_B, 'alliance', U.bSigner);
        expect(table('api_keys').map((k) => [k.organization_id, k.alliance_id]).sort()).toEqual([[ORG_A, id], [ORG_B, id]].sort());
        expect(pair()).toMatchObject({ status: 'Active', type: 'Alliance' });
        expect(table('trusted_intel_feeds')).toHaveLength(2);
    });

    it('writes both sides\' agreements unsigned at NEW_AGREEMENT', async () => {
        const id = await ask();
        await alliances.respondToAllianceRequest(id, ORG_B, 'alliance', U.bSigner);
        expectUnsignedAgreements(id);
    });

    it.each(['Neutral', 'Rivalry'] as const)('as an alliance on a request that named %s is refused in words: the sender never asked for one, and nothing is provisioned', async (type) => {
        const id = await ask(type);
        await expect(alliances.respondToAllianceRequest(id, ORG_B, 'alliance', U.bSigner)).rejects.toMatchObject({
            clientCode: 'NOT_ASKED_FOR_ALLIANCE', httpStatus: 409, message: ALLIANCE_WORDS.NOT_ASKED_FOR_ALLIANCE.words,
        });
        expect(pair()).toMatchObject({ status: 'Pending', type });
        for (const t of ['api_keys', 'trusted_intel_feeds', 'alliance_sharing', 'alliance_terms']) expect(table(t), t).toEqual([]);
        // It is still open to the answer it can have.
        await alliances.respondToAllianceRequest(id, ORG_B, 'neutral', U.bSigner);
        expect(pair()).toMatchObject({ status: 'Active', type: 'Neutral' });
        expect(table('api_keys')).toEqual([]);
    });

    it('accept as neutral mints nothing: no key, no feed, no agreement', async () => {
        const id = await ask('Alliance');
        await alliances.respondToAllianceRequest(id, ORG_B, 'neutral', U.bSigner);
        expect(pair()).toMatchObject({ status: 'Active', type: 'Neutral' });
        expect(table('api_keys')).toEqual([]);
        expect(table('trusted_intel_feeds')).toEqual([]);
        expect(table('alliance_sharing')).toEqual([]);
    });
});

describe('a live pair becoming an Alliance: one org asks, the other agrees', () => {
    async function liveNeutral(): Promise<string> {
        const id = await ask('Neutral');
        await alliances.respondToAllianceRequest(id, ORG_B, 'neutral', U.bSigner);
        return id;
    }

    it('stamps the keys it mints with the alliance and writes both agreements unsigned', async () => {
        const id = await liveNeutral();
        await becomeAllies(id, ORG_A);
        expect(table('api_keys').map((k) => [k.organization_id, k.alliance_id]).sort()).toEqual([[ORG_A, id], [ORG_B, id]].sort());
        expectUnsignedAgreements(id);
    });

    it('an agreement left from an earlier Alliance period starts again unsigned (signing again is a fresh signature)', async () => {
        const id = await liveNeutral();
        world.store.tables.alliance_sharing.push(
            { id: 's-a', organization_id: ORG_A, alliance_id: id, partner_org_id: ORG_B, state: 'live', inherited: true, signed_by: U.aSigner, signed_at: '2026-09-01T00:00:00.000Z', withdrawn_at: null, send_bulletins: true, send_places: true, ceiling: 7, report_words: ['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted'] },
        );
        await becomeAllies(id, ORG_A);
        expectUnsignedAgreements(id);
        expect(table('alliance_sharing')).toHaveLength(2);
    });

    it('two agreeing at once (a double submit, or two signers): one pair minted, the other unwound; the end leaves nothing live', async () => {
        const id = await liveNeutral();
        await alliances.updateAllianceType(id, ORG_A, 'Alliance', U.aSigner);
        const [first, second] = await Promise.allSettled([
            alliances.agreeToBecomeAllies(id, ORG_B, U.bSigner),
            alliances.agreeToBecomeAllies(id, ORG_B, U.bSigner2),
        ]);
        expect([first.status, second.status].sort()).toEqual(['fulfilled', 'rejected']);
        const lost = (first.status === 'rejected' ? first : second) as PromiseRejectedResult;
        expect(lost.reason).toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        const p = pair();
        expect(p.type).toBe('Alliance');
        const live = table('api_keys').filter((k) => !k.revoked_at);
        // Exactly the referenced pair is live; the loser's keys are revoked and its feeds gone.
        expect(live.map((k) => k.id).sort()).toEqual([p.org_a_api_key_id, p.org_b_api_key_id].sort());
        expect(table('trusted_intel_feeds').map((f) => f.id).sort()).toEqual([p.org_a_feed_id, p.org_b_feed_id].sort());
        expectUnsignedAgreements(id);
        await alliances.dissolveAlliance(id, ORG_A, U.aSigner);
        expect(table('api_keys').filter((k) => !k.revoked_at)).toEqual([]);
        expect(table('trusted_intel_feeds')).toEqual([]);
    });

    it('into Alliance racing into Rivalry: one standing is written, never both; whichever stands, only its own credentials are live', async () => {
        const id = await liveNeutral();
        await alliances.updateAllianceType(id, ORG_A, 'Alliance', U.aSigner);
        const [toAlliance, toRivalry] = await Promise.allSettled([
            alliances.agreeToBecomeAllies(id, ORG_B, U.bSigner),
            alliances.updateAllianceType(id, ORG_A, 'Rivalry', U.aSigner),
        ]);
        expect([toAlliance.status, toRivalry.status].sort()).toEqual(['fulfilled', 'rejected']);
        const p = pair();
        expect(p.type).toBe(toAlliance.status === 'fulfilled' ? 'Alliance' : 'Rivalry');
        const live = table('api_keys').filter((k) => !k.revoked_at).map((k) => k.id).sort();
        expect(live).toEqual(p.type === 'Alliance' ? [p.org_a_api_key_id, p.org_b_api_key_id].sort() : []);
    });

    it('two reclassifies away from Alliance at once: one standing is written, the other is refused; nothing stays live', async () => {
        const id = await liveNeutral();
        await becomeAllies(id, ORG_A);
        const [toRivalry, toNeutral] = await Promise.allSettled([
            alliances.updateAllianceType(id, ORG_A, 'Rivalry', U.aSigner),
            alliances.updateAllianceType(id, ORG_B, 'Neutral', U.bSigner),
        ]);
        expect([toRivalry.status, toNeutral.status].sort()).toEqual(['fulfilled', 'rejected']);
        expect(pair().type).toBe(toRivalry.status === 'fulfilled' ? 'Rivalry' : 'Neutral');
        expect(table('api_keys').filter((k) => !k.revoked_at)).toEqual([]);
    });

    it('an agreement that loses to a dissolve records nothing and leaves no key live', async () => {
        const id = await liveNeutral();
        await alliances.updateAllianceType(id, ORG_A, 'Alliance', U.aSigner);
        // The dissolve commits while the agreement is minting: its claim on Active then matches nothing.
        let ended = false;
        world.store.fail = (call) => {
            if (!ended && call.table === 'org_alliances' && call.verb === 'update' && (call.rows?.[0] as Record<string, unknown>)?.type === 'Alliance') {
                ended = true;
                Object.assign(pair(), { status: 'Dissolved', closed_reason: 'ended', closed_at: '2026-10-22T00:00:00.000Z' });
            }
            return null;
        };
        await expect(alliances.agreeToBecomeAllies(id, ORG_B, U.bSigner)).rejects.toThrow('That is no longer available.');
        expect(pair()).toMatchObject({ status: 'Dissolved', type: 'Neutral', org_a_api_key_id: null, org_b_api_key_id: null });
        expect(table('api_keys').filter((k) => !k.revoked_at)).toEqual([]);
        expect(table('trusted_intel_feeds')).toEqual([]);
        expect(table('alliance_sharing')).toEqual([]);
    });
});

describe('ending an alliance ends its agreements and terms', () => {
    it('both agreements withdrawn, every live term ended, the pair closed `ended`; settled terms untouched', async () => {
        const id = await ask();
        await alliances.respondToAllianceRequest(id, ORG_B, 'alliance', U.bSigner);
        world.store.tables.alliance_terms = [
            { id: 't1', organization_id: ORG_A, alliance_id: id, partner_org_id: ORG_B, kind: 'joint_ops', state: 'in_force' },
            { id: 't2', organization_id: ORG_B, alliance_id: id, partner_org_id: ORG_A, kind: 'written', state: 'proposed' },
            { id: 't3', organization_id: ORG_B, alliance_id: id, partner_org_id: ORG_A, kind: 'kit_on_request', state: 'declined' },
        ];
        await alliances.dissolveAlliance(id, ORG_A, U.aSigner);
        expect(pair()).toMatchObject({ status: 'Dissolved', closed_reason: 'ended' });
        expect(pair().closed_at).toEqual(expect.any(String));
        const sharing = table('alliance_sharing').filter((r) => r.alliance_id === id);
        expect(sharing).toHaveLength(2);
        for (const r of sharing) {
            expect(r.state).toBe('withdrawn');
            expect(r.withdrawn_at).toEqual(expect.any(String));
        }
        expect(table('alliance_terms').map((t) => [t.id, t.state])).toEqual([['t1', 'ended'], ['t2', 'ended'], ['t3', 'declined']]);
        // The keys went first, as before.
        expect(table('api_keys').filter((k) => !k.revoked_at)).toEqual([]);
    });
});
