import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// updateThemeConfig (lib/db/system.ts) — the ONE writer of the `themeConfig` settings row, now
// carrying the ground. BEHAVIOURAL, not source-level (memory: source-scan-tests-pin-words):
// the real function runs over a chainable Supabase stub and the test reads the payload that
// reaches the table. What is pinned.
//   - the row is an allowlist REBUILD — { enabled, accent?, surface? } and nothing else — so a
//     spread of the client blob (the mass-assignment defect) goes red here;
//   - `surface` survives ONLY as one of the two ground literals (it lands in a CSS attribute
//     selector context on the client); anything else is dropped, never coerced;
//   - `accent` is re-validated to canonical #rrggbb, `enabled` is a strict boolean;
//   - the upsert is org-scoped (`organization_id`, `key: 'themeConfig'`) and a missing org throws.
// =============================================================================

const h = vi.hoisted(() => {
    const writes: Array<{ table: string; op: string; payload: any; opts?: unknown }> = [];
    const makeBuilder = (table: string) => {
        const b: Record<string, unknown> = {};
        for (const m of ['select', 'in', 'neq', 'not', 'is', 'order', 'limit', 'range', 'delete', 'eq']) b[m] = () => b;
        b.upsert = (payload: unknown, opts?: unknown) => { writes.push({ table, op: 'upsert', payload, opts }); return b; };
        b.insert = (payload: unknown) => { writes.push({ table, op: 'insert', payload }); return b; };
        b.update = (payload: unknown) => { writes.push({ table, op: 'update', payload }); return b; };
        b.maybeSingle = async () => ({ data: null, error: null });
        b.single = async () => ({ data: null, error: null });
        b.then = (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null, count: 0 });
        return b;
    };
    return {
        writes,
        supabaseStub: {
            from: (t: string) => makeBuilder(t),
            rpc: async () => ({ data: null, error: null }),
            channel: () => ({ send: async () => ({}), httpSend: async () => ({}), subscribe: () => ({}) }),
        },
    };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));

const { updateThemeConfig } = await import('../lib/db/system');

const lastRow = () => {
    const w = [...h.writes].reverse().find((x) => x.table === 'settings');
    expect(w, 'no settings write').toBeTruthy();
    return w!;
};

beforeEach(() => { h.writes.length = 0; });

describe('updateThemeConfig — the allowlist rebuild carries the ground', () => {
    it('persists EXACTLY { enabled, accent, surface } from a fat blob — nothing else rides', async () => {
        await updateThemeConfig({ enabled: true, accent: '#7C3AED', surface: 'light', internalRampCache: 'x', tokens: { a: 1 }, __proto__: null } as unknown as Record<string, unknown>, 'org-1');
        const { payload, opts } = lastRow();
        expect(payload).toEqual({ organization_id: 'org-1', key: 'themeConfig', value: { enabled: true, accent: '#7c3aed', surface: 'light' } });
        expect(Object.keys(payload.value).sort()).toEqual(['accent', 'enabled', 'surface']);
        expect(opts).toEqual({ onConflict: 'organization_id,key' });
    });

    it('keeps surface only as one of the two literals; anything else is DROPPED (never coerced, never the caller string)', async () => {
        await updateThemeConfig({ enabled: true, accent: '#7c3aed', surface: 'dark' }, 'org-1');
        expect(lastRow().payload.value.surface).toBe('dark');
        for (const bad of ['Light', ' light', 'auto', '', 1, true, null, ['light'], { toString: () => 'light' }, "light'] , body{display:none} [x='"]) {
            h.writes.length = 0;
            await updateThemeConfig({ enabled: true, accent: '#7c3aed', surface: bad }, 'org-1');
            const value = lastRow().payload.value;
            expect(Object.hasOwn(value, 'surface'), `surface=${JSON.stringify(bad)}`).toBe(false);
            expect(Object.keys(value).sort()).toEqual(['accent', 'enabled']);
        }
    });

    it('an absent surface writes no surface key', async () => {
        await updateThemeConfig({ enabled: true, accent: '#7c3aed' }, 'org-1');
        expect(lastRow().payload.value).toEqual({ enabled: true, accent: '#7c3aed' });
    });

    it('re-validates the accent and coerces enabled to a strict boolean', async () => {
        await updateThemeConfig({ enabled: 'true', accent: 'red;}body{display:none}', surface: 'light' }, 'org-1');
        expect(lastRow().payload.value).toEqual({ enabled: false, surface: 'light' });
        h.writes.length = 0;
        await updateThemeConfig({ enabled: true, accent: '#FFF' }, 'org-1');
        expect(lastRow().payload.value).toEqual({ enabled: true, accent: '#ffffff' });
    });

    it('fails CLOSED without an org and refuses a non-object payload', async () => {
        await expect(updateThemeConfig({ enabled: true }, undefined)).rejects.toThrow(/organizationId is required/);
        await expect(updateThemeConfig(null as unknown as Record<string, unknown>, 'org-1')).rejects.toThrow(/Invalid theme config payload/);
        expect(h.writes).toEqual([]);
    });
});
