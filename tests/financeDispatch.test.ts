import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The treasury's gates, end to end through the real dispatcher and read router.
// =============================================================================
//   - the five new actions sit on their permissions (settle + preview + transfer + withdraw on
//     finance:manage, mark-paid on finance:approve), with no ladder between approve and manage;
//   - OWNING AN OPERATION DOES NOT SETTLE IT: the op-owner bypass reaches operation:* only, so an op
//     owner without finance:manage is refused settle and preview (and the bypass is shown live);
//   - a Client is refused EVERY finance:* action and every finance subset, whatever their role was
//     granted (the system Client ROLE ID, above the permission gate), with one audit and no handler;
//   - Finances off refuses the whole namespace, the new actions included;
//   - the actor and the org are the dispatcher's, never the payload's;
//   - the `finances` bundle carries the desk's pending page and its receivables only to who works the
//     desk (finance:approve), and the operations ready to settle only to a treasurer (finance:manage),
//     none while Operations is off.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    modules: {} as Record<string, boolean>,
    ownerOf: null as number | null,
    audits: [] as any[],
    calls: [] as Array<[string, unknown[]]>,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
const spy = (name: string, result: unknown) => async (...args: unknown[]) => { h.calls.push([name, args]); return result; };
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    getFullOperationDetails: async () => null,
    getOperationOwnerId: async () => h.ownerOf,
    isGovernmentEnabled: async () => false,
    isModuleOn: async (_oid: string, key: string) => h.modules[key] !== false,
    getOrgFeatures: async () => ({}),
    // The data layer behind the handlers, as spies: these tests are about the GATES and the wiring.
    transferFunds: spy('transferFunds', { groupId: 'g-1' }),
    setOperationPayoutMode: spy('setOperationPayoutMode', { ok: true }),
    listTreasuryAccounts: spy('listTreasuryAccounts', []),
    listLedgerEntries: spy('listLedgerEntries', []),
    exportLedgerCsv: spy('exportLedgerCsv', 'created_at\r\n'),
    getFinancesOverview: spy('getFinancesOverview', { accounts: [] }),
    listPendingLedgerEntries: spy('listPendingLedgerEntries', { entries: [{ id: 'p-1' }], total: 612 }),
    listReceivables: spy('listReceivables', { entries: [{ id: 'r-1' }], total: 41 }),
    openTreasury: spy('openTreasury', { account: { id: 1 }, opening: null }),
}));
// Every op-scoped write passes the operation write guard (lib/db/opPhase.ts, proven through the
// dispatcher in tests/opM02Dispatch.test.ts). Here it admits the owner as the operation's staff, so
// what is shown is how far the DISPATCHER's owner bypass reaches.
vi.mock('../lib/db/opPhase', () => ({
    loadOpForWrite: async (a: { operationId: string }) => ({ operationId: a.operationId, hostOrgId: 'org-1', callerOrg: 'org-1', isJoint: false, flags: { staff: true, deputy: false, onRoster: false } }),
    lockDateWords: () => '',
}));
vi.mock('../lib/db/ledgerSpine', () => ({
    markReceivablePaid: spy('markReceivablePaid', { claim: { id: 'c-1' }, existed: false }),
    withdrawReceivable: spy('withdrawReceivable', { id: 'r-1' }),
}));
// 16.0.6: the bundle is built in lib/db/financesBundle.ts straight from lib/db/finances.ts (its reads together, the overview
// from them); its data reads are the same spies, the module switch the same answer.
vi.mock('../lib/db/finances', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/finances')>()),
    listTreasuryAccounts: spy('listTreasuryAccounts', []),
    listLedgerEntries: spy('listLedgerEntries', []),
    readOverviewFigures: spy('readOverviewFigures', { pendingDepositsCount: 0, pendingDepositsAmount: 0, pendingWithdrawalsCount: 0, pendingWithdrawalsAmount: 0, thirtyDayNet: 0 }),
    listPendingLedgerEntries: spy('listPendingLedgerEntries', { entries: [{ id: 'p-1' }], total: 612 }),
    listReceivables: spy('listReceivables', { entries: [{ id: 'r-1' }], total: 41 }),
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    isModuleOn: async (_oid: string, key: string) => h.modules[key] !== false,
}));
// The treasury reads live outside the barrel (lib/db/financePosition.ts); here the ready list is a spy.
vi.mock('../lib/db/financePosition', () => ({
    listReadyToSettle: spy('listReadyToSettle', { ops: [{ id: 'op-1' }], total: 3 }),
    getFinancePosition: spy('getFinancePosition', { held: { state: 'unavailable' } }),
    getLedgerPage: spy('getLedgerPage', { kind: 'page', page: { entries: [], total: 0, next: null, partners: [], order: 'created' } }),
    // The search's own rule is tested on the real parser (tests/ledgerSearch.test.ts); here a refusal in its words.
    parseLedgerQuery: (q: Record<string, unknown>) => (typeof q.q === 'string' && q.q.length > 80
        ? { problem: 'q', message: 'Keep the search to 80 characters.' }
        : { filter: { limit: 200, ...(typeof q.q === 'string' ? { q: q.q } : {}) } }),
    parseMoneyCursor: () => ({ cursor: null }),
    getMyMoney: spy('getMyMoney', {}),
    getMemberMoney: spy('getMemberMoney', {}),
    getFinanceBooks: spy('getFinanceBooks', {}),
    getDeskForMember: spy('getDeskForMember', { deskPending: { entries: [], total: 0 } }),
    getFinanceTreasurers: spy('getFinanceTreasurers', { treasurers: { state: 'unavailable' } }),
    LEDGER_FILTER_OWN_ONLY_WORDS: 'You can only filter the ledger to entries that name you.',
}));
// The typed statement and its reads live outside the barrel (lib/db/financeStatements.ts).
vi.mock('../lib/db/financeStatements', () => ({
    fileStatement: spy('fileStatement', { outcome: 'agreed' }),
    closeStatement: spy('closeStatement', { id: 's-1' }),
    getFinanceChecks: spy('getFinanceChecks', { alts: { state: 'unavailable' } }),
    getStatement: spy('getStatement', { id: 's-1' }),
    getAltEntryCount: spy('getAltEntryCount', { handleKey: 'lyrar_bank', entries: 1 }),
}));
// Summary only's one switch.
vi.mock('../lib/db/financeBooks', () => ({
    writeSummaryBooks: spy('writeSummaryBooks', undefined),
    readSummaryBooks: spy('readSummaryBooks', false),
    writeServiceFeeAccount: spy('writeServiceFeeAccount', undefined),
    SERVICE_FEE_ACCOUNT_WORDS: { shape: 'Choose an account, or none. Nothing was saved.', archived: 'That account is archived. Choose an active account.' },
    summaryBooksOf: () => false,
    FINANCES_CONFIG_KEY: 'financesConfig',
}));
vi.mock('../lib/db/settlement', () => ({
    getSettlementPreview: spy('getSettlementPreview', { blockers: [] }),
    settleOperation: spy('settleOperation', { groupId: 'g-2' }),
    resolvePayoutsOwedIfDone: spy('resolvePayoutsOwedIfDone', undefined),
    PAYOUTS_OWED_TYPE: 'finance_payouts_owed',
}));

