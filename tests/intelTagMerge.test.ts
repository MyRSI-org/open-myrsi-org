import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * bulkAddIntelTags merges atomically server-side (one RPC, org-scoped), never read-modify-write. The answer is the ids
 * the database changed, so a record gone meanwhile is never counted; none of this org's is the one 404 with no signal.
 */

const h = vi.hoisted(() => {
    const calls = { rpc: [] as Array<[string, unknown]>, from: [] as string[], signals: [] as unknown[] };
    let rpcResult: { data: unknown; error: unknown } = { data: [], error: null };
    const supabase = {
        rpc: (name: string, args: unknown) => { calls.rpc.push([name, args]); return Promise.resolve(rpcResult); },
        from: (t: string) => { calls.from.push(t); throw new Error('no table read or write expected'); },
    };
    return { calls, supabase, setRpcResult: (r: { data: unknown; error: unknown }) => { rpcResult = r; } };
});

vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw new Error('db error'); },
    safeFetch: async () => ({}),
    broadcastToOrg: (...args: unknown[]) => { h.calls.signals.push(args); },
}));

import { bulkAddIntelTags, BULK_TAG_WORDS } from '../lib/db/intel';

// Record ids are uuids (the list is refused in words otherwise, before the database is asked).
const r1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const r2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const gone = 'aaaaaaaa-0000-4000-8000-0000000000ff';
const otherOrg = 'bbbbbbbb-0000-4000-8000-000000000001';

beforeEach(() => {
    h.calls.rpc.length = 0; h.calls.from.length = 0; h.calls.signals.length = 0;
    h.setRpcResult({ data: [], error: null });
});

describe('/ bulkAddIntelTags', () => {
    it('throws without an organizationId', async () => {
        await expect(bulkAddIntelTags([r1], ['t'], undefined)).rejects.toThrow(/organization/i);
    });

    it('uses the atomic org-scoped RPC and does NOT read-modify-write', async () => {
        h.setRpcResult({ data: [r1, r2], error: null });
        await bulkAddIntelTags([r1, r2], ['t1'], 'org-1');
        expect(h.calls.rpc).toContainEqual(['bulk_add_intel_tags', { p_report_ids: [r1, r2], p_tags: ['t1'], p_org_id: 'org-1' }]);
        expect(h.calls.from).toEqual([]);
    });

    it('answers the records the database changed, not the picks (a record gone meanwhile is not counted)', async () => {
        h.setRpcResult({ data: [r1], error: null });
        await expect(bulkAddIntelTags([r1, gone, otherOrg], ['t1'], 'org-1')).resolves.toEqual({ ids: [r1] });
        expect(h.calls.signals).toHaveLength(1);
    });

    it('none of this org changed: the one 404, and no signal', async () => {
        h.setRpcResult({ data: [], error: null });
        await expect(bulkAddIntelTags([gone], ['t1'], 'org-1')).rejects.toMatchObject({ httpStatus: 404, clientCode: 'RECORD_GONE' });
        expect(h.calls.signals).toHaveLength(0);
    });

    it('a database that answers no list is refused, never counted from the picks', async () => {
        h.setRpcResult({ data: null, error: null });
        await expect(bulkAddIntelTags([r1, r2], ['t1'], 'org-1')).rejects.toThrow(/^bulkAddIntelTags: /);
        expect(h.calls.from).toEqual([]);
    });

    it('a database error is refused', async () => {
        h.setRpcResult({ data: null, error: { code: '42883' } });
        await expect(bulkAddIntelTags([r1], ['t1'], 'org-1')).rejects.toThrow('db error');
        expect(h.calls.from).toEqual([]);
    });
});

// The editor's rules hold for the bulk add, before the database is asked.
describe('The records and the tags are bounded as the editor bounds them', () => {
    const refused = async (p: Promise<unknown>, words: string | RegExp, code: string) => {
        await expect(p).rejects.toMatchObject({ httpStatus: 400, clientCode: code, message: words });
        expect(h.calls.rpc).toEqual([]);
        expect(h.calls.signals).toEqual([]);
    };

    it('26 tags, or a tag of 51 characters, is refused in words and the database is not asked', async () => {
        await refused(bulkAddIntelTags([r1], Array.from({ length: 26 }, (_, i) => `t${i}`), 'org-1'), 'A record carries 25 tags at most.', 'BAD_TAGS');
        await refused(bulkAddIntelTags([r1], ['x'.repeat(51)], 'org-1'), 'A tag is 50 characters at most.', 'BAD_TAGS');
    });

    it('a tag that is no string, no tags at all, or tags that are no list are refused', async () => {
        await refused(bulkAddIntelTags([r1], ['ok', { a: 1 }], 'org-1'), BULK_TAG_WORDS.tagText, 'BAD_TAGS');
        await refused(bulkAddIntelTags([r1], [], 'org-1'), BULK_TAG_WORDS.tags, 'BAD_TAGS');
        await refused(bulkAddIntelTags([r1], ['   '], 'org-1'), BULK_TAG_WORDS.tags, 'BAD_TAGS');
        await refused(bulkAddIntelTags([r1], 'tag', 'org-1'), BULK_TAG_WORDS.tags, 'BAD_TAGS');
    });

    it('records that are missing, no list, not ids, or past INTEL_BULK_MAX are refused in words (never a TypeError)', async () => {
        await refused(bulkAddIntelTags(undefined, ['t'], 'org-1'), BULK_TAG_WORDS.records, 'BAD_IDS');
        await refused(bulkAddIntelTags('r1', ['t'], 'org-1'), BULK_TAG_WORDS.records, 'BAD_IDS');
        await refused(bulkAddIntelTags(['not-an-id'], ['t'], 'org-1'), BULK_TAG_WORDS.records, 'BAD_IDS');
        await refused(bulkAddIntelTags(Array.from({ length: 201 }, () => r1), ['t'], 'org-1'), 'Choose 200 at most at a time.', 'TOO_MANY');
    });

    it('the tags sent are the cleaned ones: trimmed and once each', async () => {
        h.setRpcResult({ data: [r1], error: null });
        await bulkAddIntelTags([r1, r1.toUpperCase()], [' convoy ', 'convoy', 'pirates'], 'org-1');
        expect(h.calls.rpc).toEqual([['bulk_add_intel_tags', { p_report_ids: [r1], p_tags: ['convoy', 'pirates'], p_org_id: 'org-1' }]]);
    });

    it("a merge the database refuses as past TAGS_MAX on a record (071) is answered in words, 409, with no signal", async () => {
        h.setRpcResult({ data: null, error: { code: 'P0001', message: 'intel_tags_full' } });
        await expect(bulkAddIntelTags([r1], ['t1'], 'org-1')).rejects.toMatchObject({ httpStatus: 409, clientCode: 'TAGS_FULL', message: BULK_TAG_WORDS.full });
        expect(h.calls.signals).toEqual([]);
    });
});
