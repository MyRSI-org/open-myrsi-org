import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup, act } from '@testing-library/react';
import { OperationStatus, type HydratedOperation, type OperationSeriesFacts } from '../types';
import { OPERATION_DETAIL_REFRESH_EVENT } from '../components/views/operations/debrief/debriefClient';
import { SERIES_WORDS, type SeriesInstanceFailure } from '../lib/opSeries';
import { lantern } from './fixtures/opShellFixtures';

// =============================================================================
// An instance's own screen, behaviour
// =============================================================================
// The header says "3 of 8" and, once changed by hand, "This one no longer follows the series."; More offers Make this repeat once Scheduled and
// Stop the series on an instance. "This one | The series" decides what the order's own editors reach: operation:update (which detaches) or
// operation:update_series (compared on its rev). No new dialog: the same editors, and EDIT on the rail lands here on The series. Everything
// is hidden, never greyed, from anyone the server would refuse.

const h = vi.hoisted(() => ({
    me: { id: 1, name: 'Rhea Voss', organizationId: 'org-1' } as { id: number; name: string; organizationId: string },
    perms: new Set<string>(['operations:view', 'operations:manage', 'operations:create']),
    detail: null as unknown,
    rpc: vi.fn(),
    confirm: vi.fn(async () => true),
    toast: vi.fn(),
    ops: {} as Record<string, unknown>,
    tz: 'Europe/London' as string | null,
}));

vi.mock('../hooks/useNow', () => ({ useNow: () => new Date(Date.parse('2026-09-15T17:50:00Z')) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s?: string | null) => `T(${s ?? ''})`, { date: (s?: string | null) => `D(${(s ?? '').slice(0, 10)})`, time: (s?: string | null) => `t(${s ?? ''})`, prefs: { get timezone() { return h.tz; } } });
    return { useAuth: () => ({ currentUser: h.me, hasPermission: (p: string) => h.perms.has(p) }), useFormatDate: () => fmt };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, orgMeta: { features: {} }, refreshOperations: vi.fn(async () => undefined), ensureFleetLoaded: vi.fn(async () => undefined) }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => h.ops, useOperationsConfig: () => ({ debriefLockDays: 14 }) }));
const nav = vi.hoisted(() => {
    let tab: string | null = null;
    const subs = new Set<() => void>();
    return {
        get: () => tab,
        set: (t: string | null) => { tab = t; subs.forEach((f) => f()); },
        sub: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
    };
});
vi.mock('../contexts/NavigationContext', async () => {
    const R = await import('react');
    return {
        useNavigation: () => {
            const operationTab = R.useSyncExternalStore(nav.sub, nav.get, nav.get);
            return { operationTab, setOperationTab: nav.set, replaceOperationTab: nav.set, viewOperationDetails: vi.fn(), viewMemberProfile: vi.fn() };
        },
    };
});
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: [], securityClearances: [{ id: 2, level: 2, name: 'Secret' }], limitingMarkers: [], units: [], dutyMode: 'off', shiftFor: () => null, myShift: null, memberById: new Map() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: h.toast }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ discordConfig: null, radioConfig: null, starCommsConfig: null }) }));
vi.mock('../components/views/operations/seats/SeatBoard', () => ({ default: () => <div data-testid="seat-board" /> }));
vi.mock('../components/views/operations/debrief/DebriefPhase', () => ({ default: () => <div data-testid="debrief-phase" /> }));
vi.mock('../components/views/operations/debrief/LedgerPayout', () => ({ default: () => null }));
vi.mock('../components/views/operations/OpRadioPanel', () => ({ default: () => null }));
vi.mock('../components/views/operations/useOpNetDrop', () => ({ useOpNetDrop: () => undefined }));
vi.mock('../components/views/operations/board/TacticalBoard', () => ({ default: () => null }));
vi.mock('../components/eam/EamComposer', () => ({ default: () => null }));
vi.mock('../components/views/tools/StarCommsNetsPanel', () => ({ default: () => null }));
vi.mock('../components/ui/LocationInput', () => ({
    default: ({ value, onChange, id, 'aria-label': aria }: { value: string; onChange: (v: string) => void; id?: string; 'aria-label'?: string }) => <input id={id} aria-label={aria} value={value} onChange={(e) => onChange(e.target.value)} />,
}));

