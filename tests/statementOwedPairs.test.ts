// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A statement that disagrees owes ONE review, `finance_statement_review` (action, work, source `finance`, id
// `statement:<uuid>`), written only together with every path that resolves it; its close with a note
// (finance:close_statement) and Finances switched off (closeFinanceWork). Owed by the treasurers less the filer, the filer
// alone when nobody else holds the treasury, never a Client (the holders read drops the system Client ROLE ID, so a filer
// it drops is never written to); the body is generic. The notices are an in-memory spine here: notify() writes a row per
// recipient, resolveNotifications() resolves what its subject and types match.
// =============================================================================

import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';

interface Owed { userId: number; source: string; sourceId: string; type: string; kind: string; title: string; body: string; link: string | null; resolvedBy: unknown }
const h = vi.hoisted(() => ({
    db: null as unknown as TreasuryDb,
    holders: [] as number[],
    holderCalls: [] as unknown[][],
    rows: [] as Owed[],
    notifies: [] as Record<string, unknown>[],
    beforeSecondSwitchRead: null as null | (() => void),
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? () => ({ httpSend: async () => ({ success: true }) })
            : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/db/permissionHolders.js', () => ({
    usersHoldingPermission: vi.fn(async (...args: unknown[]) => { h.holderCalls.push(args); return { ids: [...h.holders], saturated: false }; }),
}));
vi.mock('../lib/db/notifications.js', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => {
        h.notifies.push(input);
        const ids = (input.to as { users: number[] }).users;
        for (const userId of ids) {
            h.rows.push({
                userId, source: String(input.source), sourceId: String(input.sourceId), type: String(input.type), kind: String(input.kind),
                title: String(input.title), body: String(input.body), link: (input.link as string) ?? null, resolvedBy: null,
            });
        }
        h.beforeSecondSwitchRead?.();
        return { recipientIds: ids, notificationIds: ids };
    }),
    resolveNotifications: vi.fn(async (input: { source: string; sourceId?: string; types?: string[]; resolvedBy: unknown }) => {
        let n = 0;
        for (const r of h.rows) {
            if (r.resolvedBy !== null || r.source !== input.source) continue;
            if (input.sourceId !== undefined && r.sourceId !== input.sourceId) continue;
            if (input.types && !input.types.includes(r.type)) continue;
            r.resolvedBy = input.resolvedBy;
            n++;
        }
        return n;
    }),
    createNotification: vi.fn(async () => null),
}));

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import { fileStatement, closeStatement, STATEMENT_WORDS } from '../lib/db/financeStatements';
import { closeFinanceWork } from '../lib/db/ledgerSpine';
import { STATEMENT_REVIEW_BODY, STATEMENT_REVIEW_TITLE } from '../lib/db/financeNotices';
import { STATEMENT_REVIEW_TYPE, STATEMENT_REASON_WORDS, statementSourceId, statementLink } from '../lib/treasuryStatements';
import { RenderableDenial } from '../lib/errors';

const ORG = '00000000-0000-4000-8000-000000000001';
const FILER = 7;
const OTHER_TREASURER = 8;
const THIRD = 9;
const REQ = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

beforeEach(() => {
    h.holders = [FILER, OTHER_TREASURER, THIRD];
    h.holderCalls = [];
    h.rows = [];
    h.notifies = [];
    h.beforeSecondSwitchRead = null;
    h.db = makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } }],
        users: [FILER, OTHER_TREASURER, THIRD].map((id) => ({ id, organization_id: ORG, name: `U${id}`, deleted_at: null })),
        treasury_accounts: [{ id: 1, organization_id: ORG, name: 'General', type: 'general', game_handle: 'LYRAR_BANK', balance_cached: 1_000_000, is_active: true }],
    });
    h.db.ledger().push(ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 1_000_000, status: 'confirmed', category: 'dues_gifts' }));
});

const disagree = () => fileStatement(ORG, FILER, { handle: 'LYRAR_BANK', ledgerTotal: 1_000_000, typed: 945_000, reason: 'unrecorded_spend', note: 'Fuel run never logged', requestId: REQ });
const open = () => h.rows.filter((r) => r.resolvedBy === null);

