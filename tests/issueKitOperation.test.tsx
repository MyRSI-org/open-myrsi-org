import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { ID, KIT, OPS, ORG, OTHER_ORG, CLIENT_ROLE, driver, resetWorld, world } from './fixtures/qmUnitAskWorld';
import type { HydratedOperation, QmInventoryItem, QmUserRef, User } from '../types';

// =============================================================================
// Issue kit names the operation, and "Still unequipped" falls
// =============================================================================
// From the screen through to the screen: the REAL dialog's press goes through the REAL dispatcher to the row store, and the REAL Stores card reads
// the REAL `op_kit` over it. Its options come through the REAL `operations` read, so what it offers is the viewer's own projection.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/qmUnitAskWorld')).supabaseServerMock());
vi.mock('../lib/context', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { resolveContext: async () => w.world.ctx }; });
vi.mock('../lib/audit', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { securityAudit: (r: Record<string, unknown>) => { w.world.audits.push(r); }, auditLog: vi.fn() }; });
vi.mock('../lib/auth', async (io) => { const w = await import('./fixtures/qmUnitAskWorld'); return { ...(await io<typeof import('../lib/auth')>()), verifyToken: () => ({ userId: w.world.user?.id }), tokenIssuedAt: () => new Date(Date.now()) }; });
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined, sendPushToRoles: async () => undefined }));
vi.mock('../lib/db/notifications', async (io) => (await import('./fixtures/qmUnitAskWorld')).notificationsMock(await io<object>()));
vi.mock('../lib/db/users', async (io) => (await import('./fixtures/qmUnitAskWorld')).usersMock(await io<object>()));
vi.mock('../lib/db/common', async (io) => (await import('./fixtures/qmUnitAskWorld')).commonMock(await io<object>()));
vi.mock('../lib/db', async (io) => (await import('./fixtures/qmUnitAskWorld')).dbMock(await io<object>()));

// The screen's side of the wire: the same doors, as the session's viewer.
const h = vi.hoisted(() => ({
    who: 0,
    viewer: () => ({}) as Record<string, unknown>,
    has: (_p: string) => false as boolean,
    features: {} as Record<string, { enabled?: boolean }>,
    rpc: (async () => undefined) as (action: string, payload: Record<string, unknown>) => Promise<unknown>,
    subset: (async () => undefined) as (q: string) => Promise<unknown>,
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => `on ${String(s ?? '')}`, time: (s?: string | null) => String(s ?? ''), prefs: { timezone: 'UTC' } }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.viewer(), hasPermission: h.has }), useFormatDate: () => h.fmt }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: (a: string, p: Record<string, unknown>) => h.rpc(a, p), orgMeta: { clientRoleId: 99, features: h.features } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [], usersMeta: null }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewOperationDetails: vi.fn(), openMemberRecord: vi.fn(), setActiveView: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (q: string) => h.subset(q) } }));

const services = (await import('../api/services')).default;
const query = (await import('../api/query')).default;
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { as, read } = driver(services as never, query as never);
const { default: IssueKitModal } = await import('../components/views/quartermaster/IssueKitModal');
const { StoresCard } = await import('../components/views/operations/plan/StoresCard');

const MEDKIT = { id: KIT.medkit, quantityOnHand: 9, isArchived: false, catalog: { name: 'Medkit', category: 'medical' } } as unknown as QmInventoryItem;
const M2 = { id: ID.m2, name: 'Member Two', avatarUrl: 'm2.png' } as unknown as QmUserRef;
const asked: string[] = [];
const dialog = (onSubmitted: () => void = () => undefined) => render(
    <IssueKitModal members={[] as User[]} seedItem={MEDKIT} seedMember={M2} lockMember onClose={() => undefined} onSubmitted={onSubmitted} />,
);
const opSelect = () => screen.findByTestId('issue-kit-op') as Promise<HTMLSelectElement>;
const optionsOf = (s: HTMLSelectElement) => [...s.options].map((o) => o.textContent);
const press = () => fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
const settle = () => new Promise((r) => { setTimeout(r, 0); });
const asOperation = (over: Record<string, unknown> = {}) => ({ id: OPS.open, locationText: '', participants: [{ id: 1 }], ...over }) as unknown as HydratedOperation;
const abilities = { host: true, concluded: false } as never;

