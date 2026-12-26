import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { ID, KIT, OPS, ORG, driver, resetWorld, world } from './fixtures/qmUnitAskWorld';
import type { QmInventoryItem, User } from '../types';

// =============================================================================
// =============================================================================
// The REAL dialog's press goes through the REAL dispatcher to the row store (tests/fixtures/qmUnitAskWorld.ts): one qm:issue_bulk per
// member in the order picked; the first refusal stops the run and says how far it got; who has their kit leaves the list, so a second
// press cannot issue to them twice. With an operation named, the REAL op_kit read offers its roster's unequipped in one press.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/qmUnitAskWorld')).supabaseServerMock());
vi.mock('../lib/context', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { resolveContext: async () => w.world.ctx }; });
vi.mock('../lib/audit', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { securityAudit: (r: Record<string, unknown>) => { w.world.audits.push(r); }, auditLog: vi.fn() }; });
vi.mock('../lib/auth', async (io) => { const w = await import('./fixtures/qmUnitAskWorld'); return { ...(await io<typeof import('../lib/auth')>()), verifyToken: () => ({ userId: w.world.user?.id }), tokenIssuedAt: () => new Date(Date.now()) }; });
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined, sendPushToRoles: async () => undefined }));
vi.mock('../lib/db/notifications', async (io) => (await import('./fixtures/qmUnitAskWorld')).notificationsMock(await io<object>()));
vi.mock('../lib/db/users', async (io) => (await import('./fixtures/qmUnitAskWorld')).usersMock(await io<object>()));
vi.mock('../lib/db/common', async (io) => (await import('./fixtures/qmUnitAskWorld')).commonMock(await io<object>()));
vi.mock('../lib/db', async (io) => (await import('./fixtures/qmUnitAskWorld')).dbMock(await io<object>()));

const h = vi.hoisted(() => ({
    who: 0,
    viewer: () => ({}) as Record<string, unknown>,
    has: (_p: string) => false as boolean,
    features: {} as Record<string, { enabled?: boolean }>,
    rpc: (async () => undefined) as (action: string, payload: Record<string, unknown>) => Promise<unknown>,
    subset: (async () => undefined) as (q: string) => Promise<unknown>,
    toasts: [] as string[],
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => `on ${String(s ?? '')}`, time: (s?: string | null) => String(s ?? ''), prefs: { timezone: 'UTC' } }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.viewer(), hasPermission: h.has }), useFormatDate: () => h.fmt }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: (a: string, p: Record<string, unknown>) => h.rpc(a, p), orgMeta: { clientRoleId: 99, features: h.features } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [], usersMeta: null }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: (t: string) => { h.toasts.push(t); }, confirm: async () => true }) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (q: string) => h.subset(q) } }));

const services = (await import('../api/services')).default;
const query = (await import('../api/query')).default;
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { as, read } = driver(services as never, query as never);
const { default: IssueKitModal } = await import('../components/views/quartermaster/IssueKitModal');
const { answerLost, forgetHeldPressesForTests, heldPress, holdPress } = await import('../components/views/quartermaster/issuePress');

