import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The crafter's claim for materials they bought
// =============================================================================
// Behavioural: the real lib/db/blueprints.ts, the real ledger spine (lib/db/ledgerSpine.ts) and the real handler,
// against a table-aware Supabase stub. Each rule fails with its guard undone.
//   - The org pays back only on a build it sells through the Marketplace; a member's own craft, and a build a
//     member sells, are refused in words with nothing written.
//   - once per craft and crafter: a second claim, and a claim after the desk rejected the first, write nothing new and say
//     so; a craft released and claimed again gives its next crafter their own pair, the first's line left on the desk.
//   - a line under the pair's old form counts for the crafter it names and nobody else;
//   - a contract since cancelled refuses in words;
//   - never confirmed: a pending payout naming the crafter, the desk told, nothing else written;
//   - the account named, of this org and active: the listing's, as the contract froze it;
//   - Finances off writes nothing and says so, first;
//   - only the claiming crafter claims, and never on a cancelled craft;
//   - the ledger line carries fixed words and the craft's reference, never the crafter's note.

type Row = Record<string, unknown>;

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Row[]>,
        writes: [] as { table: string; verb: string }[],
        nextId: 9000,
        /** When set, each read of `organizations` answers the next value of this list as the Finances switch. */
        financesReads: null as null | boolean[],
        /** One injected insert failure: the code it answers, and a row a concurrent writer put there first. */
        insertFail: null as null | { table: string; code: string; concurrent?: Row },
    };
    type P = { op: 'eq' | 'in' | 'is'; col: string; val: unknown };
    const ok = (r: Row, p: P) => {
        if (p.op === 'eq') return String(r[p.col]) === String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(r[p.col]));
        return p.val === null ? r[p.col] == null : r[p.col] === p.val;
    };
    function builder(table: string) {
        const preds: P[] = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let vals: Row[] = [];
        let patch: Row = {};
        let limit: number | null = null;
        const run = (): { data: Row[] | null; error: { message: string; code?: string } | null } => {
            if (verb === 'insert') {
                const f = state.insertFail;
                if (f && f.table === table) {
                    state.insertFail = null;
                    if (f.concurrent) (state.rows[table] ||= []).push(f.concurrent);
                    return { data: null, error: { message: 'duplicate key', code: f.code } };
                }
                state.writes.push({ table, verb });
                const made = vals.map((v) => ({ id: table === 'treasury_ledger_entries' ? `le-${state.nextId++}` : state.nextId++, ...v }));
                (state.rows[table] ||= []).push(...made);
                return { data: made, error: null };
            }
            if (table === 'organizations' && verb === 'select' && state.financesReads) {
                const on = state.financesReads.length > 1 ? state.financesReads.shift() : state.financesReads[0];
                const org = (state.rows.organizations || []).find((r) => preds.every((p) => ok(r, p)));
                return { data: org ? [{ ...org, features: { finances: { enabled: on } } }] : [], error: null };
            }
            const matched = (state.rows[table] || []).filter((r) => preds.every((p) => ok(r, p)));
            if (verb === 'update' || verb === 'delete') {
                state.writes.push({ table, verb });
                if (verb === 'update') for (const r of matched) Object.assign(r, patch);
                return { data: matched, error: null };
            }
            const out = limit != null ? matched.slice(0, limit) : matched;
            return { data: out.map((r) => ({ ...r })), error: null };
        };
        const b: Record<string, unknown> = {
            select: () => b,
            insert: (v: Row | Row[]) => { verb = 'insert'; vals = Array.isArray(v) ? v : [v]; return b; },
            update: (v: Row) => { verb = 'update'; patch = v; return b; },
            delete: () => { verb = 'delete'; return b; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return b; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return b; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return b; },
            neq: () => b, not: () => b, or: () => b, order: () => b, range: () => b,
            limit: (n: number) => { limit = n; return b; },
            single: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
            maybeSingle: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
            then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
        };
        return b;
    }
    const supabase = {
        from: (t: string) => builder(t),
        rpc: async () => ({ data: null, error: null }),
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    };
    return { state, supabase };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error, message }: { error: { message?: string } | null; message: string }) => {
        if (error) throw new Error(`${message}: ${error.message}`);
    },
}));
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    isClientCaller: async (_org: string, user?: { roleId?: number | null }) => user?.roleId === 911,
    broadcastToOrg: async () => undefined,
}));
vi.mock('../lib/push.js', () => ({
    sendPushToPermission: vi.fn(async () => undefined),
    sendPushToUsers: vi.fn(async () => undefined),
    sendPushToStaff: vi.fn(async () => undefined),
    sendPushToCommand: vi.fn(async () => undefined),
}));

