import { describe, it, expect, vi } from 'vitest';

// An allied partner's page and an alliance request say how many OPEN advisories we hold on the partner's subjects. With
// classified advisories issuable, that figure is the reader's: only the advisories they clear by level and every caveat (or
// issued), never one above them or behind a caveat they do not hold, against the evaluating PostgREST fake
// (tests/fixtures/intelReadsFake.ts).

const h = vi.hoisted(() => ({ fake: null as null | { from: (t: string) => unknown; rpc: (fn: string, a: Record<string, unknown>) => unknown } }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => (h.fake as NonNullable<typeof h.fake>).from(t),
            rpc: (fn: string, a: Record<string, unknown>) => (h.fake as NonNullable<typeof h.fake>).rpc(fn, a),
        },
    };
});

import { countOpenAdvisories } from '../lib/db/alliances/reads/intelSight';
import { intelReaderOf } from '../lib/intelReader';
import { makeIntelReadsFake, subject, advisory, user, ORG, type Row } from './fixtures/intelReadsFake';

const EMPTY: Record<string, Row[]> = {
    intel_subjects: [], intel_reports: [], intel_report_limiting_markers: [], warrants: [], warrant_limiting_markers: [],
    intel_source_tiers: [], trusted_intel_feeds: [], users: [user(5), user(300)], organizations: [],
    security_limiting_markers: [{ id: 7, organization_id: ORG, name: 'NOFORN', code: 'NF' }],
};
const NONE_BLOCKED = { feedIds: [], orgIds: [] };

describe("a partner's open advisories are counted at the reader's clearance", () => {
    const s = subject({ handle: 'Azure Lantern Syndicate' });
    const plain = advisory(s.id as string);
    const above = advisory(s.id as string, { classification_level: 4 });
    const caveated = advisory(s.id as string);
    const install = () => {
        h.fake = makeIntelReadsFake({
            ...EMPTY, intel_subjects: [s], warrants: [plain, above, caveated],
            warrant_limiting_markers: [{ warrant_id: caveated.id, marker_id: 7, organization_id: ORG }],
        }).client;
    };

    it('a level-1 reader holding nothing counts only the unclassified, uncaveated one', async () => {
        install();
        const reader = intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level: 1 } });
        expect(await countOpenAdvisories(ORG, reader, NONE_BLOCKED, [s.id as string])).toBe(1);
    });

    it('cleared to level 4 and holding the caveat, all three; intel:manage, all three', async () => {
        install();
        const cleared = intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level: 4 }, limitingMarkers: [{ id: 7 }] });
        expect(await countOpenAdvisories(ORG, cleared, NONE_BLOCKED, [s.id as string])).toBe(3);
        const manager = intelReaderOf({ id: 5, permissions: ['intel:view', 'intel:manage'] });
        expect(await countOpenAdvisories(ORG, manager, NONE_BLOCKED, [s.id as string])).toBe(3);
    });
});
