import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb, Row } from './fixtures/intelWriteDb';

// =============================================================================
// A bulletin goes to each ally only under OUR agreement with them, and every copy is ledgered
// =============================================================================
// shareBulletinWithAllies (lib/db/intel.ts) decides each partner we hold an Active Alliance with by the feed's own rules
// (feedScope.ts decideRecord): no live agreement is `unsigned`; bulletins off is `kind_off`; any caveat is `caveat`;
// above the LOWER of the agreement's ceiling and the org's is `ceiling`; places off sends the copy with its place cut
// (`places_stripped`). Every partner's outcome is a line in OUR ledger (sent, or withheld with its reason), once per
// outcome; the `sent` line is written before the copy, so a share whose line cannot be written copies nothing, and a copy
// already there without its line (a write that failed after it) is ledgered by the next share.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 0),
}));
vi.mock('../lib/db/permissionHolders', () => ({ usersHoldingPermission: vi.fn(async () => ({ ids: [], saturated: false })) }));
vi.mock('../lib/discord', () => ({ sendDiscordChannelMessage: vi.fn(async () => undefined) }));

const { shareBulletinWithAllies } = await import('../lib/db/intel');
const { ORG, OTHER, HIGH, seedWorld } = await import('./fixtures/intelWorld');

const B = '00000000-0000-4000-8000-000000000601';
const LIVE = '00000000-0000-4000-8000-0000000000a1';      // live, bulletins on, places OFF, ceiling 3
const UNSIGNED = '00000000-0000-4000-8000-0000000000a2';  // unsigned
const KIND_OFF = '00000000-0000-4000-8000-0000000000a3';  // live, bulletins off
const LOW = '00000000-0000-4000-8000-0000000000a4';       // live, bulletins on, ceiling 0
const NONE = '00000000-0000-4000-8000-0000000000a5';      // no agreement row at all
const ALL_WORDS = ['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted'];

const pair = (id: string, partner: string): Row => ({ id, org_a_id: ORG, org_b_id: partner, status: 'Active', type: 'Alliance' });
const agreement = (allianceId: string, partner: string, over: Row = {}): Row => ({
    organization_id: ORG, alliance_id: allianceId, partner_org_id: partner, state: 'live', send_advisories: true, send_reports: true,
    send_bulletins: true, send_places: true, report_words: ALL_WORDS, ceiling: 3, ...over,
});
const bulletin = (over: Row = {}): Row => ({
    id: B, organization_id: ORG, title: 'Pirates', body: 'At Yela.', threat_level: 'hostile', location: 'Yela belt', duration_minutes: 60,
    expires_at: '2099-01-01T00:00:00.000Z', classification_level: 1, created_by_id: HIGH, shared_with_allies: true, filed_at: null,
    renewals: 0, renewals_unsighted: 0, subject_id: null, source_organization_id: null, source_bulletin_id: null, ...over,
});

beforeEach(() => {
    seedWorld(h.db, {
        intel_bulletins: [bulletin()],
        settings: [{ organization_id: ORG, key: 'intelSharingConfig', value: { maxShareableClearance: 3 } }],
        org_alliances: [pair('al-live', LIVE), pair('al-unsigned', UNSIGNED), pair('al-kind', KIND_OFF), pair('al-low', LOW), pair('al-none', NONE)],
        alliance_sharing: [
            agreement('al-live', LIVE, { send_places: false }),
            agreement('al-unsigned', UNSIGNED, { state: 'unsigned' }),
            agreement('al-kind', KIND_OFF, { send_bulletins: false }),
            agreement('al-low', LOW, { ceiling: 0 }),
        ],
        org_directory_profiles: [{ organization_id: ORG, display_name: 'Our org' }],
        alliance_share_ledger: [],
    });
});

