import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup, waitFor } from '@testing-library/react';

// =============================================================================
// Admin Console › Modules › Operations; the seat roles and the hull allowance (SeatRolesSetting)
// =============================================================================
// Beside the debrief window, for admin:config:features holders only (hidden, never greyed, otherwise): the roles list
// (add, weight ×0.1 to ×5.0, remove, reorder) and the allowance (Off, or a percentage, 10 offered); ONE save sends what
// changed through admin:update_operations_config, and a refusal is the server's own sentence. Here the save runs the
// REAL server function (lib/db/ops updateOperationsConfig) against a modelled settings row, so the words on screen are
// OPERATIONS_CONFIG_WORDS as thrown, and a refused save writes nothing. What the card says the settings are is only what
// it knows: unread is said, never an empty list or Off; an admin not sent them is offered no list to overwrite.

const ORG = 'org-seat-roles';
const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    config: null as unknown,
    stored: undefined as unknown,
    upserts: [] as Array<Record<string, unknown>>,
    sent: [] as Array<Record<string, unknown>>,
    refresh: vi.fn(),
    addToast: vi.fn(),
}));
vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        let write: { kind: 'insert' | 'update'; row: Record<string, unknown> } | null = null;
        let cas: ['is' | 'eq', unknown] | null = null;
        const scope: Record<string, unknown> = {};
        const b: Record<string, (...args: never[]) => unknown> = {
            select: () => {
                if (write === null) return b;
                const w = write;
                write = null;
                const rev = (h.stored as { rev?: unknown } | undefined)?.rev;
                const lands = w.kind === 'insert' ? h.stored === undefined : cas !== null && (cas[0] === 'is' ? rev === undefined || rev === null : String(rev) === String(cas[1]));
                if (!lands) return Promise.resolve({ data: [], error: null });
                h.upserts.push({ ...scope, ...w.row });
                h.stored = w.row.value;
                return Promise.resolve({ data: [{ key: 'operationsConfig' }], error: null });
            },
            eq: (col: string, value: unknown) => {
                if (table !== 'settings') return b;
                if (col === 'value->>rev') cas = ['eq', value];
                else scope[col] = value;
                return b;
            },
            // A save that moves the split looks for paid marks on the org's unsettled operations: there are none here.
            is: (col: string, value: unknown) => { if (table === 'settings' && col === 'value->>rev') cas = ['is', value]; return b; },
            gt: () => b,
            order: () => b,
            limit: async () => {
                if (table !== 'operations') throw new Error(`unmodelled read of ${table}`);
                return { data: [], error: null, count: 0 };
            },
            maybeSingle: async () => {
                if (table !== 'settings') throw new Error(`unmodelled read of ${table}`);
                return { data: h.stored === undefined ? null : { value: h.stored }, error: null };
            },
            // The write: an insert only where there is no row; else an update only over the revision read.
            update: (patch: Record<string, unknown>) => { write = { kind: 'update', row: patch }; return b; },
            upsert: (row: Record<string, unknown>) => {
                if (table !== 'settings') throw new Error(`unmodelled write of ${table}`);
                write = { kind: 'insert', row };
                return b;
            },
        };
        return b;
    };
    return {
        supabase: { from, rpc: async () => ({ data: null, error: null }), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { updateOperationsConfig, OPERATIONS_CONFIG_WORDS: W } = await import('../lib/db/ops');

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        // The client's one write, through the server's own function: its refusals are the words on screen.
        rpcAction: async (action: string, payload: Record<string, unknown>) => {
            if (action !== 'admin:update_operations_config') throw new Error(`unexpected ${action}`);
            h.sent.push(payload);
            return updateOperationsConfig(ORG, payload, 1);
        },
        refreshMainState: h.refresh,
    }),
}));
vi.mock('../contexts/OperationsContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../contexts/OperationsContext')>()),
    useOperationsConfig: () => h.config,
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));

const { default: SeatRolesSetting } = await import('../components/views/operations/debrief/SeatRolesSetting');

const ROLES = [{ label: 'Pilot', tenths: 15 }, { label: 'Gunner', tenths: 10 }];
const card = () => screen.getByTestId('seat-roles');
const rowsOf = () => within(card()).queryAllByTestId('seat-role-row');
const labels = () => rowsOf().map((r) => (within(r).getByRole('textbox', { name: /^Seat role \d+$/ }) as HTMLInputElement).value);
const save = async () => { await act(async () => { fireEvent.click(within(card()).getByRole('button', { name: 'Save' })); }); };
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

