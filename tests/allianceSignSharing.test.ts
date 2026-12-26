// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Signing and changing the sharing agreement
// =============================================================================
// Only for a partner we hold an Active ALLIANCE with (anything else the ONE 404, a SecurityDenial); signing refused while
// our reading of them is Avoid; the signer the session's member; what we send built from an allowlist (never a spread),
// the ceiling never above the org's own; a live agreement changed is signed again by its setter (an inherited one becomes
// ours); while our reading of them is Avoid a change may only narrow; none or a withdrawn one is NO_AGREEMENT. Each act goes
// on both timelines.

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
const fw = await import('./fixtures/allianceFeedWorld');
const alliances = await import('../lib/db/alliances');
const { signSharing, setSharing, SHARING_WORDS } = await import('../lib/db/alliances/sharing');
const { ALLIANCE_WORDS } = await import('../lib/alliances');
const { SecurityDenial } = await import('../lib/errors');

async function allied(): Promise<void> {
    await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', null, U.aSender);
    await alliances.respondToAllianceRequest(fw.pairRow().id as string, ORG_B, 'alliance', U.bSigner);
}
const table = (t: string) => world.store.tables[t] ?? [];
const sharingEvents = (kind: string) => table('diplomatic_events').filter((e) => (e.payload as { sharing?: string })?.sharing === kind);

beforeEach(() => {
    resetAllianceWorld();
    fw.seedFeedIntel();
});

