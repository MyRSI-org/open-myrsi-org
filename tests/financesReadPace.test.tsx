import React, { Profiler } from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, cleanup, waitFor, act } from '@testing-library/react';
import type { LedgerEntry, TreasuryAccount } from '../types';

// =============================================================================
// 16.0.6 — the Treasury's reads, by the clock.
//
//   - the position read goes out beside the finances bundle, not after it: the page's first paint waits for the slower of
//     the two, never the two in a row; and the bundle's landing reads nothing again;
//   - a burst of realtime patches (a write signals its entry and its account back to back) is ONE re-read of each page read,
//     trailing (useBundleRevision), never one per patch; a burst that does not stop re-reads at most every
//     BUNDLE_REVISION_MOST_MS;
//   - a patch heard while the bundle was out is one the reads begun beside it may not hold: the landing re-reads at once.
//   - the Treasury's recent entries are the bundle ledger's newest, in the server's order, kept live by the patches.
//
// The real FinancesProvider and its slice setters (DataCore's applyStateData stands in as `apply`); each read counted, and
// each commit of the view (React Profiler).
// =============================================================================

type Setter = (data: Record<string, unknown>) => void;
const h = vi.hoisted(() => ({
    perms: ['finance:view'] as string[],
    setters: new Map<string, (data: Record<string, unknown>) => void>(),
    reads: [] as string[],
    subset: async (_q: string): Promise<unknown> => null,
    /** What the page handed the bundle's refresh. */
    bundleStarted: [] as Array<Promise<unknown> | null>,
}));

vi.mock('../contexts/DataCoreContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../contexts/DataCoreContext')>()),
    useDataCore: () => ({
        registerSliceSetter: (key: string, setter: Setter) => {
            h.setters.set(key, setter);
            return () => { if (h.setters.get(key) === setter) h.setters.delete(key); };
        },
    }),
}));
const fmt = vi.hoisted(() => Object.assign((s?: string | null) => `T(${s ?? ''})`, { date: (s?: string | null) => `d(${s})`, time: (s?: string | null) => `t(${s})`, prefs: {} }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Ander Kraus', organizationId: 'org-1', roleId: 2 }, hasPermission: (p: string) => h.perms.includes(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn(async () => ({})), orgMeta: { clientRoleId: 9 } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [{ id: 3, name: 'Ander Kraus', roleId: 2 }], usersMeta: undefined }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ financePage: 'treasury', financeEntry: null, openFinances: vi.fn(), replaceFinances: vi.fn(), viewOperationDetails: vi.fn() }),
}));
vi.mock('../services/apiService', () => ({
    default: { getStateSubset: (q: string) => { h.reads.push(q); return h.subset(q); }, onAct: () => () => undefined },
}));

const { FinancesProvider, useFinances } = await import('../contexts/FinancesContext');
const FinancesView = (await import('../components/views/finances/FinancesView')).default;
const { BUNDLE_REVISION_MOST_MS, BUNDLE_REVISION_SETTLE_MS } = await import('../components/views/finances/bundleRevision');
const { newestEntries, createdAtMicros } = await import('../components/views/finances/treasury/newestEntries');