const { default: OperationDetailView } = await import('../components/views/operations/OperationDetailView');
const { landOnSeriesEdit, peekSeriesEdit } = await import('../components/views/operations/plan/orderWrite');

const SERIES: OperationSeriesFacts = { id: 'series-a', everyWeeks: 1, weekday: 2, localTime: '21:00', timeZone: 'Europe/London', occurrences: 8, stopped: false, rev: 4, made: 8, fillStopped: false, draftsHeld: 0 };
const instance = (over: Partial<HydratedOperation> = {}) => lantern({ series: SERIES, seriesSeq: 3, seriesDetachedAt: null, ...over });
const MEMBER = { staff: false, deputy: false, onRoster: true };

function opsMethods() {
    const ok = vi.fn(async () => undefined);
    return {
        operations: [] as HydratedOperation[],
        updateOperationDetails: vi.fn(async () => undefined),
        updateSeries: vi.fn(async () => ({ rev: 5, reached: ['a', 'b', 'c'], failed: [] as SeriesInstanceFailure[], takenOver: false, fillResumes: false })),
        makeSeries: vi.fn(async () => ({ seriesId: 'series-a', rev: 1, made: 1, occurrences: 8 })),
        stopSeries: vi.fn(async () => ({ stopped: true, already: false, removed: [] as string[], failed: [] as SeriesInstanceFailure[] })),
        updateOperationStatus: vi.fn(async () => undefined), deleteOperation: ok, issueOrder: ok, grantRun: ok, revokeRun: ok,
        extractTemplateFromOperation: vi.fn(async () => ({})), createOperationTemplate: ok,
    };
}
const m = () => h.ops as ReturnType<typeof opsMethods>;

beforeEach(() => {
    nav.set(null);
    h.me = { id: 1, name: 'Rhea Voss', organizationId: 'org-1' };
    h.perms = new Set(['operations:view', 'operations:manage', 'operations:create']);
    h.ops = opsMethods();
    h.tz = 'Europe/London';
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
    h.toast.mockReset();
    h.rpc.mockReset();
    h.rpc.mockImplementation(async (action: string) => {
        if (action === 'operation:get_details') return h.detail;
        if (action === 'discord:list_guild_channels') return { channels: [] };
        return null;
    });
});
afterEach(cleanup);

async function open(op: HydratedOperation, onBack = vi.fn()) {
    h.detail = op;
    render(<OperationDetailView operation={op} onBack={onBack} />);
    await waitFor(() => expect(screen.queryByTestId('op-loading')).toBeNull());
    return onBack;
}
const scopeBar = () => screen.queryByTestId('series-scope');
const pickSeries = () => fireEvent.click(screen.getByRole('radio', { name: 'The series' }));
const goTab = (key: string) => fireEvent.click(screen.getByTestId(`op-tab-${key}`));

/** The M tab's mission line, through its own dialog. */
/** The mission line opens in its section and saves on leaving it. */
async function editMission(text: string) {
    goTab('mission');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the mission line' }));
    const editor = await screen.findByTestId('order-text-editor');
    const box = within(editor).getByRole('textbox');
    fireEvent.change(box, { target: { value: text } });
    await act(async () => { fireEvent.blur(box); });
    return editor;
}