beforeEach(() => {
    h.perms = new Set(['admin:config:features', 'operations:view']);
    h.config = { debriefLockDays: 21, seatRoles: ROLES, hullAllowancePercent: 0 };
    h.stored = { debriefLockDays: 21, seatRoles: ROLES, hullAllowancePercent: 0 };
    h.upserts = [];
    h.sent = [];
    h.refresh.mockReset();
    h.refresh.mockResolvedValue(undefined);
    h.addToast.mockReset();
});
afterEach(cleanup);

describe('who sees it', () => {
    it('is hidden without admin:config:features (operations:view alone, or gov:admin), and drawn with it', () => {
        h.perms = new Set(['operations:view', 'gov:admin']);
        const { container } = render(<SeatRolesSetting />);
        expect(container).toBeEmptyDOMElement();
        cleanup();
        h.perms = new Set(['admin:config:features', 'operations:view']);
        render(<SeatRolesSetting />);
        expect(within(card()).getByRole('heading', { name: 'Seat roles' })).toBeInTheDocument();
        expect(within(card()).getByRole('heading', { name: 'Hull allowance' })).toBeInTheDocument();
    });
});

describe('the roles list: add, weight, remove, reorder; one save', () => {
    it('draws the org\'s list in its order with each weight, and sends the edited list whole, in the order shown', async () => {
        render(<SeatRolesSetting />);
        expect(labels()).toEqual(['Pilot', 'Gunner']);
        expect((within(card()).getByRole('textbox', { name: 'Weight of Pilot' }) as HTMLInputElement).value).toBe('1.5');
        expect(within(card()).getByRole('button', { name: 'Save' })).toBeDisabled();
        // Add Medic at ×1.2, lift it over Gunner, take Pilot off.
        fireEvent.click(within(card()).getByRole('button', { name: 'Add a role' }));
        type(within(card()).getByRole('textbox', { name: 'Seat role 3' }), 'Medic');
        type(within(card()).getByRole('textbox', { name: 'Weight of Medic' }), '1.2');
        // The first row has no Move up and the last no Move down: hidden, never greyed.
        expect(within(card()).queryByRole('button', { name: 'Move Pilot up' })).toBeNull();
        expect(within(card()).queryByRole('button', { name: 'Move Medic down' })).toBeNull();
        fireEvent.click(within(card()).getByRole('button', { name: 'Move Medic up' }));
        fireEvent.click(within(card()).getByRole('button', { name: 'Remove Pilot' }));
        expect(labels()).toEqual(['Medic', 'Gunner']);
        await save();
        // One call, the list only (the allowance was not touched, so it is kept as stored).
        expect(h.sent).toEqual([{ seatRoles: [{ label: 'Medic', tenths: 12 }, { label: 'Gunner', tenths: 10 }] }]);
        // The save keeps the list it replaced, for the operations whose debrief had locked.
        expect(h.stored).toEqual({ debriefLockDays: 21, seatRoles: [{ label: 'Medic', tenths: 12 }, { label: 'Gunner', tenths: 10 }], hullAllowancePercent: 0, splitHistory: expect.objectContaining({ since: null }), rev: 1 });
        expect(h.refresh).toHaveBeenCalledTimes(1);
        expect(within(card()).queryByRole('alert')).toBeNull();
    });

    it('an edit put back as it was sends nothing', () => {
        render(<SeatRolesSetting />);
        const weight = within(card()).getByRole('textbox', { name: 'Weight of Gunner' });
        type(weight, '2');
        expect(within(card()).getByRole('button', { name: 'Save' })).toBeEnabled();
        type(weight, '1.0');
        expect(within(card()).getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('stops offering Add a role at 30 (hidden, never greyed)', () => {
        h.config = { debriefLockDays: 21, seatRoles: Array.from({ length: 30 }, (_, i) => ({ label: `Role ${i + 1}`, tenths: 10 })), hullAllowancePercent: 0 };
        render(<SeatRolesSetting />);
        expect(rowsOf()).toHaveLength(30);
        expect(within(card()).queryByRole('button', { name: 'Add a role' })).toBeNull();
    });
});

describe('a pasted long label is refused in words, never cut', () => {
    it('the field keeps every character and the save says the server\'s sentence', async () => {
        render(<SeatRolesSetting />);
        const field = within(card()).getByRole('textbox', { name: 'Seat role 2' });
        expect(field).not.toHaveAttribute('maxlength');
        const long = 'L'.repeat(41);
        type(field, long);
        expect(field).toHaveValue(long);
        await save();
        expect(await within(card()).findByTestId('seat-roles-refusal')).toHaveTextContent(W.roleLabel);
        expect(h.upserts).toEqual([]);
    });
});

describe('refusals keep the server\'s words, and a refused save writes nothing', () => {
    const refusalAfter = async (edit: () => void) => {
        render(<SeatRolesSetting />);
        edit();
        await save();
        await waitFor(() => expect(within(card()).getByRole('alert')).toBeInTheDocument());
        const words = within(card()).getByRole('alert').textContent;
        cleanup();
        return words;
    };

    it('two roles the same name, a weight that is not a tenth or no number, a name left empty, an allowance past 20', async () => {
        expect(await refusalAfter(() => type(within(card()).getByRole('textbox', { name: 'Seat role 2' }), ' pilot'))).toBe(W.roleTwice);
        expect(await refusalAfter(() => type(within(card()).getByRole('textbox', { name: 'Weight of Gunner' }), '1.55'))).toBe(W.roleWeight);
        expect(await refusalAfter(() => type(within(card()).getByRole('textbox', { name: 'Weight of Gunner' }), ''))).toBe(W.roleWeight);
        expect(await refusalAfter(() => type(within(card()).getByRole('textbox', { name: 'Weight of Gunner' }), '6'))).toBe(W.roleWeight);
        expect(await refusalAfter(() => type(within(card()).getByRole('textbox', { name: 'Seat role 2' }), '<b></b>'))).toBe(W.roleLabel);
        expect(await refusalAfter(() => {
            fireEvent.click(within(card()).getByRole('radio', { name: 'A share per hull' }));
            type(within(card()).getByRole('textbox', { name: /Percent per hull/ }), '25');
        })).toBe(W.allowance);
        expect(await refusalAfter(() => {
            fireEvent.click(within(card()).getByRole('radio', { name: 'A share per hull' }));
            type(within(card()).getByRole('textbox', { name: /Percent per hull/ }), '');
        })).toBe(W.allowance);
        expect(h.upserts).toEqual([]);
    });
});

describe('the allowance: Off, or a percentage, 10 offered', () => {
    it('turned on it offers 10 and sends only the allowance; turned off again it sends 0', async () => {
        render(<SeatRolesSetting />);
        expect(within(card()).getByRole('radio', { name: 'Off' })).toHaveAttribute('aria-checked', 'true');
        expect(within(card()).queryByRole('textbox', { name: /Percent per hull/ })).toBeNull();
        fireEvent.click(within(card()).getByRole('radio', { name: 'A share per hull' }));
        expect((within(card()).getByRole('textbox', { name: /Percent per hull/ }) as HTMLInputElement).value).toBe('10');
        await save();
        expect(h.sent).toEqual([{ hullAllowancePercent: 10 }]);
        expect(h.stored).toEqual({ debriefLockDays: 21, seatRoles: ROLES, hullAllowancePercent: 10, splitHistory: expect.objectContaining({ since: null }), rev: 1 });
        cleanup();
        h.config = { debriefLockDays: 21, seatRoles: ROLES, hullAllowancePercent: 10 };
        render(<SeatRolesSetting />);
        expect(within(card()).getByRole('radio', { name: 'A share per hull' })).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(within(card()).getByRole('radio', { name: 'Off' }));
        await save();
        expect(h.sent.at(-1)).toEqual({ hullAllowancePercent: 0 });
    });
});

describe('only what it knows', () => {
    it('a list or allowance the server left out (stored out of its shape) is said to be unread, never an empty list or Off', () => {
        h.config = { debriefLockDays: 21 };
        render(<SeatRolesSetting />);
        expect(within(card()).getByTestId('seat-roles-unread')).toHaveTextContent("Couldn't read the seat roles. Saving a list replaces them.");
        expect(within(card()).queryByTestId('seat-roles-none')).toBeNull();
        expect(within(card()).getByTestId('hull-allowance-unread')).toBeInTheDocument();
        expect(within(card()).getByRole('radio', { name: 'Off' })).toHaveAttribute('aria-checked', 'false');
        expect(within(card()).getByRole('radio', { name: 'A share per hull' })).toHaveAttribute('aria-checked', 'false');
    });

    it('for an operations:view holder a bundle with no settings is none set: no roles yet, the allowance Off', () => {
        h.config = null;
        render(<SeatRolesSetting />);
        expect(within(card()).getByTestId('seat-roles-none')).toHaveTextContent('No seat roles yet. Every member weighs ×1.');
        expect(within(card()).getByRole('radio', { name: 'Off' })).toHaveAttribute('aria-checked', 'true');
    });

    it('an admin who is not sent the settings is told so and offered no list to overwrite unseen', () => {
        h.perms = new Set(['admin:config:features']);
        h.config = null;
        render(<SeatRolesSetting />);
        expect(card()).toHaveTextContent("Couldn't read the seat roles or the hull allowance.");
        expect(within(card()).queryByRole('button', { name: /Save|Add a role/ })).toBeNull();
        expect(within(card()).queryByRole('radiogroup')).toBeNull();
    });
});