describe('the partner', () => {
    it('a request still waiting, a Neutral relationship or no org at all is the ONE 404 before any write', async () => {
        await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', null, U.aSender);
        for (const act of [() => signSharing(ORG_A, ORG_B, undefined, U.aSigner), () => setSharing(ORG_A, ORG_B, { ceiling: 0 }, U.aSigner)]) {
            const e = await act().then(() => null, (x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        }
        await alliances.respondToAllianceRequest(fw.pairRow().id as string, ORG_B, 'neutral', U.bSigner);
        await expect(signSharing(ORG_A, ORG_B, undefined, U.aSigner)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        await expect(setSharing(ORG_A, ORG_B, { ceiling: 0 }, U.aSigner)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        const { withdrawSharing } = await import('../lib/db/alliances/sharing');
        await expect(withdrawSharing(ORG_A, ORG_B, U.aSigner)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        expect(table('api_keys')).toEqual([]);
        await expect(signSharing(ORG_A, 'not-an-org', undefined, U.aSigner)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        expect(table('alliance_sharing')).toEqual([]);
    });
});

describe('signing', () => {
    beforeEach(async () => { await allied(); });

    it('is refused in words while our reading of them is Avoid, and signs once it is not', async () => {
        table('diplomatic_health_ratings').push({ organization_id: ORG_A, target_org_id: ORG_B, reading: 'avoid' });
        await expect(signSharing(ORG_A, ORG_B, undefined, U.aSigner)).rejects.toMatchObject({ clientCode: 'READING_AVOID', message: ALLIANCE_WORDS.READING_AVOID.words, httpStatus: 409 });
        expect(fw.agreementA()).toMatchObject({ state: 'unsigned' });
        table('diplomatic_health_ratings')[0].reading = 'needs_attention';
        await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
        expect(fw.agreementA()).toMatchObject({ state: 'live', signed_by: U.aSigner, signed_at: expect.any(String) });
    });

    it('goes on both timelines; signing a live agreement again with nothing to change writes nothing', async () => {
        await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
        expect(sharingEvents('signed').map((e) => e.organization_id).sort()).toEqual([ORG_A, ORG_B].sort());
        const before = world.store.writes().length;
        expect(await signSharing(ORG_A, ORG_B, undefined, U.aSigner)).toMatchObject({ state: 'live', changed: false });
        expect(world.store.writes().length).toBe(before);
    });

    it('writes the agreement when the accept never did, at NEW_AGREEMENT', async () => {
        world.store.tables.alliance_sharing = world.store.tables.alliance_sharing.filter((r) => r.organization_id !== ORG_A);
        await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
        expect(fw.agreementA()).toMatchObject({ state: 'live', partner_org_id: ORG_B, send_bulletins: false, send_places: false, report_words: ['hostile', 'watch'], ceiling: 0 });
    });
});

describe('changing what we send', () => {
    beforeEach(async () => { await allied(); });

    it('is built from the allowlist: no other column moves, and words land deduped in the vocabulary order', async () => {
        await setSharing(ORG_A, ORG_B, {
            reportWords: ['watch', 'hostile', 'watch'], sendBulletins: true,
            state: 'live', inherited: true, signed_by: 999, organization_id: ORG_B, partner_org_id: ORG_A, alliance_id: 'x',
        }, U.aSigner);
        expect(fw.agreementA()).toMatchObject({
            organization_id: ORG_A, partner_org_id: ORG_B, alliance_id: fw.pairRow().id, state: 'unsigned', inherited: false, signed_by: null,
            report_words: ['hostile', 'watch'], send_bulletins: true,
        });
    });

    it('refuses a ceiling above the org\'s own and anything malformed, in words, writing nothing', async () => {
        const before = JSON.stringify(fw.agreementA());
        await expect(setSharing(ORG_A, ORG_B, { ceiling: fw.ORG_CEILING + 1 }, U.aSigner)).rejects.toThrow(SHARING_WORDS.CEILING_ABOVE);
        await expect(setSharing(ORG_A, ORG_B, { ceiling: 1.5 }, U.aSigner)).rejects.toThrow(SHARING_WORDS.CEILING);
        await expect(setSharing(ORG_A, ORG_B, { reportWords: ['enemy'] }, U.aSigner)).rejects.toThrow(SHARING_WORDS.WORDS);
        await expect(setSharing(ORG_A, ORG_B, { sendPlaces: 'yes' }, U.aSigner)).rejects.toThrow(SHARING_WORDS.SCOPE_SHAPE);
        expect(JSON.stringify(fw.agreementA())).toBe(before);
    });

    it('a live (inherited) agreement changed is signed again by its setter and becomes ours; both timelines', async () => {
        Object.assign(fw.agreementA()!, { state: 'live', inherited: true, signed_by: null, signed_at: null });
        await setSharing(ORG_A, ORG_B, { sendBulletins: false }, U.aSigner);
        expect(fw.agreementA()).toMatchObject({ state: 'live', inherited: false, signed_by: U.aSigner, signed_at: expect.any(String), send_bulletins: false });
        expect(sharingEvents('changed').map((e) => e.organization_id).sort()).toEqual([ORG_A, ORG_B].sort());
    });

    it('is not refused by Avoid (narrowing is the offer for an ally we marked Avoid)', async () => {
        table('diplomatic_health_ratings').push({ organization_id: ORG_A, target_org_id: ORG_B, reading: 'avoid' });
        await setSharing(ORG_A, ORG_B, { sendReports: false }, U.aSigner);
        expect(fw.agreementA()).toMatchObject({ send_reports: false });
    });

    it('under Avoid only a narrowing is open: a kind on, a word added or the ceiling raised is READING_AVOID, writing nothing', async () => {
        await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
        table('diplomatic_health_ratings').push({ organization_id: ORG_A, target_org_id: ORG_B, reading: 'avoid' });
        const before = JSON.stringify(fw.agreementA());
        const widenings = [
            { sendBulletins: true }, { sendPlaces: true }, { reportWords: ['hostile', 'watch', 'clear'] }, { ceiling: 1 },
            { sendReports: false, ceiling: 1 },
        ];
        for (const scope of widenings) {
            await expect(setSharing(ORG_A, ORG_B, scope, U.aSigner)).rejects.toMatchObject({ clientCode: 'READING_AVOID', message: ALLIANCE_WORDS.READING_AVOID.words });
        }
        expect(JSON.stringify(fw.agreementA())).toBe(before);
        // A word dropped, a kind already on and the ceiling where it is are no widening.
        await setSharing(ORG_A, ORG_B, { reportWords: ['watch'], sendReports: true, ceiling: 0 }, U.aSigner);
        expect(fw.agreementA()).toMatchObject({ state: 'live', report_words: ['watch'], send_reports: true, ceiling: 0 });
    });

    // Sweep (setSharing was not compare-and-set, so racing narrowings could leave a wider scope under Avoid).
    it('a change landing between our read and our write makes ours the ONE 404: the scope the other left stands', async () => {
        await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
        table('diplomatic_health_ratings').push({ organization_id: ORG_A, target_org_id: ORG_B, reading: 'avoid' });
        await setSharing(ORG_A, ORG_B, { reportWords: ['hostile', 'watch'] }, U.aSigner);
        // The other officer narrows to watch alone after our check read both words; our "narrowing" to hostile alone is a widening now.
        world.store.fail = (call) => {
            if (call.table === 'alliance_sharing' && call.verb === 'update') {
                Object.assign(fw.agreementA()!, { report_words: ['watch'], updated_at: new Date(Date.now() + 1000).toISOString() });
                world.store.fail = () => null;
            }
            return null;
        };
        await expect(setSharing(ORG_A, ORG_B, { reportWords: ['hostile'] }, U.aSigner)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        expect(fw.agreementA()).toMatchObject({ report_words: ['watch'] });
        // Pressed again it reads the scope as it now is, and the widening is READING_AVOID.
        await expect(setSharing(ORG_A, ORG_B, { reportWords: ['hostile'] }, U.aSigner)).rejects.toMatchObject({ clientCode: 'READING_AVOID' });
    });

    it('under Avoid, advisories and reports narrowed off may not be switched back on: each is READING_AVOID, writing nothing', async () => {
        await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
        table('diplomatic_health_ratings').push({ organization_id: ORG_A, target_org_id: ORG_B, reading: 'avoid' });
        await setSharing(ORG_A, ORG_B, { sendAdvisories: false, sendReports: false }, U.aSigner);
        expect(fw.agreementA()).toMatchObject({ send_advisories: false, send_reports: false });
        const before = JSON.stringify(fw.agreementA());
        await expect(setSharing(ORG_A, ORG_B, { sendAdvisories: true }, U.aSigner)).rejects.toMatchObject({ clientCode: 'READING_AVOID', message: ALLIANCE_WORDS.READING_AVOID.words });
        await expect(setSharing(ORG_A, ORG_B, { sendReports: true }, U.aSigner)).rejects.toMatchObject({ clientCode: 'READING_AVOID', message: ALLIANCE_WORDS.READING_AVOID.words });
        expect(JSON.stringify(fw.agreementA())).toBe(before);
    });

    it('none, or a withdrawn one, is NO_AGREEMENT: sign first', async () => {
        Object.assign(fw.agreementA()!, { state: 'withdrawn', withdrawn_at: '2026-10-01T00:00:00.000Z' });
        await expect(setSharing(ORG_A, ORG_B, { sendReports: false }, U.aSigner)).rejects.toMatchObject({ clientCode: 'NO_AGREEMENT', message: ALLIANCE_WORDS.NO_AGREEMENT.words });
        world.store.tables.alliance_sharing = [];
        await expect(setSharing(ORG_A, ORG_B, { sendReports: false }, U.aSigner)).rejects.toMatchObject({ clientCode: 'NO_AGREEMENT' });
    });
});
