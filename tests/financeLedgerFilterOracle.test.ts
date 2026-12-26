// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A counterparty filter is not an oracle.
//
// finance:list_ledger and finance:export_csv take a `counterpartyUserId` filter. The redaction drops a
// withheld row that names someone other than the viewer, but only AFTER limit / offset / the CSV
// ceiling were applied to the raw rows: the dropped row still took its place in the window. So the
// size and position of the answer told a clearance-0 member whether another member was paid by an
// operation they may not see — `limit: 1` came back empty for the member who flew the classified op
// and one row for the member who did not.
//
// The rule now: outside the exemption (finance:approve, the same test the redaction uses) the filter
// may name only the viewer. Any other member is refused BEFORE any read, with the same 403 in words
// whoever is named. The viewer's own rows are never dropped for them, so a filter on themself pages,
// and caps the CSV, over exactly what they may see.
//
// Each pair asks about Bea (paid by the classified op) and Cole (not), and both must get the same
// answer.
// =============================================================================

import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';
import type { LedgerEntry } from '../types';

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/treasuryLedgerDb').TreasuryDb }));

// operation_limiting_markers: none in this world; a head count of 0 and an empty page.
function markersBuilder() {
    let head = false;
    const b: Record<string, unknown> = {
        select: (_c: string, o?: { head?: boolean }) => { head = o?.head === true; return b; },
        in: () => b, eq: () => b, order: () => b, range: () => b, limit: () => b,
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
            Promise.resolve(head ? { data: null, count: 0, error: null } : { data: [], count: null, error: null }).then(res, rej),
    };
    return b;
}

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => {
            if (k === 'channel') return () => ({ httpSend: async () => ({ success: true }) });
            if (k === 'from') return (table: string) => (table === 'operation_limiting_markers' ? markersBuilder() : h.db.client.from(table));
            return (h.db.client as unknown as Record<string | symbol, unknown>)[k];
        },
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/db/ledgerSpine.js', () => ({ markReceivablePaid: async () => null, withdrawReceivable: async () => null }));
vi.mock('../lib/db/settlement.js', () => ({
    getSettlementPreview: async () => null, settleOperation: async () => null, resolvePayoutsOwedIfDone: async () => undefined, PAYOUTS_OWED_TYPE: 'finance_payouts_owed',
}));
vi.mock('../lib/db.js', async () => {
    const finances = await import('../lib/db/finances');
    return { ...finances, createNotification: async () => null, broadcastOpChange: async () => undefined };
});

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import { RenderableDenial } from '../lib/errors';
const { financesActions } = await import('../api/actions/finances');
const { assertLedgerFilterForViewer } = await import('../lib/db/ledgerRedaction');

const ORG = '00000000-0000-4000-8000-000000000001';
const OP_SECRET = '11111111-1111-4111-8111-111111111111';   // clearance 5
const GROUP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SETTLER = 3;
const APPROVER = 4;
const BEA = 11;    // flew the classified op
const COLE = 12;   // did not
const MOSS = 20;   // the asker: finance:view + operations:view, clearance 0 (the Member default)

type Viewer = { id: number; permissions: string[]; clearanceLevel: { level: number }; limitingMarkers: Array<{ id: number }> };
const MEMBER: Viewer = { id: MOSS, permissions: ['finance:view', 'operations:view'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
const DESK: Viewer = { id: APPROVER, permissions: ['finance:view', 'finance:approve'], clearanceLevel: { level: 0 }, limitingMarkers: [] };

const T_OLDER = '2026-08-01T10:00:00.000Z';    // a second visible entry per member (the CSV pair)
const T_ANCHOR = '2026-09-01T10:00:00.000Z';   // an ordinary, visible entry naming the member (older)
const T_SETTLE = '2026-09-20T10:00:00.000Z';   // the classified settlement (its rows read "withheld" in the plain list)

const REFUSAL = {
    refused: 'LEDGER_FILTER_OWN_ONLY',
    status: 403,
    message: 'You can only filter the ledger to entries that name you.',
};

const settled = (over: Row): Row => ledgerRow({
    organization_id: ORG, account_id: 1, source: 'operation', source_id: OP_SECRET, operation_uuid: OP_SECRET,
    transfer_group_id: GROUP, created_by_user_id: SETTLER, created_at: T_SETTLE, updated_at: T_SETTLE, ...over,
});
const dues = (who: number, at = T_ANCHOR, tag = 'DUES'): Row => ledgerRow({
    organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 1_000, status: 'confirmed', memo: `${tag}-${who}`,
    counterparty_user_id: who, created_by_user_id: who, created_at: at, updated_at: at,
});

function world(): TreasuryDb {
    return makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } }],
        users: [[SETTLER, 'Sato Renn'], [APPROVER, 'Ivers Mol'], [BEA, 'Bea Quill'], [COLE, 'Cole Dray'], [MOSS, 'Moss Pell']]
            .map(([id, name]) => ({ id, organization_id: ORG, name, avatar_url: null, rsi_handle: `h${id}`, deleted_at: null })),
        operations: [{ id: OP_SECRET, organization_id: ORG, owner_id: SETTLER, clearance_level: 5, name: 'Night Lantern' }],
        treasury_accounts: [{ id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 9_000_000, is_active: true }],
        treasury_ledger_entries: [
            settled({ entry_type: 'deposit', amount: 3_000_000, status: 'confirmed', category: 'op_earnings' }),
            settled({ entry_type: 'payout', amount: -300_000, status: 'pending', category: 'payout', counterparty_user_id: BEA }),
            dues(BEA),
            dues(COLE),
        ],
    });
}

