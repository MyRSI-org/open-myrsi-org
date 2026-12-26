/**
 * A NEW org's People Ops rows (lib/db/seeder.ts). 028 seeds hr_settings and a pipeline for the orgs that existed when it was
 * pasted; an org created afterwards had neither. seedNewOrganization now writes the settings row (the column defaults) and
 * the Standard pipeline (Applied · Read · Chat · Decided, 028's choice for an org with no applications), the pipeline only
 * when the org has no stage, so a re-seed (resetOrgDefaults) never overwrites a pipeline the org has set. And 028's three
 * permissions land where 028 puts them: of the seeded roles, on Admin alone.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => {
    const state = {
        calls: [] as Array<{ table: string; op: string; payload?: unknown; options?: unknown }>,
        existingStages: [] as Array<{ id: string }>,
        stageReadError: null as null | { code: string },
        permissions: [
            { id: 1, name: 'admin:config:roles' }, { id: 2, name: 'admin:user:update_role' }, { id: 3, name: 'hr:view' },
            { id: 4, name: 'hr:recruiter' }, { id: 5, name: 'hr:case:break_glass' }, { id: 6, name: 'hr:case:override_recusal' },
            { id: 7, name: 'personnel:record_departure' }, { id: 8, name: 'request:create' },
        ],
    };
    const makeBuilder = (table: string) => {
        const call = { table, op: 'select', payload: undefined as unknown, options: undefined as unknown };
        state.calls.push(call);
        const result = (): unknown => {
            if (table === 'roles' && call.op === 'upsert') {
                return { data: (call.payload as Array<{ name: string }>).map((r, i) => ({ id: 10 + i, name: r.name })), error: null };
            }
            if (table === 'permissions') return { data: state.permissions, error: null };
            if (table === 'organizations') return { data: { name: 'Aurora Salvage' }, error: null };
            // The reset's branding write is a compare-and-set that reads back the row it landed.
            if (table === 'settings' && call.op === 'upsert') return { data: [{ key: 'brandingConfig' }], error: null };
            if (table === 'hr_pipeline_stages' && call.op === 'select') {
                return state.stageReadError ? { data: null, error: state.stageReadError } : { data: state.existingStages, error: null };
            }
            return { data: null, error: null };
        };
        const b: Record<string, unknown> = {};
        for (const m of ['select', 'order', 'limit', 'eq', 'in']) b[m] = () => b;
        b.upsert = (payload: unknown, options?: unknown) => { call.op = 'upsert'; call.payload = payload; call.options = options; return b; };
        b.insert = (payload: unknown) => { call.op = 'insert'; call.payload = payload; return b; };
        b.single = () => Promise.resolve(result());
        b.maybeSingle = () => Promise.resolve(result());
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve(result()).then(onF, onR);
        return b;
    };
    return { state, supabaseStub: { from: (t: string) => makeBuilder(t) } };
});

vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabaseStub, handleSupabaseError: () => undefined }));

import { seedNewOrganization, resetOrgDefaults } from '../lib/db/seeder';

const ORG = 'org-new';
const calls = (table: string, op?: string) => h.state.calls.filter((c) => c.table === table && (!op || c.op === op));

beforeEach(() => {
    h.state.calls.length = 0;
    h.state.existingStages = [];
    h.state.stageReadError = null;
});

describe('a new org gets People Ops settings and the Standard pipeline', () => {
    it('one settings row at the column defaults, never overwriting one that exists', async () => {
        await seedNewOrganization(ORG);
        const [settings] = calls('hr_settings', 'upsert');
        expect(settings.payload).toEqual({ organization_id: ORG });
        expect(settings.options).toEqual({ onConflict: 'organization_id', ignoreDuplicates: true });
    });

    it('the Standard pipeline: four stages, positions 1 to 4, each with its type', async () => {
        await seedNewOrganization(ORG);
        const inserts = calls('hr_pipeline_stages', 'insert');
        expect(inserts).toHaveLength(1);
        expect(inserts[0].payload).toEqual([
            { organization_id: ORG, name: 'Applied', stage_type: 'review', position: 1 },
            { organization_id: ORG, name: 'Read', stage_type: 'screening', position: 2 },
            { organization_id: ORG, name: 'Chat', stage_type: 'conversation', position: 3 },
            { organization_id: ORG, name: 'Decided', stage_type: 'decision', position: 4 },
        ]);
    });

    it('an org that has a stage keeps its pipeline: a re-seed writes none', async () => {
        h.state.existingStages = [{ id: 'stage-1' }];
        await resetOrgDefaults(ORG);
        expect(calls('hr_pipeline_stages', 'select')).toHaveLength(1);
        expect(calls('hr_pipeline_stages', 'insert')).toHaveLength(0);
        // The settings upsert still runs, and ignores the existing row.
        expect(calls('hr_settings', 'upsert')).toHaveLength(1);
    });

    it('a failed stage check seeds no pipeline (never a second set over one it could not see)', async () => {
        h.state.stageReadError = { code: '42P01' };
        await expect(seedNewOrganization(ORG)).resolves.toMatchObject({ success: true });
        expect(calls('hr_pipeline_stages', 'insert')).toHaveLength(0);
    });
});

describe("028's three permissions land on Admin alone", () => {
    it('Admin holds break glass, the override and the departure; Client, Member and Dispatcher hold none of them', async () => {
        await seedNewOrganization(ORG);
        const roleIds = Object.fromEntries((calls('roles', 'upsert')[0].payload as Array<{ name: string }>).map((r, i) => [r.name, 10 + i]));
        const grants = calls('role_permissions', 'upsert')[0].payload as Array<{ role_id: number; permission_id: number }>;
        const held = (role: string) => grants.filter((g) => g.role_id === roleIds[role]).map((g) => g.permission_id);
        for (const id of [5, 6, 7]) {
            expect(held('Admin')).toContain(id);
            for (const role of ['Client', 'Member', 'Dispatcher']) expect(held(role), `${role} holds permission ${id}`).not.toContain(id);
        }
    });
});
