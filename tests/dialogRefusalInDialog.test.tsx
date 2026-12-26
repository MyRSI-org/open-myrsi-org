import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, waitFor } from '@testing-library/react';
import React, { useState } from 'react';
import type { ReactNode } from 'react';

// =============================================================================
// A dialog that stays open after a refused act says why INSIDE the dialog
// =============================================================================
// The toast stack sits in the normal layer, under a modal <dialog>'s backdrop and inert while the
// dialog is open, its clocks held until it closes. So a refusal said only by a toast is a press
// that does nothing. Each dialog below is driven to its act with the server (or the context call)
// refusing: the dialog stays open, its alert line carries the server's words, and no failure toast
// is raised. Rendered REAL (tests/setup.ts stubs <dialog>.showModal/close) against mocked contexts.
// Also: each dialog is held (`busy`) while its act runs, so a refusal that lands later is still said in it; a dialog that stays mounted
// opens without the last open's refusal; and a typed draft is not dropped by Esc or the backdrop without the question.

const REFUSED = 'Refused by the server for this test.';

const h = vi.hoisted(() => {
    // While `held.gate` is set, every refusal waits for it: the act is in flight until the test lets it land.
    const held: { gate: Promise<void> | null } = { gate: null };
    return {
        held,
        refuse: async (..._args: unknown[]): Promise<never> => { if (held.gate) await held.gate; throw new Error('Refused by the server for this test.'); },
        rpcAction: vi.fn(async (_a: string, _p?: Record<string, unknown>): Promise<unknown> => []),
        addToast: vi.fn(),
        confirm: vi.fn(async (_o?: unknown) => true),
        createAdHocRequest: vi.fn(async (..._args: unknown[]): Promise<unknown> => 'req-1'),
    };
});

const member = { id: 2, name: 'Ann Vale', rsiHandle: 'ann_vale', avatarUrl: '', rank: { id: 1, name: 'Pilot', sortOrder: 1 }, unit: null, certifications: [], role: 'Member' };

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => []) } }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: [member], allUsers: [member], usersMeta: null, units: [], roles: [], ranks: [{ id: 1, name: 'Pilot', sortOrder: 1 }],
        securityClearances: [{ id: 1, level: 1, name: 'Restricted' }], limitingMarkers: [], specializationTags: [{ id: 3, name: 'Medic' }],
        certifications: [{ id: 5, name: 'Field Medic' }], commendations: [{ id: 6, name: 'Rescue Star' }],
        addConductEntry: h.refuse, awardCertification: h.refuse, awardCommendation: h.refuse, addRole: h.refuse, updateRole: h.refuse,
        addRank: h.refuse, updateRank: h.refuse, addSpecializationTag: h.refuse, updateSpecializationTag: h.refuse, addUnit: h.refuse,
        updateUnit: h.refuse, addCertification: h.refuse, updateCertification: h.refuse, addCommendation: h.refuse, updateCommendation: h.refuse,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Me', organizationId: 'org', specializations: [] }, hasPermission: () => true, updateUserSpecializations: h.refuse }),
    useFormatDate: () => ({ date: (d: unknown) => String(d) }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpcAction, refreshMainState: vi.fn(), refreshRequests: vi.fn(), radioChannels: [], orgMeta: { features: {} } }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [{ id: 1, name: 'Security', isActive: true }], brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ createAdHocRequest: h.createAdHocRequest }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewRequestDetails: vi.fn(), viewMemberProfile: vi.fn(), openMemberRecord: vi.fn(), setActiveView: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({ operationTemplates: [{ id: 9, name: 'Convoy', description: null, payload: { phases: [] } }], deleteOperationTemplate: h.refuse, importOperationTemplate: h.refuse, updateOperationTemplate: h.refuse }),
}));
vi.mock('../contexts/WarehouseContext', () => ({ useWarehouse: () => ({ warehouseCatalog: [], warehouseStock: [], refreshWarehouse: vi.fn() }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrPositions: [] }) }));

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
const { default: UnitModal } = await import('../components/modals/UnitModal');
const { default: ReturnIssuanceModal } = await import('../components/views/quartermaster/ReturnIssuanceModal');
const { default: ReturnManyModal } = await import('../components/views/quartermaster/ReturnManyModal');
const { default: WriteOffIssuanceModal } = await import('../components/views/quartermaster/WriteOffIssuanceModal');
const { default: WhAdjustStockDialog } = await import('../components/views/warehouse/modals/WhAdjustStockDialog');
const { default: WhCatalogEditDialog } = await import('../components/views/warehouse/modals/WhCatalogEditDialog');
const { default: WhTransferStockDialog } = await import('../components/views/warehouse/modals/WhTransferStockDialog');

