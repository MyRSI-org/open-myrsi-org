import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// assertIdsInOrg — the shared client-supplied-id validator (lib/db/assertIds.ts)
// =============================================================================
// Four hand-rolled helpers (requests/users/hr/legislation) each narrowed the
// client's id array with `typeof id === 'number'` and DROPPED whatever failed —
// then their callers went on to persist their OWN raw array. PostgREST casts a
// numeric STRING into an int4 column, so ['4211'] skipped the org check entirely
// and still landed. Ids come off global sequences, so they are enumerable: that
// was a working cross-tenant write and, via the FK-resolved to-one embeds, a read
// oracle over the foreign row.
//
// The shared helper closes it with two load-bearing halves, and this file pins
// BOTH here so the matrix lives in one place:
//   1. a non-id is REFUSED (SecurityDenial), never silently dropped, and
//   2. the validated, de-duplicated set is RETURNED for the caller to persist.
// The caller-side half — that each call site actually writes the returned array
// and nothing else — is pinned in tests/crossOrgFkValidation.test.ts.
//
// Stub mirrors tests/crossOrgFkValidation.test.ts but records every query it is
// handed: a type refusal must never reach the database at all.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        /** Every SELECT assertIdsInOrg actually issued, with its columns + WHERE. */
        queries: [] as Array<{ table: string; cols: string; preds: Array<[string, unknown]> }>,
    };

    function makeBuilder(table: string) {
        const q = { table, cols: '', preds: [] as Array<[string, unknown]> };

        const settle = () => {
            state.queries.push(q);
            return (state.rows[table] || []).filter(r => q.preds.every(([col, val]) => (
                Array.isArray(val)
                    ? val.map(String).includes(String(r[col]))
                    : String(r[col]) === String(val)
            )));
        };

        const builder: Record<string, unknown> = {
            select: (cols: string) => { q.cols = cols; return builder; },
            in: (col: string, val: unknown) => { q.preds.push([col, val]); return builder; },
            eq: (col: string, val: unknown) => { q.preds.push([col, val]); return builder; },
            then: (resolve: (v: { data: Array<Record<string, unknown>>; error: null }) => unknown) =>
                resolve({ data: settle(), error: null }),
        };
        return builder;
    }

    return { state, supabaseStub: { from: (t: string) => makeBuilder(t) } };
});

vi.mock('../lib/db/common.js', () => ({ supabase: h.supabaseStub }));

const { assertIdsInOrg } = await import('../lib/db/assertIds');

const ORG = 'org-caller';
const FOREIGN = 'org-victim';
const MSG = 'updateUserClearance: one or more limiting markers are not valid for this organization';
// The caller's message is no longer shown: every refusal is the ONE 404's words (lib/db/recordGone.ts).
const GONE = 'That is no longer available.';
const OPTS = { fn: 'updateUserClearance', message: MSG, field: 'markerId' };

/** The ids the .in() probe was actually given (undefined = no query ran). */
const probedIds = () => h.state.queries[0]?.preds.find(([col]) => col === 'id')?.[1];

type Denial = Error & { auditEvent?: string; auditFields?: Record<string, unknown> };

/** Await a call that must reject, and hand back the SecurityDenial for inspection. */
async function denialFrom(p: Promise<unknown>): Promise<Denial> {
    try {
        await p;
    } catch (e) {
        return e as Denial;
    }
    throw new Error('expected assertIdsInOrg to reject, but it resolved');
}

beforeEach(() => {
    h.state.rows = {};
    h.state.queries = [];
});

