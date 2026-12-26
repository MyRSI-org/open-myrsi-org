import { describe, it, expect, beforeEach, vi } from 'vitest';
import { capturedRealtimeSignals, resetRealtimeCapture } from './helpers/realtimeCapture';

// =============================================================================
// Updating an operation template (operation:template:update). Another org's id and a missing one answer the one 404
// (RECORD_GONE), alike, nothing signalled and the foreign row unchanged; an empty change answers the template as it is; a
// real change is written and signalled as before. Through the REAL handler over tests/fixtures/opGuestWorld.ts.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => {
    const w = await import('./fixtures/opGuestWorld');
    return { supabase: w.world.supabase, handleSupabaseError: w.handleSupabaseError };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined, clear: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { world, resetOpGuestWorld, HOST, ALLY, U } = await import('./fixtures/opGuestWorld');
const { operationActions } = await import('../api/actions/operations');
const { RenderableDenial } = await import('../lib/errors');
const { RECORD_GONE_WORDS } = await import('../lib/db/recordGone');

type Act = (p: Record<string, unknown>) => Promise<unknown>;
const update = operationActions['operation:template:update'] as unknown as Act;
const OURS = 41;
const THEIRS = 42;
const template = (id: number, org: string, name: string) => ({
    id, organization_id: org, name, description: null, created_by: U.hana, created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z', payload: { phases: [] }, creator: { name: 'Hana Host' },
});
const signals = () => capturedRealtimeSignals().filter((s) => s.event === 'operation_templates_changed');
const thrown = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error);

beforeEach(() => {
    resetOpGuestWorld();
    world.rows.operation_templates = [template(OURS, HOST, 'Escort'), template(THEIRS, ALLY, 'Their drill')];
    resetRealtimeCapture();
});

describe('updating a template that is gone', () => {
    it("another org's id and a missing id: the same 404 words, nothing signalled, the foreign row unchanged", async () => {
        const foreign = await thrown(update({ id: THEIRS, name: 'Taken', organizationId: HOST, userId: U.hana }));
        const missing = await thrown(update({ id: 999, name: 'Taken', organizationId: HOST, userId: U.hana }));
        for (const e of [foreign, missing]) {
            expect(e).toBeInstanceOf(RenderableDenial);
            expect(e).toMatchObject({ message: RECORD_GONE_WORDS, clientCode: 'RECORD_GONE', httpStatus: 404 });
        }
        expect(world.rows.operation_templates.find((t) => t.id === THEIRS)?.name).toBe('Their drill');
        expect(signals()).toEqual([]);
    });

    it("an empty change on another org's id: the same 404", async () => {
        const e = await thrown(update({ id: THEIRS, organizationId: HOST, userId: U.hana }));
        expect(e).toMatchObject({ message: RECORD_GONE_WORDS, clientCode: 'RECORD_GONE' });
        expect(signals()).toEqual([]);
    });
});

describe('updating our own template', () => {
    it('an empty change: the template answered as it is, nothing written, nothing signalled', async () => {
        // PostgREST answers an update with nothing to set with no row (the 500 this replaced): modelled here.
        const from = world.supabase.from;
        world.supabase.from = (table: string) => {
            const q = from(table) as Record<string, unknown>;
            if (table !== 'operation_templates') return q;
            const write = q.update as (vals: Record<string, unknown>) => unknown;
            q.update = (vals: Record<string, unknown>) => {
                if (Object.keys(vals).length === 0) {
                    q.maybeSingle = async () => ({ data: null, error: null });
                    q.single = async () => ({ data: null, error: { code: 'PGRST116', message: 'no rows' } });
                }
                return write(vals);
            };
            return q;
        };
        try {
            const before = JSON.stringify(world.rows.operation_templates);
            await expect(update({ id: OURS, organizationId: HOST, userId: U.hana })).resolves.toMatchObject({ id: OURS, name: 'Escort' });
            expect(JSON.stringify(world.rows.operation_templates)).toBe(before);
            // A change that wrote nothing is signalled to nobody. Mutation-proved: the handler signalling unconditionally
            // again (red).
            expect(signals()).toEqual([]);
        } finally {
            world.supabase.from = from;
        }
    });

    it('a real change: written and signalled as before', async () => {
        await expect(update({ id: OURS, name: 'Escort run', organizationId: HOST, userId: U.hana })).resolves.toMatchObject({ id: OURS, name: 'Escort run' });
        expect(world.rows.operation_templates.find((t) => t.id === OURS)?.name).toBe('Escort run');
        expect(signals()).toEqual([expect.objectContaining({ payload: { id: OURS } })]);
    });
});
