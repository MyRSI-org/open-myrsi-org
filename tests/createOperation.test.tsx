import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';
import { OperationType } from '../types';

// =============================================================================
// Create an operation (components/views/operations/create/**)
// =============================================================================
// Canon 9e / canvas 1i: template first, three steps, a view of its own. What is pinned here:
//   - its refusals are said in words BEFORE anything is sent (a name; the code when only the code opens
//     it; publishing or going live with the checklist's gaps named in the server's own words);
//   - a template pre-fills the ROE, the comms plan, the elements and the phases, all editable;
//   - one operation:create carries the order, the window in the VIEWER's zone, the seats, the nets,
//     the split, the deputies and the intent;
//   - a publish the server refuses after making the draft opens that draft and says so.

const h = vi.hoisted(() => {
    const state = {
        perms: new Set<string>(['operations:view', 'operations:create', 'alliance:view']),
        tz: 'Europe/London',
        templates: [] as unknown[],
        templatesRead: 'ok' as 'reading' | 'ok' | 'failed',
        templatesMeta: null as unknown,
        refreshOperations: vi.fn(async () => undefined),
        ops: [] as unknown[],
        createOperation: vi.fn(),
        makeSeries: vi.fn(),
        setActiveView: vi.fn(),
        viewOperationDetails: vi.fn(),
        addToast: vi.fn(),
        getOperation: vi.fn(),
        rpc: vi.fn(),
        discord: {} as Record<string, unknown>,
    };
    return Object.assign(state, {
        fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { get timezone() { return state.tz; }, dateFormat: 'iso_24h' } }),
    });
});

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Rhea Voss', organizationId: 'org-1' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, refreshOperations: h.refreshOperations }) }));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({ operationTemplates: h.templates, operationTemplatesRead: h.templatesRead, operationTemplatesMeta: h.templatesMeta, createOperation: h.createOperation, makeSeries: h.makeSeries, operations: h.ops }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.setActiveView, viewOperationDetails: h.viewOperationDetails }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ securityClearances: [{ id: 1, level: 1, name: 'Restricted' }, { id: 2, level: 2, name: 'Secret' }], members: [{ id: 5, name: 'Rhea Voss' }, { id: 6, name: 'Kael Drexler' }, { id: 8, name: 'Client Kade' }] }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ discordConfig: h.discord }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: async () => true }) }));
// The allies come from the partners read; none here.
vi.mock('../services/apiService', () => ({ default: {
    getOperation: (...a: unknown[]) => h.getOperation(...a),
    getStateSubset: async () => ({ alliancePartners: { for: 'joint_ops', partners: [] } }),
} }));
vi.mock('../components/ui/LocationInput', () => ({
    default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => <input aria-label="Where" value={value} onChange={(e) => onChange(e.target.value)} />,
}));

const { default: CreateOperationView } = await import('../components/views/operations/create/CreateOperationView');
const model = await import('../components/views/operations/create/createModel');

const NOW = Date.parse('2026-09-15T10:00:00Z');
const TEMPLATE = {
    id: 3, organizationId: 'org-1', name: 'Night SAR sweep', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
    payload: {
        phases: [{ name: 'Sweep' }, { name: 'RTB' }],
        roe: 'Return fire only.',
        commsPlan: [{ label: 'MED-NET', provider: 'op_radio' }],
        elements: [{ label: 'Nightjar', seats: [{ label: 'Seat 1', role: 'Pilot' }, { label: 'Seat 2', role: 'Scanner' }] }],
    },
};

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.perms = new Set(['operations:view', 'operations:create', 'alliance:view']);
    h.tz = 'Europe/London';
    h.templates = [TEMPLATE];
    h.templatesRead = 'ok';
    h.templatesMeta = { cap: 100, returned: 1, saturated: false, oldestIncludedAt: null };
    h.refreshOperations.mockClear();
    h.ops = [];
    h.discord = {};
    for (const f of [h.createOperation, h.makeSeries, h.setActiveView, h.viewOperationDetails, h.addToast, h.getOperation, h.rpc]) f.mockReset();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

