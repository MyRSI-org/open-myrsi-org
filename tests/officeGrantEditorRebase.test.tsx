import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { makeOfficeGrantsDb, rowsWhere, type Row } from './fixtures/officeGrantsDb';

// =============================================================================
// The office editor's own realtime re-read never moves its base under a draft
// =============================================================================
// The editor's list re-reads on every `government_update { kind: 'structure' }` (every office save emits one) without
// remounting, so the editor gets a new `office.named` while a draft is open. Now the editor carries its OWN change onto
// the list read now and says the office moved; the save sends that list as its base, and the other editor's change
// stands. Runs the real editor, then its payload through the REAL writer.

const h = vi.hoisted(() => ({
    rpc: [] as Array<[string, Record<string, unknown>]>,
    db: null as unknown as import('./fixtures/officeGrantsDb').OfficeGrantsDb,
}));

vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        rpcAction: async (action: string, payload: Record<string, unknown>) => {
            h.rpc.push([action, payload]);
            if (action === 'gov:preview_office_grants') return { officeId: 10, live: true, seated: 1, members: [], saturated: false };
            return {};
        },
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: () => undefined }) }));
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: async () => undefined,
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' }, admin: { id: 4, name: 'Admin' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({ notify: async () => ({ recipientIds: [], notificationIds: [] }), resolveNotifications: async () => 0 }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: { warn: () => undefined, info: () => undefined } }));

const OfficeGrantEditor = (await import('../components/views/admin/console/structure/officeGrants/OfficeGrantEditor')).default;
const { updateGovernmentPosition } = await import('../lib/db/government/structure');
const { rebaseDraft } = await import('../components/views/admin/console/structure/officeGrants/officeGrantsModel');

const NO_POWERS = { elected: false, propose: false, vote: false, veto: false, call: false, issue: false };
const office = (named: string[]) => ({ id: 10, name: 'QG', icon: null, named, apex: true, apexByPowers: false, powers: NO_POWERS });
const editor = {
    grantsEnabled: true, governmentOn: true,
    released: [
        { name: 'qm:manage', label: 'Run the armoury', category: 'Q' },
        { name: 'warehouse:manage', label: 'Approve withdrawals', category: 'W' },
        { name: 'fleet:manage', label: 'Run the fleet', category: 'F' },
    ],
    branches: [], unbranched: [], labels: {}, saturated: false,
};
// Editor A: their role holds qm:manage and fleet:manage, NOT warehouse:manage.
const holds = { editorIsAdmin: false, roleGrants: new Set(['qm:manage', 'fleet:manage']) };

type Saved = { positionId: number; updates: { permissionsGranted: string[] }; baseNamed: string[] };
const saves = () => h.rpc.filter(([a]) => a === 'gov:update_position').map(([, p]) => p as unknown as Saved);
const lines = (kind: 'added' | 'removed') => [...document.querySelectorAll(`[data-change-line="${kind}"]`)].map((n) => n.textContent ?? '');
const saveButton = () => screen.getAllByTestId('office-save')[0] as HTMLButtonElement;
const previewedFor = (names: string[]) => h.rpc.some(([a, p]) => a === 'gov:preview_office_grants'
    && JSON.stringify([...(p.permissions as string[])].sort()) === JSON.stringify([...names].sort()));

function mount(named: string[]) {
    const onSaved = vi.fn(async () => undefined);
    const view = render(<OfficeGrantEditor office={office(named) as never} editor={editor as never} holds={holds} onSaved={onSaved} />);
    const reread = (next: string[]) => view.rerender(<OfficeGrantEditor office={office(next) as never} editor={editor as never} holds={holds} onSaved={onSaved} />);
    return { reread, onSaved };
}

beforeEach(() => { h.rpc = []; });
afterEach(() => cleanup());