import { claimCraftMaterials } from '../lib/db/blueprints';
import { blueprintActions } from '../api/actions/blueprints';
import { CLAIM_WORDS, MATERIALS_CLAIM_MAX_UEC, MATERIALS_CLAIM_NOTE_MAX } from '../lib/blueprintMaterials';
import { SecurityDenial, RenderableDenial } from '../lib/errors';
import { sendPushToPermission } from '../lib/push.js';

const ORG = 'org-craft';
const FOREIGN = 'org-other';
const CRAFTER = { userId: 7 };
const C = (n: number) => `aa000000-0000-4000-8000-00000000000${n}`;

function seed(): void {
    h.state.rows = {
        organizations: [
            { id: ORG, features: { finances: { enabled: true } } },
            { id: FOREIGN, features: { finances: { enabled: true } } },
        ],
        users: [{ id: 7, organization_id: ORG }, { id: 8, organization_id: ORG }, { id: 9, organization_id: ORG }, { id: 77, organization_id: FOREIGN }],
        treasury_accounts: [
            { id: 11, organization_id: ORG, is_active: true },
            { id: 12, organization_id: ORG, is_active: false },
            { id: 13, organization_id: FOREIGN, is_active: true },
        ],
        marketplace_contracts: [
            { id: C(1), seller_org_id: ORG, seller_is_org: true, seller_account_id: 11 },
            { id: C(2), seller_org_id: ORG, seller_is_org: false, seller_account_id: null },
            { id: C(3), seller_org_id: FOREIGN, seller_is_org: true, seller_account_id: 13 },
            { id: C(4), seller_org_id: ORG, seller_is_org: true, seller_account_id: null },
            { id: C(5), seller_org_id: ORG, seller_is_org: true, seller_account_id: 12 },
            { id: C(6), seller_org_id: ORG, seller_is_org: true, seller_account_id: 13 },
        ],
        blueprint_requests: [
            { id: 91, organization_id: ORG, requester_id: 8, crafter_id: 7, status: 'claimed', marketplace_contract_id: C(1) },
            { id: 92, organization_id: ORG, requester_id: 8, crafter_id: 7, status: 'claimed', marketplace_contract_id: null },
            { id: 93, organization_id: ORG, requester_id: 8, crafter_id: 7, status: 'claimed', marketplace_contract_id: C(2) },
            { id: 94, organization_id: ORG, requester_id: 8, crafter_id: 7, status: 'claimed', marketplace_contract_id: C(3) },
            { id: 95, organization_id: ORG, requester_id: 8, crafter_id: 7, status: 'claimed', marketplace_contract_id: C(4) },
            { id: 96, organization_id: ORG, requester_id: 8, crafter_id: 7, status: 'claimed', marketplace_contract_id: C(5) },
            { id: 97, organization_id: ORG, requester_id: 8, crafter_id: 7, status: 'claimed', marketplace_contract_id: C(6) },
            { id: 98, organization_id: ORG, requester_id: 8, crafter_id: 7, status: 'cancelled', marketplace_contract_id: C(1) },
            // Another org's craft naming a build this org sells: only the craft's own org scope stops it.
            { id: 99, organization_id: FOREIGN, requester_id: 77, crafter_id: 7, status: 'claimed', marketplace_contract_id: C(1) },
            { id: 90, organization_id: ORG, requester_id: 8, crafter_id: 7, status: 'delivered', marketplace_contract_id: C(1) },
            { id: 89, organization_id: ORG, requester_id: 8, crafter_id: null, status: 'open', marketplace_contract_id: C(1) },
        ],
        treasury_ledger_entries: [],
    };
}

const ledger = () => h.state.rows.treasury_ledger_entries || [];
const caught = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);
const refusedIn = (e: unknown, clientCode: string, words: string) => {
    expect(e).toBeInstanceOf(RenderableDenial);
    expect(e).toMatchObject({ clientCode, message: words });
};

beforeEach(() => {
    seed();
    h.state.writes = [];
    h.state.financesReads = null;
    h.state.insertFail = null;
    vi.mocked(sendPushToPermission).mockClear();
});