describe('assertIdsInOrg — a non-id is REFUSED, not filtered out', () => {
    // The whole point of the fix. Under the old filter-and-drop shape every one of
    // these resolved, and the caller then wrote its own raw array containing them.
    const NOT_IDS: Array<[string, unknown]> = [
        ['numeric string (the PostgREST int4 cast)', '5'],
        ['enumerated foreign id as a string', '4211'],
        ['fractional', 1.5],
        ['negative', -1],
        ['zero', 0],
        ['NaN', NaN],
        ['Infinity', Infinity],
        ['object', {}],
        ['boolean', true],
        ['array', []],
        ['empty string', ''],
    ];

    for (const [label, bad] of NOT_IDS) {
        it(`refuses a ${label} with the one 404's words`, async () => {
            h.state.rows.security_limiting_markers = [{ id: 5, organization_id: ORG }];
            await expect(assertIdsInOrg('security_limiting_markers', [bad], ORG, OPTS))
                .rejects.toThrow(GONE);
        });
    }

    it('refuses even when a genuine in-org id is alongside it (no partial pass)', async () => {
        h.state.rows.security_limiting_markers = [{ id: 3, organization_id: ORG }];
        await expect(assertIdsInOrg('security_limiting_markers', [3, '9'], ORG, OPTS))
            .rejects.toThrow(GONE);
    });

    it('refuses BEFORE touching the database (the id never reaches PostgREST)', async () => {
        await denialFrom(assertIdsInOrg('security_limiting_markers', ['5'], ORG, OPTS));
        expect(h.state.queries).toHaveLength(0);
    });

    it('throws the one 404 (a RenderableDenial, 404) carrying its audit event', async () => {
        const e = await denialFrom(assertIdsInOrg('security_limiting_markers', ['5'], ORG, OPTS)) as Denial & { httpStatus?: number };
        expect(e.name).toBe('RenderableDenial');
        expect(e.httpStatus).toBe(404);
        expect(e.auditEvent).toBe('authz.not_found.denied');
        expect(e.auditFields).toMatchObject({ fn: 'updateUserClearance', organizationId: ORG });
    });

    // DATA-MINIMISATION: the rejected value is attacker-controlled and of
    // arbitrary type/length, so it must never be copied into the audit record.
    it('NEVER puts the offending value in the audit fields', async () => {
        const evil = "5'); drop table users;--";
        const e = await denialFrom(assertIdsInOrg('security_limiting_markers', [evil], ORG, OPTS));
        expect(Object.keys(e.auditFields || {}).sort()).toEqual(['fn', 'organizationId']);
        expect(e.auditFields).not.toHaveProperty('markerId');
        expect(JSON.stringify(e.auditFields)).not.toContain('drop table');
    });
});

describe('assertIdsInOrg — null/undefined stay legal ("no value")', () => {
    // The optional-id callers (a cleared sponsor position, an absent lead) pass
    // these deliberately; refusing them would break those flows.
    it.each([
        ['a null entry', [null]],
        ['an undefined entry', [undefined]],
        ['an empty array', []],
        ['null itself', null],
        ['undefined itself', undefined],
    ])('skips %s and issues no query', async (_label, ids) => {
        await expect(assertIdsInOrg('users', ids as Array<unknown> | null | undefined, ORG, OPTS))
            .resolves.toEqual([]);
        expect(h.state.queries).toHaveLength(0);
    });

    it('skips a null alongside a real id and validates the rest', async () => {
        h.state.rows.users = [{ id: 3, organization_id: ORG }];
        await expect(assertIdsInOrg('users', [3, null], ORG, OPTS)).resolves.toEqual([3]);
        expect(probedIds()).toEqual([3]);
    });
});

describe('assertIdsInOrg — returns the validated, de-duplicated set', () => {
    it('hands back the ids so the caller persists THIS array, not its raw one', async () => {
        h.state.rows.users = [{ id: 3, organization_id: ORG }, { id: 4, organization_id: ORG }];
        await expect(assertIdsInOrg('users', [3, 4], ORG, OPTS)).resolves.toEqual([3, 4]);
    });

    it('de-duplicates, so a repeat cannot double-insert a child row or skew a count', async () => {
        h.state.rows.users = [{ id: 3, organization_id: ORG }, { id: 4, organization_id: ORG }];
        await expect(assertIdsInOrg('users', [3, 3, 4, 3], ORG, OPTS)).resolves.toEqual([3, 4]);
        expect(probedIds()).toEqual([3, 4]);
    });
});

describe('assertIdsInOrg — org scoping', () => {
    it('refuses an id that exists only in another org, naming it in the audit fields', async () => {
        h.state.rows.security_limiting_markers = [{ id: 9, organization_id: FOREIGN }];
        const e = await denialFrom(assertIdsInOrg('security_limiting_markers', [9], ORG, OPTS));
        expect(e.message).toBe(GONE);
        expect(e.auditFields).toEqual({ fn: 'updateUserClearance', organizationId: ORG, markerId: 9 });
    });

    it('names the FOREIGN id, not the in-org one it was smuggled in with', async () => {
        h.state.rows.security_limiting_markers = [{ id: 3, organization_id: ORG }, { id: 9, organization_id: FOREIGN }];
        const e = await denialFrom(assertIdsInOrg('security_limiting_markers', [3, 9], ORG, OPTS));
        expect(e.auditFields).toHaveProperty('markerId', 9);
    });

    it('refuses an id that exists nowhere (fail closed on an unknown id)', async () => {
        await expect(assertIdsInOrg('government_positions', [77], ORG, {
            fn: 'createMotion', message: 'createMotion: referenced position does not belong to this organization', field: 'positionId',
        })).rejects.toThrow(GONE);
    });

    it('queries the NAMED table, org-scoped, selecting only id', async () => {
        h.state.rows.government_positions = [{ id: 3, organization_id: ORG }];
        await assertIdsInOrg('government_positions', [3], ORG, OPTS);
        expect(h.state.queries).toHaveLength(1);
        expect(h.state.queries[0].table).toBe('government_positions');
        expect(h.state.queries[0].cols).toBe('id');
        expect(h.state.queries[0].preds).toContainEqual(['organization_id', ORG]);
    });
});
