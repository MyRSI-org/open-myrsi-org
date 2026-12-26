import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, waitFor } from '@testing-library/react';
import React from 'react';
import type { ReactNode } from 'react';

// =============================================================================
// =============================================================================
// Shape B: the 28 dialogs that set `dirty` with no `confirmDiscard` (the kit closed them as `() => true` does: Esc, the
// backdrop and the X dropped what was typed with no question), each now asking the dashboard's question, and each `dirty`
// checked against what the dialog opened with. Shape D: the browser's own `window.confirm` boxes, now the kit question.
// Each dialog is rendered REAL against mocked contexts and driven by behaviour: nothing typed, Esc closes at once; something
// typed or picked, Esc asks the kit question (never the browser box) and Keep leaves the dialog open with the input in it;
// the backdrop asks again and Discard runs onClose. The dispatch, notice, report sheet and Delete net questions are held in
// their own files (dispatchModal, orgNoticeComposer, reportShortcut, commsNetsEditor); the request modals in requestModals
// and requestFormWarning; the contract's cancel in contractPage; List something's picks in listSomething.

const h = vi.hoisted(() => ({
    rpcAction: vi.fn(async (_a: string, _p?: Record<string, unknown>): Promise<unknown> => []),
    getStateSubset: vi.fn(async (_q: string): Promise<unknown> => ({})),
    addToast: vi.fn(),
    confirm: vi.fn(async (_o?: unknown) => true),
}));

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => ({})), getStateSubset: h.getStateSubset } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpcAction, refreshMainState: vi.fn(async () => undefined), fetchDataSubset: vi.fn(), orgMeta: { features: {}, clientRoleId: 1 }, units: [], roles: [] }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: vi.fn(), openPeopleOps: vi.fn(), openMarketplace: vi.fn() }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Me', organizationId: 'org', permissions: [] }, hasPermission: () => true }),
    useFormatDate: () => ({ date: (d: unknown) => String(d), dateTime: (d: unknown) => String(d), time: (d: unknown) => String(d), prefs: { timezone: 'UTC' } }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: [], allUsers: [], units: [], ranks: [], securityClearances: [{ id: 1, level: 1, name: 'Restricted' }, { id: 2, level: 2, name: 'Secret' }] }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' }, serviceTypes: [] }) }));

const { default: NewCourseDialog } = await import('../components/views/academy/courses/NewCourseDialog');
const { DeclineDialog: AcademyDeclineDialog } = await import('../components/views/academy/instruction/InstructionPage');
const { ReturnDialog } = await import('../components/views/academy/workspace/CourseStateBox');
const { default: NewRunDialog } = await import('../components/views/academy/workspace/NewRunDialog');
const { default: EditRunDialog } = await import('../components/views/academy/runs/EditRunDialog');
const { default: ServiceTypeDialog } = await import('../components/views/admin/console/platform/ServiceTypeDialog');
const { default: BranchForm } = await import('../components/views/admin/console/structure/government/BranchForm');
const { default: OfficeForm } = await import('../components/views/admin/console/structure/government/OfficeForm');
const { default: OverrideDialog } = await import('../components/views/intel/OverrideDialog');
const { default: MakeOfferDialog } = await import('../components/views/marketplace/listings/MakeOfferDialog');
const { default: ReportListingDialog } = await import('../components/views/marketplace/listings/ReportListingDialog');
const { ReasonDialog, FindingDialog, VettingDialog, AppealDialog } = await import('../components/views/peopleOps/caseFile/CaseDialogs');
const { default: OpenCaseSheet } = await import('../components/views/peopleOps/casework/OpenCaseSheet');
const { VerdictDialog } = await import('../components/views/peopleOps/onboarding/OnboardingDialogs');
const { ApplySheet } = await import('../components/views/peopleOps/openings/ApplySheet');
const { DeclineDialog: RecruitDeclineDialog, AddApplicantSheet } = await import('../components/views/peopleOps/recruitment/RecruitmentDialogs');
const { ProposeTransferBlock } = await import('../components/views/personnel/record/PeopleOpsManage');
const { NewDiagramDialog } = await import('../components/views/fleet/diagrams/DiagramDialogs');
const { GroupFormDialog } = await import('../components/views/fleet/groups/GroupDialogs');
const { default: BerthDialog } = await import('../components/views/fleet/setup/BerthDialog');
const { CreateNetModal, EditNetModal } = await import('../components/views/tools/CommsNetForm');