const noop = () => undefined;
const user = member as never;
const issuance = (id: number, quantity: number, name: string) => ({
    id, inventoryId: id + 100, quantity, isOverdue: false, notes: null, inventory: { catalog: { name, category: 'armour' }, customName: null },
}) as never;
const stock = { id: 10, catalogId: 110, quantityOnHand: 5, catalog: { name: 'Agricium', qualityLabel: null, unit: 'SCU' }, location: { id: 1, name: 'Main Hangar' } } as never;
const otherStock = { id: 11, catalogId: 110, quantityOnHand: 1, catalog: { name: 'Agricium', qualityLabel: null, unit: 'SCU' }, location: { id: 2, name: 'Port Olisar' } };

/** The act's button inside the dialog. */
const press = async (dialog: HTMLElement, name: string | RegExp) => {
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name })); });
};
/** The dialog's own form: Enter in a field, or its submit button. */
const submitForm = async (dialog: HTMLElement) => {
    await act(async () => { fireEvent.submit(dialog.querySelector('form') as HTMLFormElement); });
};
const typeInto = (dialog: HTMLElement, name: string | RegExp, value: string) => {
    fireEvent.change(within(dialog).getByRole('textbox', { name }), { target: { value } });
};

type Case = [name: string, title: string, draw: (close: () => void) => ReactNode, drive: (dialog: HTMLElement) => Promise<void>];

