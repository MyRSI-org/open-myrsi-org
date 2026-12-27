// tests/fixtures/allianceWorld.ts (two orgs on the row store) with ORG_A's intelligence seeded, so the REAL serve path
// (serveFeed -> resolveFeedScope -> getPublicFeedData -> appendShareLedger) runs against it. Each test file still
// declares allianceWorld's vi.mock factories (they are hoisted per file).
//
// ORG_A (org_a_id: its id sorts first) is the SOURCE: its feed is what ORG_B pulls with ORG_A's key. Its subjects and
// their one word each (intel_standings), its accepted reports, one open advisory and two bulletins:
//   w-1        an open, unclassified advisory          b-1  bulletin at "Port Olisar"     b-2  bulletin
// The org's own sharing ceiling (intelSharingConfig) is 3.
import { world, ORG_A, ORG_B, U } from './allianceWorld';
import type { Row } from './upliftRowStore';

export const SUBJECT = {
    hostile: 'aaaa0000-0000-4000-8000-00000000000a', watch: 'aaaa0000-0000-4000-8000-00000000000b',
    clear: 'aaaa0000-0000-4000-8000-00000000000c', nocheck: 'aaaa0000-0000-4000-8000-00000000000d',
    member: 'aaaa0000-0000-4000-8000-00000000000e', client: 'aaaa0000-0000-4000-8000-00000000000f',
} as const;
export const ORG_CEILING = 3;
const FUTURE = '2099-01-01T00:00:00.000Z';
const PAST = '2026-01-01T00:00:00.000Z';

const subject = (id: string, handle: string): Row => ({ id, organization_id: ORG_A, kind: 'person', handle });
const standing = (subjectId: string, word: string): Row => ({
    subject_id: subjectId, organization_id: ORG_A, override_word: null, decay_words: [word], decay_at: [PAST],
});
export const report = (id: string, subjectId: string | null, handle: string, level = 0, over: Row = {}): Row => ({
    id, organization_id: ORG_A, target_id: handle, subject_id: subjectId, subject_type: 'Person', threat_level: 'High',
    tags: [], summary: `report ${id}`, created_at: '2026-10-01T00:00:00.000Z', affiliated_org: null, classification_level: level,
    source_feed_id: null, created_by_id: U.aSender, record_kind: 'report', review_state: 'accepted', request_id: null, ...over,
});
export const bulletin = (id: string, level: number, location: string | null): Row => ({
    id, organization_id: ORG_A, title: `bulletin ${id}`, body: 'Hostiles sighted', threat_level: 'High', location,
    expires_at: FUTURE, classification_level: level, created_at: '2026-10-01T00:00:00.000Z', source_bulletin_id: null, source_organization_name: null, shared_with_allies: true,
});
export const advisory = (id: string): Row => ({
    id, organization_id: ORG_A, target_rsi_handle: 'Raider', reason: 'Piracy', action: 'Detain', uec_reward: 0, status: 'Active',
    created_at: '2026-10-01T00:00:00.000Z', source_feed_id: null, closed_at: null, classification_level: 0, severity: null,
});

/** ORG_A's intelligence, its members' handles and its sharing ceiling. */
export function seedFeedIntel(): void {
    const t = world.store.tables;
    for (const u of t.users) {
        u.departed_at = null;
        u.rsi_handle = u.id === U.aSender ? 'Halvorsen' : u.id === U.aClient ? 'Ruiz' : `handle-${String(u.id)}`;
    }
    t.settings.push({ organization_id: ORG_A, key: 'intelSharingConfig', value: { maxShareableClearance: ORG_CEILING } });
    t.security_limiting_markers = [{ id: 'm-noforn', organization_id: ORG_A, code: 'NOFORN', sync_restricted: true }];
    t.intel_subjects = [
        subject(SUBJECT.hostile, 'Raider'), subject(SUBJECT.watch, 'Lurker'), subject(SUBJECT.clear, 'Friendly'),
        subject(SUBJECT.nocheck, 'Nobody'), subject(SUBJECT.member, 'halvorsen'), subject(SUBJECT.client, 'ruiz'),
    ];
    t.intel_standings = [
        standing(SUBJECT.hostile, 'hostile'), standing(SUBJECT.watch, 'watch'), standing(SUBJECT.clear, 'clear'),
        standing(SUBJECT.member, 'hostile'), standing(SUBJECT.client, 'hostile'),
    ];
    t.intel_reports = [
        report('r-hostile', SUBJECT.hostile, 'Raider'), report('r-watch', SUBJECT.watch, 'Lurker'),
        report('r-clear', SUBJECT.clear, 'Friendly'), report('r-nocheck', SUBJECT.nocheck, 'Nobody'),
        report('r-member', SUBJECT.member, 'halvorsen'), report('r-client', SUBJECT.client, 'ruiz'),
        report('r-high', SUBJECT.hostile, 'Raider', 2), report('r-caveat', SUBJECT.hostile, 'Raider'),
    ];
    t.intel_report_limiting_markers = [{ report_id: 'r-caveat', marker_id: 'm-noforn' }];
    t.warrants = [advisory('w-1')];
    t.warrant_limiting_markers = [];
    t.intel_bulletins = [bulletin('b-1', 0, 'Port Olisar'), bulletin('b-2', 5, null)];
    t.intel_bulletin_limiting_markers = [];
    t.alliance_share_ledger = [];
}

/** The pair row (one per world). */
export const pairRow = (): Row => world.store.tables.org_alliances[0];
/** ORG_A's key on the pair: the one ORG_B presents to read ORG_A's feed. */
export const keyA = (): string => pairRow().org_a_api_key_id as string;
export const keyB = (): string => pairRow().org_b_api_key_id as string;
/** ORG_A's own agreement (what it sends ORG_B). */
export const agreementA = (): Row | undefined => world.store.tables.alliance_sharing.find((r) => r.organization_id === ORG_A);
/** The ledger's lines for one partner, as `record:outcome:reason`. */
export const ledgerLines = (): string[] => (world.store.tables.alliance_share_ledger ?? [])
    .filter((r) => r.organization_id === ORG_A && r.partner_org_id === ORG_B)
    .map((r) => `${String(r.record_id)}:${String(r.outcome)}:${String(r.reason)}`).sort();

/** A manual key of ORG_A's (the console's: no alliance on it, no pair naming it). */
export function manualKeyA(): string {
    world.store.tables.api_keys.push({ id: 'manual-key-a', organization_id: ORG_A, alliance_id: null, label: 'Partner', key_hash: 'h', revoked_at: null });
    return 'manual-key-a';
}
