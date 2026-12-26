// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// External Tools' audience (lib/toolAudience.ts)
// =============================================================================
// A link goes to everyone or to the holders of one permission. The rule, the reader that holds it on the server, and the
// writers that keep anything else out of the column. A tier word gives nothing, so a run of the uplift that was missed hides
// a link and never shows one; a Client sees none, placed by the system Client ROLE ID and never by what the role holds.

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Record<string, unknown>[]>,
    /** The org's system Client role id; null is a role that cannot be placed. */
    clientRoleId: 9 as number | null,
    writes: [] as Array<{ table: string; verb: string; row: Record<string, unknown> }>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const clientFailClosed = async (_org: string | undefined, u: { roleId?: number | null } | null | undefined) =>
        !u || h.clientRoleId === null || u.roleId === h.clientRoleId;
    const builder = (table: string) => {
        let filterName: string | null = null;
        let inNames: string[] | null = null;
        const rows = () => {
            const all = h.rows[table] ?? [];
            if (filterName !== null) return all.filter((r) => r.name === filterName);
            if (inNames !== null) return all.filter((r) => (inNames as string[]).includes(String(r.name)));
            return all;
        };
        const b: Record<string, unknown> = {
            select: () => b,
            eq: (col: string, val: string) => { if (col === 'name') filterName = val; return b; },
            in: (_col: string, names: string[]) => { inNames = names; return b; },
            order: () => b,
            limit: () => b,
            maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
            insert: async (row: Record<string, unknown>) => { h.writes.push({ table, verb: 'insert', row }); return { error: null }; },
            update: (row: Record<string, unknown>) => { h.writes.push({ table, verb: 'update', row }); return b; },
            then: (onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(onF, onR),
        };
        return b;
    };
    return {
        ...actual,
        supabase: { from: (table: string) => builder(table) },
        handleSupabaseError: () => {},
        isClientCaller: clientFailClosed,
        isClientCallerFailClosed: clientFailClosed,
        placedClientRoleId: async () => h.clientRoleId,
        broadcastToOrg: () => {},
    };
});

import {
    TOOL_AUDIENCE_EDITORS_WORDS, TOOL_AUDIENCE_EVERYONE, TOOL_EDITOR_PERMISSION, cleanToolAudience, readToolAudience,
    toolAudienceFromTiers, toolAudienceWords, toolPermissionWords, toolReaches, toolTileWords, toolVisibleTo,
} from '../lib/toolAudience';
import { RETIRED_PERMISSIONS } from '../lib/retiredPermissions';
import { getExternalToolsState } from '../lib/db';
import { addExternalTool, listToolAudiences, updateExternalTool } from '../lib/db/system';

const ORG = 'org-1';
const member = (permissions: string[] = []) => ({ permissions, isClient: false });

beforeEach(() => {
    h.rows = {};
    h.clientRoleId = 9;
    h.writes = [];
});