const CASES: ReadonlyArray<Case> = [
    ['AddConductEntryModal', 'Add conduct entry', (close) => <AddConductEntryModal isOpen onClose={close} user={user} />,
        async (d) => { typeInto(d, /Reason or observation/, 'Left the convoy early'); await submitForm(d); }],
    ['AwardCertificationModal', 'Award Field Medic', (close) => <AwardCertificationModal isOpen onClose={close} certification={{ id: 5, name: 'Field Medic' } as never} />,
        async (d) => { fireEvent.click(within(d).getByRole('checkbox', { name: 'Award to Ann Vale' })); await press(d, 'Award selected'); }],
    ['AwardCommendationModal', 'Award Rescue Star', (close) => <AwardCommendationModal isOpen onClose={close} commendation={{ id: 6, name: 'Rescue Star' } as never} />,
        async (d) => { fireEvent.click(within(d).getByRole('checkbox', { name: 'Award to Ann Vale' })); typeInto(d, /Citation/, 'For Yela.'); await press(d, 'Award selected'); }],
    ['AwardSingleCertificationModal', 'Award certification', (close) => <AwardSingleCertificationModal isOpen onClose={close} user={user} />,
        async (d) => { fireEvent.change(within(d).getByRole('combobox', { name: /Select certification/ }), { target: { value: '5' } }); await press(d, 'Award'); }],
    ['AwardSingleCommendationModal', 'Award commendation', (close) => <AwardSingleCommendationModal isOpen onClose={close} user={user} />,
        async (d) => { fireEvent.change(within(d).getByRole('combobox', { name: /Select commendation/ }), { target: { value: '6' } }); typeInto(d, /Citation/, 'For Yela.'); await press(d, 'Award'); }],
    ['ManageSpecializationsModal', 'My specialisations', (close) => <ManageSpecializationsModal isOpen onClose={close} />,
        async (d) => { await press(d, 'Save'); }],
    ['SpecializationModal', 'Edit tag', (close) => <SpecializationModal isOpen onClose={close} tag={{ id: 3, name: 'Medic' } as never} />,
        async (d) => { await submitForm(d); }],
    ['CertificationModal', 'Create certification', (close) => <CertificationModal isOpen onClose={close} />,
        async (d) => { typeInto(d, /Certification name/, 'Field Medic II'); await submitForm(d); }],
    ['CommendationModal', 'Create commendation', (close) => <CommendationModal isOpen onClose={close} />,
        async (d) => { typeInto(d, /Commendation name/, 'Iron Star'); await submitForm(d); }],
    ['UnitModal', 'Create unit', (close) => <UnitModal isOpen onClose={close} />,
        async (d) => { typeInto(d, /Unit name/, 'Alpha'); await submitForm(d); }],
    ['CreateAdHocRequestModal', 'Log an ad hoc request', (close) => <CreateAdHocRequestModal isOpen onClose={close} />,
        async (d) => { typeInto(d, /Primary client handle/, 'Ann_Vale'); fireEvent.change(within(d).getByLabelText(/^Location/), { target: { value: 'Yela' } }); typeInto(d, /Description/, 'Pinned at Yela'); await submitForm(d); }],
    ['ReturnIssuanceModal', 'Return issuance', (close) => <ReturnIssuanceModal issuance={issuance(1, 2, 'Helmet')} onClose={close} onSubmitted={noop} />,
        async (d) => { await submitForm(d); }],
    ['WriteOffIssuanceModal', 'Write off issuance', (close) => <WriteOffIssuanceModal issuance={issuance(1, 2, 'Helmet')} onClose={close} onSubmitted={noop} />,
        async (d) => { await submitForm(d); }],
    ['ReturnManyModal', 'Return from Ann Vale', (close) => <ReturnManyModal member={member as never} issuances={[issuance(1, 2, 'Helmet')]} onClose={close} onSubmitted={noop} />,
        async (d) => { await press(d, /Close issuance|Close 1/); }],
    ['WhAdjustStockDialog', 'Adjust stock', (close) => <WhAdjustStockDialog isOpen stock={stock} onClose={close} onSubmitted={noop} />,
        async (d) => { fireEvent.change(within(d).getByRole('spinbutton', { name: /Change by/ }), { target: { value: '2' } }); await press(d, 'Apply'); }],
    ['WhTransferStockDialog', 'Transfer stock', (close) => <WhTransferStockDialog isOpen fromStock={stock} onClose={close} onSubmitted={noop} />,
        async (d) => {
            const destination = await within(d).findByRole('combobox', { name: /Destination/ });
            await waitFor(() => expect(within(destination).getAllByRole('option').length).toBeGreaterThan(1));
            fireEvent.change(destination, { target: { value: '11' } });
            fireEvent.change(within(d).getByRole('spinbutton', { name: /Quantity/ }), { target: { value: '1' } });
            await press(d, 'Transfer');
        }],
    // Lane 7: the dialog only adds a commodity (one that exists is edited in its row, its Archive asked there).
    ['WhCatalogEditDialog (create)', 'Add a commodity to the catalogue', (close) => <WhCatalogEditDialog isOpen target="new" onClose={close} onSubmitted={noop} />,
        async (d) => { typeInto(d, /Name/, 'Agricium'); await press(d, 'Create'); }],
];

beforeEach(() => {
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async (action: string) => {
        if (action === 'warehouse:list_stock') return [otherStock];
        if (h.held.gate) await h.held.gate;
        throw new Error(REFUSED);
    });
    h.held.gate = null;
    h.createAdHocRequest.mockReset();
    h.createAdHocRequest.mockImplementation(h.refuse);
    h.addToast.mockClear();
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
});

/** A press that starts and ends on the backdrop: the kit Modal's backdrop path. */
const backdropClick = (dialog: HTMLElement) => { fireEvent.pointerDown(dialog); fireEvent.click(dialog); };
const esc = async (dialog: HTMLElement) => { await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); }); };

