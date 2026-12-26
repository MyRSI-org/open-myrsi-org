// The weekly clean-up of pictures holds deletions back under the name the setting had in 15.x, and under the one it has now.
import { afterEach, expect, it, vi } from 'vitest';

const w = vi.hoisted(() => ({ applied: [] as unknown[] }));
vi.mock('../lib/supabaseServer', () => {
    const q: Record<string, unknown> = {};
    for (const k of ['select', 'eq', 'order', 'gt', 'in', 'is', 'not']) q[k] = () => q;
    Object.assign(q, { limit: async () => ({ data: [], error: null }), range: async () => ({ data: [], error: null }), then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok) });
    return { supabase: { from: () => q, storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } }, handleSupabaseError: () => undefined };
});
vi.mock('../lib/orgMediaMove', () => ({ MOVE_FOLDERS: [], moveAcademyQmMedia: async (o: unknown) => { w.applied.push(o); } }));
const { runOrgMediaGc } = await import('../lib/orgMediaGc');
afterEach(() => { vi.unstubAllEnvs(); w.applied = []; });

it.each([['MEDIA_GC_DRY_RUN', 'true', false], ['MEDIA_GC_DRY_RUN', ' TRUE ', false], ['ORG_MEDIA_GC_DRY_RUN', 'true', false], ['MEDIA_GC_DRY_RUN', '', true], ['MEDIA_GC_DRY_RUN', 'false', true]])('%s=%s', async (name, value, applies) => {
    vi.stubEnv(name, value);
    await runOrgMediaGc();
    expect(w.applied).toEqual([{ apply: applies }]);
});