const MEDKIT = { id: KIT.medkit, quantityOnHand: 9, isArchived: false, catalog: { name: 'Medkit', category: 'medical' } } as unknown as QmInventoryItem;
const ROSTER = [
    { id: ID.m1, name: 'Pilot One', avatarUrl: '' },
    { id: ID.m2, name: 'Pilot Two', avatarUrl: '' },
    { id: ID.m3, name: 'Pilot Three', avatarUrl: '' },
] as unknown as User[];
const asked: string[] = [];
const calls: Array<{ action: string; payload: Record<string, unknown> }> = [];
const dialog = (on: { submitted?: () => void; some?: () => void } = {}) => render(
    <IssueKitModal members={ROSTER} seedItem={MEDKIT} onClose={() => undefined} onSubmitted={on.submitted ?? (() => undefined)} onIssuedSome={on.some} />,
);
const add = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Add ${name}` }));
/** Who is on the list, in order, by each one's Take off control (the chip also draws initials). */
const picked = () => within(screen.getByTestId('issue-kit-picked')).getAllByRole('button').map((b) => (b.getAttribute('aria-label') ?? '').replace(/^Take (.*) off the list$/, '$1'));
const issuedTo = () => world.fake.tables.quartermaster_issuances.map((r) => r.issued_to_user_id);
const bulkCalls = () => calls.filter((c) => c.action === 'qm:issue_bulk').map((c) => c.payload.issuedToUserId);
const suspend = (userId: number) => {
    const row = { id: 900 + userId, organization_id: ORG, user_id: userId, privilege: 'kit', starts_at: '2026-01-01T00:00:00.000Z', ends_at: '2099-01-01T00:00:00.000Z', lifted_at: null as string | null };
    world.fake.tables.member_suspensions.push(row);
    return row;
};

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
    forgetHeldPressesForTests();
    asked.length = 0;
    calls.length = 0;
    h.toasts = [];
    h.features = { operations: { enabled: true }, quartermaster: { enabled: true } };
    h.rpc = async (action, payload) => {
        calls.push({ action, payload });
        const res = await as(h.who, action, payload);
        const body = res.body as { data?: unknown; message?: string; code?: string };
        // As the API client throws a refusal: its words, its status and its code.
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
    t.operation_participants = [{ operation_id: OPS.open, user_id: ID.m1, rsvp_status: 'Accepted' }, { operation_id: OPS.open, user_id: ID.m2, rsvp_status: 'Accepted' }];
    t.quartermaster_issuances = [];
    world.users[ID.qm].permissions = ['qm:view', 'qm:manage', 'operations:view'];
    h.who = ID.qm;
    h.viewer = () => world.users[ID.qm] as unknown as Record<string, unknown>;
    h.has = (p) => (world.users[ID.qm].permissions as string[]).includes(p);
});
afterEach(cleanup);

describe('several members, one kit each', () => {
    it('ticks them into a list and issues one qm:issue_bulk per member, in the order picked; the dialog closes on the last', async () => {
        const submitted = vi.fn();
        dialog({ submitted });
        add('Pilot One');
        add('Pilot Three');
        add('Pilot Two');
        expect(picked()).toEqual(['Pilot One', 'Pilot Three', 'Pilot Two']);
        // Picked members leave the search's list.
        expect(screen.queryByRole('button', { name: 'Add Pilot One' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Issue to 3 members' }));
        await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
        expect(bulkCalls()).toEqual([ID.m1, ID.m3, ID.m2]);
        expect(issuedTo()).toEqual([ID.m1, ID.m3, ID.m2]);
        expect(h.toasts).toEqual(['Issued kit to 3 members']);
    });

    it('a member taken off the list is not issued', async () => {
        const submitted = vi.fn();
        dialog({ submitted });
        add('Pilot One');
        add('Pilot Two');
        fireEvent.click(screen.getByRole('button', { name: 'Take Pilot One off the list' }));
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
        expect(issuedTo()).toEqual([ID.m2]);
    });

    it('While a run is going nobody joins the list (search and Add held), so nobody is silently left out of it', async () => {
        const submitted = vi.fn();
        let release: () => void = () => undefined;
        const held = new Promise<void>((r) => { release = () => r(); });
        const rpc = h.rpc;
        h.rpc = async (action, payload) => { if (action === 'qm:issue_bulk') await held; return rpc(action, payload); };
        dialog({ submitted });
        add('Pilot One');
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        const late = await screen.findByRole('button', { name: 'Add Pilot Two' });
        await waitFor(() => expect(late).toBeDisabled());
        expect(screen.getByRole('textbox', { name: 'Search members' })).toBeDisabled();
        fireEvent.click(late);
        expect(picked()).toEqual(['Pilot One']);
        release();
        await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
        expect(issuedTo()).toEqual([ID.m1]);
        expect(h.toasts).toEqual(['Issued 1 item to Pilot One']);
    });

    it('stops at the first refusal and says how far it got; the issued leave the list, so a second press issues only the rest', async () => {
        const hold = suspend(ID.m2);
        const submitted = vi.fn();
        const some = vi.fn();
        dialog({ submitted, some });
        add('Pilot One');
        add('Pilot Two');
        add('Pilot Three');
        fireEvent.click(screen.getByRole('button', { name: 'Issue to 3 members' }));
        await waitFor(() => expect(screen.getByText(/1 of 3 issued\. Nothing was issued to Pilot Two\./)).toBeTruthy());
        expect(screen.getByText(/1 of 3 issued/).textContent).toMatch(/suspended/i);
        expect(issuedTo()).toEqual([ID.m1]);
        expect(bulkCalls()).toEqual([ID.m1, ID.m2]);
        expect(picked()).toEqual(['Pilot Two', 'Pilot Three']);
        expect(some).toHaveBeenCalledTimes(1);
        expect(submitted).not.toHaveBeenCalled();

        hold.lifted_at = '2026-11-30T00:00:00.000Z';
        fireEvent.click(screen.getByRole('button', { name: 'Issue to 2 members' }));
        await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
        expect(issuedTo()).toEqual([ID.m1, ID.m2, ID.m3]);
    });

    it('the first member refused: nothing was issued, and the list stands', async () => {
        suspend(ID.m1);
        dialog();
        add('Pilot One');
        add('Pilot Two');
        fireEvent.click(screen.getByRole('button', { name: 'Issue to 2 members' }));
        await waitFor(() => expect(screen.getByText(/Nothing was issued to Pilot One\./)).toBeTruthy());
        // It says how far the run got, not only who was refused.
        expect(screen.getByText(/Nothing was issued to Pilot One\./).textContent).toMatch(/^None of 2 issued\. Nothing was issued to Pilot One\. .*suspended/i);
        expect(issuedTo()).toEqual([]);
        expect(picked()).toEqual(['Pilot One', 'Pilot Two']);
    });

    it('the shelf must hold each line once per member: over it, the press is not offered and the line says so', () => {
        dialog();
        add('Pilot One');
        add('Pilot Two');
        add('Pilot Three');
        fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value: '4' } });
        expect(screen.getByText(/only 9 can go/)).toBeTruthy();
        expect(screen.getByText(/12 for 3 members/)).toBeTruthy();
        expect((screen.getByRole('button', { name: 'Issue to 3 members' }) as HTMLButtonElement).disabled).toBe(true);
        fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value: '3' } });
        expect((screen.getByRole('button', { name: 'Issue to 3 members' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it("units held for a buyer are not offered: the line says so, and past what is free the press is not offered", () => {
        render(<IssueKitModal members={ROSTER} seedItem={{ ...MEDKIT, quantityHeld: 7 }} onClose={() => undefined} onSubmitted={() => undefined} />);
        add('Pilot One');
        expect(screen.getByText(/9 on hand · 7 held for a buyer/)).toBeTruthy();
        const quantity = screen.getByRole('spinbutton', { name: 'Quantity' });
        expect(quantity.getAttribute('max')).toBe('2');
        fireEvent.change(quantity, { target: { value: '3' } });
        expect(screen.getByText(/only 2 can go/)).toBeTruthy();
        expect((screen.getByRole('button', { name: 'Issue' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('a kit refused on one line says which: the words name it and its row is marked until it is changed', async () => {
        const words = 'There is not enough Medkit on hand. Restock the line or count it first.';
        h.rpc = async (action) => {
            if (action !== 'qm:issue_bulk') return [];
            throw Object.assign(new Error(words), { status: 409, code: 'NOT_ENOUGH_ON_HAND', body: { code: 'NOT_ENOUGH_ON_HAND', message: words, inventoryId: KIT.medkit } });
        };
        dialog();
        add('Pilot One');
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        expect(await screen.findByText(`Nothing was issued. ${words}`)).toBeTruthy();
        expect(screen.getByText(/stopped the kit/)).toBeTruthy();
        fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value: '2' } });
        expect(screen.queryByText(/stopped the kit/)).toBeNull();
    });

    it('the line that stopped the kit, taken off and added again, comes back unmarked', async () => {
        const words = 'There is not enough Medkit on hand. Restock the line or count it first.';
        h.rpc = async (action) => {
            if (action !== 'qm:issue_bulk') return [MEDKIT];
            throw Object.assign(new Error(words), { status: 409, code: 'NOT_ENOUGH_ON_HAND', body: { code: 'NOT_ENOUGH_ON_HAND', message: words, inventoryId: KIT.medkit } });
        };
        dialog();
        add('Pilot One');
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        expect(await screen.findByText(/stopped the kit/)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
        fireEvent.click(screen.getByRole('button', { name: 'Remove line' }));
        fireEvent.click(await screen.findByRole('button', { name: /Medkit/ }));
        expect(screen.getByRole('spinbutton', { name: 'Quantity' })).toBeTruthy();
        expect(screen.queryByText(/stopped the kit/)).toBeNull();
    });

    it("a pick keeps focus in the dialog: Add goes on to the search, Take off to the next chip's Take off, or the search after the last", () => {
        dialog();
        const search = screen.getByRole('textbox', { name: 'Search members' });
        const press = (name: string) => { const b = screen.getByRole('button', { name }); b.focus(); fireEvent.click(b); };
        press('Add Pilot One');
        expect(document.activeElement).toBe(search);
        press('Add Pilot Two');
        press('Add Pilot Three');
        press('Take Pilot One off the list');
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Take Pilot Two off the list' }));
        press('Take Pilot Three off the list');
        expect(document.activeElement).toBe(search);
        expect(picked()).toEqual(['Pilot Two']);
    });

    it('one press, one issue: an answer lost after the kit went says so, and pressing again issues nothing twice', async () => {
        const submitted = vi.fn();
        const rpc = h.rpc;
        let drop = true;
        // The first press reaches the server and commits; its answer is lost on the way back (the wire's own words).
        h.rpc = async (action, payload) => {
            const out = await rpc(action, payload);
            if (action === 'qm:issue_bulk' && drop) { drop = false; throw new Error('Failed to fetch'); }
            return out;
        };
        dialog({ submitted });
        add('Pilot One');
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        await waitFor(() => expect(screen.getByText('No answer came back. Press Issue again to finish; nothing is issued twice.')).toBeTruthy());
        expect(issuedTo()).toEqual([ID.m1]);
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
        // The second press carried the first one's key: the server answered the first issue again, and issued nothing more.
        const keys = calls.filter((c) => c.action === 'qm:issue_bulk').map((c) => c.payload.pressKey);
        expect(keys).toHaveLength(2);
        expect(keys[0]).toEqual(keys[1]);
        expect(issuedTo()).toEqual([ID.m1]);
        expect(h.toasts).toEqual(['Issued 1 item to Pilot One']);
    });

    it('a refusal ends the press: pressing again sends a new one', async () => {
        const hold = suspend(ID.m1);
        dialog();
        add('Pilot One');
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        await waitFor(() => expect(screen.getByText(/^Nothing was issued\./)).toBeTruthy());
        hold.lifted_at = '2026-01-02T00:00:00.000Z';
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        await waitFor(() => expect(issuedTo()).toEqual([ID.m1]));
        const keys = calls.filter((c) => c.action === 'qm:issue_bulk').map((c) => c.payload.pressKey);
        expect(keys).toHaveLength(2);
        expect(keys[0]).not.toEqual(keys[1]);
    });

    it('a lost answer, then the kit changed: the next press sends the same key, issues nothing more, and they leave the list', async () => {
        const submitted = vi.fn();
        const some = vi.fn();
        const rpc = h.rpc;
        let drop = true;
        h.rpc = async (action, payload) => {
            const out = await rpc(action, payload);
            if (action === 'qm:issue_bulk' && drop) { drop = false; throw new Error('Failed to fetch'); }
            return out;
        };
        dialog({ submitted, some });
        add('Pilot One');
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        await waitFor(() => expect(screen.getByText('No answer came back. Press Issue again to finish; nothing is issued twice.')).toBeTruthy());
        expect(issuedTo()).toEqual([ID.m1]);
        // The quartermaster adds a note while the dialog waits, then presses Issue again as told.
        fireEvent.change(screen.getByPlaceholderText('Op Nightstorm'), { target: { value: 'Back by Friday' } });
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        await waitFor(() => expect(screen.getByText('Pilot One already has the kit as it was before the change, from the earlier press. Nothing more was issued to them.')).toBeTruthy());
        const keys = calls.filter((c) => c.action === 'qm:issue_bulk').map((c) => c.payload.pressKey);
        expect(keys).toHaveLength(2);
        expect(keys[0]).toEqual(keys[1]);
        expect(issuedTo()).toEqual([ID.m1]);
        expect(world.fake.tables.quartermaster_issuances[0].notes ?? null).toBeNull();
        // They hold the first kit: off the list, so no press can issue to them again; the page reads again.
        expect(screen.queryByRole('button', { name: 'Take Pilot One off the list' })).toBeNull();
        // Once on the lost answer (the kit may have gone), once on the earlier kit found to have gone.
        expect(some).toHaveBeenCalledTimes(2);
        expect(submitted).not.toHaveBeenCalled();
        expect(h.toasts).toEqual([]);
    });

    it('several members: the changed kit stops at the one whose earlier press went, and the rest get the changed kit', async () => {
        const rpc = h.rpc;
        let drop = true;
        h.rpc = async (action, payload) => {
            const out = await rpc(action, payload);
            if (action === 'qm:issue_bulk' && drop) { drop = false; throw new Error('Failed to fetch'); }
            return out;
        };
        dialog({ some: () => undefined });
        add('Pilot One');
        add('Pilot Two');
        fireEvent.click(screen.getByRole('button', { name: 'Issue to 2 members' }));
        await waitFor(() => expect(screen.getByText('No answer came back for Pilot One. Press Issue again to finish; nothing is issued twice.')).toBeTruthy());
        expect(issuedTo()).toEqual([ID.m1]);
        fireEvent.change(screen.getByPlaceholderText('Op Nightstorm'), { target: { value: 'Back by Friday' } });
        fireEvent.click(screen.getByRole('button', { name: 'Issue to 2 members' }));
        await waitFor(() => expect(screen.getByText('None of 2 issued. Pilot One already has the kit as it was before the change, from the earlier press. Nothing more was issued to them.')).toBeTruthy());
        expect(picked()).toEqual(['Pilot Two']);
        expect(issuedTo()).toEqual([ID.m1]);
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        await waitFor(() => expect(issuedTo()).toEqual([ID.m1, ID.m2]));
        expect(world.fake.tables.quartermaster_issuances.map((r) => r.notes ?? null)).toEqual([null, 'Back by Friday']);
    });
});

describe('an answer lost is told by no reply of the server, never by its words', () => {
    // The kit went, then the reply was lost on the way back in a way the browser words its own way: the body cut while read
    // (Chrome, Firefox, half a JSON body), or a proxy's page in place of our JSON (the API client's own words, with the status).
    it.each([
        ['the body cut (Chrome)', () => new TypeError('network error')],
        ['the body cut (Firefox)', () => new TypeError('Error in body stream')],
        ['half a body', () => new SyntaxError('Unexpected end of JSON input')],
        ["a proxy's 504 page", () => Object.assign(new Error('RPC action qm:issue_bulk failed: HTTP 504: <html>'), { status: 504 })],
    ])('%s: says no answer came back, keeps the key, and pressing again issues nothing twice', async (_how, lose) => {
        const submitted = vi.fn();
        const some = vi.fn();
        const rpc = h.rpc;
        let drop = true;
        h.rpc = async (action, payload) => {
            const out = await rpc(action, payload);
            if (action === 'qm:issue_bulk' && drop) { drop = false; throw lose(); }
            return out;
        };
        dialog({ submitted, some });
        add('Pilot One');
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        await waitFor(() => expect(screen.getByText('No answer came back. Press Issue again to finish; nothing is issued twice.')).toBeTruthy());
        expect(screen.queryByText(/Nothing was issued/)).toBeNull();
        expect(issuedTo()).toEqual([ID.m1]);
        // The page reads again: the kit may have gone.
        expect(some).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
        const keys = calls.filter((c) => c.action === 'qm:issue_bulk').map((c) => c.payload.pressKey);
        expect(keys).toHaveLength(2);
        expect(keys[0]).toEqual(keys[1]);
        expect(issuedTo()).toEqual([ID.m1]);
    });

    it('a refusal is a reply of the server (it carries a status): the key ends', () => {
        expect(answerLost(Object.assign(new Error('Pilot One may not draw kit.'), { status: 403 }))).toBe(false);
        expect(answerLost(Object.assign(new Error('Something went wrong.'), { status: 500 }))).toBe(false);
        expect(answerLost(new Error('Pilot One may not draw kit.'))).toBe(true);
        expect(answerLost('Failed to fetch')).toBe(true);
    });

    it('the answer lost, the dialog closed and opened again, the same kit pressed: the first answer, nothing issued twice', async () => {
        const submitted = vi.fn();
        const rpc = h.rpc;
        let drop = true;
        h.rpc = async (action, payload) => {
            const out = await rpc(action, payload);
            if (action === 'qm:issue_bulk' && drop) { drop = false; throw new TypeError('Failed to fetch'); }
            return out;
        };
        const first = dialog();
        add('Pilot One');
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        await waitFor(() => expect(screen.getByText('No answer came back. Press Issue again to finish; nothing is issued twice.')).toBeTruthy());
        expect(issuedTo()).toEqual([ID.m1]);
        first.unmount();
        dialog({ submitted });
        add('Pilot One');
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
        const keys = calls.filter((c) => c.action === 'qm:issue_bulk').map((c) => c.payload.pressKey);
        expect(keys).toHaveLength(2);
        expect(keys[0]).toEqual(keys[1]);
        expect(issuedTo()).toEqual([ID.m1]);
        expect(heldPress(ID.m1)).toBeUndefined();
    });

    it('the answer lost, the dialog opened again with a changed kit: PRESS_REUSED, nothing more issued, the page reads again', async () => {
        const some = vi.fn();
        const submitted = vi.fn();
        const rpc = h.rpc;
        let drop = true;
        h.rpc = async (action, payload) => {
            const out = await rpc(action, payload);
            if (action === 'qm:issue_bulk' && drop) { drop = false; throw new TypeError('Failed to fetch'); }
            return out;
        };
        const first = dialog();
        add('Pilot One');
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        await waitFor(() => expect(screen.getByText('No answer came back. Press Issue again to finish; nothing is issued twice.')).toBeTruthy());
        first.unmount();
        dialog({ submitted, some });
        add('Pilot One');
        fireEvent.change(screen.getByPlaceholderText('Op Nightstorm'), { target: { value: 'Back by Friday' } });
        fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
        await waitFor(() => expect(screen.getByText('Pilot One already has the kit as it was before the change, from the earlier press. Nothing more was issued to them.')).toBeTruthy());
        expect(issuedTo()).toEqual([ID.m1]);
        expect(some).toHaveBeenCalledTimes(1);
        expect(submitted).not.toHaveBeenCalled();
        expect(heldPress(ID.m1)).toBeUndefined();
    });

    it('a held press ages out with the server\'s (15 minutes from the first send)', () => {
        const at = Date.parse('2026-12-06T10:00:00.000Z');
        holdPress(ID.m1, { key: 'press-key-1', lines: [{ inventoryId: KIT.medkit, quantity: 1 }], operationId: '', at });
        expect(heldPress(ID.m1, at + 15 * 60_000 - 1)?.key).toBe('press-key-1');
        expect(heldPress(ID.m1, at + 15 * 60_000)).toBeUndefined();
        expect(heldPress(ID.m1, at)).toBeUndefined();
    });
});

describe('For an operation: Add the N still unequipped (op_kit)', () => {
    const chooseOp = async () => {
        const select = await screen.findByTestId('issue-kit-op') as HTMLSelectElement;
        await waitFor(() => expect(select.disabled).toBe(false));
        fireEvent.change(select, { target: { value: OPS.open } });
    };
    it('offers the roster\'s unequipped, adds them in one press, and offers nobody already on the list or on issue', async () => {
        world.fake.tables.quartermaster_issuances.push({ id: 77, organization_id: ORG, inventory_id: KIT.medkit, issued_to_user_id: ID.m1, quantity: 1, status: 'active', operation_uuid: OPS.open });
        world.fake.tables.operation_participants.push({ operation_id: OPS.open, user_id: ID.m3, rsvp_status: 'Accepted' });
        dialog();
        add('Pilot Three');
        await chooseOp();
        const offer = await screen.findByTestId('issue-kit-add-unequipped');
        // Pilot One has kit out for it; Pilot Three is on the list already: Pilot Two alone.
        expect(offer.textContent).toBe('Add the 1 still unequipped');
        expect(asked.some((q) => q.startsWith('op_kit'))).toBe(true);
        fireEvent.click(offer);
        expect(picked()).toEqual(['Pilot Three', 'Pilot Two']);
        expect(screen.queryByTestId('issue-kit-add-unequipped')).toBeNull();
    });

    it('Add the N still unequipped keeps focus in the dialog, on the search', async () => {
        dialog();
        await chooseOp();
        const offer = await screen.findByTestId('issue-kit-add-unequipped');
        offer.focus();
        fireEvent.click(offer);
        expect(picked()).toEqual(['Pilot One', 'Pilot Two']);
        expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search members' }));
    });

    it('a stopped run never offers again who it issued to, and reads the roster again: a second press cannot issue anyone twice', async () => {
        world.fake.tables.operation_participants.push({ operation_id: OPS.open, user_id: ID.m3, rsvp_status: 'Accepted' });
        suspend(ID.m3);
        // While the run is out, another quartermaster issues Pilot Two kit for the operation.
        const rpc = h.rpc;
        h.rpc = async (action, payload) => {
            if (action === 'qm:issue_bulk' && payload.issuedToUserId === ID.m3) {
                world.fake.tables.quartermaster_issuances.push({ id: 78, organization_id: ORG, inventory_id: KIT.medkit, issued_to_user_id: ID.m2, quantity: 1, status: 'active', operation_uuid: OPS.open });
            }
            return rpc(action, payload);
        };
        // The roster's read after the run is held until released, so what is offered before it lands is pinned.
        let held: Promise<void> | null = null;
        let release: () => void = () => undefined;
        const subset = h.subset;
        h.subset = async (q) => { if (held && q.startsWith('op_kit')) await held; return subset(q); };
        dialog({ some: () => undefined });
        await chooseOp();
        const offer = await screen.findByTestId('issue-kit-add-unequipped');
        expect(offer.textContent).toBe('Add the 3 still unequipped');
        fireEvent.click(offer);
        expect(picked()).toEqual(['Pilot One', 'Pilot Three', 'Pilot Two']);
        held = new Promise<void>((r) => { release = () => r(); });
        fireEvent.click(screen.getByRole('button', { name: 'Issue to 3 members' }));
        await waitFor(() => expect(screen.getByText(/1 of 3 issued\. Nothing was issued to Pilot Three\./)).toBeTruthy());
        expect(issuedTo()).toEqual([ID.m1, ID.m2]);
        // Pilot One has their kit: not offered, though the read from before the run still names them.
        expect(screen.queryByTestId('issue-kit-add-unequipped')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Take Pilot Three off the list' }));
        fireEvent.click(screen.getByRole('button', { name: 'Take Pilot Two off the list' }));
        expect(screen.getByTestId('issue-kit-add-unequipped').textContent).toBe('Add the 2 still unequipped');
        // The read again lands: Pilot Two had kit issued meanwhile, so Pilot Three alone is offered.
        release();
        await waitFor(() => expect(screen.getByTestId('issue-kit-add-unequipped').textContent).toBe('Add the 1 still unequipped'));
        fireEvent.click(screen.getByTestId('issue-kit-add-unequipped'));
        expect(picked()).toEqual(['Pilot Three']);
        expect(issuedTo().filter((id) => id === ID.m1)).toHaveLength(1);
    });

    it('read only with an operation chosen; a read that failed says so with Try again, never nobody', async () => {
        const real = h.subset;
        h.subset = async (q) => { if (q.startsWith('op_kit')) { asked.push(q); throw Object.assign(new Error('no'), { status: 500 }); } return real(q); };
        dialog();
        await screen.findByTestId('issue-kit-op');
        expect(asked.some((q) => q.startsWith('op_kit'))).toBe(false);
        await chooseOp();
        expect((await screen.findByTestId('issue-kit-unequipped-unread')).textContent).toContain('Couldn\'t read who is still unequipped.');
        h.subset = real;
        fireEvent.click(within(screen.getByTestId('issue-kit-unequipped-unread')).getByRole('button', { name: 'Try again' }));
        expect((await screen.findByTestId('issue-kit-add-unequipped')).textContent).toBe('Add the 2 still unequipped');
    });

    it('never offered on a record\'s locked Issue kit', async () => {
        render(<IssueKitModal members={ROSTER} seedItem={MEDKIT} seedMember={ROSTER[0] as never} lockMember onClose={() => undefined} onSubmitted={() => undefined} />);
        await chooseOp();
        await new Promise((r) => { setTimeout(r, 0); });
        expect(screen.queryByTestId('issue-kit-add-unequipped')).toBeNull();
        expect(asked.some((q) => q.startsWith('op_kit'))).toBe(false);
    });
});