describe('a refused act is said inside the dialog, never only in a toast under its backdrop', () => {
    it.each(CASES)('%s: the dialog stays open and its alert line carries the server\'s words', async (_name, title, draw, drive) => {
        const onClose = vi.fn();
        render(<>{draw(onClose)}</>);
        const dialog = screen.getByRole('dialog', { name: title });
        await drive(dialog);

        await waitFor(() => expect(within(dialog).getAllByRole('alert').some((a) => a.textContent?.includes(REFUSED))).toBe(true));
        expect(onClose).not.toHaveBeenCalled();
        expect(dialog).toHaveAttribute('open');
        // No toast says the failure: it would sit under the backdrop, unread, until the dialog closed.
        const toastWords = h.addToast.mock.calls.map((c) => `${String(c[0])} ${JSON.stringify(c[3] ?? {})}`);
        expect(toastWords.filter((w) => w.includes(REFUSED))).toEqual([]);
    });

    it('the next try clears the last refusal while it goes', async () => {
        render(<ReturnIssuanceModal issuance={issuance(1, 2, 'Helmet')} onClose={noop} onSubmitted={noop} />);
        const dialog = screen.getByRole('dialog', { name: 'Return issuance' });
        await submitForm(dialog);
        expect(within(dialog).getByRole('alert')).toHaveTextContent(REFUSED);

        h.rpcAction.mockImplementation(() => new Promise(noop));
        await submitForm(dialog);
        expect(within(dialog).queryByRole('alert')).toBeNull();
    });
});

describe('the ad hoc request: two handles in the primary field are refused beside the field', () => {
    it('says so under the field, sends nothing, and the words go when the field changes', async () => {
        const onClose = vi.fn();
        render(<CreateAdHocRequestModal isOpen onClose={onClose} />);
        const dialog = screen.getByRole('dialog', { name: 'Log an ad hoc request' });
        typeInto(dialog, /Primary client handle/, 'Ann, Bo');
        fireEvent.change(within(dialog).getByLabelText(/^Location/), { target: { value: 'Yela' } });
        typeInto(dialog, /Description/, 'Pinned at Yela');
        await submitForm(dialog);

        const field = within(dialog).getByRole('textbox', { name: /Primary client handle/ });
        expect(within(dialog).getByRole('alert')).toHaveTextContent('One handle only. Add the others under Additional party members.');
        expect(field).toHaveAttribute('aria-invalid', 'true');
        expect(h.createAdHocRequest).not.toHaveBeenCalled();
        expect(h.addToast).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();

        fireEvent.change(field, { target: { value: 'Ann_Vale' } });
        expect(within(dialog).queryByRole('alert')).toBeNull();
    });
});

describe('while its act runs the dialog is held, so a refusal that lands later is said in it', () => {
    it.each(CASES)('%s: Esc, the backdrop and the X keep it while the act runs; the refusal then lands in it', async (_name, title, draw, drive) => {
        let release: () => void = noop;
        h.held.gate = new Promise<void>((resolve) => { release = resolve; });
        const onClose = vi.fn();
        render(<>{draw(onClose)}</>);
        const dialog = screen.getByRole('dialog', { name: title });
        await drive(dialog);

        await esc(dialog);
        await act(async () => { backdropClick(dialog); });
        // The X (the header's, first; a footer may hold a Close of its own).
        await act(async () => { fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]); });
        expect(onClose).not.toHaveBeenCalled();
        expect(h.confirm.mock.calls.filter((c) => JSON.stringify(c[0] ?? {}).includes('Discard'))).toEqual([]);

        await act(async () => { release(); });
        await waitFor(() => expect(within(dialog).getAllByRole('alert').some((a) => a.textContent?.includes(REFUSED))).toBe(true));
        expect(onClose).not.toHaveBeenCalled();
    });
});