beforeEach(() => {
    h.db = world();
});

const act = (name: string) => (financesActions as unknown as Record<string, (p: unknown) => Promise<unknown>>)[name];
const list = (as: Viewer, payload: Record<string, unknown>) =>
    act('finance:list_ledger')({ organizationId: ORG, userId: as.id, user: as, ...payload }) as Promise<LedgerEntry[]>;
const csv = async (as: Viewer, payload: Record<string, unknown>) =>
    ((await act('finance:export_csv')({ organizationId: ORG, userId: as.id, user: as, ...payload })) as { csv: string }).csv;

/** What the caller learns: the refusal, or the shape of the answer. */
async function answer<T>(call: () => Promise<T>, shape: (v: T) => unknown): Promise<unknown> {
    try {
        return shape(await call());
    } catch (e) {
        if (e instanceof RenderableDenial) return { refused: e.clientCode, status: e.httpStatus, message: e.message };
        throw e;
    }
}
const rowCount = (l: LedgerEntry[]) => ({ rows: l.length });
const lines = (s: string) => s.split(/\r?\n/).filter(Boolean);
const fileShape = (s: string) => ({ truncatedNotice: /TRUNCATED/.test(s), dataRows: (s.match(/DUES/g) ?? []).length, lines: lines(s).length });

// ---------------------------------------------------------------------------
describe('a member asking about another member: the same refusal, whoever is named', () => {
    it.each([
        ['ORACLE 1 (limit)', { limit: 1 }],
        ['ORACLE 2 (offset)', { limit: 1, offset: 1 }],
        ['ORACLE 3 (date window)', { toDate: T_SETTLE, limit: 1 }],
        ['no paging at all', {}],
    ])('%s: finance:list_ledger', async (_label, paging) => {
        const bea = await answer(() => list(MEMBER, { counterpartyUserId: BEA, ...paging }), rowCount);
        const cole = await answer(() => list(MEMBER, { counterpartyUserId: COLE, ...paging }), rowCount);
        expect({ bea, cole }).toEqual({ bea: cole, cole });
        expect(bea).toEqual(REFUSAL);
    });

    it('ORACLE 4 (the CSV ceiling): finance:export_csv, limit 1', async () => {
        const bea = await answer(() => csv(MEMBER, { counterpartyUserId: BEA, limit: 1 }), fileShape);
        const cole = await answer(() => csv(MEMBER, { counterpartyUserId: COLE, limit: 1 }), fileShape);
        expect({ bea, cole }).toEqual({ bea: cole, cole });
        expect(bea).toEqual(REFUSAL);
    });

    it('ORACLE 4b (the truncation notice counts): finance:export_csv, limit 2, a second visible row each', async () => {
        h.db.tables.treasury_ledger_entries.push(dues(BEA, T_OLDER, 'DUES2'), dues(COLE, T_OLDER, 'DUES2'));
        const bea = await answer(() => csv(MEMBER, { counterpartyUserId: BEA, limit: 2 }), fileShape);
        const cole = await answer(() => csv(MEMBER, { counterpartyUserId: COLE, limit: 2 }), fileShape);
        expect({ bea, cole }).toEqual({ bea: cole, cole });
        expect(bea).toEqual(REFUSAL);
    });

    it('the refusal comes before any read of the ledger or of the operations', async () => {
        await expect(list(MEMBER, { counterpartyUserId: BEA, limit: 1 })).rejects.toBeInstanceOf(RenderableDenial);
        await expect(csv(MEMBER, { counterpartyUserId: COLE })).rejects.toBeInstanceOf(RenderableDenial);
        expect(h.db.reads('treasury_ledger_entries')).toEqual([]);
        expect(h.db.reads('operations')).toEqual([]);
    });

    it('a member with no row at all is refused the same way (the refusal never depends on the rows)', async () => {
        const ghost = await answer(() => list(MEMBER, { counterpartyUserId: 999, limit: 1 }), rowCount);
        expect(ghost).toEqual(REFUSAL);
    });

    it('an id sent as text is refused too, never matched loosely', async () => {
        const asText = await answer(() => list(MEMBER, { counterpartyUserId: String(BEA) }), rowCount);
        expect(asText).toEqual(REFUSAL);
        // Even the viewer's own id: the reader would match it, so it is judged strictly.
        const ownAsText = await answer(() => list(MEMBER, { counterpartyUserId: String(MOSS) }), rowCount);
        expect(ownAsText).toEqual(REFUSAL);
    });

    it('the refusal carries one audit record: ids only', async () => {
        const err = await list(MEMBER, { counterpartyUserId: BEA }).catch((e: unknown) => e) as RenderableDenial;
        expect(err.auditEvent).toBe('authz.self_scope.denied');
        expect(err.auditFields).toEqual({ organizationId: ORG, userId: MOSS, targetUserId: BEA });
    });

    it('the check fails closed with no org or no viewer, even with no filter', () => {
        expect(() => assertLedgerFilterForViewer('', MEMBER, MOSS)).toThrow('assertLedgerFilterForViewer: organizationId is required');
        expect(() => assertLedgerFilterForViewer(ORG, undefined as never, undefined)).toThrow('assertLedgerFilterForViewer: the viewer is required');
    });

    it('no filter (absent, null, 0) is the plain list, as before', async () => {
        for (const counterpartyUserId of [undefined, null, 0]) {
            const l = await list(MEMBER, { counterpartyUserId });
            expect(l).toHaveLength(4);
        }
    });
});

