import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';
import type { ConsoleDb } from './fixtures/consoleDb';

// =============================================================================
// Only intel:manage reads every level and caveat in Intelligence; admin:access does not
// =============================================================================
// `admin:access` is a seeded Dispatcher default, so a clearance bypass on it read every classified record for every
// Dispatcher. Kestrel: no clearance bypass for acceptors, and admin:access leaves the bypass too. Both mirrors call
// lib/intelAccess.ts bypassesIntelClearance and are proved here by behaviour.
//   1. lib/db/intel.ts canBypassClearance: every v15 record read still called (the search, the dossier);
//   2. lib/db/structure.ts readsEveryLevel: the Classification page's per-level report counts.
// intel:verify (the review queue) never bypasses either: it reads at its clearance.

const h = vi.hoisted(() => ({ current: null as unknown as { from: (t: string) => unknown }, intel: null as unknown as IntelWriteDb, console: null as unknown as ConsoleDb }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? () => ({ httpSend: async () => ({ success: true }) })
            : k === 'removeChannel' ? () => undefined : (h.current as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));

const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
const { makeConsoleDb } = await import('./fixtures/consoleDb');
const { bypassesIntelClearance, INTEL_CLEARANCE_BYPASS } = await import('../lib/intelAccess');
const { searchIntelReports } = await import('../lib/db/intel');
const { getStructure } = await import('../lib/db/structure');
const { cache } = await import('../lib/cache');

const ORG = '00000000-0000-4000-8000-0000000000a1';
const viewer = (permissions: string[]) => ({ id: 5, permissions, clearanceLevel: { level: 0 }, limitingMarkers: [] });

describe('the rule (lib/intelAccess.ts)', () => {
    it('intel:manage, and nothing else', () => {
        expect(INTEL_CLEARANCE_BYPASS).toBe('intel:manage');
        expect(bypassesIntelClearance(['intel:manage'])).toBe(true);
        for (const p of [['admin:access'], ['intel:verify'], ['intel:view:clearance'], ['admin:config:clearance'], [], null, undefined]) {
            expect(bypassesIntelClearance(p as string[] | null)).toBe(false);
        }
    });
});

describe('mirror 1: lib/db/intel.ts canBypassClearance (the record search)', () => {
    beforeEach(() => {
        h.intel = makeIntelWriteDb();
        h.current = h.intel.client as { from: (t: string) => unknown };
        h.intel.tables.intel_reports = [{
            id: '00000000-0000-4000-8000-000000000501', organization_id: ORG, target_id: 'Kestrel', subject_type: 'Person', threat_level: 'High',
            tags: [], summary: 'SECRET-REPORT', evidence_urls: [], external_author: null, affiliated_org: null, classification_level: 5,
            created_by_id: 9, created_at: '2026-10-14T00:00:00.000Z', record_kind: 'report',
        }];
    });

    it('a level-0 admin:access viewer gets nothing above their clearance', async () => {
        expect((await searchIntelReports('Kestrel', undefined, ORG, viewer(['admin:access', 'intel:view']))).reports).toEqual([]);
    });

    it('a level-0 intel:verify viewer gets nothing above their clearance', async () => {
        expect((await searchIntelReports('Kestrel', undefined, ORG, viewer(['intel:verify', 'intel:view']))).reports).toEqual([]);
    });

    it('a level-0 intel:manage viewer reads it (the one bypass)', async () => {
        expect((await searchIntelReports('Kestrel', undefined, ORG, viewer(['intel:manage', 'intel:view']))).reports.map((r) => r.summary)).toEqual(['SECRET-REPORT']);
    });
});

describe('mirror 2: lib/db/structure.ts readsEveryLevel (the Classification page\'s report counts)', () => {
    beforeEach(() => {
        cache.clear?.();
        h.console = makeConsoleDb({
            organizations: [{ id: ORG, name: 'Org', slug: 'org', features: {} }],
            roles: [
                { id: 1, organization_id: ORG, name: 'Client', is_system: true }, { id: 2, organization_id: ORG, name: 'Member', is_system: true },
                { id: 3, organization_id: ORG, name: 'Dispatcher', is_system: true }, { id: 4, organization_id: ORG, name: 'Admin', is_system: true },
            ],
            users: [{ id: 1001, organization_id: ORG, name: 'Ana', role_id: 2, clearance_level_id: 93, unit_id: null, rank_id: null, position_id: null, secondary_position_id: null, deleted_at: null, created_at: '2024-01-01T00:00:00.000Z', tenure_start_date: '2024-01-01T00:00:00.000Z' }],
            security_clearances: [{ id: 93, organization_id: ORG, level: 3, name: 'Confidential' }],
            intel_reports: [{ id: 'i1', organization_id: ORG, classification_level: 3 }],
        });
        h.current = h.console.client as unknown as { from: (t: string) => unknown };
    });

    it('admin:access gets the levels and holders, and NO report counts', async () => {
        const s = await getStructure(ORG, { permissions: ['admin:config:clearance', 'admin:access'] });
        expect(s.classification?.state).toBe('ok');
        expect(s.classification?.state === 'ok' && s.classification.data.map((l) => l.reports)).toEqual([undefined]);
    });

    it('intel:manage gets the counts', async () => {
        const s = await getStructure(ORG, { permissions: ['admin:config:clearance', 'intel:manage'] });
        expect(s.classification?.state === 'ok' && s.classification.data.map((l) => l.reports)).toEqual([1]);
    });
});