describe('a dialog that stays mounted opens without the last open\'s refusal', () => {
    const stockB = { id: 20, catalogId: 120, quantityOnHand: 9, catalog: { name: 'Laranite', qualityLabel: null, unit: 'SCU' }, location: { id: 1, name: 'Main Hangar' } } as never;
    type Target = 'a' | 'b' | null;
    const MOUNTED: ReadonlyArray<[name: string, draw: (t: Target, close: () => void) => ReactNode, drive: (dialog: HTMLElement) => Promise<void>]> = [
        ['WhAdjustStockDialog', (t, close) => <WhAdjustStockDialog isOpen={t !== null} stock={(t === 'b' ? stockB : t === 'a' ? stock : null) as never} onClose={close} onSubmitted={noop} />,
            async (d) => { fireEvent.change(within(d).getByRole('spinbutton', { name: /Change by/ }), { target: { value: '2' } }); await press(d, 'Apply'); }],
        ['WhCatalogEditDialog', (t, close) => <WhCatalogEditDialog isOpen={t !== null} target={t === null ? null : 'new'} onClose={close} onSubmitted={noop} />,
            async (d) => { typeInto(d, /Name/, 'Agricium'); await press(d, 'Create'); }],
        ['WhTransferStockDialog', (t, close) => <WhTransferStockDialog isOpen={t !== null} fromStock={(t === 'b' ? stockB : t === 'a' ? stock : null) as never} onClose={close} onSubmitted={noop} />,
            async (d) => {
                const destination = await within(d).findByRole('combobox', { name: /Destination/ });
                await waitFor(() => expect(within(destination).getAllByRole('option').length).toBeGreaterThan(1));
                fireEvent.change(destination, { target: { value: '11' } });
                fireEvent.change(within(d).getByRole('spinbutton', { name: /Quantity/ }), { target: { value: '1' } });
                await press(d, 'Transfer');
            }],
    ];
    it.each(MOUNTED)('%s: refused on one, closed, opened on another: no refusal line yet', async (_name, draw, drive) => {
        const Host = () => {
            const [target, setTarget] = useState<Target>('a');
            return (
                <>
                    <button type="button" onClick={() => setTarget('b')}>open B</button>
                    {draw(target, () => setTarget(null))}
                </>
            );
        };
        render(<Host />);
        let dialog = screen.getByRole('dialog');
        await drive(dialog);
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(REFUSED));
        await esc(dialog);
        expect(screen.queryByRole('dialog')).toBeNull();

        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'open B' })); });
        dialog = screen.getByRole('dialog');
        // B is drawn (the create dialog opens empty: its name field holds nothing typed for the last open).
        if (_name === 'WhCatalogEditDialog') expect(within(dialog).getByRole('textbox', { name: /Name/ })).toHaveValue('');
        else expect(dialog.textContent).toContain('Laranite');
        expect(within(dialog).queryByRole('alert')).toBeNull();
    });
});

