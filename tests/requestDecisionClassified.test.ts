// A classified advisory (level 3) is the only thing on file about "Ghost". A cleared dispatcher accepts Ghost's request:
// the decision record that says the advisory's word is filed at the subject's row's union (level 3), so a level-0 board
// reader still cannot open Ghost and the report search hands them nothing. The real readRiskVerdict, fileRequestDecision,
// subjectReadableBy and searchIntelReports, on the evaluating fake (tests/fixtures/intelReadsFake).
import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({
    fake: null as null | { from: (t: string) => unknown; rpc: (fn: string, a: Record<string, unknown>) => unknown },
    inserted: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => {
                const q = (h.fake as NonNullable<typeof h.fake>).from(t) as Record<string, unknown>;
                if (t === 'intel_reports') {
                    q.insert = (row: Record<string, unknown>) => { h.inserted.push(row); return Promise.resolve({ error: null }); };
                }
                return q;
            },
            rpc: (fn: string, a: Record<string, unknown>) => (h.fake as NonNullable<typeof h.fake>).rpc(fn, a),
        },
        getSystemRoles: async () => ({ client: { id: 1 } }),
        moduleSwitchOf: async () => true,
        isModuleOn: async () => true,
    };
});
vi.mock('../lib/db/requestCaution', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/requestCaution')>()),
    readRequestClient: async () => ({ clientId: null, handle: 'Ghost' }),
}));

import { fileRequestDecision } from '../lib/db/requestIntel';
import { readRiskVerdict } from '../lib/db/requestCaution';
import { subjectReadableBy } from '../lib/db/intelSubjects';
import { searchIntelReports } from '../lib/db/intel';
import { ServiceRequestStatus } from '../types';
import { makeIntelReadsFake, subject, advisory, standing, record, ORG, type Row } from './fixtures/intelReadsFake';

const GHOST = '5ab1ec70-0000-4000-8000-00000000a405';
const ROW = { decay_words: ['watch', 'unknown'], decay_at: ['2026-11-01T00:00:00.000Z', '2027-01-15T00:00:00.000Z'], confidence: 'unconfirmed', reporters: 0, score: 2, max_level: 3 };

function install(extraReports: Row[] = []) {
    h.fake = makeIntelReadsFake({
        intel_subjects: [subject({ id: GHOST, handle: 'Ghost', handle_key: 'ghost' })],
        intel_reports: extraReports,
        intel_report_limiting_markers: [],
        intel_standings: [standing(GHOST, ROW)],
        warrants: [advisory(GHOST, { target_rsi_handle: 'Ghost', classification_level: 3, severity: 'extreme', action: 'Extreme Caution', reason: 'Sold our route' })],
        warrant_limiting_markers: [],
        intel_source_tiers: [],
        trusted_intel_feeds: [],
        users: [],
        security_limiting_markers: [],
    }).client;
}

const B = { id: 21, roleId: 3, permissions: ['intel:view', 'request:dispatch'], clearanceLevel: { level: 3 }, limitingMarkers: [] as Array<{ id: number }> };
const C = { id: 22, roleId: 3, permissions: ['intel:view', 'request:dispatch'], clearanceLevel: { level: 0 }, limitingMarkers: [] as Array<{ id: number }> };

describe('a decision on a word a classified advisory set is filed at that advisory\'s level', () => {
    it('B (level 3) accepts: the record is level 3; C (level 0, on the board) still cannot open Ghost or find it', async () => {
        install();
        expect(await readRiskVerdict(ORG, { clientId: null, handle: 'Ghost' }, C)).toBeUndefined();
        expect(await subjectReadableBy(ORG, GHOST, C)).toBe(false);
        h.inserted.length = 0;
        const filed = await fileRequestDecision(ORG, { requestId: 'r1', status: ServiceRequestStatus.Accepted, caution: { actor: B, riskReason: 'Known risk' } });
        expect(filed).toBe(true);
        expect(h.inserted).toEqual([expect.objectContaining({ subject_id: GHOST, classification_level: 3, record_kind: 'decision', summary: 'Accepted at Watch: Known risk' })]);

        // The record lands as the insert wrote it.
        install([record(GHOST, { ...h.inserted[0], id: '4ec04d00-0000-4000-8000-0000000d0001', created_by_id: 21, tags: [], created_at: '2026-11-21T00:00:00.000Z' })]);
        expect(await subjectReadableBy(ORG, GHOST, C)).toBe(false);
        expect(JSON.stringify((await searchIntelReports('Ghost', undefined, ORG, C as never)).reports)).not.toMatch(/Known risk/);
        // A cleared board reader reads it.
        const D = { ...C, id: 23, clearanceLevel: { level: 3 } };
        expect(await subjectReadableBy(ORG, GHOST, D)).toBe(true);
        expect(JSON.stringify((await searchIntelReports('Ghost', undefined, ORG, D as never)).reports)).toMatch(/Accepted at Watch: Known risk/);
    });
});
