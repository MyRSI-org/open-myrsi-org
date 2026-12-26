// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { eamToneSource } from '../lib/eamTone';

// =============================================================================
// The emergency tone is never hot-linked from a third party. A new org is seeded with no
// `eamSoundUrl` and no `eamTone` (no tone until the org chooses one, lib/eamTone.ts), and a reset to
// defaults clears both (the reset rewrites the whole branding blob). The other seeded sounds are not
// this change's business and are left as they were.
// =============================================================================

const h = vi.hoisted(() => {
    const writes: Array<{ table: string; op: string; payload: unknown }> = [];
    const makeBuilder = (table: string) => {
        let op = 'select';
        let payload: unknown;
        const b: Record<string, unknown> = {};
        for (const m of ['select', 'order', 'limit', 'eq', 'in', 'is']) b[m] = () => b;
        b.upsert = (p: unknown) => { op = 'upsert'; payload = p; writes.push({ table, op, payload: p }); return b; };
        b.insert = (p: unknown) => { op = 'insert'; payload = p; writes.push({ table, op, payload: p }); return b; };
        const result = (): unknown => {
            if (table === 'roles' && op === 'upsert') {
                return { data: (payload as Array<{ name: string }>).map((r, i) => ({ id: 10 + i, name: r.name })), error: null };
            }
            if (table === 'permissions') return { data: [{ id: 1, name: 'admin:access' }], error: null };
            // The reset's branding write is a compare-and-set that reads back the row it landed.
            if (table === 'settings' && op === 'upsert') return { data: [{ key: 'brandingConfig' }], error: null };
            if (table === 'organizations') return { data: { name: 'Aurora Salvage' }, error: null };
            return { data: null, error: null };
        };
        b.single = async () => result();
        b.maybeSingle = async () => result();
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve(result()).then(onF, onR);
        return b;
    };
    return { writes, supabase: { from: (t: string) => makeBuilder(t) } };
});

vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabase, handleSupabaseError: () => undefined }));

const { seedNewOrganization, resetOrgDefaults } = await import('../lib/db/seeder');

const ORG = 'org-1';
const SEEDED_EAM_URL = 'https://www.myinstants.com/media/sounds/google-pixel-emergency-sos-sound.mp3';

/** Every brandingConfig value the seeder wrote. */
function brandingWrites(): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [];
    for (const w of h.writes.filter((x) => x.table === 'settings')) {
        const rows = Array.isArray(w.payload) ? w.payload : [w.payload];
        for (const r of rows as Array<{ key?: string; value?: Record<string, unknown> }>) if (r.key === 'brandingConfig' && r.value) out.push(r.value);
    }
    return out;
}

beforeEach(() => { h.writes.length = 0; });

describe('no hot-linked emergency tone', () => {
    it('a new org is seeded with no sound at all, and no link to another site', async () => {
        await seedNewOrganization(ORG);
        const branding = brandingWrites();
        expect(branding).toHaveLength(1);
        expect(branding[0]).not.toHaveProperty('eamSoundUrl');
        expect(branding[0]).not.toHaveProperty('eamTone');
        // So a new org has no tone at all until it chooses one.
        expect(eamToneSource(branding[0])).toEqual({ kind: 'none' });
        expect(JSON.stringify(branding[0])).not.toContain(SEEDED_EAM_URL);
        expect(Object.keys(branding[0]).filter((k) => /Sound|radio(Mic|Squelch)/i.test(k))).toEqual([]);
        expect(JSON.stringify(branding[0])).not.toMatch(/https?:/);
    });

    it('a reset to defaults writes branding without eamSoundUrl', async () => {
        await resetOrgDefaults(ORG);
        const branding = brandingWrites();
        expect(branding.length).toBeGreaterThan(0);
        for (const b of branding) {
            expect(b).not.toHaveProperty('eamSoundUrl');
            expect(b).not.toHaveProperty('eamTone');
            expect(JSON.stringify(b)).not.toContain(SEEDED_EAM_URL);
        }
    });
});
