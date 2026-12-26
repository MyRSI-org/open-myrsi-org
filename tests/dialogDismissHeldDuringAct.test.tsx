import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, waitFor } from '@testing-library/react';
import React from 'react';
import type { ReactNode } from 'react';

// =============================================================================
// A dialog that says its failure inside itself is held while its act runs. The kit Modal's `busy` keeps Esc, the backdrop
// and the X; the dialog's own dismiss in its footer (Done, Cancel) is disabled for the same time. A dismiss left live
// would shut the dialog mid-act, and the refusal that lands after would be set into a dialog that is gone: said nowhere
// (the toast it once raised is gone too). Each dialog is driven to its act with the server holding its answer: the
// footer's dismiss is disabled and pressing it keeps the dialog, Esc keeps it, and the refusal that lands is said in it.
// =============================================================================

const REFUSED = 'Refused by the server for this test.';

const h = vi.hoisted(() => ({
    held: { gate: null as Promise<void> | null },
    rpcAction: vi.fn(async (_a: string, _p?: Record<string, unknown>): Promise<unknown> => undefined),
    addToast: vi.fn(),
    confirm: vi.fn(async (_o?: unknown) => true),
}));

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => []), getStateSubset: vi.fn(async () => null) } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction, refreshWiki: vi.fn(async () => undefined), orgMeta: { features: {} } }) }));
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: h.rpcAction }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [], dutyMode: 'availability' }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Me', organizationId: 'org', permissions: [] }, hasPermission: () => true }),
    useFormatDate: () => ({ date: (d: unknown) => String(d), dateTime: (d: unknown) => String(d), time: (d: unknown) => String(d) }),
}));

const { default: HealthCheck } = await import('../components/views/admin/console/home/HealthCheck');
const { ImportDialog } = await import('../components/views/wiki/WikiTools');
const { default: AwayDialog } = await import('../components/views/personnel/record/AwayDialog');

const DAY = 86_400_000;
const dayAhead = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

/** The page the dialog sits on: it shuts the dialog as the caller would. */
function Host({ draw }: { draw: (close: () => void) => ReactNode }) {
    const [open, setOpen] = React.useState(true);
    return <>{open && draw(() => setOpen(false))}</>;
}

type Case = [name: string, title: string, dismiss: string, draw: (close: () => void) => ReactNode, start: (dialog: HTMLElement) => Promise<void>];

const CASES: ReadonlyArray<Case> = [
    ['HealthCheck (repair)', 'Health check', 'Done', (close) => <HealthCheck onClose={close} />,
        async (d) => {
            await within(d).findByRole('button', { name: 'Repair' });
            await act(async () => { fireEvent.click(within(d).getByRole('button', { name: 'Repair' })); });
        }],
    ['ImportDialog (wiki import)', 'Import a wiki export', 'Cancel', (close) => <ImportDialog onClose={close} />,
        async (d) => {
            const file = new File([JSON.stringify({ version: 2, pages: [{ id: 'p1', title: 'Home', slug: 'home' }] })], 'wiki.json', { type: 'application/json' });
            const input = d.querySelector<HTMLInputElement>('input[type=file]');
            if (!input) throw new Error('no file input');
            await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
            await waitFor(() => expect(within(d).getByText('wiki.json')).toBeInTheDocument());
            await act(async () => { fireEvent.click(within(d).getByRole('button', { name: 'Import' })); });
        }],
    ['AwayDialog (end away)', 'Away', 'Cancel', (close) => <AwayDialog current={{ startsOn: dayAhead(-2), endsOn: dayAhead(3) }} onClose={close} onChanged={() => undefined} />,
        async (d) => { await act(async () => { fireEvent.click(within(d).getByRole('button', { name: 'End away' })); }); }],
    ['AwayDialog (save)', 'Away', 'Cancel', (close) => <AwayDialog current={{ startsOn: dayAhead(2), endsOn: dayAhead(3) }} onClose={close} onChanged={() => undefined} />,
        async (d) => {
            fireEvent.change(within(d).getByLabelText('Last day'), { target: { value: dayAhead(6) } });
            await act(async () => { fireEvent.click(within(d).getByRole('button', { name: 'Save' })); });
        }],
];

beforeEach(() => {
    h.held.gate = null;
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async (action: string) => {
        if (action === 'admin:db:check') return [{ check: 'Permission sets', status: 'WARNING', count: 2, action: 'Repairable' }];
        if (action === 'personnel:away_watch_count') return { count: 0 };
        if (h.held.gate) await h.held.gate;
        throw new Error(REFUSED);
    });
    h.addToast.mockClear();
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
});

describe('while its act runs a dialog cannot be shut, so the refusal that lands is said in it', () => {
    it.each(CASES)('%s: the footer dismiss waits, Esc keeps it, and the refusal is said inside', async (_name, title, dismiss, draw, start) => {
        let land: () => void = () => undefined;
        h.held.gate = new Promise<void>((resolve) => { land = resolve; });
        render(<Host draw={draw} />);
        const dialog = screen.getByRole('dialog', { name: title });
        await start(dialog);

        const button = within(dialog).getByRole('button', { name: dismiss });
        expect(button).toBeDisabled();
        await act(async () => { fireEvent.click(button); });
        expect(screen.getByRole('dialog', { name: title })).toBe(dialog);
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        expect(screen.getByRole('dialog', { name: title })).toBe(dialog);

        await act(async () => { land(); });
        await waitFor(() => expect(dialog.textContent).toContain(REFUSED));
        expect(within(dialog).getByRole('button', { name: dismiss })).not.toBeDisabled();
    });
});
