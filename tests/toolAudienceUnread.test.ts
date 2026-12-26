import { vi, describe, it, expect, beforeEach } from 'vitest';

// =============================================================================
// The links when the system Client role cannot be placed, or the roles read fails on a cache miss
// =============================================================================
// Nobody can be told from a Client then, so no row reaches anyone. The answer says so: `externalToolsUnread` and NO list key, because
// `externalTools: []` in a 200 is what a real empty looks like: an editor reads "No links yet.", adds a link, sees nothing and adds it
// again, and a realtime refresh wipes a list held on screen. Runs the REAL getSystemRoles, placedClientRoleId and reader over a fake
// service client, so a failed read is the one the shared helper really sees.

const h = vi.hoisted(() => ({
    roles: [] as Array<{ id: number; name: string; is_system: boolean }>,
    rolesError: null as null | { code: string; message: string },
    tools: [] as Array<Record<string, unknown>>,
    settings: [] as Array<{ key: string; value: unknown }>,
}));

vi.mock('../lib/supabaseServer', () => {
    const builder = (table: string) => {
        const result = () => {
            if (table === 'roles') return { data: h.rolesError ? null : h.roles, error: h.rolesError };
            if (table === 'external_tools') return { data: h.tools, error: null };
            if (table === 'settings') return { data: h.settings, error: null };
            return { data: [], error: null, count: 0 };
        };
        // Every other chain the boot bundle's other readers build answers empty.
        const b: unknown = new Proxy(() => undefined, {
            get(_t, prop) {
                if (prop === 'then') return (f: (v: unknown) => unknown, r: (e: unknown) => unknown) => Promise.resolve(result()).then(f, r);
                if (prop === 'maybeSingle' || prop === 'single') return async () => ({ data: null, error: null });
                return () => b;
            },
        });
        return b;
    };
    return { supabase: { from: builder, channel: () => ({}), rpc: async () => ({ data: null, error: null }) }, handleSupabaseError: () => {} };
});

import { getExternalToolsState, getState } from '../lib/db';

const tool = (id: number, audience: string[]) => ({ id, title: `Secret link ${id}`, description: '', url: 'https://example.org', icon: '', audience, category: null, sort_order: id });
const FOUR = [{ id: 1, name: 'Client', is_system: true }, { id: 2, name: 'Member', is_system: true }, { id: 3, name: 'Dispatcher', is_system: true }, { id: 4, name: 'Admin', is_system: true }];
const editor = { roleId: 4, permissions: ['admin:config:tools', 'admin:access'] };
const member = { roleId: 2, permissions: ['request:dispatch'] };
const client = { roleId: 1, permissions: ['admin:config:tools'] };

beforeEach(() => {
    h.roles = FOUR;
    h.rolesError = null;
    h.tools = [tool(1, ['everyone']), tool(2, ['admin:access']), tool(3, ['request:dispatch'])];
    h.settings = [];
});

/** No viewer's answer carries a row or claims an empty, and it says it could not tell. */
function expectCouldNotTell(answer: unknown) {
    expect(answer).toEqual({ externalToolsUnread: true });
    expect(Object.keys(answer as object)).not.toContain('externalTools');
    expect(JSON.stringify(answer)).not.toContain('Secret link');
}

describe('a Client role that can be placed', () => {
    it('an editor reads every link, a member what reaches them, a Client none: each a real answer, with no could-not-tell', async () => {
        const ids = async (v: typeof editor) => {
            const a = await getExternalToolsState('org-placed', v);
            expect(a).not.toHaveProperty('externalToolsUnread');
            return (a.externalTools ?? []).map((t) => t.id);
        };
        expect(await ids(editor)).toEqual([1, 2, 3]);
        expect(await ids(member)).toEqual([1, 3]);
        expect(await ids(client)).toEqual([]);
    });

    it('a real empty is a list: an org with no links answers an empty one', async () => {
        h.tools = [];
        expect(await getExternalToolsState('org-empty', editor)).toEqual({ externalTools: [] });
    });

    it('no viewer gets no rows, in the same real empty', async () => {
        expect(await getExternalToolsState('org-placed', null)).toEqual({ externalTools: [] });
    });
});

describe('two system roles named Client', () => {
    beforeEach(() => { h.roles = [...FOUR, { id: 5, name: 'client', is_system: true }]; });

    it('nobody reads a link and nobody is told there are none: not the editor, not a member, not either "Client"', async () => {
        for (const viewer of [editor, member, client, { roleId: 5, permissions: [] }]) {
            expectCouldNotTell(await getExternalToolsState('org-two-clients', viewer));
        }
    });
});

describe('a roles read that fails on a cache miss', () => {
    it('says it could not tell, and the next read asks again: the failure is not kept', async () => {
        h.rolesError = { code: '57014', message: 'canceling statement due to statement timeout' };
        expectCouldNotTell(await getExternalToolsState('org-hiccup', editor));
        expectCouldNotTell(await getExternalToolsState('org-hiccup', member));

        h.rolesError = null;
        const after = await getExternalToolsState('org-hiccup', editor);
        expect((after.externalTools ?? []).map((t) => t.id)).toEqual([1, 2, 3]);
    });
});

describe('the boot bundle', () => {
    it('carries the could-not-tell and no list, so a boot is as honest as the subset', async () => {
        h.roles = [...FOUR, { id: 5, name: 'client', is_system: true }];
        const state = await getState('org-boot-unplaced', editor);
        expect(state.externalToolsUnread).toBe(true);
        expect(state).not.toHaveProperty('externalTools');
        expect(JSON.stringify(state)).not.toContain('Secret link');
    });

    it('carries the list and no could-not-tell when the role can be placed', async () => {
        const state = await getState('org-boot-placed', editor);
        expect(state.externalTools.map((t: { id: number }) => t.id)).toEqual([1, 2, 3]);
        expect(state).not.toHaveProperty('externalToolsUnread');
    });

    it('a settings row of either name never stands in for the read', async () => {
        h.settings = [{ key: 'externalToolsUnread', value: true }];
        const placed = await getState('org-boot-row-a', editor);
        expect(placed).not.toHaveProperty('externalToolsUnread');
        expect(placed.externalTools).toHaveLength(3);

        h.settings = [{ key: 'externalTools', value: [{ id: 99, title: 'Planted' }] }];
        h.roles = [...FOUR, { id: 5, name: 'client', is_system: true }];
        const unplaced = await getState('org-boot-row-b', editor);
        expect(unplaced).not.toHaveProperty('externalTools');
        expect(unplaced.externalToolsUnread).toBe(true);
    });
});