describe('a build the org sells: a pending payout to the crafter on the desk, never confirmed', () => {
    it('writes one pending payout naming the crafter, from the listing\'s account, under blueprint / craft:<id>:materials:<crafter>, and tells the desk', async () => {
        const note = 'Bought 40 SCU titanium at Lorville from Kade';
        const r = await claimCraftMaterials(ORG, CRAFTER, 91, 340_000, note);
        expect(ledger()).toHaveLength(1);
        const [row] = ledger();
        expect(row).toMatchObject({
            organization_id: ORG, account_id: 11, entry_type: 'payout', status: 'pending', amount: -340_000,
            category: 'payout', counterparty_user_id: 7, source: 'blueprint', source_id: 'craft:91:materials:7',
            created_by_user_id: 7, memo: null,
        });
        expect(r).toEqual({ requestId: 91, entryId: row.id, amountUec: 340_000, accountId: 11, status: 'pending' });
        // Never confirmed: the insert is the only write, and nothing approves it here.
        expect(h.state.writes).toEqual([{ table: 'treasury_ledger_entries', verb: 'insert' }]);
        const calls = vi.mocked(sendPushToPermission).mock.calls;
        expect(calls).toHaveLength(1);
        expect(calls[0][0]).toBe('finance:approve');
        expect(calls[0][1]).toMatchObject({ notice: { kind: 'action', source: 'finance', sourceId: String(row.id), excludeUserIds: [7] } });
    });

    it('the line\'s notes are fixed words and the craft\'s reference; the crafter\'s note never reaches the ledger', async () => {
        await claimCraftMaterials(ORG, CRAFTER, 91, 5_000, 'Kade owes me for the copper, ping @everyone');
        const [row] = ledger();
        expect(row.notes).toBe('Craft materials · craft 91 · MKT-AA000000');
        expect(JSON.stringify(row)).not.toMatch(/Kade|copper|everyone/);
    });

    it('a delivered craft may still be claimed for', async () => {
        await claimCraftMaterials(ORG, CRAFTER, 90, 1, undefined);
        expect(ledger().map((r) => r.source_id)).toEqual(['craft:90:materials:7']);
    });
});

describe('On a member\'s own craft the org pays nothing', () => {
    it('a craft request with no contract, and a build a member sells, are refused in words; nothing written, the desk not told', async () => {
        for (const id of [92, 93]) refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, id, 340_000, null)), 'NOT_ORG_BUILD', CLAIM_WORDS.NOT_ORG_BUILD);
        expect(ledger()).toHaveLength(0);
        expect(h.state.writes).toEqual([]);
        expect(sendPushToPermission).not.toHaveBeenCalled();
    });
});

describe('once per craft', () => {
    it('a second claim writes nothing new and says so', async () => {
        await claimCraftMaterials(ORG, CRAFTER, 91, 340_000, null);
        refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, 91, 1_000, null)), 'ALREADY_CLAIMED', CLAIM_WORDS.ALREADY);
        expect(ledger()).toHaveLength(1);
        expect(ledger()[0].amount).toBe(-340_000);
        expect(sendPushToPermission).toHaveBeenCalledTimes(1);
    });

    it('a claim the desk rejected is not claimed again (the pair in any state answers it)', async () => {
        await claimCraftMaterials(ORG, CRAFTER, 91, 340_000, null);
        ledger()[0].status = 'rejected';
        refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, 91, 340_000, null)), 'ALREADY_CLAIMED', CLAIM_WORDS.ALREADY);
        expect(ledger()).toHaveLength(1);
    });

    it('a claim landing between the read and the insert (the spine\'s index refuses ours) says the same, writing nothing of ours', async () => {
        h.state.insertFail = {
            table: 'treasury_ledger_entries', code: '23505',
            concurrent: { id: 'le-other', organization_id: ORG, source: 'blueprint', source_id: 'craft:91:materials:7', entry_type: 'payout', status: 'pending', transfer_group_id: null, amount: -10 },
        };
        refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, 91, 340_000, null)), 'ALREADY_CLAIMED', CLAIM_WORDS.ALREADY);
        expect(ledger().map((r) => r.id)).toEqual(['le-other']);
    });
});

