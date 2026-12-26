import { describe, it, expect, beforeEach, vi } from 'vitest';
import { routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// settings.setupState — the first-time-setup lifecycle row
// =============================================================================
// Written at CLAIM (startSetupState — a FRESH { startedAt, fresh } row) and at DONE /
// "Finish later" (updateSetupState — a merge adding completedAt, completedBy, skipped);
// read by the dashboard's setup-pending gate. The row is an ALLOWLIST rebuild on every
// write, a completion against an org that never claimed is refused, `completedBy` is
// the dispatcher-forced actor, and the value has no secret-ish key so it rides the
// ordinary settings blob through stripSecrets to the client.
//
// The claim is a START, not a resume: a re-claim after an earlier admin finished setup
// re-opens the wizard for the new founding admin. Merging the start over the old row
// left `completedAt` older than `startedAt` — "finished before it started" — so the
// gate read setup as done and `completedBy` named the departed admin. Kill: make
// startSetupState call updateSetupState(orgId, { startedAt, fresh }) → red.

const h = vi.hoisted(() => {
    const state = {
        rows: [] as Array<{ organization_id: string; key: string; value: unknown }>,
        upserts: [] as Array<{ row: Record<string, unknown>; opts: unknown }>,
        broadcasts: [] as Array<{ channel: string; event: string }>,
        setupWrites: [] as Array<{ organizationId: string | undefined; patch: Record<string, unknown> }>,
    };
    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb = 'select';
        let payload: any = null;
        let opts: unknown;
        const matched = () => (table === 'settings' ? state.rows : []).filter(r => preds.every(([c, v]) => (r as any)[c] === v));
        const settle = () => {
            if (verb === 'upsert') {
                state.upserts.push({ row: payload, opts });
                const i = state.rows.findIndex(r => r.organization_id === payload.organization_id && r.key === payload.key);
                if (i === -1) state.rows.push({ ...payload }); else state.rows[i] = { ...payload };
                return { data: [payload], error: null };
            }
            return { data: matched().map(r => ({ ...r })), error: null };
        };
        const builder: Record<string, unknown> = {
            select: () => builder,
            upsert: (p: any, o: unknown) => { verb = 'upsert'; payload = p; opts = o; return builder; },
            eq: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            is: () => builder, in: () => builder, order: () => builder, limit: () => builder,
            maybeSingle: async () => { const { data } = settle(); return { data: data[0] ?? null, error: null }; },
            single: async () => { const { data } = settle(); return { data: data[0] ?? null, error: data.length ? null : { message: 'no rows' } }; },
            then: (resolve: (v: unknown) => unknown) => resolve(settle()),
        };
        return builder;
    }
    return {
        state,
        supabaseStub: {
            from: (t: string) => makeBuilder(t),
        },
    };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw new Error('db error'); },
}));
// admin.ts reaches the barrel; only the one writer it needs is real-shaped here.
vi.mock('../lib/db.js', () => ({
    updateSetupState: async (organizationId: string | undefined, patch: Record<string, unknown>) => {
        h.state.setupWrites.push({ organizationId, patch });
        return { startedAt: 's', ...patch };
    },
}));

const { getSetupState, updateSetupState, startSetupState } = await import('../lib/db/system');
const { adminActions } = await import('../api/actions/admin');
const { stripSecrets } = await import('../api/query');

const ORG = '11111111-1111-4111-8111-111111111111';
const NOW = '2026-09-22T10:00:00.000Z';

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.state.broadcasts.push({ channel: s.channel, event: s.event }); });

beforeEach(() => {
    h.state.rows = [];
    h.state.upserts = [];
    h.state.broadcasts = [];
    h.state.setupWrites = [];
});

