import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';
import { jsonbNumeric } from './helpers/jsonbNumeric';

// =============================================================================
// A completed client job's fee on the treasury desk, through the REAL status writer (lib/db/requests.ts
// updateRequestStatus, the path request:complete and request:update_status share) and the REAL spine (lib/db/ledgerSpine.ts
// postLedgerEntry) over the treasury fake, which holds 010's source indexes (23505) and the schema's columns. One
// receivable on the account Accounts & rules names, once; nothing with Finances off, with no account chosen, or on one
// archived since; the figure is never edited after completion (nothing leaves a completed status); another org's account is
// never chosen.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as TreasuryDb }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? () => ({ httpSend: async () => ({ success: true }) })
            : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/push.js', () => ({ sendPushToPermission: vi.fn(async () => undefined), sendPushToStaff: vi.fn(async () => undefined), sendPushToUsers: vi.fn(async () => undefined) }));
vi.mock('../lib/db/notifications.js', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    createNotification: vi.fn(async () => null),
    resolveNotifications: vi.fn(async () => 1),
}));
vi.mock('../lib/db/commsVoice.js', () => ({ closeNetRoom: vi.fn(async () => undefined) }));
vi.mock('../lib/db/requestIntel.js', () => ({ afterRequestMove: vi.fn(async () => undefined), afterRequestRated: vi.fn(async () => undefined) }));

const { makeTreasuryDb } = await import('./fixtures/treasuryLedgerDb');
const { updateRequestStatus } = await import('../lib/db/requests');
const { bookRequestFee, requestFeeStateOf, requestFeeSourceId, REQUEST_FEE_KEEPS_REQUEST_WORDS } = await import('../lib/db/requestFee');
const { deleteServiceRequest } = await import('../lib/db/requests');
const { readServiceFeeAccount, readSummaryBooks, writeServiceFeeAccount, writeSummaryBooks, SERVICE_FEE_ACCOUNT_WORDS } = await import('../lib/db/financeBooks');
const { SecurityDenial } = await import('../lib/errors');
const { withdrawReceivable } = await import('../lib/db/ledgerSpine');
const { ServiceRequestStatus: S } = await import('../types');

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const REQ = '33333333-3333-4333-8333-333333333333';
const RESPONDER = 7;
const CLIENT = 8;
const ACCOUNT = { live: 1, archived: 2, foreign: 3 };

function world(features: unknown = { finances: { enabled: true } }, config: Row | null = { serviceFeeAccountId: ACCOUNT.live }): TreasuryDb {
    return makeTreasuryDb({
        organizations: [
            { id: ORG, name: 'Org', slug: 'org', features },
            { id: OTHER, name: 'Other', slug: 'other', features: { finances: { enabled: true } } },
        ],
        users: [
            { id: RESPONDER, organization_id: ORG, name: 'Responder', deleted_at: null },
            { id: CLIENT, organization_id: ORG, name: 'Client', deleted_at: null },
        ],
        treasury_accounts: [
            { id: ACCOUNT.live, organization_id: ORG, name: 'Contracts', type: 'general', balance_cached: 0, is_active: true },
            { id: ACCOUNT.archived, organization_id: ORG, name: 'Old', type: 'general', balance_cached: 0, is_active: false },
            { id: ACCOUNT.foreign, organization_id: OTHER, name: 'Theirs', type: 'general', balance_cached: 0, is_active: true },
        ],
        settings: config ? [{ organization_id: ORG, key: 'financesConfig', value: config }] : [],
        service_requests: [{ id: REQ, organization_id: ORG, client_id: CLIENT, service_type: 'Rescue', status: S.InProgress, uec_earned: null, queued_reason: null }],
    });
}

const complete = (uecEarned: number, status: string = S.Success) =>
    updateRequestStatus(REQ, status, RESPONDER, undefined, { uecEarned }, undefined, ORG);
const lines = () => h.db.tables.treasury_ledger_entries;

beforeEach(() => { h.db = world(); });