describe('the header', () => {
    it('an instance says which it is, to anyone who reads it', async () => {
        await open(instance({ viewer: MEMBER }));
        expect(screen.getByTestId('op-series-mark')).toHaveTextContent('3 of 8');
    });

    it('one changed by hand says so, in those words, and offers no switch', async () => {
        await open(instance({ seriesDetachedAt: '2026-09-14T10:00:00.000Z' }));
        expect(screen.getByTestId('op-detached')).toHaveTextContent('This one no longer follows the series.');
        expect(screen.getByTestId('op-detached')).toHaveTextContent(SERIES_WORDS.detached);
        expect(scopeBar()).toBeNull();
    });

    it('an operation in no series says neither', async () => {
        await open(lantern());
        expect(screen.queryByTestId('op-series-mark')).toBeNull();
        expect(screen.queryByTestId('op-detached')).toBeNull();
        expect(scopeBar()).toBeNull();
    });

    it("the detail's series reaches the header over the list row's (mergeOperationDetail)", async () => {
        const listRow = lantern();
        h.detail = instance();
        render(<OperationDetailView operation={listRow} onBack={vi.fn()} />);
        expect(await screen.findByTestId('op-series-mark')).toHaveTextContent('3 of 8');
    });
});

describe('This one | The series', () => {
    it('shows on S, M and C, opening on This one; E and A hold what each instance keeps for itself', async () => {
        await open(instance());
        expect(scopeBar()).toHaveAttribute('data-scope', 'one');
        expect(screen.getByTestId('series-scope-words')).toHaveTextContent('Only this one changes, and it stops following the series.');
        goTab('mission');
        expect(await screen.findByTestId('series-scope')).toBeInTheDocument();
        goTab('command');
        expect(await screen.findByTestId('series-scope')).toBeInTheDocument();
        goTab('execution');
        await waitFor(() => expect(scopeBar()).toBeNull());
        goTab('admin');
        await waitFor(() => expect(scopeBar()).toBeNull());
    });

    it('This one: the order goes through operation:update alone', async () => {
        await open(instance());
        await editMission('Sweep the belt twice.');
        await waitFor(() => expect(m().updateOperationDetails).toHaveBeenCalledWith(instance().id, { description: 'Sweep the belt twice.' }));
        expect(m().updateSeries).not.toHaveBeenCalled();
    });

    it('The series: the same editor, no new dialog, goes through operation:update_series with the rev; the instance is not edited on its own', async () => {
        await open(instance());
        pickSeries();
        expect(screen.getByTestId('series-scope-words')).toHaveTextContent('Every one still to come follows, except any changed by hand.');
        expect(screen.queryByRole('dialog')).toBeNull();
        await editMission('Sweep the belt twice.');
        await waitFor(() => expect(m().updateSeries).toHaveBeenCalledWith(instance().id, 4, { description: 'Sweep the belt twice.' }));
        expect(m().updateOperationDetails).not.toHaveBeenCalled();
        expect(await screen.findByTestId('series-saved')).toHaveTextContent('Saved. 3 operations follow.');
    });

    it('each editor says what its save reaches, and the commander\'s notes stay this operation\'s', async () => {
        await open(instance());
        pickSeries();
        goTab('mission');
        fireEvent.click(await screen.findByRole('button', { name: 'Edit the mission line' }));
        expect(await screen.findByTestId('order-text-editor')).toHaveTextContent('Every one still to come follows, except any changed by hand.');
        fireEvent.click(within(screen.getByTestId('order-text-editor')).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(screen.queryByTestId('order-text-editor')).toBeNull());
        fireEvent.click(screen.getByRole('button', { name: "Edit the commander's notes" }));
        const editor = await screen.findByTestId('order-text-editor');
        expect(editor).not.toHaveTextContent('Every one still to come follows');
        fireEvent.change(within(editor).getByRole('textbox'), { target: { value: 'Pair the recruits.' } });
        await act(async () => { fireEvent.blur(within(editor).getByRole('textbox')); });
        await waitFor(() => expect(m().updateOperationDetails).toHaveBeenCalledWith(instance().id, { commanderNotes: 'Pair the recruits.' }));
        expect(m().updateSeries).not.toHaveBeenCalled();
    });

    it("The series' details take no time: a new day or time is a new series", async () => {
        await open(instance());
        pickSeries();
        fireEvent.click(screen.getByRole('button', { name: 'Edit the name, time and place' }));
        const panel = await screen.findByTestId('order-details');
        expect(panel).toHaveTextContent('The series · Name and place');
        expect(within(panel).queryByLabelText(/^Starts/)).toBeNull();
        expect(within(panel).queryByLabelText('At')).toBeNull();
        expect(within(panel).queryByLabelText('Runs for')).toBeNull();
        const name = within(panel).getByRole('textbox', { name: /^Name/ });
        fireEvent.change(name, { target: { value: 'Medical drill' } });
        await act(async () => { fireEvent.blur(name); });
        await waitFor(() => expect(m().updateSeries).toHaveBeenCalledTimes(1));
        const [, rev, updates] = m().updateSeries.mock.calls[0] as unknown as [string, number, Record<string, unknown>];
        expect(rev).toBe(4);
        expect(updates.name).toBe('Medical drill');
        expect(updates).not.toHaveProperty('scheduledStart');
        expect(updates).not.toHaveProperty('scheduledEnd');
        expect(m().updateOperationDetails).not.toHaveBeenCalled();
    });

    it('This one keeps its times, and the details say a new time does not take it out', async () => {
        await open(instance());
        fireEvent.click(screen.getByRole('button', { name: 'Edit the name, time and place' }));
        const panel = await screen.findByTestId('order-details');
        expect(within(panel).getByLabelText(/^Starts/)).toBeInTheDocument();
        expect(panel).toHaveTextContent('A new time keeps it in the series. Any other change takes it out.');
    });

    it('a comms plan on The series goes to the series', async () => {
        await open(instance());
        pickSeries();
        goTab('command');
        fireEvent.click(await screen.findByRole('button', { name: /^(Edit|Write the comms plan)$/ }));
        const editor = await screen.findByTestId('comms-plan-editor');
        expect(screen.queryByRole('dialog')).toBeNull();
        const purpose = within(editor).getAllByRole('textbox', { name: 'Purpose' })[0];
        fireEvent.change(purpose, { target: { value: 'Command net' } });
        await act(async () => { fireEvent.blur(purpose); });
        await waitFor(() => expect(m().updateSeries).toHaveBeenCalledTimes(1));
        expect(Object.keys((m().updateSeries.mock.calls[0] as unknown as unknown[])[2] as object)).toEqual(['commsPlan']);
        expect(m().updateOperationDetails).not.toHaveBeenCalled();
    });

    it("Administer on The series: clearance and markers go to the series, the code and the start notice stay this operation's", async () => {
        await open(instance());
        pickSeries();
        fireEvent.click(screen.getByTestId('op-gear'));
        // Administer is a section of the page, not a dialog.
        const dialog = await screen.findByRole('region', { name: 'Administer' });
        expect(within(dialog).getByTestId('admin-visibility-reach')).toHaveTextContent('Every one still to come follows');
        fireEvent.change(within(dialog).getByLabelText('Cleared to'), { target: { value: '2' } });
        await act(async () => { fireEvent.click(within(dialog).getAllByRole('button', { name: /^Save/ })[0]); });
        await waitFor(() => expect(m().updateSeries).toHaveBeenCalledTimes(1));
        const updates = (m().updateSeries.mock.calls[0] as unknown as unknown[])[2] as Record<string, unknown>;
        expect(updates).toEqual({ clearanceLevel: 2, markerIds: [] });
        const rest = (m().updateOperationDetails.mock.calls[0] as unknown as unknown[])[1] as Record<string, unknown>;
        expect(rest).toEqual({ isSpecial: false, discordStartNotice: false });
    });

    it('an instance it could not save is named, and the rest stand; a taken-over series says so', async () => {
        m().updateSeries.mockResolvedValueOnce({ rev: 5, reached: ['a'], failed: [{ operationId: 'b', seq: 5, scheduledStart: null, words: "This one couldn't be saved." }], takenOver: true, fillResumes: true });
        await open(instance());
        pickSeries();
        await editMission('Sweep.');
        expect(await screen.findByTestId('series-saved')).toHaveTextContent('Saved. 1 operation follows. This series is yours now.');
        goTab('situation');
        expect(await screen.findByTestId('series-failed')).toHaveTextContent("5 of 8: This one couldn't be saved.");
    });

    it("a refused rev says so under the text and reads the detail again, so the next save compares the new one", async () => {
        m().updateSeries.mockRejectedValueOnce(new Error(SERIES_WORDS.changed));
        const heard = vi.fn();
        window.addEventListener(OPERATION_DETAIL_REFRESH_EVENT, heard);
        await open(instance());
        pickSeries();
        const editor = await editMission('Sweep.');
        expect(await within(editor).findByRole('alert')).toHaveTextContent(SERIES_WORDS.changed);
        expect(heard).toHaveBeenCalled();
        window.removeEventListener(OPERATION_DETAIL_REFRESH_EVENT, heard);
    });

    it('EDIT on the rail lands on The series, once', async () => {
        const op = instance();
        landOnSeriesEdit(op.id);
        await open(op);
        expect(scopeBar()).toHaveAttribute('data-scope', 'series');
        expect(peekSeriesEdit(op.id)).toBe(false);
        cleanup();
        await open(op);
        expect(scopeBar()).toHaveAttribute('data-scope', 'one');
    });

    it('hidden from anyone the server would refuse, and on anything a series edit would not reach', async () => {
        for (const [why, op, perms] of [
            ['a member', instance({ viewer: MEMBER }), undefined],
            ['staff by ownership, without the permission', instance(), new Set(['operations:view'])],
            ['no rev read', instance({ series: { ...SERIES, rev: undefined } }), undefined],
            ['a stopped series', instance({ series: { ...SERIES, stopped: true } }), undefined],
            ['a held draft', instance({ status: OperationStatus.Planning }), undefined],
            ['one that has started', instance({ scheduledStart: '2026-09-15T17:00:00.000Z' }), undefined],
            ['one that is live', instance({ status: OperationStatus.Active, activeStartTime: '2026-09-15T17:00:00.000Z' }), undefined],
        ] as Array<[string, HydratedOperation, Set<string> | undefined]>) {
            h.perms = perms ?? new Set(['operations:view', 'operations:manage', 'operations:create']);
            await open(op);
            expect(scopeBar(), why).toBeNull();
            cleanup();
        }
    });

    it('saves a pause apart go one at a time, the second compared on the rev the first returned, before the read brings it', async () => {
        const first = { resolve: (_v: unknown) => undefined as void };
        m().updateSeries.mockImplementationOnce(() => new Promise((res) => { first.resolve = res as (v: unknown) => void; }) as never);
        await open(instance());
        pickSeries();
        const editor = await editMission('Sweep the belt.');
        const box = within(editor).getByRole('textbox');
        fireEvent.click(screen.getByRole('button', { name: 'Edit the name, time and place' }));
        const name = within(await screen.findByTestId('order-details')).getByRole('textbox', { name: /^Name/ });
        fireEvent.change(name, { target: { value: 'Medical drill' } });
        await act(async () => { fireEvent.blur(name); });
        // The second waits for the first.
        expect(m().updateSeries).toHaveBeenCalledTimes(1);
        await act(async () => { first.resolve({ rev: 5, reached: [], failed: [], takenOver: false, fillResumes: false }); });
        await waitFor(() => expect(m().updateSeries).toHaveBeenCalledTimes(2));
        expect(m().updateSeries.mock.calls.map((c) => (c as unknown[])[1])).toEqual([4, 5]);
        expect(box).toBeInTheDocument();
    });

    it('with the switch gone, a save is this operation\'s, whatever was last picked', async () => {
        const op = instance();
        landOnSeriesEdit(op.id);
        await open({ ...op, status: OperationStatus.Planning });
        await editMission('Sweep.');
        await waitFor(() => expect(m().updateOperationDetails).toHaveBeenCalled());
        expect(m().updateSeries).not.toHaveBeenCalled();
    });
});

