import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// 16.0.7 crosscut-4: a name already in use is refused in plain words (409 NAME_TAKEN), never "Failed to create ...", at the
// eight writes behind a unique name: Government branches and offices (022), service types (066) and warehouse commodities.
// Any other database error keeps the generic words. The real writers over a database whose writes answer the error given.
// =============================================================================

const h = vi.hoisted(() => ({
    errors: [] as Array<{ code: string; message?: string; details?: string }>,
    writes: 0,
}));
vi.mock('../lib/supabaseServer.js', () => {
    const from = () => {
        let writing = false;
        const answer = async () => {
            if (writing) { h.writes++; return { data: null, error: h.errors.length > 1 ? h.errors.shift() : h.errors[0], count: 0 }; }
            return { data: null, error: null, count: 0 };
        };
        const b: Record<string, unknown> = new Proxy({}, {
            get(_t, p: string) {
                if (p === 'then') return (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => answer().then(ok, bad);
                if (p === 'insert' || p === 'update') return () => { writing = true; return b; };
                if (p === 'single' || p === 'maybeSingle') return answer;
                return () => b;
            },
        });
        return b;
    };
    return {
        supabase: { from, rpc: async () => ({ data: null, error: null }) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const gov = await import('../lib/db/government/structure');
const system = await import('../lib/db/system');
const warehouse = await import('../lib/db/warehouse');
const { RenderableDenial, isOpaqueServerError } = await import('../lib/errors');
const { capturedRealtimeSignals, resetRealtimeCapture } = await import('./helpers/realtimeCapture');

const ORG = '11111111-1111-4111-8111-111111111111';
const TAKEN = { code: '23505', message: 'duplicate key value violates unique constraint "x_name"', details: 'Key (organization_id, name)=(...) already exists.' };
const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p; } catch (e) { return e; } throw new Error('expected a refusal'); };

const BRANCH = 'Branch names are used once across the Government.';
const OFFICE = 'Office names are used once across the Government.';
const SERVICE = 'Each service type needs its own name.';
const COMMODITY = 'A name and quality are used once, archived commodities included.';
const WRITES: Array<[string, () => Promise<unknown>, string, string]> = [
    ['create a branch', () => gov.createGovernmentBranch({ name: 'Senate' }, ORG), `There is already a branch called Senate. ${BRANCH}`, 'Failed to create government branch'],
    ['rename a branch', () => gov.updateGovernmentBranch(1, { name: 'Senate' }, ORG), `There is already a branch called Senate. ${BRANCH}`, 'Failed to update government branch'],
    ['create an office', () => gov.createGovernmentPosition({ name: 'Clerk' }, ORG), `There is already an office called Clerk. ${OFFICE}`, 'Failed to create government position'],
    ['rename an office', () => gov.updateGovernmentPosition(1, { name: 'Clerk' }, ORG), `There is already an office called Clerk. ${OFFICE}`, 'Failed to update government position'],
    ['add a service type', () => system.addServiceType({ name: 'Rescue' }, ORG), `There is already a service type called Rescue. ${SERVICE}`, 'Failed to add service type'],
    ['rename a service type', () => system.updateServiceType({ id: 1, name: 'Rescue' }, ORG), `There is already a service type called Rescue. ${SERVICE}`, 'Failed to update service type'],
    ['add a commodity', () => warehouse.createWarehouseCatalogItem(ORG, { name: ' Iron ', category: 'ore' }), `There is already a commodity of that quality called Iron. ${COMMODITY}`, 'Failed to create warehouse catalog item'],
    ['change a commodity\'s quality', () => warehouse.updateWarehouseCatalogItem(ORG, { id: 1, qualityLabel: 'Tier 2' }), `There is already a commodity of that quality with that name. ${COMMODITY}`, 'Failed to update warehouse catalog item'],
];

beforeEach(() => {
    h.errors = [TAKEN];
    h.writes = 0;
    resetRealtimeCapture();
});

describe('a name already in use is said, not "Failed to ..."', () => {
    it.each(WRITES)('%s: 409 in plain words, the name in no audit field, nothing signalled', async (_what, write, words) => {
        const e = await caught(write());
        expect(e).toBeInstanceOf(RenderableDenial);
        const denial = e as InstanceType<typeof RenderableDenial>;
        expect(denial.message).toBe(words);
        expect(denial.httpStatus).toBe(409);
        expect(denial.clientCode).toBe('NAME_TAKEN');
        expect(denial.auditFields).toEqual({ organizationId: ORG });
        expect(isOpaqueServerError(denial)).toBe(false);
        expect(h.writes).toBe(1);
        expect(capturedRealtimeSignals()).toEqual([]);
    });

    it.each(WRITES)('%s: any other error, and a clash on the row\'s own id, keep the generic words', async (_what, write, _words, generic) => {
        for (const error of [{ code: '57014' }, { code: '23505', message: 'duplicate key value violates unique constraint "x_pkey"', details: 'Key (id)=(4) already exists.' }]) {
            h.errors = [error];
            const e = await caught(write());
            expect(e).not.toBeInstanceOf(RenderableDenial);
            expect((e as Error).message).toBe(generic);
        }
    });

    it('a service type still says so when the write is tried again without the Discord channel column', async () => {
        for (const write of [() => system.addServiceType({ name: 'Rescue' }, ORG), () => system.updateServiceType({ id: 1, name: 'Rescue' }, ORG)]) {
            h.errors = [{ code: '42703' }, TAKEN];
            h.writes = 0;
            expect(((await caught(write())) as Error).message).toBe(`There is already a service type called Rescue. ${SERVICE}`);
            expect(h.writes).toBe(2);
        }
    });
});