describe('a craft released and claimed again', () => {
    const SECOND = { userId: 9 };
    const craft91 = () => h.state.rows.blueprint_requests.find((r) => r.id === 91) as Row;
    const reclaimedBy = (userId: number) => { Object.assign(craft91(), { crafter_id: userId, status: 'claimed' }); };

    it('the next crafter claims their own pair; the first\'s line stays on the desk, untouched', async () => {
        await claimCraftMaterials(ORG, CRAFTER, 91, 340_000, null);
        const first = { ...ledger()[0] };
        reclaimedBy(9);
        await claimCraftMaterials(ORG, SECOND, 91, 12_000, null);
        expect(ledger().map((r) => [r.source_id, r.counterparty_user_id, r.status, r.amount])).toEqual([
            ['craft:91:materials:7', 7, 'pending', -340_000],
            ['craft:91:materials:9', 9, 'pending', -12_000],
        ]);
        expect(ledger()[0]).toEqual(first);
        // Each is once: the second crafter's own second press, and the first crafter back on the craft, are refused.
        refusedIn(await caught(claimCraftMaterials(ORG, SECOND, 91, 1, null)), 'ALREADY_CLAIMED', CLAIM_WORDS.ALREADY);
        reclaimedBy(7);
        refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, 91, 1, null)), 'ALREADY_CLAIMED', CLAIM_WORDS.ALREADY);
        expect(ledger()).toHaveLength(2);
    });

    it('a line under the old pair counts for the crafter it names and for nobody else, and is never rewritten', async () => {
        const old = { id: 'le-old', organization_id: ORG, source: 'blueprint', source_id: 'craft:91:materials', counterparty_user_id: 7, entry_type: 'payout', status: 'pending', amount: -50 };
        ledger().push({ ...old });
        refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, 91, 1, null)), 'ALREADY_CLAIMED', CLAIM_WORDS.ALREADY);
        expect(ledger()).toEqual([old]);
        reclaimedBy(9);
        await claimCraftMaterials(ORG, SECOND, 91, 1, null);
        expect(ledger().map((r) => r.source_id)).toEqual(['craft:91:materials', 'craft:91:materials:9']);
        expect(ledger()[0]).toEqual(old);
    });

    it('another craft\'s pair, or another org\'s, does not count', async () => {
        ledger().push(
            { id: 'le-a', organization_id: ORG, source: 'blueprint', source_id: 'craft:90:materials:7', counterparty_user_id: 7, status: 'pending' },
            { id: 'le-b', organization_id: FOREIGN, source: 'blueprint', source_id: 'craft:91:materials:7', counterparty_user_id: 7, status: 'pending' },
        );
        await expect(claimCraftMaterials(ORG, CRAFTER, 91, 1, null)).resolves.toMatchObject({ status: 'pending' });
    });

    it('an old pair holding a paid line and its reversal never hides this crafter\'s own rejected claim: no second claim', async () => {
        const oldPair = { organization_id: ORG, source: 'blueprint', source_id: 'craft:91:materials', counterparty_user_id: 5 };
        ledger().push(
            { id: 'le-paid', ...oldPair, entry_type: 'payout', status: 'posted', amount: -50 },
            { id: 'le-reversal', ...oldPair, entry_type: 'adjustment', status: 'posted', amount: 50 },
            { id: 'le-own', organization_id: ORG, source: 'blueprint', source_id: 'craft:91:materials:7', counterparty_user_id: 7, entry_type: 'payout', status: 'rejected', amount: -340_000 },
        );
        refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, 91, 340_000, null)), 'ALREADY_CLAIMED', CLAIM_WORDS.ALREADY);
        expect(ledger().map((r) => r.id)).toEqual(['le-paid', 'le-reversal', 'le-own']);
    });
});

describe('a build whose contract was cancelled', () => {
    it('refuses in words, nothing written, the desk not told; the craft\'s own status never mind', async () => {
        (h.state.rows.marketplace_contracts.find((c) => c.id === C(1)) as Row).status = 'cancelled';
        for (const id of [91, 90]) refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, id, 100, null)), 'CONTRACT_CANCELLED', CLAIM_WORDS.CONTRACT_CANCELLED);
        expect(ledger()).toHaveLength(0);
        expect(sendPushToPermission).not.toHaveBeenCalled();
    });
});

describe('the account: the listing\'s, named, of this org and active', () => {
    it('a build whose listing named no account is refused in words', async () => {
        refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, 95, 100, null)), 'NEEDS_ACCOUNT', CLAIM_WORDS.NO_ACCOUNT);
        expect(ledger()).toHaveLength(0);
    });

    it('an archived account is refused in words', async () => {
        refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, 96, 100, null)), 'ACCOUNT_ARCHIVED', CLAIM_WORDS.ACCOUNT_ARCHIVED);
        expect(ledger()).toHaveLength(0);
    });

    it('another org\'s account is a cross-org denial naming the craft, before the spine is reached', async () => {
        const e = await caught(claimCraftMaterials(ORG, CRAFTER, 97, 100, null));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied', auditFields: { organizationId: ORG, requestId: 97, accountId: 13 } });
        expect(ledger()).toHaveLength(0);
    });

    it('a build another org sells, and another org\'s craft, are cross-org denials naming the craft (no account reached)', async () => {
        for (const id of [94, 99]) {
            const e = await caught(claimCraftMaterials(ORG, CRAFTER, id, 100, null));
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
            expect((e as SecurityDenial).auditFields).toEqual({ organizationId: ORG, requestId: id });
        }
        expect(ledger()).toHaveLength(0);
    });
});