describe('a re-read under an open draft', () => {
    it('another editor\'s addition in between is kept: the draft carries only its own change, says so, and the real writer keeps both', async () => {
        const { reread } = mount(['qm:manage']);
        fireEvent.click(screen.getByRole('button', { name: 'Remove Run the armoury from QG' }));
        expect(lines('removed')).toHaveLength(1);
        // The system Admin adds warehouse:manage; their save's relay re-reads this editor's list.
        reread(['qm:manage', 'warehouse:manage']);
        expect(screen.getByTestId('office-stale')).toHaveTextContent('The office was changed by someone else and has been reloaded. Review your change, then save.');
        // Only this editor's own change is on the rail; the Admin's addition is not shown as being taken off.
        expect(lines('removed')).toEqual([expect.stringContaining('Run the armoury')]);
        expect(lines('added')).toEqual([]);
        await waitFor(() => expect(previewedFor(['warehouse:manage'])).toBe(true), { timeout: 3000 });
        await waitFor(() => expect(saveButton().disabled).toBe(false), { timeout: 3000 });
        await act(async () => { fireEvent.click(saveButton()); });
        expect(saves()).toEqual([{ positionId: 10, updates: { permissionsGranted: ['warehouse:manage'] }, baseNamed: ['qm:manage', 'warehouse:manage'] }]);

        // That payload through the REAL writer, over a store where office 10 carries what the Admin left.
        h.db = makeOfficeGrantsDb({
            permissions: ['qm:manage', 'warehouse:manage', 'fleet:manage'].map((name, i) => ({ id: i + 1, name, description: name })),
            roles: [1, 2, 4, 6].map((id) => ({ id, organization_id: 'org-1' })),
            role_permissions: [{ role_id: 6, permission_id: 1 }, { role_id: 6, permission_id: 3 }, { role_id: 4, permission_id: 1 }, { role_id: 4, permission_id: 2 }, { role_id: 4, permission_id: 3 }],
            users: [{ id: 47, organization_id: 'org-1', role_id: 6, name: 'a', display_name: null, deleted_at: null }],
            government_branches: [{ id: 1, organization_id: 'org-1', name: 'E', branch_type: 'Executive', archived_at: null }],
            government_positions: [{ id: 10, organization_id: 'org-1', name: 'QG', branch_id: 1, fill_method: 'Appointed', max_holders: 5, term_length_days: null, archived_at: null, permissions_granted: ['qm:manage', 'warehouse:manage'], can_vote_legislation: false, can_propose_legislation: false, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false }],
            government_position_holders: [], organization_bans: [],
            office_grant_policy: [{ organization_id: 'org-1', grants_enabled: true, released: ['qm:manage', 'warehouse:manage', 'fleet:manage'], updated_by_id: null, updated_at: '2026-10-01T00:00:00.000Z' }],
        });
        const save = saves()[0];
        await updateGovernmentPosition(10, save.updates as never, 'org-1', { id: 47, roleId: 6 }, { baseNamed: save.baseNamed });
        expect((rowsWhere(h.db, 'government_positions', { id: 10 })[0] as Row).permissions_granted).toEqual(['warehouse:manage']);
    });

    it('a name another editor took off in between is not put back by an older draft that only added one', async () => {
        const { reread } = mount(['qm:manage', 'warehouse:manage']);
        fireEvent.click(screen.getByRole('button', { name: 'Add permissions' }));
        fireEvent.click(screen.getByRole('checkbox', { name: /Run the fleet/ }));
        reread(['qm:manage']);
        expect(screen.getByTestId('office-stale')).toBeInTheDocument();
        expect(lines('added')).toEqual([expect.stringContaining('Run the fleet')]);
        expect(lines('removed')).toEqual([]);
        await waitFor(() => expect(previewedFor(['qm:manage', 'fleet:manage'])).toBe(true), { timeout: 3000 });
        await waitFor(() => expect(saveButton().disabled).toBe(false), { timeout: 3000 });
        await act(async () => { fireEvent.click(saveButton()); });
        expect(saves()[0]).toEqual({ positionId: 10, updates: { permissionsGranted: ['qm:manage', 'fleet:manage'] }, baseNamed: ['qm:manage'] });
    });

    it('this editor\'s own save read back says nothing and leaves nothing to save', async () => {
        const { reread } = mount(['qm:manage']);
        fireEvent.click(screen.getByRole('button', { name: 'Remove Run the armoury from QG' }));
        reread([]);
        expect(screen.queryByTestId('office-stale')).toBeNull();
        expect(lines('removed')).toEqual([]);
        expect(saveButton().disabled).toBe(true);
    });

    it('a re-read of the same list keeps the draft as it is and says nothing', async () => {
        const { reread } = mount(['qm:manage']);
        fireEvent.click(screen.getByRole('button', { name: 'Remove Run the armoury from QG' }));
        reread(['qm:manage']);
        expect(screen.queryByTestId('office-stale')).toBeNull();
        expect(lines('removed')).toEqual([expect.stringContaining('Run the armoury')]);
    });

    it('with no draft open, the editor follows the office silently', () => {
        const { reread } = mount(['qm:manage']);
        reread(['qm:manage', 'warehouse:manage']);
        expect(screen.queryByTestId('office-stale')).toBeNull();
        expect(lines('removed')).toEqual([]);
        expect(lines('added')).toEqual([]);
        expect(screen.getAllByText('Approve withdrawals').length).toBeGreaterThan(0);
    });
});

describe('rebaseDraft', () => {
    it('carries the own change onto the list read now, in the draft\'s order', () => {
        expect(rebaseDraft(['a'], [], ['a', 'b'])).toEqual({ draft: ['b'], moved: true });
        expect(rebaseDraft(['a', 'b'], ['a', 'b', 'c'], ['a'])).toEqual({ draft: ['a', 'c'], moved: true });
        expect(rebaseDraft(['a'], ['a', 'd', 'c'], ['a', 'c'])).toEqual({ draft: ['a', 'c', 'd'], moved: true });
    });
    it('moved only when the office changed some other way than the draft', () => {
        expect(rebaseDraft(['a'], ['b'], ['b'])).toEqual({ draft: ['b'], moved: false });
        expect(rebaseDraft(['a'], ['b'], ['a'])).toEqual({ draft: ['b'], moved: false });
        expect(rebaseDraft(['a'], [], ['b']).moved).toBe(true);
    });
});