const services = (await import('../api/services')).default;
const { fullPermissionMap, CLIENT_DENIED_NAMESPACES, OPTIONAL_FEATURE_NAMESPACES, perUserActionLimiter } = await import('../api/services');
const query = (await import('../api/query')).default;
const { SUBSET_REQUIRED_PERMISSION, SUBSET_DENIED_TO_CLIENTS, GATED_BUNDLE_SLICES } = await import('../api/query');

const ORG = 'org-1';
const OP = '11111111-1111-4111-8111-111111111111';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const member = (permissions: string[]) => ({ id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null });
const client = (permissions: string[]) => ({ id: 5, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions, tokensValidFrom: null });
const ALL_FINANCE = ['finance:view', 'finance:deposit', 'finance:withdraw_request', 'finance:approve', 'finance:manage', 'finance:admin'];

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
async function read(q: Record<string, string>) {
    const res = mockRes();
    await query({ method: 'GET', query: q, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
const called = (name: string) => h.calls.filter(([n]) => n === name).map(([, args]) => args);

const NEW_ACTIONS: Record<string, string> = {
    'finance:preview_settlement': 'finance:manage',
    'finance:settle_operation': 'finance:manage',
    'finance:transfer': 'finance:manage',
    'finance:mark_receivable_paid': 'finance:approve',
    'finance:withdraw_receivable': 'finance:manage',
    'finance:open_treasury': 'finance:manage',
    'finance:file_statement': 'finance:manage',
    'finance:close_statement': 'finance:manage',
};
const PAYLOAD: Record<string, Record<string, unknown>> = {
    'finance:preview_settlement': { operationId: OP, accountId: 1 },
    'finance:settle_operation': { operationId: OP, accountId: 1, planVersion: 'v1' },
    'finance:transfer': { fromAccountId: 1, toAccountId: 2, amount: 5, reason: 'r', requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    'finance:mark_receivable_paid': { receivableId: 'r-1' },
    'finance:withdraw_receivable': { receivableId: 'r-1', reason: 'gone' },
    'finance:open_treasury': { gameHandle: 'LYRAR_BANK', openingBalance: 0 },
    'finance:file_statement': { handle: 'LYRAR_BANK', ledgerTotal: 10, typed: 10, requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    'finance:close_statement': { statementId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', note: 'Checked.' },
};
const FINANCE_ACTIONS = Object.keys(fullPermissionMap).filter((a) => a.startsWith('finance:'));
const FINANCE_SUBSETS = ['finances', 'finances_overview', 'finance_account_detail', 'finance_ledger_detail', 'finance_ledger', 'finance_position', 'finance_checks', 'finance_statement_detail', 'finance_alt_entries'];

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = member([]);
    h.modules = {};
    h.ownerOf = null;
    h.audits = [];
    h.calls = [];
    perUserActionLimiter._reset();
});

// ---------------------------------------------------------------------------
describe('the map', () => {
    it.each(Object.entries(NEW_ACTIONS))('%s sits on %s', (action, perm) => {
        expect(fullPermissionMap[action]).toBe(perm);
    });

    it('every finance action is inside the Finances switch and none is an operation action', () => {
        expect(OPTIONAL_FEATURE_NAMESPACES['finance:']).toMatchObject({ feature: 'finances' });
        for (const a of Object.keys(NEW_ACTIONS)) expect(a.startsWith('operation:'), a).toBe(false);
    });

    it('`finance:` is a Client-denied namespace and the four finance subsets are Client-denied reads', () => {
        expect(CLIENT_DENIED_NAMESPACES).toContain('finance:');
        for (const s of FINANCE_SUBSETS) {
            expect(SUBSET_DENIED_TO_CLIENTS, s).toContain(s);
            expect(SUBSET_REQUIRED_PERMISSION[s], s).toBe('finance:view');
        }
    });
});

// ---------------------------------------------------------------------------
describe('owning an operation does not settle it', () => {
    it('the op-owner bypass is live in this harness (an owner reaches an operation:* money action)', async () => {
        // The bypass needs operations:view (owning an op is no way back in for a member who lost the module).
        h.user = member(['operations:view']);
        h.ownerOf = h.user.id;
        const res = await dispatch('operation:set_payout_mode', { operationId: OP, mode: 'equal' });
        expect(res.statusCode).toBe(200);
        expect(called('setOperationPayoutMode')).toHaveLength(1);
    });

    it.each(['finance:settle_operation', 'finance:preview_settlement'])('an op owner with operations:manage but no finance:manage is refused %s', async (action) => {
        h.user = member(['operations:manage', 'operations:view', 'finance:view', 'finance:approve']);
        h.ownerOf = h.user.id;
        const res = await dispatch(action, PAYLOAD[action]);
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('Insufficient permissions');
        expect(h.calls).toEqual([]);
        expect(h.audits.map((a) => a.event)).toEqual(['authz.permission_denied']);
    });
});

// ---------------------------------------------------------------------------
describe('each action on its own permission — approve and manage do not imply each other', () => {
    it.each(Object.entries(NEW_ACTIONS))('%s runs for a holder of %s', async (action, perm) => {
        h.user = member([perm]);
        const res = await dispatch(action, PAYLOAD[action]);
        expect(res.statusCode, action).toBe(200);
    });

    it.each(Object.entries(NEW_ACTIONS))('%s is refused to everyone else', async (action, perm) => {
        const others = ALL_FINANCE.filter((p) => p !== perm);
        h.user = member(others);
        const res = await dispatch(action, PAYLOAD[action]);
        expect(res.statusCode, action).toBe(403);
        expect(h.calls).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe('the handlers get the dispatcher\'s actor and org, never the payload\'s', () => {
    it('settle: the org is forced, the actor is the authed member', async () => {
        h.user = member(['finance:manage']);
        await dispatch('finance:settle_operation', { ...PAYLOAD['finance:settle_operation'], organizationId: 'other-org', userId: 999, user: { id: 999, permissions: ALL_FINANCE } });
        const [args] = called('settleOperation');
        expect(args.slice(0, 4)).toEqual([ORG, OP, 1, 'v1']);
        expect((args[4] as { id: number }).id).toBe(6);
    });

    it('preview: an absent account is null, and the viewer is the authed member', async () => {
        h.user = member(['finance:manage']);
        await dispatch('finance:preview_settlement', { operationId: OP });
        const [args] = called('getSettlementPreview');
        expect(args.slice(0, 3)).toEqual([ORG, OP, null]);
        expect((args[3] as { id: number }).id).toBe(6);
    });

    it('transfer, mark paid, withdraw: the actor is the authed member', async () => {
        h.user = member(['finance:manage', 'finance:approve']);
        await dispatch('finance:transfer', { ...PAYLOAD['finance:transfer'], userId: 999, organizationId: 'other-org' });
        await dispatch('finance:mark_receivable_paid', { receivableId: 'r-1', userId: 999 });
        await dispatch('finance:withdraw_receivable', { receivableId: 'r-1', reason: 'gone', userId: 999 });
        expect(called('transferFunds')).toEqual([[ORG, 6, { fromAccountId: 1, toAccountId: 2, amount: 5, reason: 'r', requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }]]);
        expect(called('markReceivablePaid')).toEqual([[ORG, 6, 'r-1']]);
        expect(called('withdrawReceivable')).toEqual([[ORG, 6, 'r-1', 'gone', { refuseOwnFine: true }]]);
    });

    it('file and close a statement: the org is forced, the actor is the authed member', async () => {
        h.user = member(['finance:manage']);
        await dispatch('finance:file_statement', { ...PAYLOAD['finance:file_statement'], userId: 999, organizationId: 'other-org', reason: 'unknown', note: 'n', accountId: 2 });
        await dispatch('finance:close_statement', { ...PAYLOAD['finance:close_statement'], userId: 999, organizationId: 'other-org' });
        expect(called('fileStatement')).toEqual([[ORG, 6, { handle: 'LYRAR_BANK', ledgerTotal: 10, typed: 10, reason: 'unknown', note: 'n', accountId: 2, requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }]]);
        expect(called('closeStatement')).toEqual([[ORG, 6, { statementId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', note: 'Checked.' }]]);
    });

    it('settle refuses a missing account or operation in words, before the settlement runs', async () => {
        h.user = member(['finance:manage']);
        const noAccount = await dispatch('finance:settle_operation', { operationId: OP, planVersion: 'v1' });
        expect(noAccount.body.message).toBe('Pick the account the money goes to.');
        const noOp = await dispatch('finance:settle_operation', { accountId: 1, planVersion: 'v1' });
        expect(noOp.body.message).toBe('Pick an operation.');
        expect(called('settleOperation')).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe('the Client belt', () => {
    it('has finance actions to test (guards against an empty-loop pass)', () => {
        expect(FINANCE_ACTIONS.length).toBeGreaterThanOrEqual(20);
        for (const a of Object.keys(NEW_ACTIONS)) expect(FINANCE_ACTIONS).toContain(a);
    });

    it('a Client holding EVERY finance permission is refused every finance action, and nothing runs', async () => {
        h.user = client(ALL_FINANCE);
        for (const action of FINANCE_ACTIONS) {
            const res = await dispatch(action, PAYLOAD[action] ?? {});
            expect(res.statusCode, action).toBe(403);
            expect(res.body.message, action).toBe('This area is not available to clients.');
        }
        expect(h.calls).toEqual([]);
        expect(h.audits.every((a) => a.event === 'authz.client_namespace.denied')).toBe(true);
        expect(h.audits).toHaveLength(FINANCE_ACTIONS.length);
    });

    it.each(FINANCE_SUBSETS)('a Client holding finance:view is refused the %s subset', async (subset) => {
        h.user = client(['finance:view']);
        const res = await read({ target: 'state', subset, id: '1' });
        expect(res.statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe('Finances off', () => {
    it.each(Object.keys(NEW_ACTIONS))('%s is refused with the module switch', async (action) => {
        h.modules = { finances: false };
        h.user = member(ALL_FINANCE);
        const res = await dispatch(action, PAYLOAD[action]);
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('Finances is not enabled for this organization.');
        expect(h.calls).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe('the finances bundle', () => {
    it("carries the desk's pending page, with its exact total, to a finance:approve holder", async () => {
        h.user = member(['finance:view', 'finance:approve']);
        const res = await read({ target: 'state', subset: 'finances' });
        expect(res.statusCode).toBe(200);
        expect(res.body.treasuryPending).toEqual({ entries: [{ id: 'p-1' }], total: 612 });
        expect(called('listPendingLedgerEntries')).toEqual([[ORG]]);
    });

    it('a finance:view member who cannot work the desk gets null, and the page is never read', async () => {
        h.user = member(['finance:view', 'finance:manage']);
        const res = await read({ target: 'state', subset: 'finances' });
        expect(res.statusCode).toBe(200);
        expect(res.body.treasuryPending).toBeNull();
        expect(called('listPendingLedgerEntries')).toEqual([]);
    });

    it('Carries the receivables, with their exact total, to the desk (finance:approve)', async () => {
        h.user = member(['finance:view', 'finance:approve']);
        const res = await read({ target: 'state', subset: 'finances' });
        expect(res.body.treasuryReceivables).toEqual({ entries: [{ id: 'r-1' }], total: 41 });
        expect(called('listReceivables')).toEqual([[ORG]]);
        expect(res.body.treasuryReadyOps).toBeNull();
        expect(called('listReadyToSettle')).toEqual([]);
    });

    it('A finance:view member who does not work the desk gets no receivables, and none are read', async () => {
        h.user = member(['finance:view']);
        const res = await read({ target: 'state', subset: 'finances' });
        expect(res.body.treasuryReceivables).toBeNull();
        expect(called('listReceivables')).toEqual([]);
    });

    it('A treasurer (finance:manage) gets the ready list built for them; nobody else does, and it is never read for them', async () => {
        h.user = member(['finance:view', 'finance:manage']);
        const res = await read({ target: 'state', subset: 'finances' });
        expect(res.body.treasuryReadyOps).toEqual({ ops: [{ id: 'op-1' }], total: 3 });
        const [args] = called('listReadyToSettle');
        expect(args[0]).toBe(ORG);
        expect((args[1] as { id: number }).id).toBe(6);
        h.calls = [];
        h.user = member(['finance:view', 'finance:approve']);
        const other = await read({ target: 'state', subset: 'finances' });
        expect(other.body.treasuryReadyOps).toBeNull();
        expect(called('listReadyToSettle')).toEqual([]);
    });

    it('With Operations off the ready list is empty and is never read (a settlement needs Operations)', async () => {
        h.modules = { operations: false };
        h.user = member(['finance:view', 'finance:manage']);
        const res = await read({ target: 'state', subset: 'finances' });
        expect(res.body.treasuryReadyOps).toEqual({ ops: [], total: 0 });
        expect(called('listReadyToSettle')).toEqual([]);
    });

    it('16.0.6: finances_ready is the bundle\'s ready list alone, read by the same function, and nothing else is read', async () => {
        h.user = member(['finance:view', 'finance:manage']);
        const bundle = await read({ target: 'state', subset: 'finances' });
        h.calls = [];
        const res = await read({ target: 'state', subset: 'finances_ready' });
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ treasuryReadyOps: bundle.body.treasuryReadyOps });
        expect(h.calls.map(([name]) => name)).toEqual(['listReadyToSettle']);
        expect((called('listReadyToSettle')[0][1] as { id: number }).id).toBe(6);
        h.calls = [];
        h.modules = { operations: false };
        expect((await read({ target: 'state', subset: 'finances_ready' })).body).toEqual({ treasuryReadyOps: { ops: [], total: 0 } });
        expect(h.calls).toEqual([]);
    });

    it('the overview is built for the reader (its recent entries go through the per-viewer pass)', async () => {
        h.user = member(['finance:view']);
        // The bundle builds it from its own reads (one ledger read, the redacted page's first ten), never a second read.
        const bundle = await read({ target: 'state', subset: 'finances' });
        expect(called('getFinancesOverview')).toEqual([]);
        expect(called('readOverviewFigures')).toEqual([[ORG]]);
        expect(called('listLedgerEntries')).toHaveLength(1);
        expect(bundle.body.financesOverview).toMatchObject({ accounts: [], recentEntries: [], thirtyDayNet: 0 });
        await read({ target: 'state', subset: 'finances_overview' });
        const calls = called('getFinancesOverview');
        expect(calls).toHaveLength(1);
        expect(calls[0][0]).toBe(ORG);
        expect((calls[0][1] as { id: number }).id).toBe(6);
    });
});

// ---------------------------------------------------------------------------
// The counterparty filter is not an oracle: outside the desk it may name only the viewer, refused
// before any read (tests/financeLedgerFilterOracle.test.ts has the oracle pairs on the real ledger).
describe('a ledger read filtered to one member', () => {
    const LEDGER_READS = ['finance:list_ledger', 'finance:export_csv'];

    it.each(LEDGER_READS)('%s: a member naming another member gets a 403 in words, one audit, and nothing is read', async (action) => {
        h.user = member(['finance:view', 'operations:view']);
        const res = await dispatch(action, { counterpartyUserId: 11, limit: 1 });
        expect(res.statusCode).toBe(403);
        expect(res.body).toMatchObject({
            success: false, code: 'LEDGER_FILTER_OWN_ONLY', message: 'You can only filter the ledger to entries that name you.',
        });
        expect(h.audits).toHaveLength(1);
        expect(h.audits[0]).toMatchObject({ event: 'authz.self_scope.denied', action, actorUserId: 6, organizationId: ORG, userId: 6, targetUserId: 11 });
        expect(called('listLedgerEntries')).toEqual([]);
        expect(called('exportLedgerCsv')).toEqual([]);
    });

    it.each(LEDGER_READS)('%s: a member naming themself, and the desk naming anyone, are served', async (action) => {
        h.user = member(['finance:view']);
        expect((await dispatch(action, { counterpartyUserId: 6 })).statusCode).toBe(200);
        h.user = member(['finance:view', 'finance:approve']);
        expect((await dispatch(action, { counterpartyUserId: 11 })).statusCode).toBe(200);
        expect(h.audits).toEqual([]);
        expect(called(action === 'finance:list_ledger' ? 'listLedgerEntries' : 'exportLedgerCsv')).toHaveLength(2);
    });
});

describe('the ledger search through the router and the dispatcher (2026-10-06)', () => {
    it('finance_ledger: a search past its bound is a 400 in its own words, and nothing is read', async () => {
        h.user = member(['finance:view']);
        const res = await read({ target: 'state', subset: 'finance_ledger', q: 'x'.repeat(81) });
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({ message: 'Keep the search to 80 characters.' });
        expect(called('getLedgerPage')).toEqual([]);
        expect((await read({ target: 'state', subset: 'finance_ledger', q: 'DUES' })).statusCode).toBe(200);
        expect((called('getLedgerPage')[0][2] as { q?: string }).q).toBe('DUES');
    });

    it('finance:export_csv: the search rides to the export for the authed member, and the answer says whether it was partial', async () => {
        h.user = member(['finance:view']);
        const res = await dispatch('finance:export_csv', { search: 'DUES-12', userId: 999 });
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toMatchObject({ truncated: false, partial: false });
        const [args] = called('exportLedgerCsv');
        expect(args[0]).toBe(ORG);
        expect((args[1] as { id: number }).id).toBe(6);
        expect((args[2] as { search?: unknown }).search).toBe('DUES-12');
    });

    it('a search is bounded per member: past LEDGER_SEARCHES_PER_MINUTE a page and a file are a 429 in words; an unsearched read never is', async () => {
        const { ledgerSearchLimiter, LEDGER_SEARCHES_PER_MINUTE } = await import('../lib/authRateLimit');
        ledgerSearchLimiter._reset();
        try {
            h.user = member(['finance:view']);
            for (let i = 0; i < LEDGER_SEARCHES_PER_MINUTE; i++) {
                expect((await read({ target: 'state', subset: 'finance_ledger', q: `DUES-${i}` })).statusCode).toBe(200);
            }
            const pages = called('getLedgerPage').length;
            const over = await read({ target: 'state', subset: 'finance_ledger', q: 'DUES' });
            expect(over.statusCode).toBe(429);
            expect(over.body).toMatchObject({ code: 'LEDGER_SEARCH_RATE_LIMITED', message: 'Too many searches in a minute. Wait a moment, then search again.' });
            expect(called('getLedgerPage')).toHaveLength(pages);
            expect(h.audits.at(-1)).toMatchObject({ event: 'ratelimit.ledger_search.exceeded', actorUserId: 6, organizationId: ORG });
            const file = await dispatch('finance:export_csv', { search: 'DUES' });
            expect(file.statusCode).toBe(429);
            expect(called('exportLedgerCsv')).toEqual([]);
            // The unsearched page and file are not this bound's.
            expect((await read({ target: 'state', subset: 'finance_ledger' })).statusCode).toBe(200);
            expect((await dispatch('finance:export_csv', {})).statusCode).toBe(200);
        } finally {
            ledgerSearchLimiter._reset();
        }
    });
});

// ---------------------------------------------------------------------------
// A member under it holds no finance:view, so every read below is refused at the router or the dispatcher before anything
// is read; the one read they reach is `finance_my`, which carries the filter (tests/financeSummaryBooks.test.ts). Any of
// these gates moved or dropped is a leak of other people's amounts.
describe('Summary only: such a member reaches no other read of the ledger', () => {
    const SUMMARY_MEMBER = ['finance:deposit', 'finance:withdraw_request', 'operations:view'];
    const OP_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    it.each([
        ['the register and its search', 'finance_ledger', { q: 'Bea' }],
        ['the bundle', 'finances', {}],
        ['the overview', 'finances_overview', {}],
        ['an entry, a notice\'s detail', 'finance_ledger_detail', { id: OP_ID }],
        ['an account', 'finance_account_detail', { id: '1' }],
        ['the position, committed by operation', 'finance_position', {}],
        ['the statements and the drift line', 'finance_checks', {}],
        ['one statement', 'finance_statement_detail', { id: OP_ID }],
        ['one alt\'s entries', 'finance_alt_entries', { handle: 'LYRAR_BANK' }],
        ['another member\'s money', 'finance_member', { id: '12' }],
        ['the desk for one member', 'finance_desk_member', { id: '12' }],
        ['the books', 'finance_books', {}],
        ['the operations ready to settle', 'finances_ready', {}],
    ] as const)('%s: refused, nothing read', async (_what, subset, extra) => {
        h.user = member(SUMMARY_MEMBER);
        expect((await read({ target: 'state', subset, ...extra })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });
    it.each([
        ['finance:list_ledger', {}], ['finance:get_entry', { entryId: OP_ID }], ['finance:get_overview', {}], ['finance:list_accounts', {}],
        ['finance:export_csv', { limit: 100 }], ['finance:preview_settlement', { operationId: OP, accountId: 1 }],
    ] as const)('%s: refused, nothing read', async (action, payload) => {
        h.user = member(SUMMARY_MEMBER);
        expect((await dispatch(action, payload)).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });
    it('the one read they reach is their own, on the session', async () => {
        h.user = member(SUMMARY_MEMBER);
        expect((await read({ target: 'state', subset: 'finance_my', id: '12' })).statusCode).toBe(200);
        expect(called('getMyMoney')[0].slice(0, 2)).toEqual([ORG, h.user]);
    });
    it('the switch never rides the bundle to a member: a treasurer alone keeps the settings key', () => {
        const slice = GATED_BUNDLE_SLICES.find((s) => s.keys.includes('financesConfig'));
        expect(slice?.perms).toEqual(['finance:manage']);
    });
});

describe('finance:set_books_summary: the one switch', () => {
    it('sits on the roles editor\'s permission, inside the Finances switch and the Client denial', async () => {
        expect(fullPermissionMap['finance:set_books_summary']).toBe('admin:config:roles');
        h.user = member(['finance:manage', 'finance:view']);
        expect((await dispatch('finance:set_books_summary', { on: true })).statusCode).toBe(403);
        h.user = client(['admin:config:roles']);
        expect((await dispatch('finance:set_books_summary', { on: true })).statusCode).toBe(403);
        h.user = member(['admin:config:roles']);
        h.modules = { finances: false };
        expect((await dispatch('finance:set_books_summary', { on: true })).statusCode).toBe(403);
        expect(called('writeSummaryBooks')).toEqual([]);
    });
    it('writes exactly the boolean sent, in the caller\'s org, with one audit naming no figure', async () => {
        h.user = member(['admin:config:roles']);
        const res = await dispatch('finance:set_books_summary', { on: true, organizationId: 'org-other' });
        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ data: { on: true } });
        expect(called('writeSummaryBooks')).toEqual([[ORG, true]]);
        expect(h.audits.filter((a) => a.event === 'finance.books_summary.set')).toEqual([expect.objectContaining({ organizationId: ORG, actorUserId: 6, on: true })]);
        expect((await dispatch('finance:set_books_summary', { on: false })).statusCode).toBe(200);
        expect(called('writeSummaryBooks')[1]).toEqual([ORG, false]);
    });
    it.each([['true'], [1], [null], [undefined]])('%j is refused in words, nothing written', async (on) => {
        h.user = member(['admin:config:roles']);
        const res = await dispatch('finance:set_books_summary', { on });
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toBe('Choose on or off for the summary. Nothing was saved.');
        expect(called('writeSummaryBooks')).toEqual([]);
    });
});

describe('finance:set_service_fee_account: where a completed job fee lands', () => {
    it('sits on finance:manage, inside the Finances switch and the Client denial', async () => {
        expect(fullPermissionMap['finance:set_service_fee_account']).toBe('finance:manage');
        h.user = member(['finance:view', 'finance:approve']);
        expect((await dispatch('finance:set_service_fee_account', { accountId: 1 })).statusCode).toBe(403);
        h.user = client(['finance:manage']);
        expect((await dispatch('finance:set_service_fee_account', { accountId: 1 })).statusCode).toBe(403);
        h.user = member(['finance:manage']);
        h.modules = { finances: false };
        expect((await dispatch('finance:set_service_fee_account', { accountId: 1 })).statusCode).toBe(403);
        expect(called('writeServiceFeeAccount')).toEqual([]);
    });
    it('writes the account or none in the caller org, with one audit naming no figure', async () => {
        h.user = member(['finance:manage']);
        const res = await dispatch('finance:set_service_fee_account', { accountId: 4, organizationId: 'org-other' });
        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ data: { accountId: 4 } });
        expect((await dispatch('finance:set_service_fee_account', { accountId: null })).statusCode).toBe(200);
        expect(called('writeServiceFeeAccount')).toEqual([[ORG, 4], [ORG, null]]);
        expect(h.audits.filter((a) => a.event === 'finance.service_fee_account.set')).toHaveLength(2);
    });
    it.each([['4'], [0], [-1], [1.5], [undefined], [{}]])('%j is refused in words, nothing written', async (accountId) => {
        h.user = member(['finance:manage']);
        const res = await dispatch('finance:set_service_fee_account', { accountId });
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toBe('Choose an account, or none. Nothing was saved.');
        expect(called('writeServiceFeeAccount')).toEqual([]);
    });
});

describe('the desk\'s filter by member and the treasurers, through the real router', () => {
    it('finance_desk_member sits on finance:approve, Client-denied and Finances-gated; the id is the one in the address', async () => {
        expect(SUBSET_REQUIRED_PERMISSION.finance_desk_member).toBe('finance:approve');
        h.user = member(['finance:view']);
        expect((await read({ target: 'state', subset: 'finance_desk_member', id: '12' })).statusCode).toBe(403);
        h.user = client(ALL_FINANCE);
        expect((await read({ target: 'state', subset: 'finance_desk_member', id: '12' })).statusCode).toBe(403);
        h.user = member(['finance:approve']);
        h.modules = { finances: false };
        expect((await read({ target: 'state', subset: 'finance_desk_member', id: '12' })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
        h.modules = {};
        expect((await read({ target: 'state', subset: 'finance_desk_member', id: '12' })).statusCode).toBe(200);
        expect(called('getDeskForMember')[0].slice(0, 3)).toEqual([ORG, h.user, 12]);
    });
    it.each([['abc'], ['1 or 1=1'], ['0'], ['']])('an id out of shape (%j) is a 400, nothing read', async (id) => {
        h.user = member(['finance:approve']);
        expect((await read({ target: 'state', subset: 'finance_desk_member', id })).statusCode).toBe(400);
        expect(called('getDeskForMember')).toEqual([]);
    });
    it('finance_treasurers: any member; a Client is refused by role id and Finances off refuses it, nothing read', async () => {
        expect(SUBSET_REQUIRED_PERMISSION.finance_treasurers).toBeUndefined();
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('finance_treasurers');
        h.user = client(ALL_FINANCE);
        expect((await read({ target: 'state', subset: 'finance_treasurers' })).statusCode).toBe(403);
        h.user = member([]);
        h.modules = { finances: false };
        expect((await read({ target: 'state', subset: 'finance_treasurers' })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
        h.modules = {};
        expect((await read({ target: 'state', subset: 'finance_treasurers' })).statusCode).toBe(200);
        expect(called('getFinanceTreasurers')).toEqual([[ORG]]);
    });
});

// ---------------------------------------------------------------------------
// The treasury's first run and the three member-facing reads, through the real dispatcher and router.
describe('The first run and the money reads', () => {
    it('finance:open_treasury is a treasurer\'s act: refused to a finance:view member, reached by finance:manage as the caller', async () => {
        h.user = member(['finance:view', 'finance:approve']);
        expect((await dispatch('finance:open_treasury', { gameHandle: 'LYRAR_BANK' })).statusCode).toBe(403);
        expect(called('openTreasury')).toEqual([]);
        h.user = member(['finance:view', 'finance:manage']);
        const res = await dispatch('finance:open_treasury', { gameHandle: 'LYRAR_BANK', openingBalance: 0, userId: 999 });
        expect(res.statusCode).toBe(200);
        const [args] = called('openTreasury');
        expect(args.slice(0, 2)).toEqual([ORG, 6]);
    });

    it('the finance reset is retired: no map entry, and the action is unknown', async () => {
        expect(fullPermissionMap['admin:db:reset_finances']).toBeUndefined();
        h.user = member(['admin:data:purge', 'admin:config:roles']);
        expect((await dispatch('admin:db:reset_finances', {})).statusCode).not.toBe(200);
    });

    it('finance_my needs no finance:view, and its subject is the session, never the request', async () => {
        h.user = member([]);
        const res = await read({ target: 'state', subset: 'finance_my', id: '12' });
        expect(res.statusCode).toBe(200);
        const [args] = called('getMyMoney');
        expect(args[0]).toBe(ORG);
        expect((args[1] as { id: number }).id).toBe(6);
    });

    it.each([
        ['finance_member', 'finance:approve', { id: '12' }],
        ['finance_books', 'finance:manage', {}],
        ['finances_ready', 'finance:manage', {}],
        ['finance_position', 'finance:view', {}],
        ['finance_ledger', 'finance:view', {}],
        ['finance_checks', 'finance:view', {}],
        ['finance_statement_detail', 'finance:view', { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }],
        ['finance_alt_entries', 'finance:view', { handle: 'LYRAR_BANK' }],
    ] as const)('%s sits on %s, is Client-denied and Finances-gated', async (subset, perm, extra) => {
        expect(SUBSET_REQUIRED_PERMISSION[subset]).toBe(perm);
        h.user = member(['finance:view', 'finance:deposit'].filter((p) => p !== perm));
        if (perm !== 'finance:view') expect((await read({ target: 'state', subset, ...extra })).statusCode).toBe(403);
        h.user = client(ALL_FINANCE);
        expect((await read({ target: 'state', subset, ...extra })).statusCode).toBe(403);
        h.user = member(ALL_FINANCE);
        h.modules = { finances: false };
        expect((await read({ target: 'state', subset, ...extra })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
        h.modules = {};
        expect((await read({ target: 'state', subset, ...extra })).statusCode).toBe(200);
    });

    it.each([
        ['finance_checks', {}],
        ['finance_statement_detail', { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }],
        ['finance_alt_entries', { handle: 'LYRAR_BANK' }],
    ] as const)('%s is refused without finance:view, with nothing read', async (subset, extra) => {
        h.user = member(['finance:deposit']);
        expect((await read({ target: 'state', subset, ...extra })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
        h.user = member(['finance:view']);
        expect((await read({ target: 'state', subset, ...extra })).statusCode).toBe(200);
    });

    it('One statement by id; read in the org, the id case-folded', async () => {
        h.user = member(['finance:view']);
        const res = await read({ target: 'state', subset: 'finance_statement_detail', id: 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC' });
        expect(res.statusCode).toBe(200);
        expect(called('getStatement')).toEqual([[ORG, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc']]);
        expect((await read({ target: 'state', subset: 'finance_statement_detail', id: '12' })).statusCode).toBe(400);
    });

    it('One alt\'s booked entries; read in the org by its handle; a handle out of shape is a 400, an alt nobody names ONE 404', async () => {
        h.user = member(['finance:view']);
        const res = await read({ target: 'state', subset: 'finance_alt_entries', handle: 'LYRAR_BANK' });
        expect(res.statusCode).toBe(200);
        expect(called('getAltEntryCount')).toEqual([[ORG, 'LYRAR_BANK']]);
        expect((await read({ target: 'state', subset: 'finance_alt_entries', handle: "a'b%" })).statusCode).toBe(400);
        expect((await read({ target: 'state', subset: 'finance_alt_entries' })).statusCode).toBe(400);
    });

    it('finance_my: a Client is refused and Finances off refuses it, with nothing read', async () => {
        h.user = client(ALL_FINANCE);
        expect((await read({ target: 'state', subset: 'finance_my' })).statusCode).toBe(403);
        h.user = member([]);
        h.modules = { finances: false };
        expect((await read({ target: 'state', subset: 'finance_my' })).statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });
});
