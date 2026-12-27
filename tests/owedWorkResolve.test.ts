import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The six owed-work pairs, the five in api/actions
// =============================================================================
// 29b: "a task is not a message". An action row written without its resolve
// path is a permanent, undeletable badge item, so a create and its resolve
// are ONE change and this file pins them as a PAIR.
//
//   • the create site carries kind:'action' + a subject (source, sourceId) and
//     a GENERIC body — the group is not who typed the amount / memo / quantity
//     / reason / statement, so none of it fans out.
//   • EVERY completing handler calls resolveNotifications with the
//     SAME source/sourceId, scope 'group', and a user resolver.
//   • a resolve failure never fails the mutation — the ledger / queue /
//     appeal already moved, so the handler catches and logs.
//   • the party notices that stay fyi still carry category + subject + link
//     so they group and deep-link, and every sendPushToUsers now threads the
//     org (the wrapper refuses an unscoped fan-out).
//
// The db layer is mocked at the barrel the handlers import (`../lib/db.js`), the
// way tests/orgBanActions.test.ts and tests/craftingRequestDiscord.test.ts do;
// notify / resolveNotifications are mocked at `../lib/db/notifications.js`,
// which the handlers import DIRECTLY so a barrel mock can never hide the call.

const h = vi.hoisted(() => ({
    calls: [] as Array<{ fn: string; args: unknown[] }>,
    pushPerm: [] as Array<{ permission: string; payload: any; organizationId: unknown }>,
    pushUsers: [] as Array<{ userIds: number[]; payload: any; organizationId: unknown }>,
    notifies: [] as any[],
    resolves: [] as any[],
    resolveThrows: false,
    approveOk: true,
    rejectOk: true,
    fulfilOk: true,
    /** What the three warehouse exits report: `false` = the status-guarded UPDATE matched no row. */
    warehouseOk: true,
    ledgerEntry: null as any,
    /** The settled-op pair — what the desk handlers hand lib/db/settlement.ts. */
    owedResolves: [] as unknown[][],
}));

const record = (fn: string) => (...args: unknown[]) => { h.calls.push({ fn, args }); };

vi.mock('../lib/db/notifications.js', () => ({
    notify: vi.fn(async (input: unknown) => { h.notifies.push(input); return { recipientIds: [7, 8], notificationIds: [1, 2] }; }),
    resolveNotifications: vi.fn(async (input: unknown) => {
        h.resolves.push(input);
        if (h.resolveThrows) throw new Error('resolve blew up');
        return 2;
    }),
    createNotification: vi.fn(async () => null),
}));

vi.mock('../lib/push.js', () => ({
    sendPushToPermission: vi.fn(async (permission: string, payload: unknown, organizationId: unknown) => {
        h.pushPerm.push({ permission, payload, organizationId });
    }),
    sendPushToUsers: vi.fn(async (userIds: number[], payload: unknown, organizationId: unknown) => {
        h.pushUsers.push({ userIds, payload, organizationId });
    }),
}));