describe('who owes the review', () => {
    it('the treasurers less the filer, as action work on the statement, with its Treasury link', async () => {
        const { statement } = await disagree();
        expect(open().map((r) => r.userId).sort()).toEqual([OTHER_TREASURER, THIRD]);
        for (const r of open()) {
            expect(r).toMatchObject({ kind: 'action', source: 'finance', sourceId: statementSourceId(statement.id), type: STATEMENT_REVIEW_TYPE, link: statementLink(statement.id) });
        }
        expect(h.notifies[0]).toMatchObject({ category: 'work', signal: 'audience', signalAudience: { permission: 'finance:manage' } });
    });

    it('the filer alone when nobody else holds the treasury', async () => {
        h.holders = [FILER];
        await disagree();
        expect(open().map((r) => r.userId)).toEqual([FILER]);
    });

    it('never a Client: the holders read is the gate\'s (Clients out by role id), and a filer it drops is never written to', async () => {
        h.holders = [];
        await disagree();
        expect(h.rows).toEqual([]);
        expect(h.holderCalls).toEqual([[ORG, 'finance:manage']]);
    });

    it('the body is generic: no figure, reason, note or name', async () => {
        await disagree();
        const [r] = h.rows;
        expect(r.title).toBe(STATEMENT_REVIEW_TITLE);
        expect(r.body).toBe(STATEMENT_REVIEW_BODY);
        for (const text of [r.title, r.body]) {
            expect(text).not.toMatch(/\d/);
            expect(text).not.toContain(STATEMENT_REASON_WORDS.unrecorded_spend);
            expect(text).not.toContain('Fuel');
            expect(text).not.toContain('LYRAR');
        }
    });

    it('an agreeing statement owes nothing; a replay owes nothing again', async () => {
        await fileStatement(ORG, FILER, { handle: 'LYRAR_BANK', ledgerTotal: 1_000_000, typed: 1_000_000, requestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' });
        expect(h.rows).toEqual([]);
        await disagree();
        await disagree();
        expect(h.rows).toHaveLength(2);
    });
});

describe('every path that resolves it', () => {
    it('the close with a note resolves it for everyone, by the closer, and records the close once', async () => {
        const { statement } = await disagree();
        const closed = await closeStatement(ORG, OTHER_TREASURER, { statementId: statement.id, note: 'Checked the fuel logs: the spend was real.' });
        expect(closed).toMatchObject({ closedBy: OTHER_TREASURER, closeNote: 'Checked the fuel logs: the spend was real.' });
        expect(open()).toEqual([]);
        expect(h.rows.every((r) => JSON.stringify(r.resolvedBy) === JSON.stringify({ by: 'user', userId: OTHER_TREASURER }))).toBe(true);
        const again = await closeStatement(ORG, THIRD, { statementId: statement.id, note: 'again' }).catch((e) => e);
        expect(again).toBeInstanceOf(RenderableDenial);
        expect((again as RenderableDenial).message).toBe(STATEMENT_WORDS.closed);
        expect((h.db.tables.treasury_statements[0] as Row).closed_by).toBe(OTHER_TREASURER);
    });

    it('a close needs a note, and an agreeing statement has no review to close', async () => {
        const { statement } = await disagree();
        expect(await closeStatement(ORG, OTHER_TREASURER, { statementId: statement.id, note: '  ' }).catch((e) => (e as Error).message)).toBe('Say what was found.');
        expect(open()).toHaveLength(2);
        const agreed = await fileStatement(ORG, FILER, { handle: 'LYRAR_BANK', ledgerTotal: 945_000, typed: 945_000, requestId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' });
        const refused = await closeStatement(ORG, OTHER_TREASURER, { statementId: agreed.statement.id, note: 'x' }).catch((e) => e);
        expect((refused as RenderableDenial).message).toBe(STATEMENT_WORDS.agreed_no_review);
    });

    it('Finances switched off resolves it (closeFinanceWork closes every `finance` row)', async () => {
        await disagree();
        await closeFinanceWork(ORG);
        expect(open()).toEqual([]);
    });

    it('Finances switched off while it filed: the switch read again resolves it, never owed for ever', async () => {
        h.beforeSecondSwitchRead = () => { (h.db.tables.organizations[0] as Row).features = { finances: { enabled: false } }; };
        await disagree();
        expect(h.rows).toHaveLength(2);
        expect(open()).toEqual([]);
    });
});