describe("a series' signal carries no id", () => {
    const reads = () => h.rpc.mock.calls.filter((c) => c[0] === 'operation:get_details').length;
    const relay = (detail: Record<string, unknown>) => act(async () => { window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail })); });

    it('an instance reads again on one, so its order and its rev are not old', async () => {
        await open(instance());
        const before = reads();
        await relay({});
        await waitFor(() => expect(reads()).toBe(before + 1));
    });

    it('an operation in no series reads again on one too: the relay\'s trailing call names none and may be its own', async () => {
        await open(lantern());
        const before = reads();
        await relay({});
        await waitFor(() => expect(reads()).toBe(before + 1));
    });

    it('another operation\'s signal moves neither', async () => {
        await open(lantern());
        const before = reads();
        await relay({ operationId: 'another' });
        expect(reads()).toBe(before);
    });
});

/** More can still hold Add to calendar, for anyone reading an op with a start: what these rules refuse is the series' two items. */
async function seriesItemsOffered(): Promise<string[]> {
    const more = screen.queryByTestId('op-more');
    if (!more) return [];
    fireEvent.click(more);
    const menu = await screen.findByTestId('op-more-menu');
    return within(menu).queryAllByRole('menuitem').map((b) => b.textContent ?? '').filter((w) => /repeat|Stop the series/.test(w));
}