describe('getSetupState', () => {
    it('is null for an org that never claimed (a pre-v16 org has no row)', async () => {
        await expect(getSetupState(ORG)).resolves.toBeNull();
    });

    it('fails closed without an org', async () => {
        await expect(getSetupState(undefined)).rejects.toThrow(/organizationId is required/);
    });

    it('reads the row org-scoped and rebuilds it through the allowlist', async () => {
        h.state.rows.push({ organization_id: ORG, key: 'setupState', value: { startedAt: NOW, fresh: true, completedBy: 7, stray: 'x', skipped: 'yes' } });
        h.state.rows.push({ organization_id: 'other-org', key: 'setupState', value: { startedAt: '1999-01-01T00:00:00.000Z' } });
        await expect(getSetupState(ORG)).resolves.toEqual({ startedAt: NOW, fresh: true, completedBy: 7 });
    });

    it('a row without a startedAt string is no state at all', async () => {
        h.state.rows.push({ organization_id: ORG, key: 'setupState', value: { completedAt: NOW } });
        await expect(getSetupState(ORG)).resolves.toBeNull();
        h.state.rows[0].value = 'started';
        await expect(getSetupState(ORG)).resolves.toBeNull();
    });
});

describe('startSetupState — the claim writes a FRESH row', () => {
    const COMPLETED_ROW = { startedAt: '2026-01-01T00:00:00.000Z', fresh: true, completedAt: '2026-01-02T00:00:00.000Z', completedBy: 7, skipped: false };
    const isRecentIso = (v: unknown) => typeof v === 'string' && Math.abs(Date.parse(v) - Date.now()) < 5_000;

    it('fails closed without an org', async () => {
        await expect(startSetupState(undefined, true)).rejects.toThrow(/organizationId is required/);
        expect(h.state.upserts).toEqual([]);
    });

    it('first claim: upserts exactly { startedAt: now, fresh } on (organization_id, key) and broadcasts settings_update', async () => {
        const out = await startSetupState(ORG, true);
        expect(Object.keys(out).sort()).toEqual(['fresh', 'startedAt']);
        expect(out.fresh).toBe(true);
        expect(isRecentIso(out.startedAt)).toBe(true);
        expect(h.state.upserts).toHaveLength(1);
        expect(h.state.upserts[0].row).toEqual({ organization_id: ORG, key: 'setupState', value: out });
        expect(h.state.upserts[0].opts).toEqual({ onConflict: 'organization_id,key' });
        expect(h.state.broadcasts.some(b => b.event === 'settings_update' && b.channel.includes(ORG))).toBe(true);
    });

    it('a claim after a completion RE-OPENS setup: the old completedAt / completedBy / skipped are dropped, not merged', async () => {
        h.state.rows.push({ organization_id: ORG, key: 'setupState', value: COMPLETED_ROW });
        const out = await startSetupState(ORG, false);
        expect(Object.keys(out).sort()).toEqual(['fresh', 'startedAt']);
        expect(out.fresh).toBe(false);
        expect(Date.parse(out.startedAt)).toBeGreaterThan(Date.parse(COMPLETED_ROW.completedAt));
        // What the gate will read back: pending again (startedAt, no completedAt), and
        // nobody named as having completed it.
        const stored = await getSetupState(ORG);
        expect(stored).toEqual(out);
        expect(stored?.completedAt).toBeUndefined();
        expect(stored?.completedBy).toBeUndefined();
        expect(stored?.skipped).toBeUndefined();
        expect(!!stored?.startedAt && !stored?.completedAt).toBe(true); // setupPending, as DashboardApp derives it
    });

    it('fresh is a literal boolean: anything else is stored as false', async () => {
        await startSetupState(ORG, 'true' as unknown as boolean);
        expect(h.state.upserts[0].row.value).toMatchObject({ fresh: false });
    });

    it('the completion path still merges over the fresh row (start → complete → the full row)', async () => {
        const started = await startSetupState(ORG, true);
        const done = await updateSetupState(ORG, { completedAt: NOW, completedBy: 42, skipped: false });
        expect(done).toEqual({ ...started, completedAt: NOW, completedBy: 42, skipped: false });
    });
});