const signIn = (who: number) => {
    h.who = who;
    h.viewer = () => world.users[who] as unknown as Record<string, unknown>;
    h.has = (p) => (world.users[who].permissions as string[]).includes(p);
};

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
    asked.length = 0;
    h.features = { operations: { enabled: true }, quartermaster: { enabled: true } };
    h.rpc = async (action, payload) => {
        const res = await as(h.who, action, payload);
        const body = res.body as { data?: unknown; message?: string; code?: string };
        // As the API client throws a refusal: its words, its status and its code (no status is an answer lost).
        if (res.statusCode !== 200) throw Object.assign(new Error(body.message ?? 'refused'), { status: res.statusCode, code: body.code });
        return body.data ?? body;
    };
    h.subset = async (q) => {
        asked.push(q);
        const [subset, ...rest] = q.split('&');
        const res = await read(h.who, { subset, ...Object.fromEntries(new URLSearchParams(rest.join('&'))) });
        if (res.statusCode !== 200) throw Object.assign(new Error('no'), { status: res.statusCode });
        return res.body;
    };
    const t = world.fake.tables;
    for (const op of t.operations) Object.assign(op, { name: `Op ${String(op.id).slice(-1)}`, type: 'Combat' });
    t.operations.push({ id: '10000000-0000-4000-8000-000000000009', organization_id: ORG, owner_id: ID.qm, clearance_level: 0, status: 'Concluded', name: 'Op done', type: 'Combat' });
    t.operation_participants = [{ operation_id: OPS.open, user_id: ID.m1, rsvp_status: 'Accepted' }, { operation_id: OPS.open, user_id: ID.m2, rsvp_status: 'Accepted' }];
    t.quartermaster_issuances = [];
    world.users[ID.qm].permissions = ['qm:view', 'qm:manage', 'operations:view'];
    signIn(ID.qm);
});
afterEach(cleanup);

describe('from the dialog to the order', () => {
    it('Still unequipped reads 2 of 2; Issue kit names the operation; it reads 1 of 2, the member gone from the names', async () => {
        const first = render(<StoresCard operation={asOperation()} abilities={abilities} />);
        await waitFor(() => expect(screen.getByTestId('stores-unequipped').textContent).toContain('2 of 2'));
        expect(screen.getByTestId('stores-unequipped-names').querySelectorAll('li')).toHaveLength(2);
        first.unmount();

        const submitted = vi.fn();
        dialog(submitted);
        const select = await opSelect();
        await waitFor(() => expect(select.disabled).toBe(false));
        fireEvent.change(select, { target: { value: OPS.open } });
        press();
        await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
        expect(world.fake.tables.quartermaster_issuances).toMatchObject([{ issued_to_user_id: ID.m2, operation_uuid: OPS.open, status: 'active' }]);
        cleanup();

        render(<StoresCard operation={asOperation()} abilities={abilities} />);
        await waitFor(() => expect(screen.getByTestId('stores-unequipped').textContent).toContain('1 of 2'));
        expect(screen.getByTestId('stores-unequipped-names').querySelectorAll('li')).toHaveLength(1);
    });
    it('left on None, the kit is issued naming nothing, and the figure stands', async () => {
        const submitted = vi.fn();
        dialog(submitted);
        await waitFor(async () => expect((await opSelect()).disabled).toBe(false));
        press();
        await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
        expect(world.fake.tables.quartermaster_issuances).toMatchObject([{ operation_uuid: null }]);
        render(<StoresCard operation={asOperation()} abilities={abilities} />);
        await waitFor(() => expect(screen.getByTestId('stores-unequipped').textContent).toContain('2 of 2'));
    });
});