// ---------------------------------------------------------------------------
describe('who may filter by whom', () => {
    it('a finance:approve holder may filter by anyone, and sees the rows as they are', async () => {
        const bea = await list(DESK, { counterpartyUserId: BEA, limit: 1 });
        expect(bea).toHaveLength(1);
        expect(bea[0]).toMatchObject({ entryType: 'payout', counterpartyUserId: BEA, operationUuid: OP_SECRET, transferGroupId: GROUP });
        expect(bea[0].operationWithheld).toBeUndefined();
        expect((await list(DESK, { counterpartyUserId: COLE })).map((e) => e.memo)).toEqual([`DUES-${COLE}`]);
        const file = await csv(DESK, { counterpartyUserId: BEA });
        expect(file).toContain(OP_SECRET);
        expect(file).toContain(`DUES-${BEA}`);
    });

    it('a member may filter by themself, and pages over their own rows, withheld ones included', async () => {
        // Moss was paid by the classified op too, and has an older dues row of his own.
        h.db.tables.treasury_ledger_entries.push(
            settled({ entry_type: 'payout', amount: -300_000, status: 'pending', category: 'payout', counterparty_user_id: MOSS }),
            dues(MOSS),
        );
        const first = await list(MEMBER, { counterpartyUserId: MOSS, limit: 1 });
        expect(first).toHaveLength(1);
        expect(first[0]).toMatchObject({
            entryType: 'payout', operationWithheld: true, operationUuid: null, sourceId: null, transferGroupId: null, counterpartyUserId: MOSS,
        });
        const second = await list(MEMBER, { counterpartyUserId: MOSS, limit: 1, offset: 1 });
        expect(second.map((e) => e.memo)).toEqual([`DUES-${MOSS}`]);
        const all = await list(MEMBER, { counterpartyUserId: MOSS });
        expect(all).toHaveLength(2);
        expect(JSON.stringify(all)).not.toContain(OP_SECRET);
        expect(JSON.stringify(all)).not.toContain(GROUP);
    });

    it("the CSV filtered by the viewer's own id, past the ceiling: every shown row is theirs and the notice says it stopped", async () => {
        h.db.tables.treasury_ledger_entries.push(
            settled({ entry_type: 'payout', amount: -300_000, status: 'pending', category: 'payout', counterparty_user_id: MOSS }),
            dues(MOSS),
            dues(MOSS, T_OLDER, 'DUES2'),
        );
        const file = await csv(MEMBER, { counterpartyUserId: MOSS, limit: 2 });
        const rowsOut = lines(file);
        // header + the two newest of Moss's three rows + the notice.
        expect(rowsOut).toHaveLength(4);
        expect(rowsOut[1]).toContain('payout');
        expect(rowsOut[1]).toContain('Moss Pell');
        expect(rowsOut[2]).toContain(`DUES-${MOSS}`);
        expect(file).not.toContain(`DUES2-${MOSS}`);
        expect(rowsOut[3]).toContain(`TRUNCATED · Showing the first 2 entries (ceiling 2). Entries older than ${T_ANCHOR.replace('.000Z', 'Z')} are not included.`);
        expect(file).not.toContain(OP_SECRET);
        expect(file).not.toContain(GROUP);
    });

    it('the CSV filtered by the viewer, under the ceiling: complete, no notice', async () => {
        h.db.tables.treasury_ledger_entries.push(dues(MOSS));
        const file = await csv(MEMBER, { counterpartyUserId: MOSS, limit: 2 });
        expect(lines(file)).toHaveLength(2);
        expect(file).not.toContain('TRUNCATED');
    });
});