describe('Finances off writes nothing and says so', () => {
    it('off: refused in words before the account is looked at; nothing written, the desk not told', async () => {
        h.state.financesReads = [false];
        // 96's account is archived too: the switch is said first.
        for (const id of [91, 96]) refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, id, 100, null)), 'FINANCES_OFF', CLAIM_WORDS.FINANCES_OFF);
        expect(ledger()).toHaveLength(0);
        expect(sendPushToPermission).not.toHaveBeenCalled();
    });

    it('switched off between our read and the spine\'s: the spine writes nothing and the claim says the same', async () => {
        h.state.financesReads = [true, false];
        refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, 91, 100, null)), 'FINANCES_OFF', CLAIM_WORDS.FINANCES_OFF);
        expect(ledger()).toHaveLength(0);
    });
});

describe('only the claiming crafter, on a craft under way or done', () => {
    it('the requester, another member, and anyone on a craft no one has claimed are refused; nothing written', async () => {
        for (const [userId, id] of [[8, 91], [9, 91], [7, 89]] as const) {
            const e = await caught(claimCraftMaterials(ORG, { userId }, id, 100, null));
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.ownership.denied' });
        }
        expect(ledger()).toHaveLength(0);
    });

    it('a cancelled craft is refused in words', async () => {
        refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, 98, 100, null)), 'CLAIM_NOT_NOW', CLAIM_WORDS.NOT_NOW);
        expect(ledger()).toHaveLength(0);
    });
});

describe('the amount and the note are bounded', () => {
    it('refuses a zero, negative, fractional, textual or over-ceiling amount, and a note past its bound, in words', async () => {
        for (const amount of [0, -5, 1.5, '340000', MATERIALS_CLAIM_MAX_UEC + 1, Number.NaN, null]) {
            refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, 91, amount, null)), 'CLAIM_AMOUNT', CLAIM_WORDS.AMOUNT);
        }
        refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, 91, 100, 'x'.repeat(MATERIALS_CLAIM_NOTE_MAX + 1))), 'CLAIM_NOTE', CLAIM_WORDS.NOTE);
        refusedIn(await caught(claimCraftMaterials(ORG, CRAFTER, 91, 100, { text: 'hi' })), 'CLAIM_NOTE', CLAIM_WORDS.NOTE);
        expect(ledger()).toHaveLength(0);
        await claimCraftMaterials(ORG, CRAFTER, 91, MATERIALS_CLAIM_MAX_UEC, 'x'.repeat(MATERIALS_CLAIM_NOTE_MAX));
        expect(ledger()[0].amount).toBe(-MATERIALS_CLAIM_MAX_UEC);
    });
});

describe('the handler and the dispatcher', () => {
    it('the handler claims for the session\'s crafter', async () => {
        const r = await blueprintActions['blueprint:claim_materials']({
            organizationId: ORG, userId: 7, user: { roleId: 913, permissions: ['blueprint:craft'] }, requestId: 91, amountUec: 2_500, note: 'receipt kept',
        });
        expect(r).toMatchObject({ requestId: 91, amountUec: 2_500, accountId: 11, status: 'pending' });
    });

    it('a Client, even with a custom grant, is refused by role id; nothing written', async () => {
        const e = await caught(blueprintActions['blueprint:claim_materials']({
            organizationId: ORG, userId: 7, user: { roleId: 911, permissions: ['blueprint:craft', 'blueprint:manage'] }, requestId: 91, amountUec: 100,
        }));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.role.denied' });
        expect(ledger()).toHaveLength(0);
    });

    it('sits on blueprint:craft and is denied to the Client role by id', async () => {
        const { fullPermissionMap, CLIENT_DENIED_ACTIONS } = await import('../api/services');
        expect(fullPermissionMap['blueprint:claim_materials']).toBe('blueprint:craft');
        expect(CLIENT_DENIED_ACTIONS.has('blueprint:claim_materials')).toBe(true);
    });
});
