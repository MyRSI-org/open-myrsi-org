import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// A deleted caveat leaves the AI reads' basis. Once a limiting marker is deleted no record carries it, so a read written
// from records that did no longer draws on it: the id leaves `used_markers` (lib/db/system.ts deleteLimitingMarker), and a
// reader who clears those records clears the read again. Another org's reads, a read that never drew on it and a sealed
// read (marker -1) are untouched. The REAL writer runs against the row-store fake.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});

const system = await import('../lib/db/system');
const { ORG, OTHER, MANAGE, seedWorld, subject } = await import('./fixtures/intelWorld');

const S1 = '00000000-0000-4000-8000-00000000d101';
const S2 = '00000000-0000-4000-8000-00000000d102';
const read = (id: string, org: string, subjectId: string, markers: number[], level = 0) => ({
    id, organization_id: org, subject_id: subjectId, generated_by: MANAGE, used_max_level: level, used_markers: markers,
    summary: 'A read.', model: 'gemini-2.5-flash', generated_at: '2026-10-11T00:00:00.000Z',
});
const markersOf = (id: string) => (h.db.rows('intel_ai_reads').find((r) => r.id === id) as { used_markers: number[] } | undefined)?.used_markers;

beforeEach(() => {
    seedWorld(h.db, {
        intel_subjects: [subject(S1, 'Target'), subject(S2, 'Other')],
        intel_ai_reads: [
            read('a2a2a2a2-0000-4000-8000-000000000001', ORG, S1, [7]),
            read('a2a2a2a2-0000-4000-8000-000000000002', ORG, S2, [7, 8], 2),
            read('a2a2a2a2-0000-4000-8000-000000000003', ORG, S2, [8]),
            read('a2a2a2a2-0000-4000-8000-000000000004', ORG, S1, [-1], 2_147_483_647),
            read('a2a2a2a2-0000-4000-8000-000000000005', OTHER, S1, [7]),
        ],
    });
});

describe('deleting a limiting marker releases it from the AI reads that drew on it', () => {
    it('the id leaves every read of this org that held it; nothing else moves', async () => {
        await system.deleteLimitingMarker(7, ORG);
        expect(h.db.rows('security_limiting_markers').map((m) => m.id)).not.toContain(7);
        expect(markersOf('a2a2a2a2-0000-4000-8000-000000000001')).toEqual([]);
        expect(markersOf('a2a2a2a2-0000-4000-8000-000000000002')).toEqual([8]);
        expect(markersOf('a2a2a2a2-0000-4000-8000-000000000003')).toEqual([8]);
        expect(markersOf('a2a2a2a2-0000-4000-8000-000000000004')).toEqual([-1]);
        expect(markersOf('a2a2a2a2-0000-4000-8000-000000000005')).toEqual([7]);
        expect(h.db.rows('intel_ai_reads')).toHaveLength(5);
    });

    it("another org's marker id (or one already gone) is a SecurityDenial: nothing deleted, released or signalled", async () => {
        const { SecurityDenial } = await import('../lib/errors');
        h.db.rows('security_limiting_markers').push({ id: 70, organization_id: OTHER, name: 'Theirs', code: 'THR' });
        const before = h.db.writes('intel_ai_reads').length;
        const err = await system.deleteLimitingMarker(70, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as InstanceType<typeof SecurityDenial>).auditFields).toEqual({ organizationId: ORG, markerId: 70 });
        expect(h.db.rows('security_limiting_markers').map((m) => m.id)).toContain(70);
        expect(h.db.writes('intel_ai_reads').length).toBe(before);
        await expect(system.deleteLimitingMarker(999, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        expect(markersOf('a2a2a2a2-0000-4000-8000-000000000001')).toEqual([7]);
    });

    it("the standings that held it leave their subjects stale for the tick; another caveat's and another org's do not", async () => {
        h.db.tables.intel_standings = [
            { subject_id: S1, organization_id: ORG, markers: [7], max_level: 0 },
            { subject_id: S2, organization_id: ORG, markers: [8], max_level: 0 },
        ];
        await system.deleteLimitingMarker(7, ORG);
        const staleOf = (id: string) => (h.db.rows('intel_subjects').find((s) => s.id === id) as { stale_at: string | null }).stale_at;
        expect(staleOf(S1)).not.toBeNull();
        expect(staleOf(S2)).toBeNull();
    });

    it('a refused delete releases nothing', async () => {
        h.db.failNext.push({ table: 'security_limiting_markers', verb: 'delete', error: { code: '23503', message: 'fk' } });
        await expect(system.deleteLimitingMarker(7, ORG)).rejects.toThrow();
        expect(markersOf('a2a2a2a2-0000-4000-8000-000000000001')).toEqual([7]);
    });
});