vi.mock('../lib/audit.js', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
// The handlers import the settlement's owed-work resolver directly (never via the barrel).
vi.mock('../lib/db/settlement.js', () => ({
    resolvePayoutsOwedIfDone: vi.fn(async (...args: unknown[]) => { h.owedResolves.push(args); }),
    getSettlementPreview: vi.fn(async () => null),
    settleOperation: vi.fn(async () => null),
    PAYOUTS_OWED_TYPE: 'finance_payouts_owed',
}));
vi.mock('../lib/discord.js', () => ({ sendDiscordChannelMessage: vi.fn(async () => 'msg') }));

// The suspension gates and the sanctionId answers (lib/db/sanctions.ts) are proved in their own tests
// (tests/suspensionGates.test.ts, tests/sanctionTrackerOneList.test.ts); here they pass.
vi.mock('../lib/db/sanctions.js', () => ({
    assertNotSuspended: async () => undefined, assertIssuanceNotSuspended: async () => undefined,
    assertListingReopenNotSuspended: async () => undefined, assertSanctionAnswerable: async () => ({ id: 'sanction-1' }),
    answerSanctionAction: async () => undefined, answerMatchingSanctions: async () => 0,
}));
vi.mock('../lib/db.js', () => ({
    // --- finances ---
    submitDeposit: vi.fn(async () => ({ id: 'e-1', entryType: 'deposit', amount: 5000, createdByUserId: 5 })),
    submitWithdrawal: vi.fn(async () => ({ id: 'e-2', entryType: 'withdrawal', amount: -900, createdByUserId: 5 })),
    approveLedgerEntry: vi.fn(async () => h.approveOk),
    rejectLedgerEntry: vi.fn(async () => h.rejectOk),
    withdrawOwnLedgerEntry: vi.fn(async (_org: string, _member: number, id: unknown) => String(id).toLowerCase()),
    getLedgerEntry: vi.fn(async () => h.ledgerEntry),
    createNotification: vi.fn(async (...args: unknown[]) => { record('barrel.createNotification')(...args); return null; }),
    // --- quartermaster ---
    requestIssuance: vi.fn(async () => ({ id: 31, inventory: { catalog: { name: 'P4-AR Rifle' } } })),
    fulfilIssuance: vi.fn(async () => h.fulfilOk),
    listIssuances: vi.fn(async () => [{ id: 31, issuedToUserId: 9, quantity: 2, inventory: { catalog: { name: 'P4-AR Rifle' } } }]),
    // The fulfilled notice reads its issuance BY ID.
    getQmIssuance: vi.fn(async () => ({ id: 31, issuedToUserId: 9, quantity: 2, inventory: { catalog: { name: 'P4-AR Rifle' } } })),
    issueDirect: vi.fn(async () => 32),
    issueDirectBulk: vi.fn(async () => [33, 34]),
    // --- warehouse ---
    createWithdrawalRequest: vi.fn(async () => ({ id: 'wr-1', requestedByUserId: 5 })),
    // The three exits report whether a row moved; approve and deny answer the decision (whom to tell, how much).
    approveWithdrawalRequest: vi.fn(async (...args: unknown[]) => { record('approveWithdrawalRequest')(...args); return h.warehouseOk ? { applied: true, requestedByUserId: 5, requested: 40, approved: 40 } : { applied: false }; }),
    denyWithdrawalRequest: vi.fn(async (...args: unknown[]) => { record('denyWithdrawalRequest')(...args); return h.warehouseOk ? { applied: true, requestedByUserId: 5, requested: 40, approved: 0 } : { applied: false }; }),
    cancelWithdrawalRequest: vi.fn(async (...args: unknown[]) => { record('cancelWithdrawalRequest')(...args); return h.warehouseOk; }),
    fulfilWithdrawalRequest: vi.fn(async () => 'mv-1'),
    listWithdrawalRequests: vi.fn(async () => [{ id: 'wr-1', requestedByUserId: 5, requestedQuantity: 40 }]),
    // The fulfilled push reads its request BY ID.
    getWithdrawalRequester: vi.fn(async () => ({ requestedByUserId: 5, quantity: 40 })),
    // --- blueprints ---
    createBlueprintRequest: vi.fn(async () => ({ id: 42, requesterId: 99, crafterId: null, itemName: 'Ballista', quantity: 1, offerPriceUec: 0, materialsNote: 'SECRET-NOTE' })),
    getCraftNotifyIds: vi.fn(async () => [7, 8]),
    claimBlueprintRequest: vi.fn(async () => ({ id: 42, requesterId: 99, crafterId: 7, itemName: 'Ballista' })),
    releaseBlueprintRequest: vi.fn(async () => ({ id: 42, requesterId: 99, crafterId: null, itemName: 'Ballista', releasedCrafterId: 7 })),
    markBlueprintRequestReady: vi.fn(async () => ({ id: 42, requesterId: 99, crafterId: 7, itemName: 'Ballista' })),
    markBlueprintRequestDelivered: vi.fn(async () => ({ id: 42, requesterId: 99, crafterId: 7, itemName: 'Ballista' })),
    confirmBlueprintRequestReceived: vi.fn(async () => ({ id: 42, requesterId: 99, crafterId: 7, itemName: 'Ballista' })),
    cancelBlueprintRequest: vi.fn(async () => ({ id: 42, requesterId: 99, crafterId: 7, itemName: 'Ballista' })),
    isClientCaller: vi.fn(async () => false),
    supabase: { from: () => ({ select: () => ({ eq: () => ({ in: async () => ({ data: [], error: null }) }) }) }) },
}));

const { financesActions } = await import('../api/actions/finances');
const { quartermasterActions } = await import('../api/actions/quartermaster');
const { warehouseActions } = await import('../api/actions/warehouse');
const { blueprintActions } = await import('../api/actions/blueprints');
// The mocked barrel, for one-shot rejections (`mockRejectedValueOnce`).
const db = await import('../lib/db.js');

const ORG = 'org-1';
const ACTOR = 3;
/** The member who submits a deposit / withdrawal / issuance / stock request in the create cases. */
const SUBMITTER = 5;
const act = <T,>(actions: T, name: keyof T & string) => actions[name] as unknown as (p: unknown) => Promise<unknown>;

/** The shape every completing handler must send: same subject, group scope, a user resolver. */
const groupResolveBy = (source: string, sourceId: string, userId: number) => ({
    organizationId: ORG, source, sourceId, resolvedBy: { by: 'user', userId }, scope: 'group',
});

beforeEach(() => {
    h.calls = [];
    h.pushPerm = [];
    h.pushUsers = [];
    h.notifies = [];
    h.resolves = [];
    h.resolveThrows = false;
    h.approveOk = true;
    h.rejectOk = true;
    h.fulfilOk = true;
    h.warehouseOk = true;
    h.ledgerEntry = { id: 'e-1', entryType: 'deposit', amount: 5000, createdByUserId: 5, counterpartyUserId: null };
    h.owedResolves = [];
});

// -----------------------------------------------------------------------------
// finances: submit_deposit / submit_withdrawal ↔ approve_entry / reject_entry
// -----------------------------------------------------------------------------
describe('holds', () => {
    it('submit_deposit tells finance:approve holders with an ACTION on finance:<entry id> and no amount or memo', async () => {
        await act(financesActions, 'finance:submit_deposit')({ organizationId: ORG, userId: 5, accountId: 1, amount: 5000, memo: 'PAYCHECK-MEMO' });
        expect(h.pushPerm).toHaveLength(1);
        const { permission, payload, organizationId } = h.pushPerm[0];
        expect(permission).toBe('finance:approve');
        expect(organizationId).toBe(ORG);
        expect(payload.notice).toEqual({ kind: 'action', category: 'work', source: 'finance', sourceId: 'e-1', link: '?view=finances&page=desk', excludeUserIds: [SUBMITTER] });
        expect(payload.body).toBe('A deposit is awaiting confirmation.');
        expect(JSON.stringify(payload)).not.toContain('5,000');
        expect(JSON.stringify(payload)).not.toContain('5000');
        expect(JSON.stringify(payload)).not.toContain('PAYCHECK-MEMO');
    });

    it('submit_withdrawal is an action on finance:<entry id> with no amount or reason', async () => {
        await act(financesActions, 'finance:submit_withdrawal')({ organizationId: ORG, userId: 5, accountId: 1, amount: 900, reason: 'SECRET-REASON' });
        const { payload } = h.pushPerm[0];
        expect(payload.notice).toEqual({ kind: 'action', category: 'work', source: 'finance', sourceId: 'e-2', link: '?view=finances&page=desk', excludeUserIds: [SUBMITTER] });
        expect(payload.body).toBe('A withdrawal is awaiting approval.');
        expect(JSON.stringify(payload)).not.toContain('900');
        expect(JSON.stringify(payload)).not.toContain('SECRET-REASON');
    });

    it('approve_entry resolves the SAME subject for the whole group, by the approver', async () => {
        await act(financesActions, 'finance:approve_entry')({ organizationId: ORG, userId: ACTOR, entryId: 'e-1' });
        expect(h.resolves).toEqual([groupResolveBy('finance', 'e-1', ACTOR)]);
    });

    it('reject_entry resolves it too — either verdict is the work done', async () => {
        await act(financesActions, 'finance:reject_entry')({ organizationId: ORG, userId: ACTOR, entryId: 'e-1', reason: 'no' });
        expect(h.resolves).toEqual([groupResolveBy('finance', 'e-1', ACTOR)]);
    });

    it('withdraw_entry resolves it too, and tells nobody it was declined', async () => {
        // By the row's own id, whatever case it was sent in: a notice's source id is matched exactly.
        await act(financesActions, 'finance:withdraw_entry')({ organizationId: ORG, userId: SUBMITTER, entryId: 'E-1' });
        expect(h.resolves).toEqual([groupResolveBy('finance', 'e-1', SUBMITTER)]);
        expect(h.calls.filter((c) => c.fn === 'barrel.createNotification')).toEqual([]);
        expect(h.pushPerm).toEqual([]);
    });

    it('does not resolve when the ledger refused the transition (nothing was done)', async () => {
        h.approveOk = false;
        await act(financesActions, 'finance:approve_entry')({ organizationId: ORG, userId: ACTOR, entryId: 'e-1' });
        expect(h.resolves).toHaveLength(0);
    });

    it('a resolve failure does not fail the approval', async () => {
        h.resolveThrows = true;
        await expect(act(financesActions, 'finance:approve_entry')({ organizationId: ORG, userId: ACTOR, entryId: 'e-1' }))
            .resolves.toEqual({ applied: true });
        expect(h.resolves).toHaveLength(1);
    });

    it.each([
        ['finance:approve_entry', 'approveLedgerEntry'],
        ['finance:reject_entry', 'rejectLedgerEntry'],
        ['finance:withdraw_entry', 'withdrawOwnLedgerEntry'],
    ] as const)('%s rejects and does NOT resolve when the ledger call throws (the write comes first)', async (action, dbFn) => {
        vi.mocked(db[dbFn]).mockRejectedValueOnce(new Error('Entry not found.'));
        await expect(act(financesActions, action)({ organizationId: ORG, userId: ACTOR, entryId: 'e-1', reason: 'no' }))
            .rejects.toThrow('Entry not found.');
        expect(h.resolves).toHaveLength(0);
    });

    it('the create subject and the resolve subject are the same string', async () => {
        await act(financesActions, 'finance:submit_deposit')({ organizationId: ORG, userId: 5, accountId: 1, amount: 1, memo: 'm' });
        await act(financesActions, 'finance:approve_entry')({ organizationId: ORG, userId: ACTOR, entryId: 'e-1' });
        expect(h.resolves[0].source).toBe(h.pushPerm[0].payload.notice.source);
        expect(h.resolves[0].sourceId).toBe(h.pushPerm[0].payload.notice.sourceId);
    });

    // The settlement's "payouts are owed" action (lib/db/settlement.ts writes it on the subject
    // operation:<op uuid>) is resolved from THESE two handlers: the settled payout's source id
    // is the op, and the resolver counts what is still pending. Either verdict counts.
    it.each([
        ['finance:approve_entry'],
        ['finance:reject_entry'],
    ] as const)("%s on a settled operation's payout hands the op to the payouts-owed resolver", async (action) => {
        h.ledgerEntry = { id: 'e-9', entryType: 'payout', amount: -300, createdByUserId: 3, counterpartyUserId: 9, source: 'operation', sourceId: 'op-uuid-1' };
        await act(financesActions, action)({ organizationId: ORG, userId: ACTOR, entryId: 'e-9', reason: 'no' });
        expect(h.owedResolves).toEqual([[ORG, 'op-uuid-1', { by: 'user', userId: ACTOR }]]);
    });

    it.each([
        ['a hand-written deposit', { id: 'e-1', entryType: 'deposit', amount: 5, createdByUserId: 5, counterpartyUserId: null, source: null, sourceId: null }],
        ["a module's payout that is not an operation's", { id: 'e-2', entryType: 'payout', amount: -5, createdByUserId: 5, counterpartyUserId: 9, source: 'fleet', sourceId: 'repair:1' }],
        ["an operation's cost line (not a payout)", { id: 'e-3', entryType: 'withdrawal', amount: -5, createdByUserId: 5, counterpartyUserId: null, source: 'operation', sourceId: 'op-uuid-1' }],
    ])('%s never reaches the payouts-owed resolver', async (_l, entry) => {
        h.ledgerEntry = entry;
        await act(financesActions, 'finance:approve_entry')({ organizationId: ORG, userId: ACTOR, entryId: entry.id });
        await act(financesActions, 'finance:reject_entry')({ organizationId: ORG, userId: ACTOR, entryId: entry.id });
        expect(h.owedResolves).toEqual([]);
    });

    it('the payouts-owed resolver is not asked when the ledger refused the verdict', async () => {
        h.approveOk = false;
        h.ledgerEntry = { id: 'e-9', entryType: 'payout', amount: -300, createdByUserId: 3, counterpartyUserId: 9, source: 'operation', sourceId: 'op-uuid-1' };
        await act(financesActions, 'finance:approve_entry')({ organizationId: ORG, userId: ACTOR, entryId: 'e-9' });
        expect(h.owedResolves).toEqual([]);
    });

    it("the submitter's own confirmed / rejected notices stay fyi, about_me, on the same subject", async () => {
        await act(financesActions, 'finance:approve_entry')({ organizationId: ORG, userId: ACTOR, entryId: 'e-1' });
        await act(financesActions, 'finance:reject_entry')({ organizationId: ORG, userId: ACTOR, entryId: 'e-1' });
        const own = h.calls.filter(c => c.fn === 'barrel.createNotification');
        expect(own).toHaveLength(2);
        for (const c of own) {
            const [org, uid, input] = c.args as [string, number, Record<string, unknown>];
            expect(org).toBe(ORG);
            expect(uid).toBe(5);
            expect(input).toMatchObject({ category: 'about_me', source: 'finance', sourceId: 'e-1', link: '?view=finances&page=money' });
            expect(input.kind).toBeUndefined();
        }
    });
});

// -----------------------------------------------------------------------------
// quartermaster: request_issuance ↔ fulfil_issuance
// -----------------------------------------------------------------------------
describe('holds', () => {
    it('request_issuance tells qm:manage holders with an ACTION on qm:<issuance id> and no quantity or item name', async () => {
        await act(quartermasterActions, 'qm:request_issuance')({ organizationId: ORG, userId: 5, inventoryId: 1, quantity: 2 });
        expect(h.pushPerm).toHaveLength(1);
        const { permission, payload, organizationId } = h.pushPerm[0];
        expect(permission).toBe('qm:manage');
        expect(organizationId).toBe(ORG);
        expect(payload.notice).toEqual({ kind: 'action', category: 'work', source: 'qm', sourceId: '31', link: 'quartermaster-requests', excludeUserIds: [SUBMITTER] });
        expect(payload.body).toBe('A kit issuance has been requested.');
        expect(payload.body).not.toContain('P4-AR');
        expect(payload.body).not.toContain('2×');
    });

    it('fulfil_issuance resolves qm:<issuance id> for the whole group, by the fulfilling manager', async () => {
        await act(quartermasterActions, 'qm:fulfil_issuance')({ organizationId: ORG, userId: ACTOR, issuanceId: 31 });
        expect(h.resolves).toEqual([groupResolveBy('qm', '31', ACTOR)]);
    });

    it('does not resolve when the issuance was not in `requested`', async () => {
        h.fulfilOk = false;
        await act(quartermasterActions, 'qm:fulfil_issuance')({ organizationId: ORG, userId: ACTOR, issuanceId: 31 });
        expect(h.resolves).toHaveLength(0);
    });

    it('a resolve failure does not fail the fulfilment', async () => {
        h.resolveThrows = true;
        await expect(act(quartermasterActions, 'qm:fulfil_issuance')({ organizationId: ORG, userId: ACTOR, issuanceId: 31 }))
            .resolves.toEqual({ applied: true });
    });

    it('fulfil_issuance rejects and does NOT resolve when the db call throws (the write comes first)', async () => {
        vi.mocked(db.fulfilIssuance).mockRejectedValueOnce(new Error('Issuance not found.'));
        await expect(act(quartermasterActions, 'qm:fulfil_issuance')({ organizationId: ORG, userId: ACTOR, issuanceId: 31 }))
            .rejects.toThrow('Issuance not found.');
        expect(h.resolves).toHaveLength(0);
    });

    it("the recipient's own fulfilled notice stays fyi, about_me, on the same subject (and may keep its item name)", async () => {
        await act(quartermasterActions, 'qm:fulfil_issuance')({ organizationId: ORG, userId: ACTOR, issuanceId: 31 });
        const own = h.calls.find(c => c.fn === 'barrel.createNotification');
        expect(own).toBeTruthy();
        const [org, uid, input] = own!.args as [string, number, Record<string, unknown>];
        expect(org).toBe(ORG);
        expect(uid).toBe(9);
        expect(input).toMatchObject({ category: 'about_me', source: 'qm', sourceId: '31', link: 'quartermaster-record' });
        expect(input.kind).toBeUndefined();
    });

    it('issue_direct / issue_bulk personal notices carry category + subject', async () => {
        await act(quartermasterActions, 'qm:issue_direct')({ organizationId: ORG, userId: ACTOR, inventoryId: 1, issuedToUserId: 9, quantity: 1 });
        await act(quartermasterActions, 'qm:issue_bulk')({ organizationId: ORG, userId: ACTOR, issuedToUserId: 9, lines: [{ inventoryId: 1, quantity: 1 }] });
        const inputs = h.calls.filter(c => c.fn === 'barrel.createNotification').map(c => c.args[2] as Record<string, unknown>);
        expect(inputs).toHaveLength(2);
        expect(inputs[0]).toMatchObject({ category: 'about_me', source: 'qm', sourceId: '32' });
        expect(inputs[1]).toMatchObject({ category: 'about_me', source: 'qm', sourceId: '33' });
    });
});

// -----------------------------------------------------------------------------
// warehouse: request_withdrawal ↔ approve / deny / cancel
// -----------------------------------------------------------------------------
describe('holds', () => {
    it('request_withdrawal tells warehouse:manage holders with an ACTION on warehouse:<request id> and no quantity or reason', async () => {
        await act(warehouseActions, 'warehouse:request_withdrawal')({ organizationId: ORG, userId: 5, stockId: 1, requestedQuantity: 40, reasonCategory: 'operation', reasonNotes: 'SECRET-NOTES' });
        const { permission, payload, organizationId } = h.pushPerm[0];
        expect(permission).toBe('warehouse:manage');
        expect(organizationId).toBe(ORG);
        expect(payload.notice).toEqual({ kind: 'action', category: 'work', source: 'warehouse', sourceId: 'wr-1', link: 'warehouse', excludeUserIds: [SUBMITTER], room: { group: 'warehouse:manage' } });
        expect(payload.body).toBe('A stock withdrawal has been requested.');
        expect(JSON.stringify(payload)).not.toContain('40');
        expect(JSON.stringify(payload)).not.toContain('operation');
        expect(JSON.stringify(payload)).not.toContain('SECRET-NOTES');
    });

    const WAREHOUSE_EXITS: Array<[string, 'approveWithdrawalRequest' | 'denyWithdrawalRequest' | 'cancelWithdrawalRequest']> = [
        ['warehouse:approve_withdrawal', 'approveWithdrawalRequest'],
        ['warehouse:deny_withdrawal', 'denyWithdrawalRequest'],
        ['warehouse:cancel_withdrawal', 'cancelWithdrawalRequest'],
    ];

    it.each(WAREHOUSE_EXITS)('%s resolves warehouse:<request id> for the whole group when the db reports a row moved', async (action, dbFn) => {
        await expect(act(warehouseActions, action as keyof typeof warehouseActions)({ organizationId: ORG, userId: ACTOR, requestId: 'wr-1' }))
            .resolves.toEqual({ applied: true });
        expect(h.calls.map(c => c.fn)).toContain(dbFn);
        expect(h.resolves).toEqual([groupResolveBy('warehouse', 'wr-1', ACTOR)]);
    });

    // THE GATE. The three db exits are status-guarded UPDATEs: a foreign, unknown
    // or already-moved request id matches zero rows and reports `false` — it does
    // not throw. Before the gate the handler resolved anyway, so a Member
    // (`warehouse:list_withdrawals` lists every pending id; the cancel action is
    // seeded to `warehouse:request`) could clear every manager's owed-work row for
    // ANOTHER member's still-pending request with two permitted calls, no audit,
    // and no recreate path. Nothing done ⇒ nothing resolved.
    it.each(WAREHOUSE_EXITS)('%s does NOT resolve when the db matched no row (foreign / unknown / already-moved id)', async (action, dbFn) => {
        h.warehouseOk = false;
        await expect(act(warehouseActions, action as keyof typeof warehouseActions)({ organizationId: ORG, userId: ACTOR, requestId: 'wr-1' }))
            .resolves.toEqual({ applied: false });
        expect(h.calls.map(c => c.fn)).toContain(dbFn);
        expect(h.resolves).toHaveLength(0);
    });

    // ORDER. The resolve reads the db result, so it cannot run before the write
    // — and a write that REJECTS (SecurityDenial for a foreign org, a transport
    // fault) surfaces to the caller and resolves nothing.
    it.each(WAREHOUSE_EXITS)('%s rejects and does NOT resolve when the db call throws', async (action, dbFn) => {
        vi.mocked(db[dbFn]).mockRejectedValueOnce(new Error('denied'));
        await expect(act(warehouseActions, action as keyof typeof warehouseActions)({ organizationId: ORG, userId: ACTOR, requestId: 'wr-1' }))
            .rejects.toThrow('denied');
        expect(h.resolves).toHaveLength(0);
    });

    // warehouse_fulfil_request also fulfils a PENDING request, skipping approve — so fulfil resolves the group too (a
    // no-op after an approve), or the managers' rows stay open for good.
    it('fulfil resolves the group too — the SQL fulfils a pending request, skipping approve', async () => {
        await act(warehouseActions, 'warehouse:fulfil_withdrawal')({ organizationId: ORG, userId: ACTOR, requestId: 'wr-1' });
        expect(h.resolves).toHaveLength(1);
    });

    it('a resolve failure does not fail the approval', async () => {
        h.resolveThrows = true;
        await expect(act(warehouseActions, 'warehouse:approve_withdrawal')({ organizationId: ORG, userId: ACTOR, requestId: 'wr-1' }))
            .resolves.toEqual({ applied: true });
        expect(h.resolves).toHaveLength(1);
    });

    it("the requester's fulfilled push threads the org and is fyi about_me on the same subject", async () => {
        await act(warehouseActions, 'warehouse:fulfil_withdrawal')({ organizationId: ORG, userId: ACTOR, requestId: 'wr-1' });
        expect(h.pushUsers).toHaveLength(1);
        const { userIds, payload, organizationId } = h.pushUsers[0];
        expect(userIds).toEqual([5]);
        expect(organizationId).toBe(ORG);
        expect(payload.notice).toEqual({ category: 'about_me', source: 'warehouse', sourceId: 'wr-1', link: 'warehouse' });
        expect(payload.notice.kind).toBeUndefined();
    });
});

// -----------------------------------------------------------------------------
// ban:submit_appeal's owed row, resolved by ban:decide_appeal, hr:refer_ban_appeal (raised again for the desk) and
// ban:lift, is pinned over the row-store fake in tests/banAppealCase.test.ts.
// -----------------------------------------------------------------------------

// -----------------------------------------------------------------------------
// blueprints: create_request ↔ claim_request / cancel_request
// -----------------------------------------------------------------------------
describe('holds', () => {
    const create = () => act(blueprintActions, 'blueprint:create_request')({ organizationId: ORG, userId: 99, itemName: 'Ballista', quantity: 1, materialsNote: 'SECRET-NOTE' });

    it('create_request is ONE notify to every crafter: an ACTION on blueprint:<request id>, generic body', async () => {
        await create();
        expect(h.notifies).toHaveLength(1);
        expect(h.notifies[0]).toMatchObject({
            organizationId: ORG,
            to: { users: [7, 8] },
            kind: 'action', category: 'work', source: 'blueprint', sourceId: '42',
            type: 'request', link: '?view=blueprints&request=42', metadata: { blueprintRequestId: 42 },
        });
        const flat = JSON.stringify(h.notifies[0]);
        expect(flat).not.toContain('Ballista');
        expect(flat).not.toContain('SECRET-NOTE');
    });

    it.each(['blueprint:claim_request', 'blueprint:cancel_request'])('%s resolves blueprint:<request id> for the whole group', async (action) => {
        await act(blueprintActions, action as keyof typeof blueprintActions)({ organizationId: ORG, userId: 7, requestId: 42, user: { permissions: ['blueprint:craft', 'blueprint:request'] } });
        expect(h.resolves).toEqual([groupResolveBy('blueprint', '42', 7)]);
    });

    it.each(['blueprint:release_request', 'blueprint:mark_ready', 'blueprint:mark_delivered', 'blueprint:confirm_received'])('%s does not resolve (a release owes the board again, below; it never resolves it)', async (action) => {
        await act(blueprintActions, action as keyof typeof blueprintActions)({ organizationId: ORG, userId: 7, requestId: 42, user: { permissions: ['blueprint:craft'] } });
        expect(h.resolves).toHaveLength(0);
    });

    it('a release owes the open board to the crafters again, on the same subject, never to the requester nor the releaser', async () => {
        h.notifies = [];
        await act(blueprintActions, 'blueprint:release_request')({ organizationId: ORG, userId: 7, requestId: 42, user: { permissions: ['blueprint:craft'] } });
        const owed = h.notifies.filter((n) => n.kind === 'action');
        expect(owed).toEqual([expect.objectContaining({ organizationId: ORG, to: { users: [8] }, source: 'blueprint', sourceId: '42', type: 'request', category: 'work' })]);
        // The same subject the create writes, so the claim and the cancel (scope group, above) resolve it.
        h.notifies = [];
        await act(blueprintActions, 'blueprint:create_request')({ organizationId: ORG, userId: 99, itemName: 'Ballista', quantity: 1 });
        const created = h.notifies.find((n) => n.kind === 'action');
        expect({ source: created.source, type: created.type, title: created.title, link: created.link })
            .toEqual({ source: owed[0].source, type: owed[0].type, title: owed[0].title, link: owed[0].link });
    });

    it('a resolve failure does not fail the claim', async () => {
        h.resolveThrows = true;
        await expect(act(blueprintActions, 'blueprint:claim_request')({ organizationId: ORG, userId: 7, requestId: 42 }))
            .resolves.toMatchObject({ id: 42 });
    });

    it('party notices are ONE org-threaded sendPushToUsers, fyi on the subject, with the category the site says', async () => {
        // A third party cancels: BOTH the requester and the crafter are told, in one call.
        await act(blueprintActions, 'blueprint:cancel_request')({ organizationId: ORG, userId: ACTOR, requestId: 42, user: { permissions: ['blueprint:manage'] } });
        expect(h.pushUsers).toHaveLength(1);
        const { userIds, payload, organizationId } = h.pushUsers[0];
        expect([...userIds].sort()).toEqual([7, 99]);
        expect(organizationId).toBe(ORG);
        expect(payload.notice).toEqual({ category: 'work', source: 'blueprint', sourceId: '42', link: 'blueprints' });
        expect(payload.notice.kind).toBeUndefined();
    });

    it('claim / release / ready are about_me; delivered / received / cancelled are work', async () => {
        const cases: Array<[string, string]> = [
            ['blueprint:claim_request', 'about_me'],
            ['blueprint:release_request', 'about_me'],
            ['blueprint:mark_ready', 'about_me'],
            ['blueprint:mark_delivered', 'work'],
            ['blueprint:confirm_received', 'work'],
            ['blueprint:cancel_request', 'work'],
        ];
        for (const [action, category] of cases) {
            h.pushUsers = [];
            await act(blueprintActions, action as keyof typeof blueprintActions)({ organizationId: ORG, userId: 7, requestId: 42, user: { permissions: ['blueprint:craft', 'blueprint:request'] } });
            expect(h.pushUsers, action).toHaveLength(1);
            expect(h.pushUsers[0].payload.notice.category, action).toBe(category);
        }
    });

    it('the actor is never a party target', async () => {
        await act(blueprintActions, 'blueprint:claim_request')({ organizationId: ORG, userId: 7, requestId: 42 });
        expect(h.pushUsers[0].userIds).toEqual([99]);
    });
});

// -----------------------------------------------------------------------------
// The submitter is not owed their own submission
// -----------------------------------------------------------------------------
// 29b: an action is owed by a DIFFERENT person. Self-approval is refused on every one
// of these queues, so a submitter who ALSO holds the approver permission must not see
// "N people can do this · nobody has" for their own entry in Action required. The
// four permission-audience creates carry `excludeUserIds: [submitter]`, which the
// push wrapper lifts into notify() and notify() applies AFTER audience resolution.
// Their audiences are explicit id lists the db helper already builds without the
// actor (getCraftNotifyIds drops the requester; a banned member is no reviewer).
describe('the submitting actor is excluded from the group action audience', () => {
    it.each([
        ['finance:submit_deposit', () => act(financesActions, 'finance:submit_deposit')({ organizationId: ORG, userId: SUBMITTER, accountId: 1, amount: 1, memo: 'm' })],
        ['finance:submit_withdrawal', () => act(financesActions, 'finance:submit_withdrawal')({ organizationId: ORG, userId: SUBMITTER, accountId: 1, amount: 1, reason: 'r' })],
        ['qm:request_issuance', () => act(quartermasterActions, 'qm:request_issuance')({ organizationId: ORG, userId: SUBMITTER, inventoryId: 1, quantity: 1 })],
        ['warehouse:request_withdrawal', () => act(warehouseActions, 'warehouse:request_withdrawal')({ organizationId: ORG, userId: SUBMITTER, stockId: 1, requestedQuantity: 1, reasonCategory: 'operation' })],
    ])('%s carries excludeUserIds: [the submitter] on its action notice', async (_name, run) => {
        await run();
        expect(h.pushPerm).toHaveLength(1);
        expect(h.pushPerm[0].payload.notice.kind).toBe('action');
        expect(h.pushPerm[0].payload.notice.excludeUserIds).toEqual([SUBMITTER]);
    });

    it('the exclusion names the ACTOR of the call, not a fixed id', async () => {
        await act(financesActions, 'finance:submit_deposit')({ organizationId: ORG, userId: 77, accountId: 1, amount: 1, memo: 'm' });
        expect(h.pushPerm[0].payload.notice.excludeUserIds).toEqual([77]);
    });
});