describe('toolVisibleTo: the rule', () => {
    it('a tier word gives nothing: the viewer holds no such thing, whatever their tier', () => {
        for (const tier of ['Member', 'Dispatcher', 'Admin', 'Client']) {
            expect(toolVisibleTo([tier], member(['request:dispatch', 'admin:access', 'user:toggle_duty'])), tier).toBe(false);
            // Not even a permission set that somehow carries the word itself: the shape refuses it before the set is read.
            expect(toolVisibleTo([tier], member([tier])), `${tier} as a held name`).toBe(false);
        }
    });

    it('everyone is every member, a permissionless one included', () => {
        expect(toolVisibleTo([TOOL_AUDIENCE_EVERYONE], member())).toBe(true);
    });

    it('a permission reads through the ladder: the holder and whoever satisfies it, nobody else', () => {
        expect(toolVisibleTo(['academy:view'], member(['academy:view']))).toBe(true);
        expect(toolVisibleTo(['academy:view'], member(['academy:manage']))).toBe(true);
        expect(toolVisibleTo(['academy:manage'], member(['academy:view']))).toBe(false);
        expect(toolVisibleTo(['request:dispatch'], member(['request:accept']))).toBe(false);
    });

    it('a Client sees none: not on everyone, not on a permission they hold, not as an editor', () => {
        const client = (permissions: string[]) => ({ permissions, isClient: true });
        expect(toolVisibleTo([TOOL_AUDIENCE_EVERYONE], client([]))).toBe(false);
        expect(toolVisibleTo(['request:create'], client(['request:create']))).toBe(false);
        expect(toolVisibleTo(['request:create'], client([TOOL_EDITOR_PERMISSION]))).toBe(false);
    });

    it('an unknown word, a retired permission, two values, no array and an empty one are all editors only', () => {
        const unread: unknown[] = [['Officer'], ['not a permission'], ['warrant:view'], ['everyone', 'admin:access'], ['a:b', 'c:d'], [], null, 'everyone', [7]];
        for (const stored of unread) {
            expect(readToolAudience(stored), JSON.stringify(stored)).toEqual({ kind: 'editors' });
            expect(toolVisibleTo(stored, member(['warrant:view', 'a:b', 'c:d', 'admin:access'])), JSON.stringify(stored)).toBe(false);
            expect(toolVisibleTo(stored, member([TOOL_EDITOR_PERMISSION])), JSON.stringify(stored)).toBe(true);
        }
    });

    it('an editor reads every link; toolReaches is the audience alone, so Home stays what reaches them', () => {
        expect(toolVisibleTo(['request:dispatch'], member([TOOL_EDITOR_PERMISSION]))).toBe(true);
        expect(toolReaches(['request:dispatch'], [TOOL_EDITOR_PERMISSION])).toBe(false);
        expect(toolReaches([TOOL_EDITOR_PERMISSION], [TOOL_EDITOR_PERMISSION])).toBe(true);
        expect(toolReaches([TOOL_AUDIENCE_EVERYONE], [])).toBe(true);
    });
});

describe('cleanToolAudience: what a writer may store', () => {
    it('keeps everyone and one permission name', () => {
        expect(cleanToolAudience(['everyone'])).toEqual({ ok: true, audience: ['everyone'] });
        expect(cleanToolAudience(['request:dispatch'])).toEqual({ ok: true, audience: ['request:dispatch'] });
    });

    it.each(Object.keys(RETIRED_PERMISSIONS))('refuses the retired %s, naming it', (name) => {
        const out = cleanToolAudience([name]);
        expect(out).toMatchObject({ ok: false });
        expect(out.ok === false && out.refusal).toContain(name);
    });

    it.each([[['Member']], [['Member', 'Admin']], [[]], [undefined], ['everyone'], [['everyone', 'admin:access']], [[1]], [['free text']]])('refuses %j', (input) => {
        expect(cleanToolAudience(input)).toMatchObject({ ok: false });
    });
});

describe('toolAudienceWords', () => {
    it('Everyone, the catalogue words, the name if the catalogue could not say, and the editors', () => {
        expect(toolAudienceWords(['everyone'])).toBe('Everyone');
        expect(toolAudienceWords(['request:dispatch'], () => 'Dispatch Units')).toBe('Dispatch Units');
        expect(toolAudienceWords(['request:dispatch'], () => null)).toBe('request:dispatch');
        expect(toolAudienceWords(['Member'])).toBe(TOOL_AUDIENCE_EDITORS_WORDS);
    });
});

describe('toolAudienceFromTiers: the tier map, one row of at a time', () => {
    it.each<[string[], string]>([
        [['Member'], 'everyone'],
        [['Member', 'Dispatcher', 'Admin'], 'everyone'],
        [['Client', 'Member', 'Dispatcher', 'Admin'], 'everyone'],
        [['Dispatcher'], 'request:dispatch'],
        [['Dispatcher', 'Admin'], 'request:dispatch'],
        [['Client', 'Dispatcher'], 'request:dispatch'],
        [['Admin'], 'admin:access'],
        [['Client', 'Admin'], 'admin:access'],
        [['Client'], TOOL_EDITOR_PERMISSION],
        [[], TOOL_EDITOR_PERMISSION],
    ])('%j lands on %s', (stored, audience) => {
        expect(toolAudienceFromTiers(stored)).toEqual({ kind: 'write', audience });
    });

    it('a clean value is left, so a second run writes nothing', () => {
        for (const audience of ['everyone', 'request:dispatch', 'admin:access', TOOL_EDITOR_PERMISSION]) {
            expect(toolAudienceFromTiers([audience])).toEqual({ kind: 'clean' });
        }
    });

    it('a word that is neither is left and reported; a tier beside it still decides', () => {
        expect(toolAudienceFromTiers(['Officer'])).toEqual({ kind: 'unread' });
        expect(toolAudienceFromTiers(['warrant:view'])).toEqual({ kind: 'unread' });
        expect(toolAudienceFromTiers(null)).toEqual({ kind: 'unread' });
        expect(toolAudienceFromTiers(['Officer', 'Admin'])).toEqual({ kind: 'write', audience: 'admin:access' });
    });
});

