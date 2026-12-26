import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import React, { useState } from 'react';
import type { ReactNode } from 'react';

// =============================================================================
// The components/modals dialogs that drew the v15 WindowFrame now sit on the kit Modal
// =============================================================================
// Rendered REAL (tests/setup.ts stubs <dialog>.showModal/close) against mocked contexts. Each
// dialog, opened from a button the way its screen opens it, is:
//   - a native <dialog> in the open state, named by its title (aria-labelledby);
//   - holding focus inside it on open;
//   - closed by Esc (the platform's `cancel`), with focus back on the button that opened it.
// ConfirmDialog keeps its API (isOpen, options, onConfirm, onCancel): Esc is Cancel, never Confirm,
// and focus never starts on the confirm.

const h = vi.hoisted(() => ({
    confirm: vi.fn(async () => true),
}));

const member = { id: 2, name: 'Ann Vale', rsiHandle: 'ann_vale', avatarUrl: '', rank: { id: 1, name: 'Pilot', sortOrder: 1 }, unit: null, certifications: [], role: 'Member' };

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: [member], allUsers: [member], units: [], roles: [], securityClearances: [{ id: 1, level: 1, name: 'Restricted' }],
        limitingMarkers: [{ id: 4, code: 'EO', name: 'Eyes only' }], specializationTags: [{ id: 3, name: 'Medic' }],
        certifications: [{ id: 5, name: 'Field Medic' }], commendations: [{ id: 6, name: 'Rescue Star' }],
        addConductEntry: vi.fn(), awardCertification: vi.fn(), awardCommendation: vi.fn(), addRole: vi.fn(), updateRole: vi.fn(),
        addRank: vi.fn(), updateRank: vi.fn(), addSpecializationTag: vi.fn(), updateSpecializationTag: vi.fn(), addUnit: vi.fn(),
        updateUnit: vi.fn(), addCertification: vi.fn(), updateCertification: vi.fn(), addCommendation: vi.fn(), updateCommendation: vi.fn(),
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Me', organizationId: 'org', specializations: [] }, hasPermission: () => true, updateUserSpecializations: vi.fn() }),
    useFormatDate: () => (d: unknown) => String(d),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: vi.fn(), refreshMainState: vi.fn(), refreshRequests: vi.fn(), radioChannels: [] }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [], brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ createAdHocRequest: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewRequestDetails: vi.fn(), viewMemberProfile: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({ operationTemplates: [], deleteOperationTemplate: vi.fn(), importOperationTemplate: vi.fn(), updateOperationTemplate: vi.fn() }),
}));

const { default: ConfirmDialog } = await import('../components/modals/ConfirmDialog');
const { default: AchievementImportExportModal } = await import('../components/modals/AchievementImportExportModal');
const { default: AddConductEntryModal } = await import('../components/modals/AddConductEntryModal');
const { default: AwardCertificationModal } = await import('../components/modals/AwardCertificationModal');
const { default: AwardCommendationModal } = await import('../components/modals/AwardCommendationModal');
const { default: AwardSingleCertificationModal } = await import('../components/modals/AwardSingleCertificationModal');
const { default: AwardSingleCommendationModal } = await import('../components/modals/AwardSingleCommendationModal');
const { default: CertificationModal } = await import('../components/modals/CertificationModal');
const { default: CommendationModal } = await import('../components/modals/CommendationModal');
const { default: CreateAdHocRequestModal } = await import('../components/modals/CreateAdHocRequestModal');
const { default: ManageSpecializationsModal } = await import('../components/modals/ManageSpecializationsModal');
const { default: SpecializationModal } = await import('../components/modals/SpecializationModal');
const { default: SyncUsersModal } = await import('../components/modals/SyncUsersModal');
const { default: UnitModal } = await import('../components/modals/UnitModal');

const user = member as never;

type Draw = (open: boolean, close: () => void) => ReactNode;

/** Opens its dialog from a button, as the screens do: mounted only while open, or always mounted (ConfirmDialog). */
function Opener({ draw, always = false }: { draw: Draw; always?: boolean }) {
    const [open, setOpen] = useState(false);
    const close = () => setOpen(false);
    return (
        <>
            <button type="button" onClick={() => setOpen(true)}>Open it</button>
            {(always || open) && draw(open, close)}
        </>
    );
}

