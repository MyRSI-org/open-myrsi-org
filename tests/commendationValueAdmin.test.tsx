import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';

// =============================================================================
// Admin's Credentials gains value and ribbon on a commendation, behaviour
// =============================================================================
// What each is worth rides `admin:list_commendation_values`, for the Commendations tab alone. A failed read says Unavailable, never 0, and a
// save then leaves the two fields alone. A THIS OP ONLY award, made in a debrief, is not in the catalogue: no list or picker offers it.

const CATALOGUE = [
    { id: 11, name: 'Lifesaver', description: 'Saved a life.', catalogued: true },
    { id: 99, name: 'Held the Screen', catalogued: false },
];
const h = vi.hoisted(() => ({
    rpc: vi.fn(),
    add: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
    awardOne: vi.fn(async () => undefined),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        commendations: CATALOGUE, allUsers: [], members: [{ id: 10, name: 'Ann Vale', avatarUrl: '', rank: null }], certifications: [], specializationTags: [],
        addCommendation: h.add, updateCommendation: h.update, deleteCommendation: vi.fn(), awardCommendation: h.awardOne,
    }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, refreshMainState: vi.fn(async () => undefined) }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../components/common/AwardIconInput', () => ({ default: () => null }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn() } }));
vi.mock('../components/modals/AwardCommendationModal', () => ({ default: () => null }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 1 }, hasPermission: () => true }) }));
vi.mock('../components/views/admin/console/shell/useConsoleAddress', () => ({ useConsoleAddress: () => ({ setItem: vi.fn(), open: vi.fn() }) }));
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({
    default: ({ actions, children }: { actions?: React.ReactNode; children?: React.ReactNode }) => <div>{actions}{children}</div>,
}));

const { default: CredentialsPage } = await import('../components/views/admin/console/structure/credentials/CredentialsPage');
const CommendationsTab = () => <CredentialsPage page="structure.credentials" item="commendations" />;
const { default: AwardSingleCommendationModal } = await import('../components/modals/AwardSingleCommendationModal');
const { default: BulkGrantCommendationModal } = await import('../components/modals/BulkGrantCommendationModal');
const { default: AchievementImportExportModal } = await import('../components/modals/AchievementImportExportModal');

const VALUES = [{ id: 11, name: 'Lifesaver', reputationValue: 8, ribbon: 'ok', catalogued: true }, { id: 99, name: 'Held the Screen', reputationValue: 5, ribbon: 'accent', catalogued: false }];

beforeEach(() => {
    h.rpc.mockReset();
    h.rpc.mockResolvedValue(VALUES);
    h.add.mockClear();
    h.update.mockClear();
});
afterEach(cleanup);

const editLifesaver = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Edit Lifesaver' }));
    return screen.findByRole('dialog', { name: 'Edit commendation' });
};

describe('the list', () => {
    it('reads the values through their own action and draws each beside its name; a THIS OP ONLY row is not listed', async () => {
        render(<CommendationsTab />);
        await waitFor(() => expect(screen.getByTestId('commendation-worth-cell')).toHaveTextContent('+8'));
        expect(h.rpc).toHaveBeenCalledWith('admin:list_commendation_values', {});
        expect(screen.getByText('Lifesaver')).toBeInTheDocument();
        expect(screen.queryByText('Held the Screen')).toBeNull();
    });

    it('a failed read says Unavailable, never +0', async () => {
        h.rpc.mockRejectedValue(new Error('500'));
        render(<CommendationsTab />);
        await waitFor(() => expect(screen.getByTestId('commendation-worth-cell')).toHaveTextContent('Unavailable'));
        expect(screen.getByTestId('commendation-worth-cell')).not.toHaveTextContent('0');
    });
});

