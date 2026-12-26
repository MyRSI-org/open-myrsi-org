/**
 * seedNewOrganization (lib/db/seeder.ts) — the round-trip budget a new org's customer
 * waits on.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * org:create seeds the org before it returns the claim code, so every sequential Supabase
 * round-trip in here is time the customer spends watching the wizard's spinner. The
 * seeder used to run its ~20 independent steps one after another (and a per-row locations
 * seed on top). That was the "hang". Now the independent steps run in one concurrent wave.
 * Backgrounding the seed instead was rejected: auth:finalize_setup (the claim-code flow)
 * needs the seeded Admin role.
 *
 * An operation's location is a platform-catalogue path and an org's places are its own.
 * The first describe below pins that no location row is read or written by a seed or a
 * re-seed (resetOrgDefaults).
 *
 * Behavioural: a Supabase stub that resolves each call on a later tick, so concurrency
 * is observable as overlapping in-flight calls, and every write is captured.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => {
    const state = {
        calls: [] as Array<{ table: string; op: string; payload?: unknown; filters: Array<[string, unknown]>; limit: number | null; startedAt: number; settledAt: number }>,
        inFlight: 0,
        maxInFlight: 0,
        /** Monotonic clock for start/settle ordering. */
        seq: 0,
        rolesUpsertError: null as null | { message: string },
        rolesFallback: [] as Array<{ id: number; name: string }>,
        permissions: [{ id: 1, name: 'admin:access' }, { id: 2, name: 'request:create' }, { id: 3, name: 'request:dispatch' }, { id: 4, name: 'radio:listen' }],
    };
    const makeBuilder = (table: string) => {
        const call = { table, op: 'select', payload: undefined as unknown, filters: [] as Array<[string, unknown]>, limit: null as number | null, startedAt: -1, settledAt: -1 };
        state.calls.push(call);
        const settle = <T,>(value: T): Promise<T> => new Promise((res) => setTimeout(() => { state.inFlight -= 1; call.settledAt = ++state.seq; res(value); }, 2));
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.order = () => b;
        b.limit = (n: number) => { call.limit = n; return b; };
        b.eq = (col: string, val: unknown) => { call.filters.push([col, val]); return b; };
        b.in = (col: string, val: unknown) => { call.filters.push([col, val]); return b; };
        b.upsert = (payload: unknown) => { call.op = 'upsert'; call.payload = payload; return b; };
        b.insert = (payload: unknown) => { call.op = 'insert'; call.payload = payload; return b; };
        const result = (): unknown => {
            if (table === 'roles' && call.op === 'upsert') {
                return state.rolesUpsertError
                    ? { data: null, error: state.rolesUpsertError }
                    : { data: (call.payload as Array<{ name: string }>).map((r, i) => ({ id: 10 + i, name: r.name })), error: null };
            }
            if (table === 'roles') return { data: state.rolesFallback, error: null };
            if (table === 'permissions') return { data: state.permissions, error: null };
            if (table === 'organizations') return { data: { name: 'Aurora Salvage' }, error: null };
            // The reset's branding write is a compare-and-set that reads back the row it landed.
            if (table === 'settings' && call.op === 'upsert') return { data: [{ key: 'brandingConfig' }], error: null };
            if (table === 'units' || table === 'radio_channels') return call.op === 'select' ? { data: null, error: null } : { data: null, error: null };
            return { data: null, error: null };
        };
        const start = () => { state.inFlight += 1; state.maxInFlight = Math.max(state.maxInFlight, state.inFlight); call.startedAt = ++state.seq; };
        const execute = () => { start(); let value: unknown; try { value = result(); } catch (e) { state.inFlight -= 1; call.settledAt = ++state.seq; return Promise.reject(e); } return settle(value); };
        b.single = () => execute();
        b.maybeSingle = () => execute();
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => execute().then(onF, onR);
        return b;
    };
    const supabaseStub = { from: (t: string) => makeBuilder(t) };
    const cacheStub = { invalidated: [] as string[] };
    return { state, supabaseStub, cacheStub };
});

vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabaseStub, handleSupabaseError: () => undefined }));
vi.mock('../lib/cache.js', async (orig) => {
    const actual = await orig<typeof import('../lib/cache.js')>();
    // The reset drops the /orgs listing too: by prefix.
    return { ...actual, cache: { ...actual.cache, invalidate: (k: string) => { h.cacheStub.invalidated.push(k); }, invalidatePrefix: (p: string) => { h.cacheStub.invalidated.push(`${p}*`); } } };
});

import * as seeder from '../lib/db/seeder';
import { seedNewOrganization, resetOrgDefaults, MEMBER_DEFAULT_PERMS } from '../lib/db/seeder';

const ORG = 'org-1';
const calls = (table: string, op?: string) => h.state.calls.filter((c) => c.table === table && (!op || c.op === op));

beforeEach(() => {
    h.state.calls.length = 0; h.state.inFlight = 0; h.state.maxInFlight = 0; h.state.seq = 0;
    h.state.rolesUpsertError = null; h.state.rolesFallback = [];
    h.cacheStub.invalidated.length = 0;
});

describe('No public.locations rows are seeded', () => {
    it('a new org is seeded without one locations read or write', async () => {
        await seedNewOrganization(ORG);
        expect(calls('locations')).toHaveLength(0);
        // The seed still ran: the roles and their grants landed.
        expect(calls('roles', 'upsert')).toHaveLength(1);
        expect(calls('role_permissions', 'upsert')).toHaveLength(1);
    });

    it('a reset re-seeds the org and still touches no locations', async () => {
        await expect(resetOrgDefaults(ORG)).resolves.toMatchObject({ success: true });
        expect(calls('locations')).toHaveLength(0);
        expect(calls('roles', 'upsert')).toHaveLength(1);
    });

    it('the seeder no longer exports a locations seed', () => {
        expect('seedDefaultLocations' in seeder).toBe(false);
    });
});