const copiesIn = (org: string) => h.db.rows('intel_bulletins').filter((b) => b.organization_id === org);
const ledger = () => h.db.rows('alliance_share_ledger')
    .map((l) => ({ partner: l.partner_org_id, outcome: l.outcome, reason: l.reason, kind: l.record_kind, record: l.record_id, key: l.api_key_id, org: l.organization_id }))
    .sort((a, b) => String(a.partner).localeCompare(String(b.partner)));

describe('each ally by our agreement with them', () => {
    it('only the live, bulletin-sending agreement at a clearing ceiling gets a copy, its place cut when places are off', async () => {
        await shareBulletinWithAllies(B, ORG);
        expect(copiesIn(LIVE)).toHaveLength(1);
        expect(copiesIn(LIVE)[0]).toMatchObject({ title: 'Pirates', location: null, source_bulletin_id: B, source_organization_id: ORG });
        for (const p of [UNSIGNED, KIND_OFF, LOW, NONE]) expect(copiesIn(p)).toEqual([]);
    });

    it('one raised without "Share with allies" is copied to nobody and has no line', async () => {
        h.db.tables.intel_bulletins = [bulletin({ shared_with_allies: false })];
        await shareBulletinWithAllies(B, ORG);
        expect(h.db.rows('intel_bulletins')).toHaveLength(1);
        expect(ledger()).toEqual([]);
    });

    it('every partner\'s outcome is ledgered in OUR ledger with its reason, no key on a copy', async () => {
        await shareBulletinWithAllies(B, ORG);
        expect(ledger()).toEqual([
            { partner: LIVE, outcome: 'sent', reason: 'places_stripped', kind: 'bulletin', record: B, key: null, org: ORG },
            { partner: UNSIGNED, outcome: 'withheld', reason: 'unsigned', kind: 'bulletin', record: B, key: null, org: ORG },
            { partner: KIND_OFF, outcome: 'withheld', reason: 'kind_off', kind: 'bulletin', record: B, key: null, org: ORG },
            { partner: LOW, outcome: 'withheld', reason: 'ceiling', kind: 'bulletin', record: B, key: null, org: ORG },
            { partner: NONE, outcome: 'withheld', reason: 'unsigned', kind: 'bulletin', record: B, key: null, org: ORG },
        ]);
    });

    it('places on: the copy keeps its place and the line says plainly sent', async () => {
        h.db.tables.alliance_sharing = [agreement('al-live', LIVE)];
        h.db.tables.org_alliances = [pair('al-live', LIVE)];
        await shareBulletinWithAllies(B, ORG);
        expect(copiesIn(LIVE)[0]).toMatchObject({ location: 'Yela belt' });
        expect(ledger()).toEqual([{ partner: LIVE, outcome: 'sent', reason: null, kind: 'bulletin', record: B, key: null, org: ORG }]);
    });

    it('the org\'s own ceiling bounds a wider agreement (the LOWER of the two)', async () => {
        h.db.tables.settings = [{ organization_id: ORG, key: 'intelSharingConfig', value: { maxShareableClearance: 0 } }];
        await shareBulletinWithAllies(B, ORG);
        expect(copiesIn(LIVE)).toEqual([]);
        expect(ledger().find((l) => l.partner === LIVE)).toMatchObject({ outcome: 'withheld', reason: 'ceiling' });
    });

    it('a caveated bulletin is copied to nobody and ledgered `caveat` for the agreements that would send it', async () => {
        h.db.tables.intel_bulletin_limiting_markers = [{ bulletin_id: B, marker_id: 7 }];
        await shareBulletinWithAllies(B, ORG);
        expect(copiesIn(LIVE)).toEqual([]);
        expect(ledger().find((l) => l.partner === LIVE)).toMatchObject({ outcome: 'withheld', reason: 'caveat' });
    });

    it('sharing again writes no second copy and no second line (once per outcome)', async () => {
        await shareBulletinWithAllies(B, ORG);
        await shareBulletinWithAllies(B, ORG);
        expect(copiesIn(LIVE)).toHaveLength(1);
        expect(ledger()).toHaveLength(5);
    });

    it('a share whose line cannot be written copies nothing: never a share the ledger does not know; the next share writes both', async () => {
        h.db.tables.alliance_sharing = [agreement('al-live', LIVE)];
        h.db.tables.org_alliances = [pair('al-live', LIVE)];
        h.db.failNext.push({ table: 'alliance_share_ledger', verb: 'upsert', error: { message: 'boom' } });
        // Were the copy written first, this delete would be its take-back, failing too.
        h.db.failNext.push({ table: 'intel_bulletins', verb: 'delete', error: { message: 'boom' } });
        await shareBulletinWithAllies(B, ORG);
        expect(copiesIn(LIVE)).toEqual([]);
        expect(ledger()).toEqual([]);
        await shareBulletinWithAllies(B, ORG);
        expect(copiesIn(LIVE)).toHaveLength(1);
        expect(ledger()).toEqual([{ partner: LIVE, outcome: 'sent', reason: null, kind: 'bulletin', record: B, key: null, org: ORG }]);
    });

    it('a copy already in the partner org with no line is ledgered by the next share, and not copied again', async () => {
        h.db.tables.alliance_sharing = [agreement('al-live', LIVE)];
        h.db.tables.org_alliances = [pair('al-live', LIVE)];
        h.db.tables.intel_bulletins.push(bulletin({
            id: '00000000-0000-4000-8000-000000000699', organization_id: LIVE, shared_with_allies: false, source_organization_id: ORG, source_bulletin_id: B,
        }));
        await shareBulletinWithAllies(B, ORG);
        expect(copiesIn(LIVE)).toHaveLength(1);
        expect(ledger()).toEqual([{ partner: LIVE, outcome: 'sent', reason: null, kind: 'bulletin', record: B, key: null, org: ORG }]);
    });

    it('another org\'s bulletin id shares nothing through our alliances', async () => {
        h.db.tables.intel_bulletins = [bulletin({ organization_id: OTHER })];
        await shareBulletinWithAllies(B, ORG);
        expect(copiesIn(LIVE)).toEqual([]);
        expect(ledger()).toEqual([]);
    });
});

