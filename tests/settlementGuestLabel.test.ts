import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeSettlementDb, type SettlementDb, type Row } from './fixtures/settlementDb';

// =============================================================================
// Decision 5: settling a joint op writes an allied guest's label, never their name
// =============================================================================
// "handle (ORG)", the handle lib/guestLabel.ts gives (callsign, else RSI handle) and their org's short code, built ONCE in
// lib/settlementPlan.ts for the preview and the payload; 045's finance_settle_operation writes it into the line and refuses a
// non-member payee without one. An org that could not be read, or is withheld from the officer, reads "Allied guest". The real
// lib/db/settlement.ts, guestLabels.ts and facesOf run on the fake that mirrors the SQL (tests/fixtures/settlementDb.ts).

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/settlementDb').SettlementDb,
    withheld: new Set<string>(),
    sightFails: false,
}));

vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    supabase: {
        from: (t: string) => h.db.client.from(t),
        rpc: (fn: string, args: Record<string, unknown>) => h.db.client.rpc(fn, args),
    },
    handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
        if (error) throw Object.assign(new Error(message), { code: error.code });
    },
    broadcastToOrg: vi.fn(async () => undefined),
}));
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 1),
}));
vi.mock('../lib/db/alliances/reads/partners.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    orgsWithheldFrom: vi.fn(async (_org: string, _viewer: unknown, ids: readonly string[]) => {
        if (h.sightFails) throw new Error('sight down');
        return new Set(ids.filter((id) => h.withheld.has(id)));
    }),
}));

const { getSettlementPreview, readSettlementInputs, settleOperation } = await import('../lib/db/settlement');
const { buildSettlementPlan, settlementGuestLabel, SETTLEMENT_GUEST_FALLBACK } = await import('../lib/settlementPlan');
const { draftSplitBasis } = await import('../lib/operations/splitBasis');
const { guestKeyOf } = await import('../lib/db/opGuests');

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const ALLY = 'bbbbbbbb-0000-4000-8000-000000000002';
const OP = '0f3a2c1b-7e44-4d1a-9b2e-5c6d7e8f9a01';
const START = '2026-09-20T19:00:00.000000+00:00';
const END = '2026-09-20T22:00:00.000000+00:00';
const READY = '2026-09-20T22:00:05.123456+00:00';
const ACCOUNT = 5;
const SETTLER = 7;
const MEMBER = 101;
const GUEST = 201;
const REAL_NAME = 'Vex Talon Realname';
/** The guest as the preview answers them: their key on this operation, never their user id. */
const GUEST_KEY = guestKeyOf(OP, GUEST);

const treasurer = () => ({ id: SETTLER, permissions: ['finance:manage', 'finance:approve', 'operations:view'], clearanceLevel: { level: 2 }, limitingMarkers: [{ id: 30 }] });

function seed(over: { ally?: Row | null; guest?: Row; profile?: Row | null; crew?: Row[] } = {}): SettlementDb {
    return makeSettlementDb({
        organizations: [
            { id: ORG, name: 'Home', slug: 'home', features: { finances: { enabled: true } } },
            ...(over.ally === null ? [] : [{ id: ALLY, name: 'Jim Squad', slug: 'jim', features: {}, ...over.ally }]),
        ],
        org_directory_profiles: [],
        operations: [{
            id: OP, organization_id: ORG, status: 'Concluded', tracks_uec: true, total_uec: 1_000_000, total_costs: 0, payout_mode: 'equal',
            active_start_time: START, active_end_time: END, settle_ready_at: READY, settled_at: null, settled_by: null, owner_id: 50,
            clearance_level: 1, is_joint: true, name: 'Op Ironclad',
        }],
        operation_limiting_markers: [{ operation_id: OP, marker_id: 30 }],
        operation_participants: over.crew ?? [MEMBER, GUEST].map((id) => ({
            operation_id: OP, user_id: id, joined_at: START, payout_share_percent: null, rsvp_status: 'Going', payout_paid_at: null, payout_paid_by: null,
        })),
        operation_log_entries: [],
        users: [
            { id: SETTLER, organization_id: ORG, name: 'Settler', deleted_at: null },
            { id: MEMBER, organization_id: ORG, name: 'Ander Kraus', deleted_at: null },
            { id: GUEST, organization_id: ALLY, name: REAL_NAME, rsi_handle: 'VexRSI', deleted_at: null, ...over.guest },
        ],
        member_profiles: over.profile === null ? [] : [{ user_id: GUEST, organization_id: ALLY, callsign: 'Vance', ...over.profile }],
        treasury_accounts: [{ id: ACCOUNT, organization_id: ORG, name: 'Main', balance_cached: 0, is_active: true, type: 'general' }],
        treasury_ledger_entries: [],
        operation_allied_orgs: [],
    });
}

