import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

// Home's Health check, Repair: when the Client set is still unplaced after Repair ran, the server says what it could not
// place and why in `message` and marks `clientRoleUnplaced`; the console shows those words as a warning, never as a plain
// "Repaired". The check stays open after a Repair (it runs again), so anything short of a clean repair is said INSIDE it (a
// toast would sit under its backdrop); a repair with something left over in a warning over the check, a Repair that stopped
// in the dialog's refusal line. Only a clean repair is a toast.

const h = vi.hoisted(() => ({
    repair: { message: 'Database repair complete.' } as Record<string, unknown>,
    toasts: [] as Array<{ title: string; options: { variant?: string; description?: string } }>,
}));

vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        rpcAction: async (action: string) => {
            if (action === 'admin:db:check') return [{ check: 'Users Missing Role', status: 'WARNING', count: 1, action: 'Repairable' }];
            if (action === 'admin:db:repair') return h.repair;
            return {};
        },
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({
        addToast: (title: string, _a: unknown, _b: unknown, options: { variant?: string; description?: string }) => { h.toasts.push({ title, options }); },
        confirm: async () => true,
    }),
}));

const HealthCheck = (await import('../components/views/admin/console/home/HealthCheck')).default;

afterEach(() => { cleanup(); h.toasts = []; });

/** Repair, then what the dialog says (its alerts) once the check has run again. */
const repair = async () => {
    render(React.createElement(HealthCheck, { onClose: () => undefined }));
    const dialog = screen.getByRole('dialog', { name: 'Health check' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Repair' }));
    await within(dialog).findByRole('button', { name: 'Repair' });
    return { dialog, alerts: () => within(dialog).queryAllByRole('alert').map((a) => a.textContent ?? '') };
};

const LEFT: ReadonlyArray<[string, string, Record<string, unknown>]> = [
    ['Repaired, but the Client set is not identified',
        'Database repair complete. Repair could not identify this org\'s Client set: the set named "Client" was left as an ordinary set, because "Customers" may be the built-in Client set renamed.',
        { clientRoleUnplaced: true }],
    ['Repaired, but the Admin check did not run',
        "Database repair complete. Repair couldn't check whether this org has an Admin. Run Repair again.",
        { adminUnchecked: true }],
    // Repair names no Admin, and leaves the fixes that move permissions to the Admin role.
    ['Repaired, but nobody holds the Admin role',
        "Database repair complete. Nobody holds the Admin role. Whoever runs this server restarts it: a new setup code is in its log, and whoever enters it gets the Admin role.",
        { noAdmin: true }],
    ['Repaired, but some fixes need an Admin',
        'Database repair complete. Some fixes change who holds which permissions, so they were left for an Admin to run Repair.',
        { leftForAdmin: true }],
    ['Repaired, but the permission sets were not checked',
        "Database repair complete. Repair couldn't check whether this org's permission sets are complete, so it put none of them back to the defaults. Run Repair again.",
        { setsUnchecked: true }],
    ['Repaired, but some fixes did not go through',
        "Database repair complete. Repair couldn't finish every fix, so some records were left as they were. Run Repair again.",
        { stepsFailed: true }],
];

describe('the Health check says what Repair could not do, inside itself', () => {
    for (const [title, words, flag] of LEFT) {
        it(`${title}: a warning in the check with the server's words, no toast`, async () => {
            h.repair = { success: true, message: words, ...flag };
            const { dialog, alerts } = await repair();
            await waitFor(() => expect(within(dialog).getByTestId('health-repair-left')).toHaveTextContent(title));
            expect(within(dialog).getByTestId('health-repair-left')).toHaveTextContent(words);
            expect(alerts()).toHaveLength(1);
            expect(h.toasts).toEqual([]);
        });
    }

    it("a Repair that stopped: the dialog's refusal line, never titled as repaired, with the server's words, no toast", async () => {
        const words = 'Repair stopped before the permission sets were rebuilt.';
        h.repair = { success: false, message: words, stepsFailed: true };
        const { dialog, alerts } = await repair();
        await waitFor(() => expect(alerts()).toEqual([`Repair stopped. ${words}`]));
        expect(dialog.textContent).not.toContain('Repaired');
        expect(within(dialog).queryByTestId('health-repair-left')).toBeNull();
        expect(h.toasts).toEqual([]);
    });

    it('placed: a plain success toast, nothing said in the check', async () => {
        h.repair = { success: true, message: 'Database repair complete.' };
        const { alerts } = await repair();
        await waitFor(() => expect(h.toasts).toHaveLength(1));
        expect(h.toasts[0]).toEqual({ title: 'Repaired', options: { variant: 'success', description: 'Database repair complete.' } });
        expect(alerts()).toEqual([]);
    });
});