const noop = () => undefined;
const act0 = async () => ({});
const caseFile = {
    id: '0181aaaa-0000-4000-8000-000000000001', kind: 'conduct' as const, tier: 'routine' as const, subjectName: 'A', subjectHandle: null,
    subjectUserId: 20, applicantUserId: null, complainantUserId: null, complainantWithheld: false, ownerId: 10, ladderStage: 'statement_taken',
    courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null, allegation: 'x', createdAt: '2026-10-01T00:00:00Z', stageDueAt: null,
};
const net = {
    key: 'net:0f7c1d2e-3a4b-4c5d-8e9f-a0b1c2d3e4f5', scope: 'standing', carrier: 'livekit', name: 'Hangar Bay', legacyName: null,
    purpose: null, frequency: null, callsign: null, address: null, port: null, url: null, discordChannelId: null, sortOrder: 10,
    isStartNet: false, access: { hear: [], speak: [] },
};

/** The first field a person types into, inside the dialog (a search box is not one: its pick acts). */
const firstField = (dialog: HTMLElement): HTMLInputElement | HTMLTextAreaElement => {
    const el = dialog.querySelector<HTMLInputElement | HTMLTextAreaElement>('textarea, input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=search])');
    if (!el) throw new Error('no field in the dialog');
    return el;
};
const typeFirst = async (dialog: HTMLElement): Promise<() => void> => {
    const el = firstField(dialog);
    const typed = el.type === 'number' ? '7' : `${el.value}7`;
    fireEvent.change(el, { target: { value: typed } });
    return () => expect(el).toHaveValue(el.type === 'number' ? Number(typed) : typed);
};
const typeInto = (name: RegExp, words = 'Something typed') => async (dialog: HTMLElement): Promise<() => void> => {
    const el = within(dialog).getByRole('textbox', { name });
    fireEvent.change(el, { target: { value: words } });
    return () => expect(el).toHaveValue(words);
};

type Case = [name: string, title: string | RegExp, draw: (close: () => void) => ReactNode, drive?: (dialog: HTMLElement) => Promise<() => void>];