describe('seedNewOrganization: independent steps run concurrently, dependent rows after', () => {
    it('fans the org-id-only steps out at once and finishes in a bounded number of calls', async () => {
        await seedNewOrganization(ORG);
        // Wave 1 is eleven queries issued together — well above what a sequential seeder
        // could ever have in flight (1).
        expect(h.state.maxInFlight).toBeGreaterThanOrEqual(10);
        // The budget, not an exact count.
        for (const t of ['service_types', 'security_clearances', 'roles', 'permissions', 'organizations', 'units', 'ranks', 'specialization_tags', 'certifications', 'commendations', 'radio_channels']) {
            expect(calls(t, t === 'units' || t === 'radio_channels' ? 'select' : undefined).length, t).toBeGreaterThanOrEqual(1);
        }
        expect(h.state.calls.length).toBeLessThan(40);
        // The insert answers with its ids, so there is no read after it.
        expect(calls('roles', 'select')).toHaveLength(1);
        expect(calls('roles', 'select')[0].settledAt).toBeLessThan(calls('roles', 'upsert')[0].startedAt);
        expect(h.cacheStub.invalidated).toContain(`system_roles:${ORG}`);
    });

    it('is issued only after EVERY call has settled', async () => {
        await seedNewOrganization(ORG);
        // The Branding copy and the move's record (seedBrandingCopy) follow both waves, one call after another.
        const isBrandCopy = (c: { table: string; op: string; payload?: unknown }) => c.table === 'org_directory_profiles'
            || (c.table === 'settings' && (c.op === 'select' || (c.payload as { key?: string } | undefined)?.key === 'brandingMove'));
        const seeded = h.state.calls.filter((c) => !isBrandCopy(c));
        const isWave2 = (c: { table: string; op: string }) => ['role_permissions', 'settings'].includes(c.table)
            || (['units', 'radio_channels', 'hr_pipeline_stages'].includes(c.table) && c.op === 'insert');
        const wave1 = seeded.filter((c) => !isWave2(c));
        const wave2 = seeded.filter(isWave2);
        expect(wave2).toHaveLength(5);
        const lastSettle = Math.max(...wave1.map((c) => c.settledAt));
        for (const c of wave2) expect(c.startedAt, `${c.table} ${c.op} issued before wave 1 settled`).toBeGreaterThan(lastSettle);
        const brandCopy = h.state.calls.filter(isBrandCopy);
        expect(brandCopy.length).toBeGreaterThan(0);
        const wave2Settle = Math.max(...wave2.map((c) => c.settledAt));
        for (const c of brandCopy) expect(c.startedAt, `${c.table} ${c.op} issued before wave 2 settled`).toBeGreaterThan(wave2Settle);
        // In particular the grants can only be built from RESOLVED role ids.
        expect(calls('role_permissions', 'upsert')[0].startedAt).toBeGreaterThan(calls('roles', 'upsert')[0].settledAt);
    });

    it('grants Admin EVERY permission, Member its defaults, and writes the grants only after the roles exist', async () => {
        await seedNewOrganization(ORG);
        const grants = calls('role_permissions', 'upsert')[0].payload as Array<{ role_id: number; permission_id: number }>;
        const roleIds = Object.fromEntries((calls('roles', 'upsert')[0].payload as Array<{ name: string }>).map((r, i) => [r.name, 10 + i]));
        const adminGrants = grants.filter((g) => g.role_id === roleIds.Admin).map((g) => g.permission_id).sort();
        expect(adminGrants).toEqual(h.state.permissions.map((p) => p.id).sort());
        const memberGrants = grants.filter((g) => g.role_id === roleIds.Member).map((g) => g.permission_id);
        const memberExpected = h.state.permissions.filter((p) => (MEMBER_DEFAULT_PERMS as readonly string[]).includes(p.name)).map((p) => p.id);
        expect(memberGrants.sort()).toEqual(memberExpected.sort());
    });

    it('branding carries the org name; the HQ unit and dispatch channel are created when absent', async () => {
        await seedNewOrganization(ORG);
        const settings = calls('settings', 'upsert')[0].payload as Array<{ key: string; value: { name?: string } }>;
        expect(settings.find((s) => s.key === 'brandingConfig')?.value.name).toBe('Aurora Salvage');
        expect(calls('units', 'insert')).toHaveLength(1);
        expect(calls('radio_channels', 'insert')).toHaveLength(1);
    });

    it('a failed insert still grants the roles the read found, and throws only when none exist', async () => {
        h.state.rolesUpsertError = { message: 'boom' };
        h.state.rolesFallback = [{ id: 7, name: 'Admin' }];
        await seedNewOrganization(ORG);
        expect(calls('roles', 'select')).toHaveLength(1);
        const grants = calls('role_permissions', 'upsert')[0].payload as Array<{ role_id: number }>;
        expect(grants.every((g) => g.role_id === 7)).toBe(true);

        h.state.calls.length = 0;
        h.state.rolesFallback = [];
        await expect(seedNewOrganization(ORG)).rejects.toThrow(/Roles missing/);
        expect(calls('role_permissions')).toHaveLength(0);
    });
});
