import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The seat roles and the hull allowance beside the debrief window
// =============================================================================
// settings.operationsConfig is written only through admin:update_operations_config (admin:config:features). A save sends
// any of the three keys and keeps the others as stored; every value outside its shape is refused in words, never clamped,
// and a refused save writes nothing. Its readers (getOperationsConfig, the bundle's rebuild in stripSecrets) hand on
// exactly the three keys, and leave out a stored list or allowance that fails its shape (the reader then says it couldn't
// read it), never an empty list or an allowance of 0 in its place.

const ORG = 'org-ops-config';
const h = vi.hoisted(() => ({
    /** settings.value of the org's operationsConfig row; undefined: no row. */
    stored: undefined as unknown,
    readFails: false,
    /** Saves by someone else that land right after each of the next reads (each bumps the row's revision). */
    bumps: 0,
    upserts: [] as Array<Record<string, unknown>>,
    filters: [] as Array<[string, unknown]>,
}));
vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        let write: { kind: 'insert' | 'update'; row: Record<string, unknown> } | null = null;
        let cas: ['is' | 'eq' | 'like', unknown] | null = null;
        const scope: Record<string, unknown> = {};
        const b: Record<string, (...args: never[]) => unknown> = {
            select: () => {
                if (write === null) return b;
                const w = write;
                write = null;
                const rev = (h.stored as { rev?: unknown } | undefined)?.rev;
                const lands = w.kind === 'insert' ? h.stored === undefined : cas !== null && (cas[0] === 'is' ? rev === undefined || rev === null
                        : cas[0] === 'like' ? typeof rev === 'object' && rev !== null && cas[1] === (Array.isArray(rev) ? '[%' : '{%')
                            : (typeof rev === 'string' || typeof rev === 'number' || typeof rev === 'boolean') && String(rev) === String(cas[1]));
                if (!lands) return Promise.resolve({ data: [], error: null });
                h.upserts.push({ ...scope, ...w.row });
                h.stored = w.row.value;
                return Promise.resolve({ data: [{ key: 'operationsConfig' }], error: null });
            },
            eq: (col: string, value: unknown) => {
                if (table !== 'settings') return b;
                if (col === 'value->>rev') cas = ['eq', value];
                else { h.filters.push([col, value]); scope[col] = value; }
                return b;
            },
            // A save that moves the split looks for paid marks on the org's unsettled operations: there are none here.
            is: (col: string, value: unknown) => { if (table === 'settings' && col === 'value->>rev') cas = ['is', value]; return b; },
            like: (col: string, value: unknown) => { if (table === 'settings' && col === 'value->>rev') cas = ['like', value]; return b; },
            gt: () => b,
            order: () => b,
            limit: async () => {
                if (table !== 'operations') throw new Error(`unmodelled read of ${table}`);
                return { data: [], error: null, count: 0 };
            },
            maybeSingle: async () => {
                if (table !== 'settings') throw new Error(`unmodelled read of ${table}`);
                if (h.readFails) return { data: null, error: { code: 'XX000', message: 'settings is down' } };
                const read = { data: h.stored === undefined ? null : { value: h.stored }, error: null };
                if (h.bumps > 0 && h.stored !== undefined) {
                    h.bumps -= 1;
                    const rev = (h.stored as { rev?: unknown }).rev;
                    h.stored = { ...(h.stored as Record<string, unknown>), rev: (typeof rev === 'number' ? rev : 0) + 1 };
                }
                return read;
            },
            // The write: an insert only where there is no row; else an update only over the revision read.
            update: (patch: Record<string, unknown>) => { write = { kind: 'update', row: patch }; return b; },
            upsert: (row: Record<string, unknown>) => {
                if (table !== 'settings') throw new Error(`unmodelled write of ${table}`);
                write = { kind: 'insert', row };
                return b;
            },
        };
        return b;
    };
    return {
        supabase: { from, rpc: async () => ({ data: null, error: null }), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { getOperationsConfig, updateOperationsConfig, OPERATIONS_CONFIG_WORDS: W } = await import('../lib/db/ops');
const { adminActions } = await import('../api/actions/admin');
const { fullPermissionMap } = await import('../api/services');
const { permissionSatisfied } = await import('../lib/permissionImplications');
const { stripSecrets } = await import('../api/query');

const ROLES = [{ label: 'Pilot', tenths: 15 }, { label: 'Gunner', tenths: 10 }, { label: 'Medic', tenths: 12 }];
const refusalOf = async (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => (e as Error).message);

beforeEach(() => {
    h.stored = { debriefLockDays: 30 };
    h.readFails = false;
    h.bumps = 0;
    h.upserts = [];
    h.filters = [];
});

describe('who writes them', () => {
    it('admin:update_operations_config is gated on admin:config:features alone', () => {
        const required = fullPermissionMap['admin:update_operations_config'];
        expect(required).toBe('admin:config:features');
        expect(permissionSatisfied(['admin:config:features'], required)).toBe(true);
        for (const held of [['operations:manage', 'operations:view'], ['finance:manage', 'finance:view'], ['operations:manage', 'finance:manage']]) {
            expect(permissionSatisfied(held, required), held.join()).toBe(false);
        }
    });

    it('the action hands the seat roles and the allowance to the writer, org-scoped', async () => {
        await adminActions['admin:update_operations_config']({ seatRoles: ROLES, hullAllowancePercent: 10, organizationId: ORG, userId: 1 });
        expect(h.upserts).toEqual([{ organization_id: ORG, key: 'operationsConfig', value: {
            debriefLockDays: 30, seatRoles: ROLES, hullAllowancePercent: 10,
            // The settings it replaced, kept for the operations whose debrief had locked (lib/db/splitBasis.ts).
            splitHistory: { since: null, changes: [{ seatRoles: [], hullAllowancePercent: 0, until: expect.any(String) }] },
            rev: 1,
        } }]);
        // The read and the write, each org-scoped.
        expect(h.filters).toEqual([['organization_id', ORG], ['key', 'operationsConfig'], ['organization_id', ORG], ['key', 'operationsConfig']]);
    });
});

describe('a save', () => {
    it('keeps what it does not send: the window stays when only the allowance or the list is saved', async () => {
        // The three keys as their readers see them; the split's history is asserted after.
        const keys = () => { const { splitHistory: _history, rev: _rev, ...rest } = h.stored as Record<string, unknown>; return rest; };
        await updateOperationsConfig(ORG, { hullAllowancePercent: 10 }, 1);
        expect(keys()).toEqual({ debriefLockDays: 30, hullAllowancePercent: 10 });
        await updateOperationsConfig(ORG, { seatRoles: ROLES }, 1);
        expect(keys()).toEqual({ debriefLockDays: 30, seatRoles: ROLES, hullAllowancePercent: 10 });
        await updateOperationsConfig(ORG, { debriefLockDays: 7 }, 1);
        expect(keys()).toEqual({ debriefLockDays: 7, seatRoles: ROLES, hullAllowancePercent: 10 });
        await updateOperationsConfig(ORG, { seatRoles: [], hullAllowancePercent: 0 }, 1);
        expect(keys()).toEqual({ debriefLockDays: 7, seatRoles: [], hullAllowancePercent: 0 });
        // Three changes of the split, each the settings it replaced; the window alone appended none and kept the history.
        expect((h.stored as { splitHistory: unknown }).splitHistory).toEqual({ since: null, changes: [{ seatRoles: [], hullAllowancePercent: 0, until: expect.any(String) }, { seatRoles: [], hullAllowancePercent: 10, until: expect.any(String) }, { seatRoles: ROLES, hullAllowancePercent: 10, until: expect.any(String) }] });
    });

    it('writes only over the row as read: a save that lost once runs again on what won; one that lost twice is refused, nothing written', async () => {
        h.bumps = 1;
        await updateOperationsConfig(ORG, { hullAllowancePercent: 10 }, 1);
        expect(h.upserts).toHaveLength(1);
        expect(h.stored).toMatchObject({ debriefLockDays: 30, hullAllowancePercent: 10, rev: 2 });
        h.upserts = [];
        h.bumps = 2;
        expect(await refusalOf(updateOperationsConfig(ORG, { hullAllowancePercent: 15 }, 1))).toBe(W.changed);
        expect(W.changed).toBe('The settings changed while you were saving. Open them again and save once more.');
        expect(h.upserts).toEqual([]);
        expect(h.stored).toMatchObject({ hullAllowancePercent: 10, rev: 4 });
        // A row with no revision yet is written only while it still has none.
        h.stored = { debriefLockDays: 30 };
        h.bumps = 2;
        expect(await refusalOf(updateOperationsConfig(ORG, { hullAllowancePercent: 15 }, 1))).toBe(W.changed);
        expect(h.upserts).toEqual([]);
    });

    it('a revision out of shape (hand-edited) never refuses every save: checked as the row holds it, then a whole number', async () => {
        for (const [rev, next] of [['5', 6], [3.5, 4], [-1, 1], [true, 1], ['x', 1], [{ a: 1 }, 1], [[2], 1]] as Array<[unknown, number]>) {
            h.stored = { debriefLockDays: 30, rev };
            h.upserts = [];
            await updateOperationsConfig(ORG, { hullAllowancePercent: 10 }, 1);
            expect(h.upserts, JSON.stringify(rev)).toHaveLength(1);
            expect((h.stored as { rev: unknown }).rev, JSON.stringify(rev)).toBe(next);
        }
        // Still a check: a save that read an object revision lands only while it is one (another save landed: it runs again).
        h.stored = { debriefLockDays: 30, rev: { a: 1 } };
        h.bumps = 1;
        await updateOperationsConfig(ORG, { hullAllowancePercent: 15 }, 1);
        expect(h.stored).toMatchObject({ hullAllowancePercent: 15, rev: 2 });
    });

    it('answers the settings as their readers see them', async () => {
        expect(await updateOperationsConfig(ORG, { hullAllowancePercent: 20 }, 1)).toEqual({ debriefLockDays: 30, seatRoles: [], hullAllowancePercent: 20 });
    });

    it('keeps nothing else of the stored blob, and a first save with no row starts from nothing', async () => {
        h.stored = { debriefLockDays: 21, webhookUrl: 'https://x.example/hook', note: 'hand-edited' };
        await updateOperationsConfig(ORG, { hullAllowancePercent: 5 }, 1);
        expect(h.stored).toEqual({ debriefLockDays: 21, hullAllowancePercent: 5, splitHistory: { since: null, changes: [{ seatRoles: [], hullAllowancePercent: 0, until: expect.any(String) }] }, rev: 1 });
        h.stored = undefined;
        await updateOperationsConfig(ORG, { seatRoles: ROLES }, 1);
        expect(h.stored).toEqual({ seatRoles: ROLES, splitHistory: { since: null, changes: [{ seatRoles: [], hullAllowancePercent: 0, until: expect.any(String) }] }, rev: 1 });
    });

    it('keeps a bad stored list as it is when the list is not sent, and a new list replaces it', async () => {
        const bad = [{ label: 'Pilot', tenths: 99 }];
        h.stored = { debriefLockDays: 30, seatRoles: bad };
        await updateOperationsConfig(ORG, { hullAllowancePercent: 10 }, 1);
        expect(h.stored).toEqual({ debriefLockDays: 30, seatRoles: bad, hullAllowancePercent: 10, rev: 1 });
        await updateOperationsConfig(ORG, { seatRoles: ROLES }, 1);
        expect(h.stored).toEqual({ debriefLockDays: 30, seatRoles: ROLES, hullAllowancePercent: 10, rev: 2 });
    });

    it('strips HTML and control characters from a label and keeps its inner words', async () => {
        await updateOperationsConfig(ORG, { seatRoles: [{ label: '  <b>Lead</b> Pilot\n', tenths: 20 }, { label: 'Tail\u0007 gunner', tenths: 5 }] }, 1);
        expect((h.stored as { seatRoles: unknown }).seatRoles).toEqual([{ label: 'Lead Pilot', tenths: 20 }, { label: 'Tail gunner', tenths: 5 }]);
    });

    it('takes the edges: 30 roles, a 40-character label, x0.1 and x5.0, an allowance of 0 and 20', async () => {
        const thirty = Array.from({ length: 30 }, (_, i) => ({ label: `Role ${i}`, tenths: i % 2 ? 1 : 50 }));
        await updateOperationsConfig(ORG, { seatRoles: thirty, hullAllowancePercent: 20 }, 1);
        expect(h.stored).toMatchObject({ seatRoles: thirty, hullAllowancePercent: 20 });
        await updateOperationsConfig(ORG, { seatRoles: [{ label: 'x'.repeat(40), tenths: 10 }], hullAllowancePercent: 0 }, 1);
        expect(h.stored).toMatchObject({ seatRoles: [{ label: 'x'.repeat(40), tenths: 10 }], hullAllowancePercent: 0 });
    });
});

describe('refused in words, never clamped, nothing written', () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
        ['nothing sent', {}, W.nothing],
        ['a window out of range', { debriefLockDays: 61 }, W.window],
        ['the list not a list', { seatRoles: { label: 'Pilot', tenths: 10 } }, W.roleList],
        ['the list as null', { seatRoles: null }, W.roleList],
        ['31 roles', { seatRoles: Array.from({ length: 31 }, (_, i) => ({ label: `R${i}`, tenths: 10 })) }, W.roleList],
        ['an empty label', { seatRoles: [{ label: '   ', tenths: 10 }] }, W.roleLabel],
        ['a label of tags alone', { seatRoles: [{ label: '<b></b>', tenths: 10 }] }, W.roleLabel],
        ['a 41-character label (never cut to 40)', { seatRoles: [{ label: 'x'.repeat(41), tenths: 10 }] }, W.roleLabel],
        ['a label not text', { seatRoles: [{ label: 7, tenths: 10 }] }, W.roleLabel],
        ['an entry not an object', { seatRoles: ['Pilot'] }, W.roleLabel],
        ['a weight of 0', { seatRoles: [{ label: 'Pilot', tenths: 0 }] }, W.roleWeight],
        ['a weight over x5.0 (never x5.0)', { seatRoles: [{ label: 'Pilot', tenths: 51 }] }, W.roleWeight],
        ['a weight between tenths', { seatRoles: [{ label: 'Pilot', tenths: 1.5 }] }, W.roleWeight],
        ['a weight as text', { seatRoles: [{ label: 'Pilot', tenths: '10' }] }, W.roleWeight],
        ['the same role twice, case-folded and trimmed', { seatRoles: [{ label: 'Pilot', tenths: 10 }, { label: ' pILOT ', tenths: 20 }] }, W.roleTwice],
        ['an allowance under 0', { hullAllowancePercent: -1 }, W.allowance],
        ['an allowance over 20 (never 20)', { hullAllowancePercent: 21 }, W.allowance],
        ['an allowance between whole numbers', { hullAllowancePercent: 10.5 }, W.allowance],
        ['an allowance as text', { hullAllowancePercent: '10' }, W.allowance],
        ['an allowance as null', { hullAllowancePercent: null }, W.allowance],
        ['a good list beside a bad allowance', { seatRoles: ROLES, hullAllowancePercent: 25 }, W.allowance],
    ];
    for (const [name, input, words] of cases) {
        it(name, async () => {
            const before = structuredClone(h.stored);
            expect(await refusalOf(updateOperationsConfig(ORG, input, 1))).toBe(words);
            expect(h.upserts).toEqual([]);
            expect(h.stored).toEqual(before);
        });
    }

    it('a settings read that fails refuses the save: what it would keep is unknown', async () => {
        h.readFails = true;
        expect(await refusalOf(updateOperationsConfig(ORG, { hullAllowancePercent: 10 }, 1))).toBe(W.unread);
        expect(h.upserts).toEqual([]);
    });

    it('no org is a thrown error, before any read', async () => {
        await expect(updateOperationsConfig('', { hullAllowancePercent: 10 }, 1)).rejects.toThrow('organizationId is required');
        expect(h.filters).toEqual([]);
    });
});

