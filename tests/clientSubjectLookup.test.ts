import { describe, it, expect, vi } from 'vitest';

// =============================================================================
// The caution check's subject lookup (lib/db/requestCaution.ts findClientSubjects)
// =============================================================================
// Through the REAL lookup over the generic PostgREST evaluator. The match stays the database's (ILIKE on the escaped handle).
// What changed is when it is sent: one tree for each 50 handles as before, the trees together, at most four at once, and the
// answers are those of a lookup at a time.

const h = vi.hoisted(() => ({ fake: null as null | { from: (t: string) => unknown; rpc: (fn: string, a: Record<string, unknown>) => unknown } }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => (h.fake as NonNullable<typeof h.fake>).from(t),
            rpc: (fn: string, a: Record<string, unknown>) => (h.fake as NonNullable<typeof h.fake>).rpc(fn, a),
        },
    };
});

import { findClientSubjects } from '../lib/db/requestCaution';
import { makeIntelReadsFake, subject, ORG, OTHER_ORG, type Row } from './fixtures/intelReadsFake';
import { watchStatements } from './helpers/statementWatch';

const id = (n: number): string => `5ab1ec70-0000-4000-8000-${String(n).padStart(12, '0')}`;
const onFile = (n: number, handle: string, over: Row = {}): Row => subject({ id: id(n), handle, handle_key: `key ${n}`, ...over });
const found = (n: number, handle: string) => ({ id: id(n), kind: 'person', handle });
const many = (n: number): string[] => Array.from({ length: n }, (_, i) => `Pilot_${i}`);

function install(rows: Row[]) {
    const f = makeIntelReadsFake({ intel_subjects: rows });
    const watch = watchStatements(f.client as { from: (t: string) => unknown });
    h.fake = f.client as unknown as NonNullable<typeof h.fake>;
    return { state: f.state, requests: f.state.requests, watch };
}

describe('the lookups', () => {
    it('a tree for each 50 handles, sent together, at most four at once, and never one more', async () => {
        const f = install(many(260).map((x, i) => onFile(i + 1, x)));
        const out = await findClientSubjects(ORG, many(260).map((x) => `  ${x.toUpperCase()} `));
        expect(f.requests).toHaveLength(6);
        expect(f.watch.most()).toBe(4);
        expect([...out]).toEqual(many(260).map((x, i) => [x.toUpperCase(), found(i + 1, x)]));
        for (const r of f.requests) {
            expect(r.calls.map((c) => c[0])).toEqual(['eq', 'eq', 'or']);
            expect(String(r.calls[2][1]).split(',').every((t) => /^handle\.ilike\."PILOT\\\\_\d+"$/.test(t))).toBe(true);
            expect(r.limit).toBe(String(r.calls[2][1]).split(',').length * 2);
        }
    });

    it('the answers of handles asked together are the answers of each asked alone, in the order typed', async () => {
        const rows = [...many(120).map((x, i) => onFile(i + 1, x)), onFile(900, 'ünïcode'), onFile(901, 'has,comma'), onFile(902, '(paren)'), onFile(903, 'RedXWake'),
            onFile(904, 'Theirs', { organization_id: OTHER_ORG }), onFile(905, 'AnOrg', { kind: 'org' })];
        const typed = ['Ünïcode', ...many(110), 'has,comma', '(PAREN)', 'Red_Wake', 'theirs', 'anorg', 'Nobody'];
        install(rows);
        const together = await findClientSubjects(ORG, typed);
        expect([...together.keys()]).toEqual(typed);
        for (const t of typed) expect(together.get(t), t).toEqual((await findClientSubjects(ORG, [t])).get(t));
        expect(['Red_Wake', 'theirs', 'anorg', 'Nobody'].map((t) => together.get(t))).toEqual([null, null, null, null]);
        expect(together.get('Ünïcode')).toEqual(found(900, 'ünïcode'));
    });

    it('a handle two subjects answer is unknown, and every other is placed', async () => {
        install([onFile(1, 'Twin'), onFile(2, 'TWIN'), ...many(60).map((x, i) => onFile(i + 10, x))]);
        const out = await findClientSubjects(ORG, [...many(60), 'twin', 'Nobody']);
        expect(out.get('twin')).toBe('unknown');
        expect(out.get('Nobody')).toBeNull();
        expect(many(60).every((x, i) => (out.get(x) as { id: string }).id === id(i + 10))).toBe(true);
    });

    it('a row the database matched that no typed handle claims leaves every unplaced handle of its lookup unknown, and no other', async () => {
        // A final sigma: the database's ILIKE matches the row, JavaScript's lower case does not.
        install([onFile(1, 'ΣΑΣ'), ...many(50).map((x, i) => onFile(i + 10, x))]);
        const out = await findClientSubjects(ORG, [...many(50), 'σασ', 'Nobody']);
        expect(out.get('σασ')).toBe('unknown');
        expect(out.get('Nobody')).toBe('unknown');
        install([onFile(1, 'ΣΑΣ')]);
        expect((await findClientSubjects(ORG, ['σασ', ...many(49), 'Nobody'])).get('Nobody')).toBeNull();
    });

    it('a failed lookup throws, and one that fails beside others is never a confident none', async () => {
        const f = install(many(10).map((x, i) => onFile(i + 1, x)));
        f.state.faults.intel_subjects = { code: 'XX000', message: 'down' };
        await expect(findClientSubjects(ORG, many(120))).rejects.toThrow();
        await expect(findClientSubjects(undefined as unknown as string, ['x'])).rejects.toThrow('organizationId is required');
    });

    it('no handle asks nothing', async () => {
        const f = install([]);
        expect((await findClientSubjects(ORG, ['', '   '])).size).toBe(0);
        expect(f.requests).toHaveLength(0);
    });
});