const ok = <T,>(data: T) => ({ state: 'ok', data });
const account = (balance: number): TreasuryAccount => ({
    id: 1, organizationId: 'org-1', name: 'General', type: 'general', description: null, gameHandle: 'LYRAR_BANK', balanceCached: balance,
    isActive: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
});
let seq = 0;
const entry = (createdAt: string, o: Partial<LedgerEntry> = {}): LedgerEntry => {
    seq += 1;
    return {
        id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(seq).padStart(12, '0')}`, organizationId: 'org-1', accountId: 1, entryType: 'deposit', amount: 1000 + seq,
        status: 'confirmed', memo: null, counterpartyUserId: null, counterpartyText: null, category: null, source: null, sourceId: null, operationUuid: null,
        relatedInventoryId: null, relatedEntryId: null, transferGroupId: null, createdByUserId: 1, approvedByUserId: null, approvedAt: null,
        notes: `Line ${seq}`, createdAt, updatedAt: createdAt, ...o,
    };
};
const position = {
    held: ok({ total: 9_240_000, accounts: [{ id: 1, name: 'General', type: 'general', gameHandle: 'LYRAR_BANK', balance: 9_240_000, isActive: true }] }),
    committed: ok({ total: 0, lines: [] }), available: ok(9_240_000), depositsWaiting: ok({ amount: 0, entries: 0, oldest: null }),
    whereItWent: ok({ since: '2026-08-16T00:00:00Z', lines: [] }), thirtyDayNet: ok(0), comb: ok({ weeks: [] }),
};
const checks = { alts: ok([]), drift: ok({ verdict: 'unchecked', total: 0, checked: 0, lastCheckedAt: null, accounts: [] }), reviews: ok([]) };
const ledger = Array.from({ length: 30 }, (_, i) => entry(new Date(Date.UTC(2026, 8, 30, 12) - i * 60_000).toISOString()));
const bundle = () => ({
    financesOverview: { accounts: [account(9_240_000)], totalBalance: 9_240_000, pendingDepositsCount: 0, pendingDepositsAmount: 0, pendingWithdrawalsCount: 0, pendingWithdrawalsAmount: 0, thirtyDayNet: 0, recentEntries: ledger.slice(0, 10) },
    treasuryAccounts: [account(9_240_000)],
    treasuryLedger: [...ledger],
    treasuryPending: null, treasuryReceivables: null, treasuryReadyOps: null,
});

/** Pushes a response through every registered setter, the way DataCore's applyStateData does. */
const apply = (data: Record<string, unknown>) => act(() => { for (const s of h.setters.values()) s(data); });
const count = (q: string) => h.reads.filter((r) => r === q).length;
const pause = (ms: number) => act(() => new Promise<void>((r) => { setTimeout(r, ms); }));
const report = (label: string, o: Record<string, number>) => {
    process.stdout.write(`[perf] ${label}: ${Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', ')}\n`);
};

let landBundle: (() => Promise<void>) | null = null;
let commits = 0;
let held: ReturnType<typeof useFinances> | null = null;

/** The refresh DataContext registers: the bundle is out until the test lands it. */
function Wiring() {
    const f = useFinances();
    React.useEffect(() => { held = f; });
    React.useEffect(() => f.registerRefreshFinances((opts) => new Promise<void>((resolve) => {
        h.bundleStarted.push(opts?.started ?? null);
        landBundle = async () => {
            await apply(bundle());
            resolve();
        };
    })), [f]);
    return null;
}

async function mount() {
    render(
        <FinancesProvider>
            <Wiring />
            <Profiler id="finances" onRender={() => { commits += 1; }}>
                <FinancesView />
            </Profiler>
        </FinancesProvider>,
    );
    await waitFor(() => expect(landBundle).not.toBeNull());
}
async function landed() {
    await act(async () => { await landBundle!(); });
    await waitFor(() => expect(document.querySelector('[data-finance-page="treasury"]')).not.toBeNull());
    await waitFor(() => expect(count('finance_checks')).toBe(1));
    await pause(BUNDLE_REVISION_SETTLE_MS + 100);
}

beforeEach(() => {
    h.perms = ['finance:view'];
    h.reads = [];
    h.subset = async (q: string) => (q === 'finance_position' ? position : q === 'finance_checks' ? checks : null);
    landBundle = null;
    h.bundleStarted = [];
    commits = 0;
    held = null;
});
afterEach(() => { cleanup(); h.setters.clear(); });

describe('the position goes out beside the bundle', () => {
    it('read while the bundle is out, and not again when it lands', async () => {
        await mount();
        // Before (e879f09): no position read until the bundle had landed (0 here), then one.
        await waitFor(() => expect(count('finance_position')).toBe(1));
        await landed();
        expect(count('finance_position')).toBe(1);
        expect(count('finance_checks')).toBe(1);
        expect(count('finances_overview')).toBe(0);
        report('first load (position beside the bundle)', { 'position reads before the bundle landed': 1, 'position reads': count('finance_position'), commits });
    });

    it('a patch heard while the bundle was out re-reads the page reads once, as it lands', async () => {
        await mount();
        await waitFor(() => expect(count('finance_position')).toBe(1));
        // A signal's patch while the bundle is out (the subset held from an earlier visit).
        await apply({ treasuryLedger: [entry('2026-10-01T09:00:00.000Z'), ...ledger] });
        await landed();
        expect(count('finance_position')).toBe(2);
        expect(count('finance_checks')).toBe(1);
    });
});

describe('a navigation into Finances sends the page\'s reads, and the page lands them', () => {
    it('the bundle and the position sent with the navigation: the page sends neither again (2 reads, was 2)', async () => {
        const pagePrime = await import('../hooks/pagePrime');
        const gate = { hasPermission: (p: string) => h.perms.includes(p), isClient: false, features: { finances: { enabled: true } }, governmentsEnabled: false };
        const { canOpenView } = await import('../lib/viewGates');
        const viewGate = gate as import('../lib/navManifest').ViewGateContext;
        pagePrime.setPagePrimeHost({ selfId: 3, gate: viewGate, mayOpen: (v) => canOpenView(v, viewGate) });
        pagePrime.primePageReads('dashboard', 'finances');
        expect(h.reads).toEqual(['finances', 'finance_position']);
        await mount();
        await landed();
        // The bundle's forced read was handed the one already out; the position's first read took its own.
        expect(h.bundleStarted).toHaveLength(1);
        expect(h.bundleStarted[0]).toBeInstanceOf(Promise);
        expect(count('finances')).toBe(1);
        expect(count('finance_position')).toBe(1);
        expect(count('finance_checks')).toBe(1);
        pagePrime.setPagePrimeHost(null);
    });
});

describe('a burst of patches is one re-read', () => {
    it('a write\'s entry and account patches: each page read re-read once, after they settle', async () => {
        await mount();
        await landed();
        const before = { position: count('finance_position'), checks: count('finance_checks'), commits };
        const fresh = entry('2026-10-02T09:00:00.000Z', { notes: 'Fresh deposit' });
        await apply({ treasuryLedger: [fresh, ...held!.treasuryLedger] });
        await pause(40);
        await apply({ treasuryAccounts: [account(9_241_000)] });
        await pause(40);
        await apply({ treasuryLedger: held!.treasuryLedger.map((e) => (e.id === fresh.id ? { ...e, status: 'confirmed' as const } : e)) });
        // Nothing re-read while the burst settles.
        expect(count('finance_position')).toBe(before.position);
        await pause(BUNDLE_REVISION_SETTLE_MS + 150);
        const after = { position: count('finance_position') - before.position, checks: count('finance_checks') - before.checks, commits: commits - before.commits };
        // Before: one re-read of each per patch (3 of the position, 3 of the checks), and an overview read per signal.
        expect(after.position).toBe(1);
        expect(after.checks).toBe(1);
        report('three patches in 80 ms', { 'position re-reads': after.position, 'checks re-reads': after.checks, commits: after.commits });
        // The recent entries follow the patched ledger, newest first: no overview read.
        expect(document.querySelector('[data-recent-entries]')).toHaveTextContent('Fresh deposit');
        expect(count('finances_overview')).toBe(0);
    });

    it('a burst that does not stop re-reads at most every BUNDLE_REVISION_MOST_MS, and once more as it ends', async () => {
        await mount();
        await landed();
        const before = count('finance_position');
        const started = Date.now();
        let rows = held!.treasuryLedger;
        while (Date.now() - started < BUNDLE_REVISION_MOST_MS + 400) {
            rows = [entry(new Date(Date.UTC(2026, 9, 3, 0, 0, rows.length)).toISOString()), ...rows];
            await apply({ treasuryLedger: rows });
            await pause(150);
        }
        const during = count('finance_position') - before;
        expect(during).toBeGreaterThanOrEqual(1);
        await pause(BUNDLE_REVISION_SETTLE_MS + 150);
        const all = count('finance_position') - before;
        expect(all).toBeLessThanOrEqual(during + 1);
        report(`patches every 150 ms for ${BUNDLE_REVISION_MOST_MS + 400} ms`, { 're-reads during': during, 're-reads in all': all });
    });
});

describe('the recent entries are the ledger\'s newest', () => {
    it('in the server\'s order (created, newest first; the id breaking a tie), ten of them', () => {
        const a = entry('2026-09-01T00:00:00.000Z');
        const b = entry('2026-09-03T00:00:00.000Z');
        const c = entry('2026-09-03T00:00:00.000Z');
        const old = entry('2026-01-01T00:00:00.000Z');
        // An old entry patched in (confirmed long after) sits at the slice's head; it is ordered where the ledger has it.
        expect(newestEntries([old, a, b, c]).map((e) => e.id)).toEqual([c.id, b.id, a.id, old.id]);
        expect(newestEntries(ledger)).toEqual(ledger.slice(0, 10));
    });

    it('two entries in the same millisecond keep the server\'s order by the microsecond, not the id', () => {
        // The database prints up to six fraction digits, trailing zeros dropped.
        const later = entry('2026-09-04T10:00:00.12345+00:00');
        const earlier = entry('2026-09-04T10:00:00.1234+00:00');
        const plain = entry('2026-09-04T10:00:00+00:00');
        expect(later.id < earlier.id).toBe(true);
        expect(newestEntries([plain, later, earlier]).map((e) => e.id)).toEqual([later.id, earlier.id, plain.id]);
        expect(createdAtMicros('2026-09-04T10:00:00.123456+00:00') - createdAtMicros('2026-09-04T10:00:00.123+00:00')).toBe(456);
    });
});