describe('More: Make this repeat', () => {
    const openRepeat = async () => {
        fireEvent.click(screen.getByTestId('op-more'));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Make this repeat' }));
        return screen.findByTestId('make-repeat');
    };

    it('once Scheduled: every week 8 times in the viewer\'s zone, in place, and the new series reads back', async () => {
        await open(lantern());
        const form = await openRepeat();
        expect(within(form).queryByRole('option', { name: 'Never' })).toBeNull();
        expect(within(form).getByTestId('make-repeat-line')).toHaveTextContent('Every Tue 21:00 · 8 left');
        const heard = vi.fn();
        window.addEventListener(OPERATION_DETAIL_REFRESH_EVENT, heard);
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Make it repeat' })); });
        await waitFor(() => expect(m().makeSeries).toHaveBeenCalledWith(lantern().id, { everyWeeks: 1, occurrences: 8, timeZone: 'Europe/London' }));
        expect(heard).toHaveBeenCalled();
        window.removeEventListener(OPERATION_DETAIL_REFRESH_EVENT, heard);
        expect(h.toast.mock.calls[0][0]).toBe('This operation repeats now');
    });

    it('a rhythm and a count of the viewer\'s: every 2 weeks, 6 times', async () => {
        await open(lantern());
        const form = await openRepeat();
        fireEvent.change(within(form).getByLabelText('Repeats'), { target: { value: '2' } });
        fireEvent.change(within(form).getByLabelText('Times'), { target: { value: '6' } });
        expect(within(form).getByTestId('make-repeat-line')).toHaveTextContent('Every 2 weeks, Tue 21:00 · 6 left');
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Make it repeat' })); });
        await waitFor(() => expect(m().makeSeries).toHaveBeenCalledWith(lantern().id, { everyWeeks: 2, occurrences: 6, timeZone: 'Europe/London' }));
    });

    it('a count out of range is refused in the server\'s words, before anything is sent', async () => {
        await open(lantern());
        const form = await openRepeat();
        for (const times of ['1', '53', 'x']) {
            fireEvent.change(within(form).getByLabelText('Times'), { target: { value: times } });
            await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Make it repeat' })); });
            expect(within(form).getByTestId('make-repeat-refusal')).toHaveTextContent(SERIES_WORDS.occurrences);
        }
        expect(m().makeSeries).not.toHaveBeenCalled();
    });

    it("the server's refusal is said in place", async () => {
        m().makeSeries.mockRejectedValueOnce(new Error(SERIES_WORDS.already));
        await open(lantern());
        const form = await openRepeat();
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Make it repeat' })); });
        expect(await within(form).findByTestId('make-repeat-refusal')).toHaveTextContent(SERIES_WORDS.already);
    });

    it('neither series item on anything the server would refuse: a draft, a code, an ally, a passed start, a live op; nor for a member', async () => {
        for (const [why, op, perms] of [
            ['a draft', lantern({ status: OperationStatus.Planning }), undefined],
            ['a code', lantern({ isSpecial: true }), undefined],
            ['the joint flag', lantern({ isJoint: true }), undefined],
            ['an ally link', lantern({ alliedOrgs: [{ id: 1, operationId: 'x', organizationId: 'org-2', accepted: false }] as never }), undefined],
            ['a start already passed', lantern({ scheduledStart: '2026-09-15T17:00:00.000Z' }), undefined],
            ['a member', lantern({ viewer: MEMBER }), undefined],
            ['staff by ownership, without the permission', lantern(), new Set(['operations:view'])],
        ] as Array<[string, HydratedOperation, Set<string> | undefined]>) {
            h.perms = perms ?? new Set(['operations:view', 'operations:manage', 'operations:create']);
            await open(op);
            expect(await seriesItemsOffered(), why).toEqual([]);
            cleanup();
        }
    });

    it('already a series: Make this repeat is gone, Stop the series is there', async () => {
        await open(instance());
        fireEvent.click(screen.getByTestId('op-more'));
        expect(await screen.findByRole('menuitem', { name: 'Stop the series' })).toBeInTheDocument();
        expect(screen.queryByRole('menuitem', { name: 'Make this repeat' })).toBeNull();
    });
});

