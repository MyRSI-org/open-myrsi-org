import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// =============================================================================
// Admin Console › Structure › Credentials, a console page off LegacyMount (v15's Member achievements tab and its three
// sub-tabs gone; the editors and the award and import dialogs are the existing ones).
//   - opens on any of the three config permissions; each kind is a page tab only for the holder of its own, addressed by
//     `item`; one kind draws no tab row;
//   - a kind's rows A to Z: name, description, the certificate's refresh, how many hold it; search narrows them;
//   - Award only on the award permission its action sits on (v15 drew it for every config holder and the server refused);
//   - New, Edit, Award and Import or export open their dialog on the right thing; Delete confirms, deletes by id, and a
//     refusal is said in the server's words;
//   - the commendation values are read only while the Commendations tab is on screen.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    setItem: vi.fn(),
    rpc: vi.fn(),
    confirm: vi.fn(),
    delCert: vi.fn(),
    delCommend: vi.fn(),
    delTag: vi.fn(),
    rosterState: 'loaded' as 'loaded' | 'pending' | 'missing',
}));
const CERTS = [
    { id: 2, name: 'Pilot', description: 'Flies the ship.', refreshMonths: 12 },
    { id: 1, name: 'Medic', description: 'First aid.', refreshMonths: null },
];
const COMMENDS = [{ id: 11, name: 'Lifesaver', catalogued: true }, { id: 99, name: 'Held the Screen', catalogued: false }];
const TAGS = [{ id: 7, name: 'Gunner' }];
// The roster's real shape (lib/db/users.ts USER_LIST_SELECT_BASE): a certification and a commendation as an id and no more.
const ROSTER = [
    { certifications: [{ id: 2 }, { id: 1 }], commendations: [{ id: 11 }], specializations: [{ id: 7 }] },
    { certifications: [{ id: 2 }], commendations: [] },
];
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        certifications: CERTS, commendations: COMMENDS, specializationTags: TAGS, allUsers: ROSTER, rosterState: h.rosterState,
        deleteCertification: h.delCert, deleteCommendation: h.delCommend, deleteSpecializationTag: h.delTag,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));
vi.mock('../components/views/admin/console/shell/useConsoleAddress', () => ({ useConsoleAddress: () => ({ setItem: h.setItem, open: vi.fn() }) }));
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({
    default: ({ tabs, actions, more, explainer, children }: {
        tabs?: React.ReactNode; actions?: React.ReactNode; explainer?: React.ReactNode; children?: React.ReactNode;
        more?: Array<{ key: string; label: string; onSelect: () => void }>;
    }) => (
        <div data-console-page-stub="">
            <div data-testid="stub-tabs">{tabs}</div>
            <p data-testid="stub-explainer">{explainer}</p>
            <div data-testid="stub-actions">{actions}{more?.map((m) => <button key={m.key} type="button" onClick={m.onSelect}>{m.label}</button>)}</div>
            {children}
        </div>
    ),
}));
// The existing dialogs, each standing in as a marker naming what it was opened on.
vi.mock('../components/modals/CertificationModal', () => ({ default: ({ certification }: { certification?: { id: number } }) => <div data-testid="cert-editor">{certification ? `edit ${certification.id}` : 'new'}</div> }));
vi.mock('../components/modals/CommendationModal', () => ({ default: ({ commendation }: { commendation?: { id: number } }) => <div data-testid="commend-editor">{commendation ? `edit ${commendation.id}` : 'new'}</div> }));
vi.mock('../components/modals/SpecializationModal', () => ({ default: ({ tag }: { tag?: { id: number } }) => <div data-testid="tag-editor">{tag ? `edit ${tag.id}` : 'new'}</div> }));
vi.mock('../components/modals/AwardCertificationModal', () => ({ default: ({ certification }: { certification: { id: number } }) => <div data-testid="cert-award">{`award ${certification.id}`}</div> }));
vi.mock('../components/modals/AwardCommendationModal', () => ({ default: ({ commendation }: { commendation: { id: number } }) => <div data-testid="commend-award">{`award ${commendation.id}`}</div> }));
vi.mock('../components/modals/AchievementImportExportModal', () => ({ default: ({ kind }: { kind: string }) => <div data-testid="import-export">{kind}</div> }));