const payoutRows = () => (h.db.tables.treasury_ledger_entries ?? []).filter((r) => r.entry_type === 'payout');
const settleCalls = () => h.db.rpcCalls('finance_settle_operation');

beforeEach(() => {
    h.db = seed();
    h.withheld = new Set();
    h.sightFails = false;
});

describe('no name in the preview, the payload or the line', () => {
    it('the preview, the payload and the ledger line all read "Vance (JIM)", and a member\'s line still names them by id', async () => {
        const preview = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        // The guest's line is the label only, under their key, never their user id.
        const line = preview.payouts.find((p) => p.userId === GUEST_KEY);
        expect(line).toMatchObject({ payee: 'guest', name: 'Vance (JIM)' });
        expect(GUEST_KEY).toBeLessThan(0);
        expect(JSON.stringify(preview)).not.toMatch(new RegExp(`"userId":${GUEST}[,}]`));
        expect(preview.payouts.find((p) => p.userId === MEMBER)).toMatchObject({ payee: 'member', name: 'Ander Kraus' });

        await settleOperation(ORG, OP, ACCOUNT, preview.planVersion, treasurer());
        const sent = JSON.parse(JSON.stringify(settleCalls()[0].args)) as { p_payouts: Row[] };
        expect(sent.p_payouts).toEqual([
            { user_id: MEMBER, amount: 500_000 },
            { user_id: GUEST, amount: 500_000, guest_label: 'Vance (JIM)' },
        ]);
        expect(payoutRows().map((r) => [r.counterparty_user_id, r.counterparty_text])).toEqual([[MEMBER, null], [null, 'Vance (JIM)']]);

        // Nowhere, in anything the settlement answered or wrote.
        expect(JSON.stringify(preview)).not.toContain(REAL_NAME);
        expect(JSON.stringify(sent)).not.toContain(REAL_NAME);
        expect(JSON.stringify(h.db.tables.treasury_ledger_entries)).not.toContain(REAL_NAME);
    });

    it('a guest\'s name stops at the read: it is not in what the plan is built from', async () => {
        const { inputs } = await readSettlementInputs(ORG, OP, treasurer());
        expect(inputs.participants.find((p) => p.userId === GUEST)).toMatchObject({ guest: { handle: 'Vance', orgCode: 'JIM' } });
        expect(JSON.stringify(inputs)).not.toContain(REAL_NAME);
    });

    it('a guest whose share rounds to nothing is named by the label too', async () => {
        h.db.tables.operations[0].total_uec = 1;
        const preview = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        expect(preview.unpaid.find((u) => u.userId === GUEST_KEY)?.name).toBe('Vance (JIM)');
        expect(JSON.stringify(preview)).not.toContain(REAL_NAME);
        expect(JSON.stringify(preview)).not.toMatch(new RegExp(`"userId":${GUEST}[,}]`));
    });

    it('no callsign: the RSI handle; neither: the fallback handle with the code', async () => {
        h.db = seed({ profile: null });
        expect((await getSettlementPreview(ORG, OP, null, treasurer())).payouts.find((p) => p.userId === GUEST_KEY)?.name).toBe('VexRSI (JIM)');
        h.db = seed({ profile: null, guest: { rsi_handle: null } });
        expect((await getSettlementPreview(ORG, OP, null, treasurer())).payouts.find((p) => p.userId === GUEST_KEY)?.name).toBe('Guest (JIM)');
    });

    it('a label is what the plan\'s version hashes: a changed callsign is a changed plan, so the line never reads other than was shown', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        (h.db.tables.member_profiles[0] as Row).callsign = 'Valkyrie';
        await expect(settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer())).rejects.toMatchObject({ clientCode: 'STALE_PREVIEW' });
        expect(payoutRows()).toEqual([]);
    });
});