describe('what the dialog offers', () => {
    it('the viewer\'s own projection, read once on opening: not a draft they cannot read, not one over their clearance, not a concluded one, not another org\'s', async () => {
        dialog();
        const select = await opSelect();
        await waitFor(() => expect(select.disabled).toBe(false));
        expect(optionsOf(select)).toEqual(['None', 'Op 1']);
        expect(asked).toEqual(['operations']);
    });
    it('an operation that names its start says when, soonest first and an undated one last', async () => {
        h.subset = async () => ({ operations: [
            { id: 'c', name: 'Undated', status: 'Scheduled', organizationId: ORG },
            { id: 'b', name: 'Later', status: 'Active', organizationId: ORG, scheduledStart: '2026-12-02T00:00:00.000Z' },
            { id: 'a', name: 'Sooner', status: 'Planning', organizationId: ORG, scheduledStart: '2026-12-01T00:00:00.000Z' },
        ] });
        dialog();
        const select = await opSelect();
        await waitFor(() => expect(select.disabled).toBe(false));
        expect(optionsOf(select)).toEqual(['None', 'Sooner · on 2026-12-01T00:00:00.000Z', 'Later · on 2026-12-02T00:00:00.000Z', 'Undated']);
    });
    it('a PIN stub, a concluded operation, an ally\'s and an invite are never offered', async () => {
        h.subset = async () => ({ operations: [
            { id: 'stub', status: 'Scheduled', type: 'Combat', isSpecial: true, withheld: 'code', name: 'Sealed', organizationId: ORG },
            { id: 'done', name: 'Done', status: 'Concluded', organizationId: ORG },
            { id: 'ally', name: 'Theirs', status: 'Active', organizationId: OTHER_ORG },
            { id: 'invite', name: 'Invited', status: 'Scheduled', isJoint: true, organizationId: OTHER_ORG },
            { id: 'mine', name: 'Mine', status: 'Scheduled', organizationId: ORG },
        ] });
        dialog();
        const select = await opSelect();
        await waitFor(() => expect(select.disabled).toBe(false));
        expect(optionsOf(select)).toEqual(['None', 'Mine']);
    });
    it('hidden, never greyed, and nothing read: no operations:view, Operations off, a Client', async () => {
        world.users[ID.qm].permissions = ['qm:view', 'qm:manage'];
        dialog();
        await settle();
        expect(screen.queryByTestId('issue-kit-op')).toBeNull();
        expect(screen.queryByText(/For an operation/)).toBeNull();
        expect(asked).toEqual([]);
        cleanup();

        world.users[ID.qm].permissions = ['qm:view', 'qm:manage', 'operations:view'];
        h.features = { quartermaster: { enabled: true }, operations: { enabled: false } };
        dialog();
        await settle();
        expect(screen.queryByText(/For an operation/)).toBeNull();
        expect(asked).toEqual([]);
        cleanup();

        h.features = { quartermaster: { enabled: true }, operations: { enabled: true } };
        h.viewer = () => ({ ...world.users[ID.qm], roleId: CLIENT_ROLE });
        dialog();
        await settle();
        expect(screen.queryByText(/For an operation/)).toBeNull();
        expect(asked).toEqual([]);
    });
});

describe('A read that fails', () => {
    const failing = () => { h.subset = async (q) => { asked.push(q); throw Object.assign(new Error('no'), { status: 500 }); }; };
    it('says so, offers no operation, and the kit still issues naming none', async () => {
        failing();
        const submitted = vi.fn();
        dialog(submitted);
        expect((await screen.findByTestId('issue-kit-op-unavailable')).textContent).toContain('Couldn\'t read the operations');
        expect(screen.queryByTestId('issue-kit-op')).toBeNull();
        const issue = screen.getByRole('button', { name: 'Issue' }) as HTMLButtonElement;
        expect(issue.disabled).toBe(false);
        press();
        await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
        expect(world.fake.tables.quartermaster_issuances).toMatchObject([{ operation_uuid: null }]);
    });
    it('an answer with the key absent is that failure too, never "None" alone', async () => {
        h.subset = async () => ({ operationTemplates: [] });
        dialog();
        expect(await screen.findByTestId('issue-kit-op-unavailable')).toBeTruthy();
    });
    it('Try again reads it again and offers them', async () => {
        failing();
        dialog();
        await screen.findByTestId('issue-kit-op-unavailable');
        h.subset = async () => ({ operations: [{ id: 'mine', name: 'Mine', status: 'Scheduled', organizationId: ORG }] });
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        const select = await opSelect();
        expect(optionsOf(select)).toEqual(['None', 'Mine']);
    });
});

describe('the server\'s word holds over the dialog', () => {
    it('an operation hidden since it was offered is refused in the foreign words, nothing issued, and the dialog stays', async () => {
        const submitted = vi.fn();
        dialog(submitted);
        const select = await opSelect();
        await waitFor(() => expect(select.disabled).toBe(false));
        fireEvent.change(select, { target: { value: OPS.open } });
        world.fake.tables.operations.find((o) => o.id === OPS.open)!.owner_id = 777;
        press();
        await waitFor(() => expect(world.audits.filter((a) => a.event === 'authz.denied')).toHaveLength(1));
        await settle();
        expect(submitted).not.toHaveBeenCalled();
        expect(world.fake.tables.quartermaster_issuances).toHaveLength(0);
    });
});