describe('a typed draft is not dropped by Esc or the backdrop without the question', () => {
    const DRAFTS: ReadonlyArray<[name: string, title: string, draw: (close: () => void) => ReactNode, type: (dialog: HTMLElement) => Promise<void> | void]> = [
        ['CreateAdHocRequestModal', 'Log an ad hoc request', (close) => <CreateAdHocRequestModal isOpen onClose={close} />,
            (d) => typeInto(d, /Description/, 'Pinned at Yela')],
        ['AddConductEntryModal', 'Add conduct entry', (close) => <AddConductEntryModal isOpen onClose={close} user={user} />,
            (d) => typeInto(d, /Reason or observation/, 'Left the convoy early')],
        ['AwardCertificationModal', 'Award Field Medic', (close) => <AwardCertificationModal isOpen onClose={close} certification={{ id: 5, name: 'Field Medic' } as never} />,
            (d) => { fireEvent.click(within(d).getByRole('checkbox', { name: 'Award to Ann Vale' })); }],
        ['AwardCommendationModal', 'Award Rescue Star', (close) => <AwardCommendationModal isOpen onClose={close} commendation={{ id: 6, name: 'Rescue Star' } as never} />,
            (d) => typeInto(d, /Citation/, 'For Yela.')],
        ['AwardSingleCommendationModal', 'Award commendation', (close) => <AwardSingleCommendationModal isOpen onClose={close} user={user} />,
            (d) => typeInto(d, /Citation/, 'For Yela.')],
        ['CertificationModal', 'Create certification', (close) => <CertificationModal isOpen onClose={close} />,
            (d) => typeInto(d, /Certification name/, 'Field Medic II')],
        ['CommendationModal', 'Create commendation', (close) => <CommendationModal isOpen onClose={close} />,
            (d) => typeInto(d, /Commendation name/, 'Iron Star')],
        ['UnitModal', 'Create unit', (close) => <UnitModal isOpen onClose={close} />,
            (d) => typeInto(d, /Unit name/, 'Alpha')],
        ['SpecializationModal', 'Edit tag', (close) => <SpecializationModal isOpen onClose={close} tag={{ id: 3, name: 'Medic' } as never} />,
            (d) => typeInto(d, /Tag name/, 'Combat Medic')],
        ['ReturnIssuanceModal', 'Return issuance', (close) => <ReturnIssuanceModal issuance={issuance(1, 2, 'Helmet')} onClose={close} onSubmitted={noop} />,
            (d) => typeInto(d, /Notes/, 'Visor cracked')],
        ['WriteOffIssuanceModal', 'Write off issuance', (close) => <WriteOffIssuanceModal issuance={issuance(1, 2, 'Helmet')} onClose={close} onSubmitted={noop} />,
            (d) => typeInto(d, /Notes/, 'Lost at Yela')],
        ['ReturnManyModal', 'Return from Ann Vale', (close) => <ReturnManyModal member={member as never} issuances={[issuance(1, 2, 'Helmet')]} onClose={close} onSubmitted={noop} />,
            (d) => typeInto(d, /Notes/, 'All back')],
        ['WhAdjustStockDialog', 'Adjust stock', (close) => <WhAdjustStockDialog isOpen stock={stock} onClose={close} onSubmitted={noop} />,
            (d) => typeInto(d, /Note/, 'Recount')],
        ['WhTransferStockDialog', 'Transfer stock', (close) => <WhTransferStockDialog isOpen fromStock={stock} onClose={close} onSubmitted={noop} />,
            async (d) => {
                const destination = await within(d).findByRole('combobox', { name: /Destination/ });
                await waitFor(() => expect(within(destination).getAllByRole('option').length).toBeGreaterThan(1));
                fireEvent.change(destination, { target: { value: '11' } });
                fireEvent.change(within(d).getByRole('spinbutton', { name: /Quantity/ }), { target: { value: '1' } });
            }],
        ['WhCatalogEditDialog', 'Add a commodity to the catalogue', (close) => <WhCatalogEditDialog isOpen target="new" onClose={close} onSubmitted={noop} />,
            (d) => typeInto(d, /Description/, 'Refined at Lorville')],
    ];

    it.each(DRAFTS)('%s: untouched, Esc closes unasked; typed, Esc asks and Keep holds; the backdrop asks and Discard closes', async (_name, title, draw, type) => {
        const untouched = vi.fn();
        const { unmount } = render(<>{draw(untouched)}</>);
        await esc(screen.getByRole('dialog', { name: title }));
        expect(untouched).toHaveBeenCalledTimes(1);
        expect(h.confirm).not.toHaveBeenCalled();
        unmount();

        const onClose = vi.fn();
        render(<>{draw(onClose)}</>);
        const dialog = screen.getByRole('dialog', { name: title });
        await type(dialog);

        h.confirm.mockImplementationOnce(async () => false);
        await esc(dialog);
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: 'Discard your changes?', confirmText: 'Discard' });
        expect(onClose).not.toHaveBeenCalled();

        await act(async () => { backdropClick(dialog); });
        expect(h.confirm).toHaveBeenCalledTimes(2);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
