import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, act, within, waitFor } from '@testing-library/react';
import { expectDiscardQuestion, pickAnother, pickSelect, tickFirst, type DiscardCase, type Drive } from './helpers/discardDriver';

// =============================================================================
// Kit dialogs with no onSubmit that hold input
// =============================================================================
// Each closed on Esc, the backdrop or the X with no question while something was typed, picked or chosen as a file. Each
// now passes its fields against what it opened with and the dashboard's question (tests/helpers/discardDriver.tsx). A
// field held in a child counts through components/shared/ui/surface/heldInput.ts (its own test below).

const h = vi.hoisted(() => {
    const confirm = vi.fn(async (_o?: unknown) => true);
    const rpcAction = vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({ newCount: 1, updateCount: 0, skipCount: 0, conflicts: [], invalid: [], total: 1 }));
    return {
        confirm,
        rpcAction,
        notification: { addToast: () => undefined, confirm: (o: unknown) => confirm(o) },
        data: { rpcAction, refreshMainState: async () => undefined, fetchDataSubset: () => undefined, orgMeta: { features: {} }, units: [{ id: 3, name: 'Wing', parentId: null }] },
        auth: {
            currentUser: { id: 1, name: 'Me', organizationId: 'org', permissions: [], specializations: [] },
            hasPermission: () => true,
            updateUserSpecializations: async () => undefined,
        },
        members: {
            certifications: [{ id: 1, name: 'Medic' }], awardCertification: async () => undefined,
            specializationTags: [{ id: 2, name: 'Pilot', description: '', icon: '' }], commendations: [], allUsers: [], members: [],
        },
        config: { brandingConfig: { name: 'Org' } },
    };
});

vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => h.notification }));
vi.mock('../contexts/DataContext', () => ({ useData: () => h.data }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => h.auth,
    useFormatDate: () => ({ date: (d: unknown) => String(d), dateTime: (d: unknown) => String(d), time: (d: unknown) => String(d) }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => h.config }));
vi.mock('../contexts/WarehouseContext', () => ({ useWarehouse: () => ({ warehouseCatalog: [], warehouseStock: [], refreshWarehouse: () => undefined }) }));
vi.mock('../components/views/government/legislation/useActsInForce', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useActsInForce: () => ({ state: 'ok', rows: [], more: false }),
}));

const { default: OrderEditor } = await import('../components/views/government/orders/OrderEditor');
const { default: PlaceFormModal } = await import('../components/views/places/PlaceFormModal');
const { default: AwardSingleCertificationModal } = await import('../components/modals/AwardSingleCertificationModal');
const { default: ManageSpecializationsModal } = await import('../components/modals/ManageSpecializationsModal');
const { default: AchievementImportExportModal } = await import('../components/modals/AchievementImportExportModal');
const { default: WhCatalogImportExportModal } = await import('../components/views/warehouse/modals/WhCatalogImportExportModal');
const { default: MoveMembersDialog } = await import('../components/views/admin/console/structure/MoveMembersDialog');
const { default: AskHullDialog } = await import('../components/views/fleet/readiness/AskHullDialog');
const { Modal } = await import('../components/shared/ui');
const { HeldInputContext, useHeldInputs, useHoldsInput } = await import('../components/shared/ui/surface/heldInput');
const { useDiscardQuestion } = await import('../components/shared/useDiscardQuestion');

const noop = () => undefined;
const member = { id: 5, name: 'Pilot Five', rsiHandle: 'pilot5', avatarUrl: '', role: 'Member', unit: null, rank: null };

/** Opens the Import tab and chooses a file; the dialog then holds it until it is imported. */
const chooseFile = (body: object): Drive => async (dialog) => {
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Import' }));
    const input = dialog.querySelector('input[type=file]') as HTMLInputElement;
    const file = new File([JSON.stringify(body)], 'catalogue.json', { type: 'application/json' });
    await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
    // The file is read and previewed before it is held.
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    await waitFor(() => expect(within(dialog).getByText(/catalogue\.json/)).toBeInTheDocument());
    return () => expect(within(dialog).getByText(/catalogue\.json/)).toBeInTheDocument();
};

