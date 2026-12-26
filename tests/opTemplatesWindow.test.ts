import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

// =============================================================================
// The operation templates list is read to a cap (OPERATION_TEMPLATES_CAP) with its window's meta (`listMetaOf`, the org
// filter all in SQL), so "N templates" is never a count of a cut list: the page, the Operations centre and the wizard say
// "N+" and "Showing the first N" when the window came back full. The payloads stay on the list (no lazy read). The same one
// statement as before: 1, was 1 on e28651d (the meta is worked out on the rows it read).
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest }));
vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return { ...(await importOriginal<object>()), supabase: { from: (t: string) => h.fake.supabase.from(t), rpc: async () => ({ data: null, error: null }) } };
});

const { listOperationTemplates, OPERATION_TEMPLATES_CAP } = await import('../lib/db/operation-templates');

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const OTHER = 'b0000000-0000-4000-8000-00000000000b';
const template = (id: number, org = ORG) => ({
    id, organization_id: org, name: `Template ${String(id).padStart(3, '0')}`, description: null, created_by: 1,
    created_at: '2026-12-01T18:00:00Z', updated_at: '2026-12-01T18:00:00Z', payload: { phases: [] }, creator: { name: 'Rhea' },
});

beforeEach(() => {
    h.fake.reset();
    h.fake.tables.operation_templates = [];
});

describe('the templates list: capped, and says whether it held them all', () => {
    it('11 (production\'s count): all of them, by name, one statement at the cap, the window not full', async () => {
        h.fake.tables.operation_templates = [...Array.from({ length: 11 }, (_, i) => template(11 - i)), template(500, OTHER)];
        const read = await listOperationTemplates(ORG);
        expect(read.templates.map((t) => t.id)).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
        expect(read.meta).toEqual({ cap: OPERATION_TEMPLATES_CAP, returned: 11, saturated: false, oldestIncludedAt: null });
        expect(h.fake.calls.map((c) => [c.table, c.limit])).toEqual([['operation_templates', OPERATION_TEMPLATES_CAP]]);
    });

    it('past the cap: the first 100 by name, and the window says it is full (never a count of all of them)', async () => {
        expect(OPERATION_TEMPLATES_CAP).toBe(100);
        h.fake.tables.operation_templates = Array.from({ length: 130 }, (_, i) => template(130 - i));
        const read = await listOperationTemplates(ORG);
        expect(read.templates).toHaveLength(100);
        expect(read.templates[0].name).toBe('Template 001');
        expect(read.templates[99].name).toBe('Template 100');
        expect(read.meta).toEqual({ cap: 100, returned: 100, saturated: true, oldestIncludedAt: null });
        expect(h.fake.calls).toHaveLength(1);
    });

    it('a read that failed throws (the slice then omits the key), and no org throws before any read', async () => {
        h.fake.failOn('operation_templates', 1, 'XX000');
        await expect(listOperationTemplates(ORG)).rejects.toThrow();
        h.fake.reset();
        await expect(listOperationTemplates('')).rejects.toThrow('listOperationTemplates: organizationId is required');
        expect(h.fake.calls).toHaveLength(0);
    });
});