describe('More: Stop the series', () => {
    const stop = async () => {
        fireEvent.click(screen.getByTestId('op-more'));
        await act(async () => { fireEvent.click(await screen.findByRole('menuitem', { name: 'Stop the series' })); });
    };

    it('asks first; backing out sends nothing', async () => {
        h.confirm.mockImplementation(async () => false);
        await open(instance());
        await stop();
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(m().stopSeries).not.toHaveBeenCalled();
    });

    it('stops, and an operation it removed goes back to the centre', async () => {
        const op = instance();
        m().stopSeries.mockResolvedValueOnce({ stopped: true, already: false, removed: [op.id, 'other'], failed: [] });
        const onBack = await open(op);
        await stop();
        await waitFor(() => expect(m().stopSeries).toHaveBeenCalledWith(op.id));
        await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    });

    it('one changed by hand stays open, and one it could not remove is named', async () => {
        const op = instance({ seriesDetachedAt: '2026-09-14T10:00:00.000Z' });
        m().stopSeries.mockResolvedValueOnce({ stopped: true, already: false, removed: ['a'], failed: [{ operationId: 'b', seq: 5, scheduledStart: null, words: 'Nope.' }] });
        const onBack = await open(op);
        await stop();
        await waitFor(() => expect(h.toast).toHaveBeenCalled());
        expect(onBack).not.toHaveBeenCalled();
        expect(h.toast.mock.calls[0][0]).toBe('Not every one was removed');
        expect(h.toast.mock.calls[0][3].description).toContain('5 of 8: Nope.');
    });

    it('a stopped series offers no stop', async () => {
        await open(instance({ series: { ...SERIES, stopped: true } }));
        expect(await seriesItemsOffered()).toEqual([]);
    });
});
