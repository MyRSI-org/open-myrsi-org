import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';

// =============================================================================
// Administer's "Who can see it" on The series says which operations its clearance did not reach, never a bare "Saved."
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'Europe/London', dateFormat: 'iso_24h' } }),
}));

vi.mock('../services/apiService', () => ({ default: { getStateSubset: async () => ({ alliancePartners: { for: 'joint_ops', partners: [] } }), getOperation: vi.fn() } }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn(async () => ({ deputy: [], saturated: false })), orgMeta: { clientRoleId: 1, features: { alliances: { enabled: false } } } }) }));
const hq = vi.hoisted(() => ({ confirm: vi.fn(async (_o?: unknown) => true) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: (o: unknown) => hq.confirm(o) }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Rhea Voss', organizationId: 'org-1' }, hasPermission: () => true }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({
        operationTemplates: [], operations: [], updateOperationDetails: vi.fn(), deleteOperation: vi.fn(),
        extractTemplateFromOperation: vi.fn(), createOperationTemplate: vi.fn(), grantRun: vi.fn(), revokeRun: vi.fn(),
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn(), viewOperationDetails: vi.fn() }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [], members: [], rosterState: 'loaded' }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ discordConfig: {} }) }));

import AdministerDialog from '../components/views/operations/shell/AdministerDialog';
import { OrderWriteProvider } from '../components/views/operations/plan/orderWrite';
import type { HydratedOperation } from '../types';

const OP = {
    id: 'op-1', name: 'IRON TIDE', status: 'Scheduled', organizationId: 'org-1', ownerId: 5, participants: [], log: [], alliedOrgs: [], runDeputies: [],
    series: { id: 's-1', rev: 4, occurrences: 6 },
} as unknown as HydratedOperation;
const ABILITIES = { host: true, concluded: false, editSettings: true, staff: true } as never;

afterEach(() => cleanup());

async function saveWith(answer: unknown): Promise<HTMLElement> {
    const write = vi.fn(async () => answer);
    await act(async () => {
        render(
            <OrderWriteProvider value={{ scope: 'series', write }}>
                <AdministerDialog operation={OP} abilities={ABILITIES} onClose={() => undefined} onDeleted={() => undefined} />
            </OrderWriteProvider>,
        );
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save who can see it' })); });
    expect(write).toHaveBeenCalledTimes(1);
    return screen.getByText(/^Saved\./);
}

describe('Administer: a save on The series', () => {
    it('names each operation it could not save, as an alert', async () => {
        const note = await saveWith({ rev: 5, reached: ['op-2'], failed: [{ operationId: 'op-3', seq: 3, scheduledStart: null, words: 'That marker is not this org\'s.' }], takenOver: false, fillResumes: false });
        expect(note).toHaveTextContent('Saved. 1 operation follows. Not saved on 3 of 6: That marker is not this org\'s.');
        expect(note).toHaveAttribute('role', 'alert');
    });

    it('every instance reached reads as the series line; this operation alone stays a plain Saved', async () => {
        expect(await saveWith({ rev: 5, reached: ['op-2', 'op-3'], failed: [], takenOver: false, fillResumes: false })).toHaveTextContent(/^Saved\. 2 operations follow\.$/);
        cleanup();
        const plain = await saveWith(undefined);
        expect(plain).toHaveTextContent(/^Saved\.$/);
        expect(plain).toHaveAttribute('role', 'status');
    });
});

// Administer is a section of the operation's page, not a dialog. Each section holds its own fields, and Done asks in place
// (never the browser's box, never a dialog) while any of them does.
describe('Administer asks in place before a section\'s typed or picked field is dropped', () => {
    const draw = (close: () => void) => render(
        <OrderWriteProvider value={{ scope: 'series', write: vi.fn(async () => undefined) }}>
            <AdministerDialog operation={OP} abilities={ABILITIES} onClose={close} onDeleted={() => undefined} />
        </OrderWriteProvider>,
    );
    it('is a section with its heading, not a dialog; Done with nothing typed closes at once', async () => {
        const close = vi.fn();
        await act(async () => { draw(close); });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByRole('region', { name: 'Administer' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        expect(close).toHaveBeenCalledTimes(1);
        expect(hq.confirm).not.toHaveBeenCalled();
    });
    for (const [what, drive] of [
        ['the template name typed', () => fireEvent.change(screen.getByLabelText(/Template name/), { target: { value: 'Night convoy' } })],
        ['who can see it: the code switch picked', () => fireEvent.click(screen.getAllByRole('switch')[0])],
    ] as const) {
        it(what, async () => {
            hq.confirm.mockClear();
            const browser = vi.spyOn(window, 'confirm');
            const close = vi.fn();
            await act(async () => { draw(close); });
            drive();
            fireEvent.click(screen.getByRole('button', { name: 'Done' }));
            const ask = screen.getByRole('group', { name: 'Discard your changes?' });
            expect(close).not.toHaveBeenCalled();
            fireEvent.click(within(ask).getByRole('button', { name: 'Keep editing' }));
            expect(screen.queryByRole('group', { name: 'Discard your changes?' })).toBeNull();
            expect(close).not.toHaveBeenCalled();
            fireEvent.click(screen.getByRole('button', { name: 'Done' }));
            fireEvent.click(within(screen.getByRole('group', { name: 'Discard your changes?' })).getByRole('button', { name: 'Discard' }));
            expect(close).toHaveBeenCalledTimes(1);
            expect(hq.confirm).not.toHaveBeenCalled();
            expect(browser).not.toHaveBeenCalled();
            browser.mockRestore();
        });
    }
});