const CASES: ReadonlyArray<Case> = [
    // Shape B
    ['NewCourseDialog', 'New course', (close) => <NewCourseDialog open onClose={close} />],
    ['DeclineDialog (Academy instruction)', /Decline Ann/, (close) => <AcademyDeclineDialog who="Ann" busy={false} onCancel={close} onDecline={async () => undefined} />],
    ['ReturnDialog', /Return Medic I/, (close) => <ReturnDialog open title="Medic I" busy={false} onCancel={close} onReturn={async () => true} />],
    ['NewRunDialog', 'New run', (close) => <NewRunDialog open courseId="c1" onClose={close} onCreated={noop} />],
    ['EditRunDialog', 'Edit run', (close) => <EditRunDialog run={{ id: 'r1', title: 'Intake 4', startsAt: null, endsAt: null, location: null, capacity: null } as never} onClose={close} onSaved={noop} />],
    ['ServiceTypeDialog', /./, (close) => <ServiceTypeDialog type={null} onClose={close} />],
    ['BranchForm', /./, (close) => <BranchForm target={{ mode: 'create' }} onClose={close} onSaved={noop} />],
    ['OfficeForm', /./, (close) => <OfficeForm target={{ mode: 'create', branchId: null }} structure={{ branches: [], offices: [], unplaced: [] } as never} onClose={close} onSaved={noop} />],
    ['OverrideDialog', /Override the threat assessment/, (close) => <OverrideDialog subjectId="s1" handle="Wolf" assessment={{ state: 'checked', word: 'watch' } as never} access={{ maxLevel: 2 } as never} onClose={close} onDone={noop} />,
        typeInto(/Why|Reason/i)],
    ['MakeOfferDialog', /./, (close) => <MakeOfferDialog listing={{ id: 'l1', title: 'Agricium', quantity: 10, price: 100, priceType: 'per_unit', kind: 'item', legs: [] } as never} open asking={false} onClose={close} onSent={noop} />,
        async (d) => {
            const area = d.querySelector('textarea');
            if (!area) throw new Error('no area');
            fireEvent.change(area, { target: { value: 'Can collect at Lorville' } });
            return () => expect(area).toHaveValue('Can collect at Lorville');
        }],
    ['ReportListingDialog', 'Report this listing', (close) => <ReportListingDialog target={{ kind: 'listing', id: 'l1' }} title="Agricium" open onClose={close} />],
    ['ReasonDialog (case)', 'Close the case', (close) => <ReasonDialog open title="Close the case" consequence="It closes." label="Why" submitLabel="Close" required max={500} run={act0} onDone={noop} onClose={close} testId="case-close" />],
    ['FindingDialog', 'Record a finding', (close) => <FindingDialog open file={caseFile as never} baseStage="statement_taken" can={() => false} finances={false} government={false} ranks={[]} units={[]} act={act0 as never} onDone={noop} onClose={close} />],
    ['VettingDialog', /Refuse the clearance/, (close) => <VettingDialog open decision="refused" file={caseFile as never} writesClearance clearances={[{ id: 2, name: 'Secret' }]} act={act0 as never} onDone={noop} onClose={close} />],
    ['AppealDialog', /Decline the appeal/, (close) => <AppealDialog open decision="declined" appealId={4} act={act0 as never} onDone={noop} onClose={close} />],
    ['OpenCaseSheet', /./, (close) => <OpenCaseSheet open onClose={close} members={[{ id: 20, name: 'Ann' }, { id: 21, name: 'Bo' }]} onOpened={noop} />,
        async (d) => {
            const statement = within(d).getByTestId('people-open-case-statement');
            fireEvent.change(statement, { target: { value: 'What happened' } });
            return () => expect(statement).toHaveValue('What happened');
        }],
    ['VerdictDialog', /Extend probation: Ann/, (close) => <VerdictDialog verdict="extend" trackId="t1" memberName="Ann" mayRecordDeparture={false} onClose={close} onDone={noop} />],
    ['ApplySheet', /./, (close) => <ApplySheet open opening={{ id: 'v1', title: 'Rescue Pilot' }} shortfall={null} policy={null} act={act0 as never} onDone={noop} onClose={close} />],
    ['DeclineDialog (recruitment)', /./, (close) => <RecruitDeclineDialog open applicant={{ caseId: 'c9', name: 'Jeneth', stageId: null }} cooldownDays={14} now={Date.parse('2026-11-01T00:00:00Z')} act={act0 as never} onDone={noop} onClose={close} />],
    ['AddApplicantSheet', /./, (close) => <AddApplicantSheet open openings={[{ id: 'v1', title: 'Rescue Pilot' }]} act={act0 as never} onDone={noop} onClose={close} />],
    // Shape D
    ['NewDiagramDialog (D)', 'New diagram', (close) => <NewDiagramDialog products={null} orgTemplates={[]} fromOperation={false} busy={false} onClose={close} run={(async () => null) as never} onCreated={noop} />,
        typeInto(/Name/)],
    ['GroupFormDialog (D)', 'Create a group', (close) => <GroupFormDialog group={null} parentId={null} groups={[]} busy={false} onClose={close} onSave={noop} />, typeInto(/Name/)],
    ['BerthDialog (D)', 'New berth', (close) => <BerthDialog berth={null} busy={false} onClose={close} onSave={noop} onDelete={noop} />, typeInto(/Name/, 'Bay 4')],
    ['CreateNetModal (D)', /./, (close) => <CreateNetModal livekitReady onClose={close} onCreate={async () => undefined} />, typeInto(/Name/, 'Tac 2')],
    ['EditNetModal (D)', /Hangar Bay/, (close) => <EditNetModal net={net as never} units={[]} roles={[]} permissions={[]} canEditUnits={false} onClose={close} onSaveDetails={async () => undefined} onSaveList={async () => undefined} onSaved={noop} readChannels={async () => ({ ok: true, guildName: 'G', botOn: false, categories: [], channels: [] })} />,
        // The name, purpose and details save themselves; a list waits for Save, so it is the input held.
        async (dialog) => {
            const hear = within(dialog).getByTestId('access-hear');
            fireEvent.change(within(hear).getByLabelText('Add to expected to listen'), { target: { value: 'on_duty' } });
            fireEvent.click(within(hear).getByRole('button', { name: 'Add' }));
            return () => expect(within(hear).getByRole('list')).toBeInTheDocument();
        }],
];