const click = async (name: RegExp | string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('the page bar', () => {
    it('leads with the kit PageBar, its one h1: Operations (the way out) › New operation; no close button of its own', () => {
        h.templates = [];
        h.templatesRead = 'ok';
        render(<CreateOperationView />);
        const bar = screen.getByTestId('create-bar');
        expect(bar).toHaveAttribute('data-page-bar');
        expect(document.querySelectorAll('h1')).toHaveLength(1);
        expect(within(bar).getByRole('heading', { level: 1 })).toHaveTextContent('New operation');
        expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
        fireEvent.click(within(bar).getByRole('button', { name: 'Operations' }));
        expect(h.setActiveView).toHaveBeenCalledWith('operations');
    });
});

describe('the template step over templates not read', () => {
    it('says they could not be loaded, with Try again, beside From scratch; read and none, it says nothing', () => {
        h.templates = [];
        h.templatesRead = 'failed';
        render(<CreateOperationView />);
        expect(screen.getByRole('button', { name: /From scratch/ })).toBeInTheDocument();
        expect(screen.getByTestId('template-unread')).toHaveTextContent("Couldn't read the templates.");
        fireEvent.click(within(screen.getByTestId('template-unread')).getByRole('button', { name: 'Try again' }));
        expect(h.refreshOperations).toHaveBeenCalledTimes(1);
        cleanup();
        h.templatesRead = 'ok';
        render(<CreateOperationView />);
        expect(screen.queryByTestId('template-unread')).toBeNull();
    });

    // The templates are read to a cap; a full window says the first 100 are what is offered.
    it('a full window of templates says so under the cards; a whole one says nothing', () => {
        render(<CreateOperationView />);
        expect(screen.queryByText(/Showing the first/)).toBeNull();
        cleanup();
        h.templatesMeta = { cap: 100, returned: 100, saturated: true, oldestIncludedAt: null };
        render(<CreateOperationView />);
        expect(screen.getByText(/Showing the first 100 templates/)).toBeInTheDocument();
    });
});

describe('refusals in words, before anything is sent', () => {
    it('a draft needs a name', async () => {
        render(<CreateOperationView />);
        await click('Save as draft');
        expect(screen.getByTestId('create-refusal')).toHaveTextContent('Name the operation.');
        expect(h.createOperation).not.toHaveBeenCalled();
    });

    it('publishing names every gap the server would', async () => {
        render(<CreateOperationView />);
        await click(/From scratch/);
        type(/^Name/, 'OP LANTERN');
        await click(/^Next/);
        await click(/^Next/);
        await click('Publish');
        expect(screen.getByTestId('create-refusal')).toHaveTextContent('Not ready to publish: no start time, no mission line, no seat, no comms net.');
        expect(h.createOperation).not.toHaveBeenCalled();
        // The rail shows the same lines.
        const checklist = screen.getByTestId('create-checklist');
        expect(within(checklist).getAllByText('Missing')).toHaveLength(4);
    });

    it('going live needs no start, no seat and no comms net (the rework): only the mission line', async () => {
        render(<CreateOperationView />);
        type(/^Name/, 'OP NOW');
        await click('Go live now');
        expect(screen.getByTestId('create-refusal')).toHaveTextContent('Not ready to go live: no mission line.');
        expect(h.createOperation).not.toHaveBeenCalled();
    });

    it('"Code required" needs the code', async () => {
        render(<CreateOperationView />);
        type(/^Name/, 'OP QUIET');
        await click(/^Next/);
        fireEvent.click(screen.getByRole('radio', { name: 'Code required' }));
        await click('Save as draft');
        expect(screen.getByTestId('create-refusal')).toHaveTextContent('Set the code members will need.');
        expect(h.createOperation).not.toHaveBeenCalled();
    });
});

describe('template first', () => {
    it('a template pre-fills the ROE, the nets, the elements and the phases; From scratch clears them', async () => {
        render(<CreateOperationView />);
        await click(/Night SAR sweep/);
        expect(screen.getByLabelText(/Rules of engagement/)).toHaveValue('Return fire only.');
        expect(screen.getByLabelText(/^Name/)).toHaveValue('Night SAR sweep');
        await click(/^Next/);
        expect(screen.getByTestId('template-banner')).toHaveTextContent('From template · Night SAR sweep');
        await click(/^Next/);
        expect(screen.getAllByTestId('element-draft')).toHaveLength(1);
        expect(screen.getByLabelText('Element 1 name')).toHaveValue('Nightjar');
        expect(screen.getAllByTestId('net-draft')).toHaveLength(1);
        await click('Change');
        await click(/From scratch/);
        await click(/^Next/);
        await click(/^Next/);
        expect(screen.queryAllByTestId('element-draft')).toHaveLength(0);
        expect(screen.queryAllByTestId('net-draft')).toHaveLength(0);
    });
});

describe('one operation:create', () => {
    it('publishes with the order, the window in the viewer\'s zone, the seats, the net, the split and the deputies, then opens PLAN', async () => {
        h.createOperation.mockResolvedValue({ id: 'op-new', name: 'Night SAR sweep' });
        render(<CreateOperationView />);
        await click(/Night SAR sweep/);
        type(/Mission line/, 'Sweep the belt.');
        await click(/^Next/);
        type('Starts', '2026-09-15');
        type('At', '20:00');
        fireEvent.change(screen.getByLabelText('Runs for'), { target: { value: '90' } });
        h.rpc.mockImplementation(async (action: string) => (action === 'operation:get_eligible_deputies' ? { deputy: [6], saturated: false } : null));
        fireEvent.click(screen.getByRole('button', { name: '+ Deputy' }));
        await screen.findByRole('button', { name: /Kael Drexler/ });
        await click(/Kael Drexler/);
        expect(screen.getAllByTestId('deputy-row')).toHaveLength(1);
        await click(/^Next/);
        fireEvent.click(screen.getByRole('radio', { name: 'By time' }));
        await click('Publish');
        expect(h.createOperation).toHaveBeenCalledTimes(1);
        const payload = h.createOperation.mock.calls[0][0] as Record<string, unknown>;
        expect(payload).toMatchObject({
            name: 'Night SAR sweep',
            description: 'Sweep the belt.',
            roe: 'Return fire only.',
            // 20:00 in London in September is 19:00 UTC (BST).
            scheduledStart: '2026-09-15T19:00:00.000Z',
            scheduledEnd: '2026-09-15T20:30:00.000Z',
            elements: [{ label: 'Nightjar', seats: [{ label: 'Seat 1', role: 'Pilot' }, { label: 'Seat 2', role: 'Scanner' }] }],
            commsPlan: [{ label: 'MED-NET', provider: 'op_radio' }],
            payoutMode: 'weighted',
            deputies: [6],
            templateId: 3,
            inlinePhases: { phases: [{ name: 'Sweep' }, { name: 'RTB' }] },
            publish: true,
            isSpecial: false,
            clearanceLevel: 0,
        });
        expect(payload.goLive).toBeUndefined();
        expect(h.viewOperationDetails.mock.lastCall).toEqual([{ id: 'op-new', name: 'Night SAR sweep' }]);
    });

    it('a publish refused after the draft was made opens the draft and says so', async () => {
        h.createOperation.mockRejectedValue(Object.assign(new Error('Not ready to publish: no comms net. (ref: q)'), {
            code: 'OP_NOT_RUNNABLE', body: { message: 'Not ready to publish: no comms net.', missing: ['comms'], operationId: 'op-draft' },
        }));
        h.getOperation.mockResolvedValue({ id: 'op-draft', name: 'Night SAR sweep' });
        render(<CreateOperationView />);
        await click(/Night SAR sweep/);
        type(/Mission line/, 'Sweep the belt.');
        await click(/^Next/);
        type('Starts', '2026-09-15');
        type('At', '20:00');
        await click(/^Next/);
        await click('Publish');
        expect(h.addToast).toHaveBeenCalledWith('Saved as a draft', null, '', expect.objectContaining({ description: 'Not ready to publish: no comms net.' }));
        expect(h.viewOperationDetails.mock.lastCall).toEqual([{ id: 'op-draft', name: 'Night SAR sweep' }]);
    });

    it('any other refusal stays on the page, in the server\'s words', async () => {
        h.createOperation.mockRejectedValue(Object.assign(new Error('An operation has 5 deputies at most.'), {}));
        render(<CreateOperationView />);
        type(/^Name/, 'OP X');
        await click('Save as draft');
        expect(screen.getByTestId('create-refusal')).toHaveTextContent('An operation has 5 deputies at most.');
        expect(h.viewOperationDetails).not.toHaveBeenCalled();
    });
});

describe('Repeats: when the wizard ends in Publish', () => {
    /** A template's draft, publishable, on the When step: 20:00 on Tue 22 Sep. */
    const toWhen = async () => {
        render(<CreateOperationView />);
        await click(/Night SAR sweep/);
        type(/Mission line/, 'Sweep the belt.');
        await click(/^Next/);
        type('Starts', '2026-09-22');
        type('At', '20:00');
    };
    const repeats = (value: string) => fireEvent.change(screen.getByLabelText('Repeats'), { target: { value } });
    const toPublish = async () => { await click(/^Next/); await click('Publish'); };

    beforeEach(() => {
        h.createOperation.mockResolvedValue({ id: 'op-new', name: 'Night SAR sweep' });
        h.makeSeries.mockResolvedValue({ seriesId: 's', rev: 1, made: 1, occurrences: 8 });
    });

    it('Never to start, with Every week, 2 weeks and 4 weeks; the times field comes with a rhythm', async () => {
        await toWhen();
        const select = screen.getByLabelText('Repeats') as HTMLSelectElement;
        expect([...select.options].map((o) => o.textContent)).toEqual(['Never', 'Every week', 'Every 2 weeks', 'Every 4 weeks']);
        expect(select.value).toBe('0');
        expect(screen.queryByLabelText('Times')).toBeNull();
        repeats('1');
        expect((screen.getByLabelText('Times') as HTMLInputElement).value).toBe('8');
    });

    it('Never makes no series', async () => {
        await toWhen();
        await toPublish();
        expect(h.createOperation).toHaveBeenCalledTimes(1);
        expect(h.makeSeries).not.toHaveBeenCalled();
    });

    it('Publish: the operation first, then the series from it, in the viewer\'s zone; the create itself carries none of it', async () => {
        await toWhen();
        repeats('2');
        type('Times', '6');
        await toPublish();
        expect(h.makeSeries).toHaveBeenCalledTimes(1);
        expect(h.makeSeries).toHaveBeenCalledWith('op-new', { everyWeeks: 2, occurrences: 6, timeZone: 'Europe/London' });
        expect(h.createOperation.mock.invocationCallOrder[0]).toBeLessThan(h.makeSeries.mock.invocationCallOrder[0]);
        const payload = h.createOperation.mock.calls[0][0] as Record<string, unknown>;
        for (const key of ['repeatEvery', 'repeatTimes', 'everyWeeks', 'occurrences']) expect(payload).not.toHaveProperty(key);
        expect(payload.publish).toBe(true);
        expect(h.viewOperationDetails).toHaveBeenCalledTimes(1);
    });

    it('a viewer with no zone chosen repeats by their browser\'s', async () => {
        h.tz = '';
        await toWhen();
        repeats('1');
        await toPublish();
        expect(h.makeSeries.mock.calls[0][1]).toMatchObject({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    });

    it("a channel that is not Discord's: the post was not made, said in the server's words; an answer without it says nothing", async () => {
        h.createOperation.mockResolvedValue({ id: 'op-new', name: 'Night SAR sweep', announcementNotice: 'That channel is not a Discord channel, so nothing was posted.' });
        await toWhen();
        await click('Save as draft');
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(h.addToast).toHaveBeenCalledWith('The Discord post was not made', null, '', expect.objectContaining({ variant: 'warning', description: 'That channel is not a Discord channel, so nothing was posted.' }));
        expect(h.viewOperationDetails).toHaveBeenCalledTimes(1);
        cleanup();
        h.addToast.mockClear();
        h.createOperation.mockResolvedValue({ id: 'op-new', name: 'Night SAR sweep' });
        await toWhen();
        await click('Save as draft');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('Save as draft and Go live now start no series', async () => {
        await toWhen();
        repeats('1');
        await click('Save as draft');
        expect(h.createOperation).toHaveBeenCalledTimes(1);
        expect(h.makeSeries).not.toHaveBeenCalled();
        cleanup();
        h.createOperation.mockClear();
        await toWhen();
        repeats('1');
        await click(/^Next/);
        await click('Go live now');
        expect(h.createOperation).toHaveBeenCalledTimes(1);
        expect(h.makeSeries).not.toHaveBeenCalled();
    });

    it('a code rules a series out: hidden, never greyed, and nothing is made even with a rhythm picked first', async () => {
        await toWhen();
        repeats('1');
        fireEvent.click(screen.getByRole('radio', { name: 'Code required' }));
        expect(screen.queryByLabelText('Repeats')).toBeNull();
        type(/^Code/, 'X1-NIGHT');
        await toPublish();
        expect(h.createOperation).toHaveBeenCalledTimes(1);
        expect(h.makeSeries).not.toHaveBeenCalled();
    });

    it('an ally rules a series out too (the form, pure)', () => {
        const base = { ...model.emptyDraft(), date: '2026-09-22', time: '20:00', repeatEvery: 1 as const };
        expect(model.repeatOffered(base)).toBe(true);
        expect(model.repeatAskOf(base, 'Europe/London')).toEqual({ everyWeeks: 1, occurrences: 8, timeZone: 'Europe/London' });
        expect(model.repeatOffered({ ...base, allies: ['org-2'] })).toBe(false);
        expect(model.repeatAskOf({ ...base, allies: ['org-2'] }, 'Europe/London')).toBeNull();
    });

    it('a count out of range is refused in the server\'s words before anything is sent', async () => {
        await toWhen();
        repeats('1');
        await click(/^Next/);
        for (const times of ['1', '53', 'six']) {
            await click(/^Back/);
            type('Times', times);
            await click(/^Next/);
            await click('Publish');
            expect(screen.getByTestId('create-refusal')).toHaveTextContent('A series runs 2 to 52 times.');
        }
        expect(h.createOperation).not.toHaveBeenCalled();
    });

    it('a start already passed is refused before anything is sent', async () => {
        await toWhen();
        type('Starts', '2026-09-14');
        repeats('1');
        await toPublish();
        expect(screen.getByTestId('create-refusal')).toHaveTextContent('Its start time has passed. Move it first.');
        expect(h.createOperation).not.toHaveBeenCalled();
    });

    it('a refused series leaves the operation published, says so, and opens it', async () => {
        h.makeSeries.mockRejectedValue(new Error('This operation is already part of a series.'));
        await toWhen();
        repeats('1');
        await toPublish();
        expect(h.addToast.mock.calls[0][0]).toBe('Published, but it will not repeat');
        expect(h.addToast.mock.calls[0][3].description).toBe('This operation is already part of a series.');
        expect(h.viewOperationDetails).toHaveBeenCalledTimes(1);
    });

    it('a publish the server refuses makes no series: the draft is what it left', async () => {
        h.createOperation.mockRejectedValue(Object.assign(new Error('Not ready to publish: no comms net. (ref: q)'), {
            code: 'OP_NOT_RUNNABLE', body: { message: 'Not ready to publish: no comms net.', missing: ['comms'], operationId: 'op-draft' },
        }));
        h.getOperation.mockResolvedValue({ id: 'op-draft', name: 'Night SAR sweep' });
        await toWhen();
        repeats('1');
        await toPublish();
        expect(h.makeSeries).not.toHaveBeenCalled();
    });

    it('the rail\'s preview says the rule by the zone it will run in', async () => {
        await toWhen();
        expect(screen.queryByTestId('create-preview-repeat')).toBeNull();
        repeats('1');
        expect(screen.getByTestId('create-preview-repeat')).toHaveTextContent('Every Tue 20:00 · 8 left');
        repeats('4');
        type('Times', '3');
        expect(screen.getByTestId('create-preview-repeat')).toHaveTextContent('Every 4 weeks, Tue 20:00 · 3 left');
    });
});

describe('The deputy picker offers only who the server would name (operation:get_eligible_deputies)', () => {
    const toWhen = async () => {
        render(<CreateOperationView />);
        await click(/Night SAR sweep/);
        type(/Mission line/, 'Sweep the belt.');
        await click(/^Next/);
    };

    it('asks as it opens, and a member the server leaves out (a Client, say) is not offered', async () => {
        h.rpc.mockImplementation(async (action: string) => (action === 'operation:get_eligible_deputies' ? { deputy: [6], saturated: false } : null));
        await toWhen();
        expect(h.rpc.mock.calls.some(([a]) => a === 'operation:get_eligible_deputies')).toBe(false);
        fireEvent.click(screen.getByRole('button', { name: '+ Deputy' }));
        const picker = await screen.findByRole('dialog', { name: 'Add a deputy' });
        expect(await within(picker).findByRole('button', { name: /Kael Drexler/ })).toBeInTheDocument();
        expect(within(picker).queryByRole('button', { name: /Client Kade/ })).toBeNull();
        expect(h.rpc).toHaveBeenCalledWith('operation:get_eligible_deputies', {});
    });

    it('a read that failed offers nobody and says so, with Try again', async () => {
        h.rpc.mockImplementation(async (action: string) => { if (action === 'operation:get_eligible_deputies') throw new Error('HTTP 502'); return null; });
        await toWhen();
        fireEvent.click(screen.getByRole('button', { name: '+ Deputy' }));
        const picker = await screen.findByRole('dialog', { name: 'Add a deputy' });
        expect(await within(picker).findByText("Couldn't check who can be a deputy.")).toBeInTheDocument();
        expect(within(picker).queryByRole('button', { name: /Kael Drexler|Client Kade/ })).toBeNull();
        expect(within(picker).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    });
});

describe('the form, pure (createModel)', () => {
    it('a wall time is read in the viewer\'s zone, across zones and the clock change', () => {
        expect(model.wallTimeToIso('2026-09-15', '20:00', 'Europe/London')).toBe('2026-09-15T19:00:00.000Z');
        expect(model.wallTimeToIso('2026-12-15', '20:00', 'Europe/London')).toBe('2026-12-15T20:00:00.000Z');
        expect(model.wallTimeToIso('2026-09-15', '20:00', 'Asia/Tokyo')).toBe('2026-09-15T11:00:00.000Z');
        expect(model.wallTimeToIso('2026-09-15', '20:00', 'America/Los_Angeles')).toBe('2026-09-16T03:00:00.000Z');
        // The morning after the clocks went back (25 Oct 2026, London): 10:00 is GMT again.
        expect(model.wallTimeToIso('2026-10-26', '10:00', 'Europe/London')).toBe('2026-10-26T10:00:00.000Z');
        expect(model.wallTimeToIso('2026-09-15', '', 'UTC')).toBeNull();
        expect(model.wallTimeToIso('2026-13-01', '10:00', 'UTC')).toBeNull();
    });

    it('who can see it maps to the server\'s columns: a clearance level, or the code', () => {
        const base = { ...model.emptyDraft(), name: 'OP X' };
        expect(model.createPayload({ ...base, visibility: 'clearance', clearanceLevel: 2 }, 'draft', 'UTC')).toMatchObject({ clearanceLevel: 2, isSpecial: false });
        const coded = model.createPayload({ ...base, visibility: 'code', joinCode: ' 4242 ' }, 'draft', 'UTC');
        expect(coded).toMatchObject({ isSpecial: true, joinCode: '4242', clearanceLevel: 0 });
        expect(model.createPayload({ ...base, visibility: 'everyone', joinCode: 'left-over' }, 'draft', 'UTC').joinCode).toBeUndefined();
        // A code shorter than six characters is refused in words before anything is sent.
        expect(model.createRefusal({ ...base, name: 'Op', visibility: 'code', joinCode: ' 4242 ' }, 'draft', 0)).toBe('The code needs at least 6 characters.');
        expect(model.createRefusal({ ...base, name: 'Op', visibility: 'code', joinCode: 'NIGHT-4242' }, 'draft', 0)).toBeNull();
        expect(model.createPayload({ ...base, type: OperationType.Training }, 'draft', 'UTC')).toMatchObject({ isTraining: true });
    });

    it('a seat count is the server\'s: each seat, and an element with none is one', () => {
        expect(model.seatCountOf([{ key: 'a', label: 'A', seats: [] }, { key: 'b', label: 'B', seats: [{ key: 's', label: 'S', role: '' }, { key: 't', label: 'T', role: '' }] }])).toBe(3);
    });

    it('an unnamed net is not a net (the checklist does not count it, the payload does not send it)', () => {
        const d = { ...model.emptyDraft(), name: 'OP X', nets: [model.blankNet()] };
        expect(model.createPayload(d, 'draft', 'UTC').commsPlan).toEqual([]);
        expect(model.draftChecklist(d, 'publish', 'UTC').find((i) => i.key === 'comms')?.done).toBe(false);
    });
});

describe('the 24-hour time field', () => {
    it('reads "2000", "20.00" and "9:5" as times, and leaves anything else as typed (the start stays unset)', () => {
        expect(model.normalizeClock('2000')).toBe('20:00');
        expect(model.normalizeClock('20.00')).toBe('20:00');
        expect(model.normalizeClock(' 7:30 ')).toBe('07:30');
        expect(model.normalizeClock('9:5')).toBe('09:05');
        expect(model.normalizeClock('25:00')).toBe('25:00');
        expect(model.normalizeClock('soon')).toBe('soon');
        expect(model.wallTimeToIso('2026-09-15', model.normalizeClock('soon'), 'UTC')).toBeNull();
    });
});

// -----------------------------------------------------------------------------
// Review
// -----------------------------------------------------------------------------
describe('review — the page while it works', () => {
    it('the Discord channel list is asked for once while the page re-renders around it (it is never dropped and asked again)', async () => {
        h.discord = { clientId: 'bot' };
        h.rpc.mockImplementation(() => new Promise(() => undefined)); // the guild read is still in flight
        render(<CreateOperationView />);
        type(/^Name/, 'OP LANTERN');
        await click(/^Next/);
        fireEvent.click(screen.getByRole('switch', { name: /Post an announcement/ }));
        await act(async () => { await Promise.resolve(); });
        // Typing elsewhere on the page re-renders it while the read is in flight.
        type('Where', 'Yela');
        type('Where', 'Yela belt');
        await act(async () => { await Promise.resolve(); });
        expect(h.rpc.mock.calls.filter(([action]) => action === 'discord:list_guild_channels')).toHaveLength(1);
    });

    it('the overlap advisory names the org\'s own operations, not a joint invite it has not accepted', async () => {
        const at = (s: string) => new Date(s).toISOString();
        h.ops = [
            { id: 'a', name: 'OP KESTREL', status: 'Scheduled', organizationId: 'org-1', scheduledStart: at('2026-09-15T18:30:00Z'), scheduledEnd: at('2026-09-15T21:00:00Z'), alliedOrgs: [] },
            { id: 'b', name: 'OP BLACKWATER', status: 'Scheduled', organizationId: 'org-2', isJoint: true, scheduledStart: at('2026-09-15T19:00:00Z'), scheduledEnd: at('2026-09-15T21:00:00Z'), alliedOrgs: [{ id: 1, operationId: 'b', organizationId: 'org-1', accepted: false, invitedAt: at('2026-09-14T10:00:00Z') }] },
        ];
        render(<CreateOperationView />);
        type(/^Name/, 'OP LANTERN');
        await click(/^Next/);
        type('Starts', '2026-09-15');
        type('At', '20:00');
        const advisory = screen.getByTestId('create-overlap');
        expect(advisory).toHaveTextContent('OP KESTREL overlaps this window.');
        expect(advisory).not.toHaveTextContent('BLACKWATER');
    });
});

// Every card's header is the org's accent; grey only with a reason.
describe('the create page\'s card headers are the accent', () => {
    it('every section card on the page heads in the accent', () => {
        render(<CreateOperationView />);
        const heads = Array.from(document.querySelectorAll('h3.font-mono'));
        expect(heads.length).toBeGreaterThan(2);
        expect(heads.filter((el) => !/\btext-accent\b/.test(el.className)).map((el) => el.textContent)).toEqual([]);
    });
});