describe('the editor', () => {
    it('opens on what it is worth and its ribbon, and saves both', async () => {
        render(<CommendationsTab />);
        await waitFor(() => expect(screen.getByTestId('commendation-worth-cell')).toHaveTextContent('+8'));
        const form = await editLifesaver();
        expect((within(form).getByTestId('reputation-input') as HTMLInputElement).value).toBe('8');
        expect(within(form).getByTestId('ribbon-ok').getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(within(form).getByTestId('ribbon-violet'));
        fireEvent.click(within(form).getByRole('button', { name: 'One more member reputation' }));
        fireEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        expect(h.update).toHaveBeenCalledWith(expect.objectContaining({ id: 11, reputationValue: 9, ribbon: 'violet' }));
    });

    it('a value that is not a whole number is refused in words and nothing is saved', async () => {
        render(<CommendationsTab />);
        await waitFor(() => expect(screen.getByTestId('commendation-worth-cell')).toHaveTextContent('+8'));
        const form = await editLifesaver();
        fireEvent.change(within(form).getByTestId('reputation-input'), { target: { value: '2.5' } });
        fireEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
        expect(await within(form).findByRole('alert')).toHaveTextContent('Member reputation is a whole number, zero or more.');
        expect(h.update).not.toHaveBeenCalled();
    });

    it('when the values could not be read the two fields say Unavailable and a save leaves them alone', async () => {
        h.rpc.mockRejectedValue(new Error('500'));
        render(<CommendationsTab />);
        await waitFor(() => expect(screen.getByTestId('commendation-worth-cell')).toHaveTextContent('Unavailable'));
        const form = await editLifesaver();
        expect(within(form).queryByTestId('reputation-input')).toBeNull();
        expect(within(within(form).getByTestId('commendation-worth')).getAllByText('Unavailable')).toHaveLength(2);
        fireEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        const sent = (h.update.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
        expect(sent).not.toHaveProperty('reputationValue');
        expect(sent).not.toHaveProperty('ribbon');
    });

    it('values that land after the editor opened fill the fields: a save never writes a default over them', async () => {
        let land: (rows: typeof VALUES) => void = () => undefined;
        h.rpc.mockReturnValue(new Promise((resolve) => { land = resolve as typeof land; }));
        render(<CommendationsTab />);
        const form = await editLifesaver();
        expect(within(form).queryByTestId('reputation-input')).toBeNull();
        land(VALUES);
        expect(await within(form).findByTestId('reputation-input')).toHaveValue('8');
        expect(within(form).getByTestId('ribbon-ok').getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        expect(h.update).toHaveBeenCalledWith(expect.objectContaining({ reputationValue: 8, ribbon: 'ok' }));
    });

    it('a new commendation starts at no value on the accent ribbon, and says so to the server', async () => {
        render(<CommendationsTab />);
        fireEvent.click(screen.getByRole('button', { name: /New commendation/ }));
        const form = await screen.findByRole('dialog', { name: 'Create commendation' });
        fireEvent.change(within(form).getByLabelText(/Commendation name/), { target: { value: 'New one' } });
        fireEvent.click(within(form).getByRole('button', { name: 'Create commendation' }));
        await waitFor(() => expect(h.add).toHaveBeenCalledTimes(1));
        expect(h.add).toHaveBeenCalledWith(expect.objectContaining({ name: 'New one', reputationValue: 0, ribbon: 'accent' }));
    });
});

describe('the pickers', () => {
    it('the single award form offers the catalogue and not a THIS OP ONLY award', () => {
        render(<AwardSingleCommendationModal isOpen onClose={vi.fn()} user={{ id: 10, name: 'Ann Vale' } as never} />);
        expect(screen.getByRole('option', { name: 'Lifesaver' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Held the Screen' })).toBeNull();
    });

    it('the catalogue export leaves it out too', () => {
        const written: string[] = [];
        vi.stubGlobal('Blob', class { constructor(parts: string[]) { written.push(parts[0]); } });
        const urlApi = URL as unknown as { createObjectURL: () => string; revokeObjectURL: () => void };
        const saved = { create: urlApi.createObjectURL, revoke: urlApi.revokeObjectURL };
        urlApi.createObjectURL = () => 'blob:x';
        urlApi.revokeObjectURL = () => undefined;
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        try {
            render(<AchievementImportExportModal isOpen onClose={vi.fn()} kind="commendations" />);
            fireEvent.click(screen.getByTestId('achievement-export'));
            const names = (JSON.parse(written[0]) as { items: Array<{ name: string }> }).items.map((i) => i.name);
            expect(names).toEqual(['Lifesaver']);
        } finally {
            vi.unstubAllGlobals();
            urlApi.createObjectURL = saved.create;
            urlApi.revokeObjectURL = saved.revoke;
            click.mockRestore();
        }
    });

    it('the bulk grant likewise', () => {
        render(<BulkGrantCommendationModal selectedUsers={[{ id: 10, name: 'Ann Vale' }] as never} onClose={vi.fn()} />);
        expect(screen.getByRole('option', { name: 'Lifesaver' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Held the Screen' })).toBeNull();
    });
});