const CASES: ReadonlyArray<[string, string | RegExp, Draw, boolean?]> = [
    ['ConfirmDialog', 'Delete template', (open, close) => <ConfirmDialog isOpen={open} options={{ title: 'Delete template', message: 'Gone for good.', variant: 'danger' }} onConfirm={close} onCancel={close} />, true],
    ['AchievementImportExportModal', 'Import and export', (open, close) => <AchievementImportExportModal isOpen={open} onClose={close} kind="certifications" />],
    ['AddConductEntryModal', 'Add conduct entry', (open, close) => <AddConductEntryModal isOpen={open} onClose={close} user={user} />],
    ['AwardCertificationModal', 'Award Field Medic', (open, close) => <AwardCertificationModal isOpen={open} onClose={close} certification={{ id: 5, name: 'Field Medic' } as never} />],
    ['AwardCommendationModal', 'Award Rescue Star', (open, close) => <AwardCommendationModal isOpen={open} onClose={close} commendation={{ id: 6, name: 'Rescue Star' } as never} />],
    ['AwardSingleCertificationModal', 'Award certification', (open, close) => <AwardSingleCertificationModal isOpen={open} onClose={close} user={user} />],
    ['AwardSingleCommendationModal', 'Award commendation', (open, close) => <AwardSingleCommendationModal isOpen={open} onClose={close} user={user} />],
    ['CertificationModal', 'Create certification', (open, close) => <CertificationModal isOpen={open} onClose={close} />],
    ['CommendationModal', 'Create commendation', (open, close) => <CommendationModal isOpen={open} onClose={close} />],
    ['CreateAdHocRequestModal', 'Log an ad hoc request', (open, close) => <CreateAdHocRequestModal isOpen={open} onClose={close} />],
    ['ManageSpecializationsModal', 'My specialisations', (open, close) => <ManageSpecializationsModal isOpen={open} onClose={close} />],
    ['SpecializationModal', 'Create tag', (open, close) => <SpecializationModal isOpen={open} onClose={close} />],
    ['SyncUsersModal', 'Sync members from Discord', (open, close) => <SyncUsersModal isOpen={open} onClose={close} />],
    ['UnitModal', 'Create unit', (open, close) => <UnitModal isOpen={open} onClose={close} />],
];

beforeEach(() => {
    h.confirm.mockClear();
});

describe('Every components/modals dialog that drew a WindowFrame is the kit Modal', () => {
    it.each(CASES)('%s opens as a dialog named by its title, closes on Esc and gives focus back', async (_name, title, draw, always) => {
        render(<Opener draw={draw} always={always} />);
        const opener = screen.getByRole('button', { name: 'Open it' });
        opener.focus();
        await act(async () => { fireEvent.click(opener); });

        const dialog = await screen.findByRole('dialog', { name: title });
        expect(dialog.tagName).toBe('DIALOG');
        expect(dialog).toHaveAttribute('open');
        expect(dialog.contains(document.activeElement)).toBe(true);

        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        await waitFor(() => expect(dialog).not.toHaveAttribute('open'));
        expect(document.activeElement).toBe(opener);
    });
});

describe('ConfirmDialog keeps its API and never answers blind', () => {
    it('Esc and the X are Cancel; focus never starts on the confirm; the confirm is the only Yes', async () => {
        const onConfirm = vi.fn();
        const onCancel = vi.fn();
        const { rerender } = render(<ConfirmDialog isOpen options={{ title: 'Remove the hull?', message: 'It leaves the register.', confirmText: 'Remove', variant: 'danger' }} onConfirm={onConfirm} onCancel={onCancel} />);
        const dialog = screen.getByRole('dialog', { name: 'Remove the hull?' });
        expect(within(dialog).getByText('It leaves the register.')).toBeInTheDocument();
        const yes = within(dialog).getByRole('button', { name: 'Remove' });
        expect(document.activeElement).not.toBe(yes);

        fireEvent(dialog, new Event('cancel', { cancelable: true }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
        expect(onCancel).toHaveBeenCalledTimes(2);
        expect(onConfirm).not.toHaveBeenCalled();

        fireEvent.click(yes);
        expect(onConfirm).toHaveBeenCalledTimes(1);

        // Defaults when the caller names no words.
        rerender(<ConfirmDialog isOpen options={{ title: 'Sure?', message: 'Go on.' }} onConfirm={onConfirm} onCancel={onCancel} />);
        expect(screen.getByRole('button', { name: 'Confirm' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    });
});