const CASES: ReadonlyArray<DiscardCase> = [
    ['OrderEditor (typed)', 'Issue order', (close) => <OrderEditor offices={[{ id: 1, name: 'Chancellor' }]} onClose={close} onSaved={noop} />],
    ['OrderEditor (who it applies to, picked)', 'Issue order', (close) => <OrderEditor offices={[{ id: 1, name: 'Chancellor' }]} onClose={close} onSaved={noop} />, pickAnother],
    ['PlaceFormModal (a new place)', 'New place', (close) => <PlaceFormModal places={[]} onClose={close} onSaved={noop} />],
    ['AwardSingleCertificationModal (a certification picked)', 'Award certification', (close) => <AwardSingleCertificationModal isOpen onClose={close} user={{ id: 5, name: 'Pilot Five', certifications: [] } as never} />, pickSelect(0)],
    ['ManageSpecializationsModal (a tag ticked)', 'My specialisations', (close) => <ManageSpecializationsModal isOpen onClose={close} />, tickFirst],
    ['AchievementImportExportModal (a file chosen)', 'Import and export', (close) => <AchievementImportExportModal isOpen onClose={close} kind="certifications" />,
        chooseFile({ schemaVersion: 1, type: 'certifications', items: [{ name: 'Medic' }] })],
    ['WhCatalogImportExportModal (a file chosen)', /./, (close) => <WhCatalogImportExportModal isOpen onClose={close} onImported={noop} />,
        chooseFile({ version: 1, items: [{ name: 'Agricium' }] })],
    ['MoveMembersDialog (a member ticked)', 'Move members to Wing', (close) => <MoveMembersDialog unitId={3} unitName="Wing" members={[member] as never} onClose={close} onMove={async () => ({ updated: 1, skipped: 0 })} />, tickFirst],
    ['AskHullDialog (another capability picked)', /Request shared hulls/, (close) => <AskHullDialog initial={null} busy={false} onClose={close} onSend={async () => true} />, pickSelect(0)],
];

beforeEach(() => {
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
});

describe('shape F: a dialog holding input asks before Esc, the backdrop or the X drops it', () => {
    it.each(CASES)('%s', async (_name, title, draw, drive) => {
        await expectDiscardQuestion(h.confirm, title, draw, drive);
    });
});

describe('a place form owns its Escape, and it goes through the question', () => {
    it('Esc in the name field asks before a typed name is dropped; Keep holds it', async () => {
        const onClose = vi.fn();
        render(<PlaceFormModal places={[]} onClose={onClose} onSaved={noop} />);
        const dialog = await screen.findByRole('dialog', { name: 'New place' });
        const name = within(dialog).getAllByRole('textbox')[0];
        fireEvent.change(name, { target: { value: 'Main Hangar' } });
        h.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.keyDown(name, { key: 'Escape' }); });
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
        expect(name).toHaveValue('Main Hangar');
    });
});

// The child's side of a dialog: a panel holding its own fields (Administer's sections, the ban panel, the position
// editor and the rank rail on a phone) tells the dialog through HeldInputContext.
function Child() {
    const [text, setText] = React.useState('');
    useHoldsInput(text !== '');
    return <label>Reason<input value={text} onChange={(e) => setText(e.target.value)} /></label>;
}
function Holder({ onClose, child = true }: { onClose: () => void; child?: boolean }) {
    const held = useHeldInputs();
    const ask = useDiscardQuestion();
    return (
        <Modal open onClose={onClose} title="Held" dirty={held.dirty} confirmDiscard={ask}>
            <HeldInputContext value={held.report}>{child && <Child />}</HeldInputContext>
        </Modal>
    );
}

describe('heldInput: a field in a child counts for the dialog around it', () => {
    it('asks while the child holds something, and not once it is gone', async () => {
        await expectDiscardQuestion(h.confirm, 'Held', (close) => <Holder onClose={close} />);
    });
    it('a child that unmounts takes its report with it', async () => {
        const onClose = vi.fn();
        const { rerender } = render(<Holder onClose={onClose} />);
        const dialog = await screen.findByRole('dialog', { name: 'Held' });
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'x' } });
        rerender(<Holder onClose={onClose} child={false} />);
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        expect(h.confirm).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