describe('a completed job with aUEC earned books one receivable on the service fee account', () => {
    it('one line: a deposit receivable, category contract, source request:<id>, the client its counterparty', async () => {
        await complete(12_000);
        expect(lines()).toHaveLength(1);
        expect(lines()[0]).toMatchObject({
            organization_id: ORG, account_id: ACCOUNT.live, entry_type: 'deposit', status: 'receivable', amount: 12_000,
            category: 'contract', source: 'request', source_id: requestFeeSourceId(REQ), counterparty_user_id: CLIENT,
            created_by_user_id: RESPONDER,
        });
        expect(await requestFeeStateOf(ORG, REQ)).toBe('booked');
    });

    it('a Failed outcome with a figure books it too; nothing earned books nothing', async () => {
        await complete(500, S.Failed);
        expect(lines()).toHaveLength(1);
        h.db = world();
        await complete(0);
        expect(lines()).toHaveLength(0);
    });

    it('a completion that carries no figure books the one the row already holds', async () => {
        h.db.tables.service_requests[0].uec_earned = 7_500;
        await updateRequestStatus(REQ, S.Success, RESPONDER, undefined, undefined, undefined, ORG);
        expect(lines()).toHaveLength(1);
        expect(lines()[0].amount).toBe(7_500);
    });

    it('a move that is not a completion books nothing', async () => {
        h.db.tables.service_requests[0].status = S.Accepted;
        await updateRequestStatus(REQ, S.InProgress, RESPONDER, undefined, { uecEarned: 9_000 }, undefined, ORG);
        expect(lines()).toHaveLength(0);
    });
});