const backdropClick = (dialog: HTMLElement) => { fireEvent.pointerDown(dialog); fireEvent.click(dialog); };
const esc = async (dialog: HTMLElement) => { await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); }); };

beforeEach(() => {
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async () => []);
    h.getStateSubset.mockReset();
    h.getStateSubset.mockImplementation(async () => ({}));
});

describe('the discard sweep, shapes B and D: a dialog holding input asks the kit question before Esc or the backdrop drops it', () => {
    it.each(CASES)('%s: untouched, Esc closes at once; typed, Esc asks and Keep holds the input; the backdrop asks and Discard closes', async (_name, title, draw, drive = typeFirst) => {
        const browser = vi.spyOn(window, 'confirm');
        try {
            const untouched = vi.fn();
            const first = render(<>{draw(untouched)}</>);
            const quiet = await screen.findByRole('dialog', { name: title });
            await esc(quiet);
            expect(untouched).toHaveBeenCalledTimes(1);
            expect(h.confirm).not.toHaveBeenCalled();
            first.unmount();

            const onClose = vi.fn();
            render(<>{draw(onClose)}</>);
            const dialog = await screen.findByRole('dialog', { name: title });
            const stillThere = await drive(dialog);

            h.confirm.mockImplementationOnce(async () => false);
            await esc(dialog);
            expect(h.confirm).toHaveBeenCalledTimes(1);
            expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: 'Discard your changes?', confirmText: 'Discard' });
            expect(onClose).not.toHaveBeenCalled();
            expect(dialog).toBeInTheDocument();
            stillThere();

            await act(async () => { backdropClick(dialog); });
            expect(h.confirm).toHaveBeenCalledTimes(2);
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(browser).not.toHaveBeenCalled();
        } finally {
            browser.mockRestore();
        }
    });
});

describe('the transfer proposal (a dialog the record block opens)', () => {
    it('typed, Esc asks and Keep holds; Discard closes it', async () => {
        render(<ProposeTransferBlock memberId={20} memberName="Ann" currentUnitId={1} units={[{ id: 1, name: 'Home' }, { id: 2, name: 'Wing' }]} />);
        fireEvent.click(screen.getByRole('button', { name: /Propose a transfer/ }));
        const dialog = await screen.findByRole('dialog', { name: /Propose a transfer for Ann/ });
        const why = firstField(dialog);
        fireEvent.change(why, { target: { value: 'Needs a pilot' } });
        h.confirm.mockImplementationOnce(async () => false);
        await esc(dialog);
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(why).toHaveValue('Needs a pilot');
        await esc(dialog);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });
});

/** Picks something other than what the dialog opened with: the named select's next option, or the named radio. */
const pickSelect = (index: number) => (d: HTMLElement) => {
    const select = within(d).getAllByRole('combobox')[index] as HTMLSelectElement;
    const next = [...select.options].find((o) => o.value !== select.value);
    fireEvent.change(select, { target: { value: next?.value } });
};
const pickRadio = (name: RegExp) => (d: HTMLElement) => { fireEvent.click(within(d).getByRole('radio', { name })); };