describe('the readers hand on exactly the three keys', () => {
    it('getOperationsConfig: no row is the default window, no list, the allowance off', async () => {
        h.stored = undefined;
        expect(await getOperationsConfig(ORG)).toEqual({ debriefLockDays: 14, seatRoles: [], hullAllowancePercent: 0 });
    });

    it('getOperationsConfig: the stored keys, nothing else of the blob', async () => {
        h.stored = { debriefLockDays: 30, seatRoles: ROLES, hullAllowancePercent: 10, secret: 'x' };
        expect(await getOperationsConfig(ORG)).toEqual({ debriefLockDays: 30, seatRoles: ROLES, hullAllowancePercent: 10 });
    });

    it('getOperationsConfig: a stored list or allowance out of shape is left out, never [] or 0; a failed read is {}', async () => {
        h.stored = { debriefLockDays: 30, seatRoles: [{ label: 'Pilot', tenths: 99 }], hullAllowancePercent: 10 };
        expect(await getOperationsConfig(ORG)).toEqual({ debriefLockDays: 30, hullAllowancePercent: 10 });
        h.stored = { debriefLockDays: 30, seatRoles: ROLES, hullAllowancePercent: 30 };
        expect(await getOperationsConfig(ORG)).toEqual({ debriefLockDays: 30, seatRoles: ROLES });
        h.stored = 'not an object';
        expect(await getOperationsConfig(ORG)).toEqual({ debriefLockDays: 14 });
        h.readFails = true;
        expect(await getOperationsConfig(ORG)).toEqual({});
    });

    it("the bundle's rebuild (stripSecrets): the three keys alone, a bad one left out", () => {
        const blob = { debriefLockDays: 30, seatRoles: ROLES, hullAllowancePercent: 10, webhookUrl: 'https://x.example/hook', notes: 'staff only' };
        expect(stripSecrets({ operationsConfig: blob }).operationsConfig).toEqual({ debriefLockDays: 30, seatRoles: ROLES, hullAllowancePercent: 10 });
        const bad = { debriefLockDays: 99, seatRoles: [{ label: 'Pilot', tenths: 10 }, { label: 'pilot', tenths: 20 }], hullAllowancePercent: 10 };
        expect(stripSecrets({ operationsConfig: bad }).operationsConfig).toEqual({ debriefLockDays: 14, hullAllowancePercent: 10 });
        expect(stripSecrets({ operationsConfig: { debriefLockDays: 30 } }).operationsConfig).toEqual({ debriefLockDays: 30, seatRoles: [], hullAllowancePercent: 0 });
    });
});