// A bulletin about our live member is copied to no ally, every partner ledgered `member`; a read of it that fails shares
// nothing.
describe('a bulletin about our own member is copied to nobody', () => {
    it('by its person subject\'s handle: no copy anywhere, every agreement that would send it says member', async () => {
        h.db.tables.intel_bulletins = [bulletin({ subject_kind: 'person', subject_handle: `MEMBER${HIGH}` })];
        await shareBulletinWithAllies(B, ORG);
        for (const p of [LIVE, UNSIGNED, KIND_OFF, LOW, NONE]) expect(copiesIn(p)).toEqual([]);
        expect(ledger().find((l) => l.partner === LIVE)).toMatchObject({ outcome: 'withheld', reason: 'member' });
        expect(ledger().some((l) => l.outcome === 'sent')).toBe(false);
    });

    it('a person who is not ours is copied as before; a failed read of our members shares nothing', async () => {
        h.db.tables.intel_bulletins = [bulletin({ subject_kind: 'person', subject_handle: 'Stranger' })];
        await shareBulletinWithAllies(B, ORG);
        expect(copiesIn(LIVE)).toHaveLength(1);
        h.db.tables.intel_bulletins = h.db.tables.intel_bulletins.filter((b) => b.id !== B).concat(bulletin({ subject_kind: 'person', subject_handle: `member${HIGH}` }));
        h.db.tables.alliance_share_ledger = [];
        h.db.failNext.push({ table: 'users', verb: 'select', error: { code: '08006', message: 'connection failure' } });
        await shareBulletinWithAllies(B, ORG);
        expect(copiesIn(LIVE)).toHaveLength(1);
        expect(ledger()).toEqual([]);
    });
});