// That field alone asks before Esc drops it.
const PICKS: ReadonlyArray<[name: string, title: string | RegExp, draw: (close: () => void) => ReactNode, pick: (d: HTMLElement) => void]> = [
    ['OverrideDialog: the word', /Override the threat assessment/, (close) => <OverrideDialog subjectId="s1" handle="Wolf" assessment={{ state: 'checked', word: 'watch' } as never} access={{ maxLevel: 2 } as never} onClose={close} onDone={noop} />, pickSelect(0)],
    ['OverrideDialog: the level', /Override the threat assessment/, (close) => <OverrideDialog subjectId="s1" handle="Wolf" assessment={{ state: 'checked', word: 'watch' } as never} access={{ maxLevel: 2 } as never} onClose={close} onDone={noop} />, pickSelect(1)],
    ['FindingDialog: the finding', 'Record a finding', (close) => <FindingDialog open file={caseFile as never} baseStage="statement_taken" can={() => false} finances={false} government={false} ranks={[]} units={[]} act={act0 as never} onDone={noop} onClose={close} />, (d) => { const r = within(d).getAllByRole('radio'); fireEvent.click(r[r.length - 1]); }],
    ['FindingDialog: the reason shown', 'Record a finding', (close) => <FindingDialog open file={caseFile as never} baseStage="statement_taken" can={() => false} finances={false} government={false} ranks={[]} units={[]} act={act0 as never} onDone={noop} onClose={close} />, (d) => { fireEvent.change(within(d).getByRole('textbox', { name: /What they read/ }), { target: { value: 'Shown words' } }); }],
    ['VettingDialog: the level', /Grant the clearance/, (close) => <VettingDialog open decision="granted" file={caseFile as never} writesClearance clearances={[{ id: 2, name: 'Secret' }]} act={act0 as never} onDone={noop} onClose={close} />, (d) => { fireEvent.change(within(d).getByTestId('case-vetting-level'), { target: { value: '2' } }); }],
    ['OpenCaseSheet: the tier', /./, (close) => <OpenCaseSheet open onClose={close} members={[{ id: 20, name: 'Ann' }]} onOpened={noop} />, pickRadio(/Sealed/)],
    ['AddApplicantSheet: the source', /./, (close) => <AddApplicantSheet open openings={[{ id: 'v1', title: 'Rescue Pilot' }]} act={act0 as never} onDone={noop} onClose={close} />, (d) => { const s = within(d).getByTestId('add-applicant-source') as HTMLSelectElement; fireEvent.change(s, { target: { value: [...s.options].find((o) => o.value !== s.value)?.value } }); }],
    ['AddApplicantSheet: the opening', /./, (close) => <AddApplicantSheet open openings={[{ id: 'v1', title: 'Rescue Pilot' }]} act={act0 as never} onDone={noop} onClose={close} />, (d) => { fireEvent.change(within(d).getByTestId('add-applicant-opening'), { target: { value: 'v1' } }); }],
    ['MakeOfferDialog: the quantity', /./, (close) => <MakeOfferDialog listing={{ id: 'l1', title: 'Agricium', quantity: 10, price: 100, priceType: 'per_unit', kind: 'item', legs: [] } as never} open asking={false} onClose={close} onSent={noop} />, (d) => { fireEvent.change(within(d).getByTestId('offer-quantity'), { target: { value: '3' } }); }],
];

describe('the discard sweep: every field counts, a pick included', () => {
    it.each(PICKS)('%s alone, then Esc, asks and Keep holds', async (_name, title, draw, pick) => {
        const onClose = vi.fn();
        render(<>{draw(onClose)}</>);
        const dialog = await screen.findByRole('dialog', { name: title });
        pick(dialog);
        h.confirm.mockImplementationOnce(async () => false);
        await esc(dialog);
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
    });
});