describe('getExternalToolsState: a viewer is required, and the rule holds on the server', () => {
    const link = (id: number, audience: unknown, title = `Link ${id}`) => ({ id, title, description: '', url: 'https://example.org', icon: '', audience, category: null, sort_order: 0 });
    const seed = () => {
        h.rows.external_tools = [
            link(1, ['everyone']),
            link(2, ['request:dispatch']),
            link(3, ['Member']),
            link(4, ['Officer']),
            link(5, ['warrant:view']),
            link(6, [TOOL_EDITOR_PERMISSION]),
        ];
        h.rows.permissions = [
            { name: 'request:dispatch', description: 'Dispatch Units' },
            { name: TOOL_EDITOR_PERMISSION, description: 'Manage External Tools' },
        ];
    };
    const ids = async (viewer: Parameters<typeof getExternalToolsState>[1]) => ((await getExternalToolsState(ORG, viewer)).externalTools ?? []).map((t) => t.id);

    it('no viewer means no rows: the old unfiltered branch is gone', async () => {
        seed();
        expect(await ids(undefined)).toEqual([]);
        expect(await ids(null)).toEqual([]);
    });

    it('a member reads everyone and what they hold: the role field gives nothing, not on a tier word and not as Admin', async () => {
        seed();
        const asAny = (v: Record<string, unknown>) => v as Parameters<typeof getExternalToolsState>[1];
        expect(await ids(asAny({ roleId: 2, role: 'Member', permissions: [] }))).toEqual([1]);
        expect(await ids(asAny({ roleId: 4, role: 'Admin', permissions: [] }))).toEqual([1]);
        expect(await ids({ roleId: 3, permissions: ['request:dispatch'] })).toEqual([1, 2]);
    });

    it('an editor reads every row, so Console › Links can set the ones nobody else can read', async () => {
        seed();
        expect(await ids({ roleId: 4, permissions: [TOOL_EDITOR_PERMISSION] })).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('a Client by role id reads nothing, even holding the editors\' permission', async () => {
        seed();
        expect(await ids({ roleId: 9, permissions: [TOOL_EDITOR_PERMISSION, 'request:dispatch'] })).toEqual([]);
    });

    it('a Client role that cannot be placed fails closed and says so: nobody reads a link, and no list key claims an empty', async () => {
        seed();
        h.clientRoleId = null;
        expect(await getExternalToolsState(ORG, { roleId: 2, permissions: ['request:dispatch'] })).toEqual({ externalToolsUnread: true });
        expect(await getExternalToolsState(ORG, { roleId: 4, permissions: [TOOL_EDITOR_PERMISSION] })).toEqual({ externalToolsUnread: true });
    });

    it('each row says its audience in words: Everyone, the catalogue\'s, the editors\'', async () => {
        seed();
        const { externalTools } = await getExternalToolsState(ORG, { roleId: 4, permissions: [TOOL_EDITOR_PERMISSION] });
        const words = Object.fromEntries((externalTools ?? []).map((t) => [t.id, t.audienceWords]));
        expect(words).toEqual({
            1: 'Everyone', 2: 'Dispatch Units', 3: TOOL_AUDIENCE_EDITORS_WORDS, 4: TOOL_AUDIENCE_EDITORS_WORDS, 5: TOOL_AUDIENCE_EDITORS_WORDS, 6: TOOL_AUDIENCE_EDITORS_WORDS,
        });
    });
});

describe('the words', () => {
    it('one audience has one name for the editor: the editors\' permission and a value nobody can read say the same', () => {
        expect(toolAudienceWords([TOOL_EDITOR_PERMISSION], () => 'Manage External Tools')).toBe(TOOL_AUDIENCE_EDITORS_WORDS);
        expect(toolAudienceWords(['Member'])).toBe(TOOL_AUDIENCE_EDITORS_WORDS);
        expect(toolPermissionWords(TOOL_EDITOR_PERMISSION, 'Manage External Tools')).toBe(TOOL_AUDIENCE_EDITORS_WORDS);
        expect(toolAudienceWords(['request:dispatch'], () => 'Dispatch Units')).toBe('Dispatch Units');
        expect(toolAudienceWords(['request:dispatch'])).toBe('request:dispatch');
    });

    it('Home\'s tile says EVERYONE or OFFICERS ONLY, never a permission\'s name or words', () => {
        expect(toolTileWords([TOOL_AUDIENCE_EVERYONE])).toBe('EVERYONE');
        for (const stored of [['admin:access'], ['request:dispatch'], [TOOL_EDITOR_PERMISSION], ['Member']]) expect(toolTileWords(stored)).toBe('OFFICERS ONLY');
    });
});

describe('the writers', () => {
    const base = { title: 'Erkul', description: 'Loadouts', url: 'https://www.erkul.games', icon: 'fa-solid fa-ship' };
    const catalogue = () => { h.rows.permissions = [{ name: 'request:dispatch', description: 'Dispatch Units', category: 'Requests' }, { name: 'warrant:view', description: 'Old', category: 'Intel' }]; };

    it('a new link stores one clean value', async () => {
        catalogue();
        await addExternalTool({ ...base, audience: ['request:dispatch'] }, ORG);
        expect(h.writes).toHaveLength(1);
        expect(h.writes[0].row.audience).toEqual(['request:dispatch']);
        await addExternalTool({ ...base, audience: ['everyone'] }, ORG);
        expect(h.writes[1].row.audience).toEqual(['everyone']);
    });

    it('a retired permission is refused by both writers, and nothing is written, though the catalogue still has its row', async () => {
        catalogue();
        await expect(addExternalTool({ ...base, audience: ['warrant:view'] }, ORG)).rejects.toThrow(/warrant:view is no longer used/);
        await expect(updateExternalTool({ ...base, id: 1, audience: ['warrant:view'] }, ORG)).rejects.toThrow(/warrant:view is no longer used/);
        expect(h.writes).toEqual([]);
    });

    it('a tier list is refused in words, a permission not in the catalogue too', async () => {
        catalogue();
        await expect(addExternalTool({ ...base, audience: ['Member', 'Admin'] }, ORG)).rejects.toThrow(/everyone or to the holders of one permission/);
        // The dialog shows this: a link whose permission left the catalogue opens on it, and the words say why it will not save.
        await expect(updateExternalTool({ ...base, id: 1, audience: ['made:up'] }, ORG)).rejects.toThrow(/made:up is no longer a permission/);
        expect(h.writes).toEqual([]);
    });

    it('a new link must name its audience; a save that names none leaves the stored one alone', async () => {
        catalogue();
        await expect(addExternalTool({ ...base }, ORG)).rejects.toThrow(/everyone or to the holders of one permission/);
        h.rows.external_tools = [{ id: 1 }];
        await updateExternalTool({ ...base, id: 1 }, ORG);
        expect(h.writes).toHaveLength(1);
        expect(h.writes[0].row).not.toHaveProperty('audience');
    });

    it('the picker offers the catalogue in its words, never a retired name', async () => {
        catalogue();
        expect(await listToolAudiences()).toEqual([{ name: 'request:dispatch', words: 'Dispatch Units', category: 'Requests' }]);
        // The picker says the page's one word for the editors' own permission.
        h.rows.permissions = [{ name: TOOL_EDITOR_PERMISSION, description: 'Manage External Tools', category: 'System' }];
        expect(await listToolAudiences()).toEqual([{ name: TOOL_EDITOR_PERMISSION, words: TOOL_AUDIENCE_EDITORS_WORDS, category: 'System' }]);
    });
});