describe('an unread org gives "Allied guest"', () => {
    const allied = async () => (await getSettlementPreview(ORG, OP, null, treasurer())).payouts.find((p) => p.userId === GUEST_KEY)?.name;

    it('the org gone: no code to name, so no name and no code on the preview or the line', async () => {
        h.db = seed({ ally: null });
        const preview = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        expect(preview.payouts.find((p) => p.userId === GUEST_KEY)?.name).toBe('Allied guest');
        await settleOperation(ORG, OP, ACCOUNT, preview.planVersion, treasurer());
        expect(payoutRows().find((r) => r.counterparty_user_id === null)?.counterparty_text).toBe('Allied guest');
        expect(JSON.stringify(h.db.tables.treasury_ledger_entries)).not.toContain(REAL_NAME);
    });

    it('a label read that fails: never a guess, never the name, and the settle still answers', async () => {
        const fail = h.db.fail;
        h.db.fail = (call) => (call.table === 'member_profiles' ? { code: '57014', message: 'timeout' } : fail(call));
        expect(await allied()).toBe('Allied guest');
    });

    it('one guest org\'s failed read leaves only its own guests unlabelled; another org\'s guest keeps their label', async () => {
        const ALLY2 = 'cccccccc-0000-4000-8000-000000000003';
        const GUEST2 = 301;
        h.db.tables.organizations.push({ id: ALLY2, name: 'Kos Wing', slug: 'kos', features: {} });
        h.db.tables.users.push({ id: GUEST2, organization_id: ALLY2, name: 'Other Realname', rsi_handle: 'KosRSI', deleted_at: null });
        h.db.tables.member_profiles.push({ user_id: GUEST2, organization_id: ALLY2, callsign: 'Kestrel' });
        h.db.tables.operation_participants.push({ operation_id: OP, user_id: GUEST2, joined_at: START, payout_share_percent: null, rsvp_status: 'Going', payout_paid_at: null, payout_paid_by: null });
        const fail = h.db.fail;
        h.db.fail = (call) => (call.table === 'member_profiles' && call.preds.some((p) => p.col === 'organization_id' && p.val === ALLY2)
            ? { code: '57014', message: 'timeout' } : fail(call));
        const payouts = (await getSettlementPreview(ORG, OP, null, treasurer())).payouts;
        expect(payouts.find((p) => p.userId === GUEST_KEY)?.name).toBe('Vance (JIM)');
        expect(payouts.find((p) => p.userId === guestKeyOf(OP, GUEST2))?.name).toBe('Allied guest');
    });

    it('an org withheld from the officer reads the same; a sight read that fails, the same', async () => {
        h.withheld = new Set([ALLY]);
        expect(await allied()).toBe('Allied guest');
        h.withheld = new Set();
        h.sightFails = true;
        expect(await allied()).toBe('Allied guest');
    });

    it('the label a read gave and then lost changes the plan\'s version, so a settle never writes other than was shown', async () => {
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        h.sightFails = true;
        await expect(settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer())).rejects.toMatchObject({ clientCode: 'STALE_PREVIEW' });
        expect(payoutRows()).toEqual([]);
    });
});

describe('the one builder', () => {
    it('reads handle (ORG); no org code or no label is the fallback; a long handle gives way before the code', () => {
        expect(settlementGuestLabel({ handle: 'Vance', orgCode: 'JIM' })).toBe('Vance (JIM)');
        expect(settlementGuestLabel({ handle: 'Vance', orgCode: '' })).toBe(SETTLEMENT_GUEST_FALLBACK);
        expect(settlementGuestLabel(null)).toBe(SETTLEMENT_GUEST_FALLBACK);
        expect(settlementGuestLabel(undefined)).toBe(SETTLEMENT_GUEST_FALLBACK);
        const long = settlementGuestLabel({ handle: 'x'.repeat(120), orgCode: 'JIM' });
        expect(long).toHaveLength(80);
        expect(long.endsWith(' (JIM)')).toBe(true);
    });

    it('a plan never carries a guest\'s name, whatever its inputs held', () => {
        const plan = buildSettlementPlan({
            organizationId: ORG,
            op: { id: OP, status: 'Concluded', tracksUec: true, totalUec: 100, totalCosts: 0, payoutMode: 'equal', activeStartTime: START, activeEndTime: END, settleReadyAt: READY, settledAt: null },
            participants: [{ userId: GUEST, joinedAt: START, sharePercent: null, rsvpStatus: 'Going', paidAt: null, name: REAL_NAME, organizationId: ALLY, deletedAt: null, guest: { handle: 'Vance', orgCode: 'JIM' } }],
            costLog: [],
            basis: { state: 'live', basis: draftSplitBasis({ mode: 'equal', percent: 0, seatRoles: [], rosterUserIds: [GUEST], memberRoles: null, closedHulls: [] }) },
            nowMs: Date.parse(READY),
        });
        expect(plan.payouts[0].name).toBe('Vance (JIM)');
        expect(plan.rpcPayouts).toEqual([{ user_id: GUEST, amount: 100, guest_label: 'Vance (JIM)' }]);
        expect(JSON.stringify(plan)).not.toContain(REAL_NAME);
    });
});

describe('old lines', () => {
    it('are never rewritten: a line already written under a guest\'s name stands as it was', async () => {
        const old = { id: 'e-old', organization_id: ORG, account_id: ACCOUNT, entry_type: 'payout', amount: -9, status: 'confirmed', source: 'operation', source_id: 'other-op', operation_uuid: null, category: 'payout', counterparty_user_id: null, counterparty_text: 'Someone Else (allied guest)' };
        h.db.tables.treasury_ledger_entries.push({ ...old });
        const { planVersion } = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer());
        await settleOperation(ORG, OP, ACCOUNT, planVersion, treasurer());
        expect(h.db.tables.treasury_ledger_entries.find((r) => r.id === 'e-old')).toEqual(old);
    });
});