describe('a fee written off on the desk', () => {
    it('reads written off, never "not booked" or "no account", while the withdrawn line is all the pair holds', async () => {
        await complete(12_000);
        expect(await requestFeeStateOf(ORG, REQ)).toBe('booked');
        await withdrawReceivable(ORG, RESPONDER, String(lines()[0].id), 'Client waived');
        expect(lines()[0].status).toBe('rejected');
        expect(await requestFeeStateOf(ORG, REQ)).toBe('written_off');
        await writeServiceFeeAccount(ORG, null);
        expect(await requestFeeStateOf(ORG, REQ)).toBe('written_off');
    });

    it('a live line on the pair beside a withdrawn one reads booked', async () => {
        await complete(12_000);
        await withdrawReceivable(ORG, RESPONDER, String(lines()[0].id), 'Client waived');
        h.db.tables.treasury_ledger_entries.push({ ...lines()[0], id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001', status: 'receivable' });
        expect(await requestFeeStateOf(ORG, REQ)).toBe('booked');
    });
});

describe('once only, and the figure is never edited after completion', () => {
    it('a second booking for the same request is the spine\'s exists: still one line', async () => {
        await complete(12_000);
        expect(await bookRequestFee({ organizationId: ORG, requestId: REQ, amount: 12_000, actorUserId: RESPONDER, clientUserId: CLIENT })).toBe('exists');
        expect(lines()).toHaveLength(1);
    });

    it('an edited figure after completion is refused (nothing leaves a completed status); the line keeps the first figure', async () => {
        await complete(12_000);
        await expect(updateRequestStatus(REQ, S.Success, RESPONDER, undefined, { uecEarned: 99_000 }, undefined, ORG)).rejects.toThrow();
        await expect(updateRequestStatus(REQ, S.Failed, RESPONDER, undefined, { uecEarned: 99_000 }, undefined, ORG)).rejects.toThrow();
        expect(h.db.tables.service_requests[0].uec_earned).toBe(12_000);
        expect(lines()).toHaveLength(1);
        expect(lines()[0].amount).toBe(12_000);
    });
});

describe('A request whose fee is on the desk is never deleted', () => {
    const requests = () => h.db.tables.service_requests;

    it('a completed job with its fee booked is refused in words (409); the request and the line both stand', async () => {
        await complete(12_000);
        await expect(deleteServiceRequest(REQ, ORG)).rejects.toMatchObject({ message: REQUEST_FEE_KEEPS_REQUEST_WORDS, httpStatus: 409, clientCode: 'REQUEST_FEE_ON_DESK' });
        expect(requests()).toHaveLength(1);
        expect(lines()).toHaveLength(1);
    });

    it('a fee written off on the desk still names the request: refused too', async () => {
        await complete(12_000);
        await withdrawReceivable(ORG, RESPONDER, String(lines()[0].id), 'Client waived');
        await expect(deleteServiceRequest(REQ, ORG)).rejects.toMatchObject({ message: REQUEST_FEE_KEEPS_REQUEST_WORDS });
        expect(requests()).toHaveLength(1);
    });

    it('a completed job with no fee line deletes as before; the fee read failing deletes nothing', async () => {
        await complete(0);
        h.db.fail = (call) => (call.table === 'treasury_ledger_entries' ? { code: 'XX000', message: 'boom' } : null);
        await expect(deleteServiceRequest(REQ, ORG)).rejects.toThrow();
        expect(requests()).toHaveLength(1);
        h.db.fail = () => null;
        await deleteServiceRequest(REQ, ORG);
        expect(requests()).toHaveLength(0);
    });

    it("another org's id with this org's line is the ONE 404, never the fee words", async () => {
        await complete(12_000);
        h.db.tables.service_requests[0].organization_id = OTHER;
        await expect(deleteServiceRequest(REQ, ORG)).rejects.not.toMatchObject({ message: REQUEST_FEE_KEEPS_REQUEST_WORDS });
        expect(requests()).toHaveLength(1);
    });
});

describe('nothing is posted', () => {
    it('while Finances is off (and the detail has nothing to say)', async () => {
        h.db = world({ finances: { enabled: false } });
        await complete(12_000);
        expect(h.db.tables.service_requests[0].status).toBe(S.Success);
        expect(lines()).toHaveLength(0);
        expect(await requestFeeStateOf(ORG, REQ)).toBeNull();
    });

    it('with no service fee account chosen: the request still completes, and the detail says none is chosen', async () => {
        h.db = world(undefined, null);
        await complete(12_000);
        expect(h.db.tables.service_requests[0].status).toBe(S.Success);
        expect(lines()).toHaveLength(0);
        expect(await requestFeeStateOf(ORG, REQ)).toBe('no_account');
    });

    it('on an account archived since it was chosen (checked again at completion), and the detail says the account is why', async () => {
        h.db = world(undefined, { serviceFeeAccountId: ACCOUNT.archived });
        await complete(12_000);
        expect(lines()).toHaveLength(0);
        expect(await requestFeeStateOf(ORG, REQ)).toBe('account_unusable');
        // Completed while Finances was off, then an active account chosen: not booked, the reason being when it completed.
        h.db = world({ finances: { enabled: false } });
        await complete(12_000);
        h.db.tables.organizations[0].features = { finances: { enabled: true } };
        expect(await requestFeeStateOf(ORG, REQ)).toBe('not_booked');
    });

    it('on an account of another org that reached the settings some other way', async () => {
        h.db = world(undefined, { serviceFeeAccountId: ACCOUNT.foreign });
        await complete(12_000);
        expect(lines()).toHaveLength(0);
    });

    it('the booking itself says why: the chosen account is checked again before the spine is asked', async () => {
        for (const accountId of [ACCOUNT.archived, ACCOUNT.foreign]) {
            h.db = world(undefined, { serviceFeeAccountId: accountId });
            expect(await bookRequestFee({ organizationId: ORG, requestId: REQ, amount: 12_000, actorUserId: RESPONDER, clientUserId: CLIENT })).toBe('account_unusable');
        }
        h.db = world(undefined, null);
        expect(await bookRequestFee({ organizationId: ORG, requestId: REQ, amount: 12_000, actorUserId: RESPONDER, clientUserId: CLIENT })).toBe('no_account');
        h.db = world({ finances: { enabled: false } });
        expect(await bookRequestFee({ organizationId: ORG, requestId: REQ, amount: 12_000, actorUserId: RESPONDER, clientUserId: CLIENT })).toBe('finances_off');
        // Finances off is said before the account is looked at: with none chosen too, it is Finances that stops it.
        h.db = world({ finances: { enabled: false } }, null);
        expect(await bookRequestFee({ organizationId: ORG, requestId: REQ, amount: 12_000, actorUserId: RESPONDER, clientUserId: CLIENT })).toBe('finances_off');
        expect(lines()).toHaveLength(0);
    });
});

describe('choosing the service fee account (Accounts & rules)', () => {
    it("another org's account is refused as a cross-org denial; an archived one in words; nothing is written", async () => {
        h.db = world(undefined, null);
        await expect(writeServiceFeeAccount(ORG, ACCOUNT.foreign)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(writeServiceFeeAccount(ORG, 999)).rejects.toBeInstanceOf(SecurityDenial);
        // Words with their status (409), never a bare Error read as a server fault.
        await expect(writeServiceFeeAccount(ORG, ACCOUNT.archived)).rejects.toMatchObject({ message: SERVICE_FEE_ACCOUNT_WORDS.archived, httpStatus: 409, clientCode: 'ACCOUNT_ARCHIVED' });
        expect(await readServiceFeeAccount(ORG)).toBeNull();
    });

    it('an active account of this org is kept, null clears it, and the summary switch beside it survives both ways', async () => {
        h.db = world(undefined, { summaryBooks: true });
        await writeServiceFeeAccount(ORG, ACCOUNT.live);
        expect(await readServiceFeeAccount(ORG)).toBe(ACCOUNT.live);
        expect(await readSummaryBooks(ORG)).toBe(true);
        await writeSummaryBooks(ORG, false);
        expect(await readServiceFeeAccount(ORG)).toBe(ACCOUNT.live);
        await writeServiceFeeAccount(ORG, null);
        expect(await readServiceFeeAccount(ORG)).toBeNull();
    });

    // The two writers of the one blob at once never lose a change; a failed read saves nothing.
    const settingsRow = () => h.db.tables.settings.find((r) => r.organization_id === ORG && r.key === 'financesConfig');
    const landOnce = (value: Row) => {
        let done = false;
        h.db.beforeWrite = (call) => {
            if (done || call.table !== 'settings') return;
            done = true;
            const r = settingsRow();
            if (r) r.value = value;
            else h.db.tables.settings.push({ organization_id: ORG, key: 'financesConfig', value });
        };
    };

    it("the summary switch saved between the fee account save's read and write is kept (the save runs once more)", async () => {
        h.db = world(undefined, { serviceFeeAccountId: ACCOUNT.live, rev: 3 });
        landOnce({ serviceFeeAccountId: ACCOUNT.live, summaryBooks: true, rev: 4 });
        await writeServiceFeeAccount(ORG, null);
        expect(settingsRow()?.value).toEqual({ summaryBooks: true, rev: 5 });
        h.db = world(undefined, null);
        landOnce({ serviceFeeAccountId: ACCOUNT.live, rev: 1 });
        await writeSummaryBooks(ORG, true);
        expect(h.db.tables.settings.filter((r) => r.key === 'financesConfig')).toHaveLength(1);
        expect(settingsRow()?.value).toEqual({ serviceFeeAccountId: ACCOUNT.live, summaryBooks: true, rev: 2 });
    });

    it('a save that loses twice is a 409 in words; a row that cannot be read saves nothing', async () => {
        const { FINANCES_CONFIG_CHANGED_WORDS } = await import('../lib/db/financeBooks');
        h.db = world(undefined, { serviceFeeAccountId: ACCOUNT.live });
        let n = 0;
        h.db.beforeWrite = (call) => { if (call.table === 'settings') { n += 1; const r = settingsRow(); if (r) r.value = { serviceFeeAccountId: ACCOUNT.live, rev: n }; } };
        await expect(writeSummaryBooks(ORG, true)).rejects.toMatchObject({ message: FINANCES_CONFIG_CHANGED_WORDS, httpStatus: 409, clientCode: 'SETTINGS_CHANGED' });
        expect(settingsRow()?.value).toEqual({ serviceFeeAccountId: ACCOUNT.live, rev: 2 });
        h.db = world(undefined, { serviceFeeAccountId: ACCOUNT.live });
        h.db.fail = (call) => (call.table === 'settings' && call.verb === 'select' ? { code: 'PGRST000', message: 'down' } : null);
        await expect(writeSummaryBooks(ORG, true)).rejects.toBeTruthy();
        expect(settingsRow()?.value).toEqual({ serviceFeeAccountId: ACCOUNT.live });
    });

    it('a hand-edited number is compared by the text the database prints for it, so the save lands (never 409 for good)', async () => {
        for (const text of ['2.50', '1e21', '9007199254740993']) {
            h.db = world(undefined, { serviceFeeAccountId: ACCOUNT.live, rev: jsonbNumeric(text) });
            await writeSummaryBooks(ORG, true);
            expect(settingsRow()?.value).toMatchObject({ serviceFeeAccountId: ACCOUNT.live, summaryBooks: true });
        }
    });
});