describe('updateSetupState', () => {
    it('fails closed without an org and refuses a non-object patch', async () => {
        await expect(updateSetupState(undefined, { startedAt: NOW })).rejects.toThrow(/organizationId is required/);
        await expect(updateSetupState(ORG, null as unknown as Record<string, never>)).rejects.toThrow(/Invalid setup state/);
        expect(h.state.upserts).toEqual([]);
    });

    it('starts: upserts { startedAt, fresh } on (organization_id, key) and broadcasts settings_update', async () => {
        const out = await updateSetupState(ORG, { startedAt: NOW, fresh: true });
        expect(out).toEqual({ startedAt: NOW, fresh: true });
        expect(h.state.upserts).toHaveLength(1);
        expect(h.state.upserts[0].row).toEqual({ organization_id: ORG, key: 'setupState', value: { startedAt: NOW, fresh: true } });
        expect(h.state.upserts[0].opts).toEqual({ onConflict: 'organization_id,key' });
        expect(h.state.broadcasts.some(b => b.event === 'settings_update' && b.channel.includes(ORG))).toBe(true);
    });

    it('completes: merges over the existing row, keeping startedAt and fresh', async () => {
        h.state.rows.push({ organization_id: ORG, key: 'setupState', value: { startedAt: NOW, fresh: false } });
        const out = await updateSetupState(ORG, { completedAt: '2026-09-22T10:30:00.000Z', completedBy: 42, skipped: false });
        expect(out).toEqual({ startedAt: NOW, fresh: false, completedAt: '2026-09-22T10:30:00.000Z', completedBy: 42, skipped: false });
    });

    it('REFUSES a completion against an org that never started', async () => {
        await expect(updateSetupState(ORG, { completedAt: NOW, completedBy: 42 })).rejects.toThrow(/not been started/i);
        expect(h.state.upserts).toEqual([]);
    });

    it('is an allowlist rebuild: stray keys and wrong types never persist', async () => {
        const dirty = { startedAt: NOW, fresh: 'true', completedBy: '42', skipped: 1, evil: { nested: true }, password: 'x' } as unknown as Record<string, unknown>;
        const out = await updateSetupState(ORG, dirty);
        expect(out).toEqual({ startedAt: NOW });
        expect(h.state.upserts[0].row.value).toEqual({ startedAt: NOW });
    });
});

describe('admin:complete_setup', () => {
    const complete = (p: Record<string, unknown>) =>
        (adminActions as Record<string, (p: unknown) => Promise<unknown>>)['admin:complete_setup'](p);

    it('writes completedAt (now), completedBy = the forced actor, skipped:false by default', async () => {
        await complete({ userId: 42, organizationId: ORG });
        expect(h.state.setupWrites).toHaveLength(1);
        const { organizationId, patch } = h.state.setupWrites[0];
        expect(organizationId).toBe(ORG);
        expect(patch).toEqual({ completedAt: expect.any(String), completedBy: 42, skipped: false });
        expect(Number.isNaN(Date.parse(patch.completedAt as string))).toBe(false);
    });

    it('"Finish later in Admin" records skipped:true, and only a literal true counts', async () => {
        await complete({ userId: 42, organizationId: ORG, skipped: true });
        await complete({ userId: 42, organizationId: ORG, skipped: 'true' });
        await complete({ userId: 42, organizationId: ORG, skipped: 1 });
        expect(h.state.setupWrites.map(w => w.patch.skipped)).toEqual([true, false, false]);
    });

    it('completedBy is whatever the dispatcher forced into userId — a completedBy in the body is ignored', async () => {
        await complete({ userId: 42, organizationId: ORG, completedBy: 1, startedAt: 'attacker', fresh: true });
        expect(h.state.setupWrites[0].patch).toEqual({ completedAt: expect.any(String), completedBy: 42, skipped: false });
    });
});

describe('the row reaches the client', () => {
    it('stripSecrets passes setupState through untouched (no secret-ish key in it)', () => {
        const setupState = { startedAt: NOW, completedAt: NOW, completedBy: 42, skipped: false, fresh: true };
        const out = stripSecrets({ setupState, admin_setup_code: { code: 'SETUP-X', created_at: NOW } });
        expect(out.setupState).toEqual(setupState);
        expect(out.admin_setup_code).toBeUndefined();
    });
});