const { default: CredentialsPage } = await import('../components/views/admin/console/structure/credentials/CredentialsPage');
// The Structure area's registry file, loaded here (its other pages are heavy to transform) rather than through the lazy map.
const structureArea = await import('../components/views/admin/console/registry/structure');
const { canOpenPage } = await import('../lib/adminConsole/pages');

const ALL = ['admin:config:certifications', 'admin:config:commendations', 'admin:config:specializations'];
const mount = (item: string | null = null) => render(<CredentialsPage page="structure.credentials" item={item} />);
const names = () => [...document.querySelectorAll('[data-credential-name]')].map((n) => n.textContent);

beforeEach(() => {
    h.perms = new Set(ALL);
    h.rosterState = 'loaded';
    h.setItem.mockReset();
    h.rpc.mockReset().mockResolvedValue([{ id: 11, name: 'Lifesaver', reputationValue: 8, ribbon: 'ok', catalogued: true }]);
    h.confirm.mockReset().mockResolvedValue(true);
    for (const d of [h.delCert, h.delCommend, h.delTag]) d.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('the page and its tabs', () => {
    it('opens on any of the three config permissions and is its own page, not a legacy mount', () => {
        for (const p of ALL) expect(canOpenPage([p], 'structure.credentials', () => true)).toBe(true);
        expect(canOpenPage(['admin:award:certification'], 'structure.credentials', () => true)).toBe(false);
        render(<structureArea.CredentialsPage page="structure.credentials" item={null} />);
        expect(screen.getByTestId('credentials-page')).toBeInTheDocument();
        expect(document.querySelector('[data-console-legacy-body]')).toBeNull();
    });

    it('draws a tab per kind the viewer manages, in the order, and a tab press addresses it', () => {
        mount();
        const tabs = within(screen.getByTestId('credentials-tabs')).getAllByRole('tab').map((t) => t.textContent);
        expect(tabs).toEqual(['Certifications', 'Commendations', 'Specialisations']);
        fireEvent.click(within(screen.getByTestId('credentials-tabs')).getByRole('tab', { name: 'Specialisations' }));
        expect(h.setItem).toHaveBeenCalledWith('specialisations');
    });

    it('hides a kind the viewer does not manage, even when addressed, and one kind draws no tab row', () => {
        h.perms = new Set(['admin:config:specializations']);
        mount('certifications');
        expect(screen.queryByTestId('credentials-tabs')).toBeNull();
        expect(screen.getByTestId('credentials-page')).toHaveAttribute('data-credential-kind', 'specialisations');
        expect(names()).toEqual(['Gunner']);
        expect(screen.queryByText('Pilot')).toBeNull();
        // Sweep (recorded item): the address follows the kind drawn, in place (mutant: drop the effect, red here).
        expect(h.setItem).toHaveBeenCalledWith('specialisations', { replace: true });
    });

    it('an address naming the kind drawn, or none, is left alone', () => {
        mount('commendations');
        mount(null);
        expect(h.setItem).not.toHaveBeenCalled();
    });
});

describe('the rows', () => {
    it('certifications A to Z with their refresh and holders; search narrows them', () => {
        mount('certifications');
        expect(names()).toEqual(['Medic', 'Pilot']);
        expect(document.querySelector('[data-credential-refresh="2"]')).toHaveTextContent('Every 12 months');
        expect(document.querySelector('[data-credential-refresh="1"]')).toHaveTextContent('No refresh');
        expect(document.querySelector('[data-credential-held="2"]')).toHaveTextContent('2');
        expect(document.querySelector('[data-credential-held="1"]')).toHaveTextContent('1');
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search certifications' }), { target: { value: 'flies' } });
        expect(names()).toEqual(['Pilot']);
    });

    it('commendations: the catalogue only, worth from its own read, read only while this tab is on screen', async () => {
        mount('certifications');
        expect(h.rpc).not.toHaveBeenCalled();
        cleanup();
        mount('commendations');
        await waitFor(() => expect(screen.getByTestId('commendation-worth-cell')).toHaveTextContent('+8'));
        expect(h.rpc).toHaveBeenCalledWith('admin:list_commendation_values', {});
        expect(names()).toEqual(['Lifesaver']);
        expect(document.querySelector('[data-credential-held="11"]')).toHaveTextContent('1');
    });

    for (const state of ['pending', 'missing'] as const) {
        it(`no count on any kind while the roster is ${state} (not read is not nobody)`, () => {
            h.rosterState = state;
            for (const [kind, id] of [['certifications', 2], ['commendations', 11], ['specialisations', 7]] as const) {
                mount(kind);
                expect(document.querySelector(`[data-credential-held="${id}"]`)?.textContent).toBe('');
                cleanup();
            }
        });
    }
});

describe('the controls', () => {
    it('Award is hidden without the award permission', () => {
        mount('certifications');
        expect(screen.queryByRole('button', { name: 'Award Pilot' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Edit Pilot' })).toBeInTheDocument();
    });

    it('with it, Award opens the award dialog on that certificate; specialisations never offer it', () => {
        h.perms = new Set([...ALL, 'admin:award:certification', 'admin:award:commendation']);
        mount('certifications');
        fireEvent.click(screen.getByRole('button', { name: 'Award Pilot' }));
        expect(screen.getByTestId('cert-award')).toHaveTextContent('award 2');
        cleanup();
        mount('specialisations');
        expect(screen.queryByRole('button', { name: /^Award / })).toBeNull();
    });

    it('New and Edit open the kind\'s editor, empty or on that row', () => {
        mount('specialisations');
        fireEvent.click(screen.getByTestId('credential-new'));
        expect(screen.getByTestId('credential-new')).toHaveTextContent('New specialisation');
        expect(screen.getByTestId('tag-editor')).toHaveTextContent('new');
        cleanup();
        mount('commendations');
        fireEvent.click(screen.getByRole('button', { name: 'Edit Lifesaver' }));
        expect(screen.getByTestId('commend-editor')).toHaveTextContent('edit 11');
    });

    it('Import or export opens on the kind on screen', () => {
        mount('specialisations');
        fireEvent.click(screen.getByRole('button', { name: 'Import or export' }));
        expect(screen.getByTestId('import-export')).toHaveTextContent('specializations');
    });

    it('Delete confirms, then deletes that kind by id', async () => {
        mount('certifications');
        fireEvent.click(screen.getByRole('button', { name: 'Delete Medic' }));
        await waitFor(() => expect(h.delCert).toHaveBeenCalledWith(1));
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete Medic?', variant: 'danger' }));
        expect(h.delTag).not.toHaveBeenCalled();
    });

    it('a declined confirm deletes nothing; a refusal is said in the server\'s words', async () => {
        h.confirm.mockResolvedValueOnce(false);
        mount('specialisations');
        fireEvent.click(screen.getByRole('button', { name: 'Delete Gunner' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        expect(h.delTag).not.toHaveBeenCalled();
        h.delTag.mockRejectedValue(new Error('Gunner can\'t be deleted while 1 member holds it. Remove it from them first. (ref: q1)'));
        fireEvent.click(screen.getByRole('button', { name: 'Delete Gunner' }));
        expect(await screen.findByTestId('credential-refusal')).toHaveTextContent('Gunner can\'t be deleted while 1 member holds it. Remove it from them first.');
        expect(screen.getByTestId('credential-refusal')).not.toHaveTextContent('ref:');
    });
});

// Below sm (640px) RowTable draws only its phone pair, the first two columns claiming `phone`, and this page has no expanded
// region to repeat the rest. Every kind's pair is the name and the row's actions, so Award, Edit and Delete stay on a phone.
describe('on a phone', () => {
    for (const kind of ['certifications', 'commendations', 'specialisations']) {
        it(`${kind}: the name and the row's Award, Edit and Delete are drawn below sm`, async () => {
            h.perms = new Set([...ALL, 'admin:award:certification', 'admin:award:commendation']);
            mount(kind);
            const cellOf = (el: Element) => el.closest('[role="cell"]') as HTMLElement;
            const name = (await screen.findAllByRole('button', { name: /^Edit / }))[0].getAttribute('aria-label')!.slice('Edit '.length);
            for (const label of [`Edit ${name}`, `Delete ${name}`, ...(kind === 'specialisations' ? [] : [`Award ${name}`])]) {
                expect(cellOf(screen.getByRole('button', { name: label })).className).not.toContain('max-sm:hidden');
            }
            const nameCell = cellOf(document.querySelector('[data-credential-name]')!);
            expect(nameCell.className).not.toContain('max-sm:hidden');
        });
    }
});
