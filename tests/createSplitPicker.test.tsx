import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';

// =============================================================================
// The create wizard's split; the same four as the debrief, in the same order, with the same notes
// =============================================================================
// The wizard's split section (CreateOperationView, createModel SPLIT_OPTIONS) offers Even, By time, By role weight and
// Custom, the pass's order; under it the chosen split's note (the debrief's own words) and "Nobody is paid until the
// treasury settles it."; and the one operation:create sends the word picked, By role weight included.

const h = vi.hoisted(() => ({
    createOperation: vi.fn(),
    rpc: vi.fn(),
    fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'Europe/London', dateFormat: 'iso_24h' } }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Rhea Voss', organizationId: 'org-1' }, hasPermission: (p: string) => ['operations:view', 'operations:create'].includes(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({ operationTemplates: [], createOperation: h.createOperation, operations: [] }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn(), viewOperationDetails: vi.fn() }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], members: [] }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ discordConfig: {} }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../services/apiService', () => ({ default: {
    getOperation: vi.fn(),
    getStateSubset: async () => ({ alliancePartners: { for: 'joint_ops', partners: [] } }),
} }));
vi.mock('../components/ui/LocationInput', () => ({
    default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => <input aria-label="Where" value={value} onChange={(e) => onChange(e.target.value)} />,
}));

const { default: CreateOperationView } = await import('../components/views/operations/create/CreateOperationView');
const { SPLIT_OPTIONS } = await import('../components/views/operations/create/createModel');
const { SPLIT_WORDS } = await import('../components/views/operations/debrief/debriefModel');

const click = async (name: RegExp | string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };

beforeEach(() => {
    h.createOperation.mockReset();
    h.createOperation.mockResolvedValue({ id: 'op-new' });
    h.rpc.mockReset();
});
afterEach(cleanup);

async function toTheSplit() {
    render(<CreateOperationView />);
    await click(/From scratch/);
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'OP LANTERN' } });
    await click(/^Next/);
    await click(/^Next/);
    return screen.getByRole('radiogroup', { name: 'How the take is split' });
}

describe('the create wizard\'s split', () => {
    it('is the debrief\'s four, in the pass\'s order, with the debrief\'s words', () => {
        expect(SPLIT_OPTIONS.map((o) => o.value)).toEqual(['equal', 'weighted', 'role', 'custom']);
        for (const o of SPLIT_OPTIONS) expect({ label: o.label, note: o.note }).toEqual(SPLIT_WORDS[o.value]);
    });

    it('draws the four, each pick saying its note and that nobody is paid until the treasury settles it', async () => {
        const group = await toTheSplit();
        expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Even', 'By time', 'By role weight', 'Custom']);
        const note = () => screen.getByTestId('create-split-note').textContent;
        expect(note()).toBe('Everyone on the roster gets the same share. Nobody is paid until the treasury settles it.');
        fireEvent.click(within(group).getByRole('radio', { name: 'By role weight' }));
        expect(within(group).getByRole('radio', { name: 'By role weight' })).toHaveAttribute('aria-checked', 'true');
        expect(note()).toBe('Shares follow the weight your org sets for each seat role. Nobody is paid until the treasury settles it.');
        fireEvent.keyDown(within(group).getByRole('radio', { name: 'By role weight' }), { key: 'ArrowRight' });
        expect(note()).toBe('You set every share. They must add up to 100%. Nobody is paid until the treasury settles it.');
    });

    it('the draft sends the word picked: By role weight is role', async () => {
        const group = await toTheSplit();
        fireEvent.click(within(group).getByRole('radio', { name: 'By role weight' }));
        await click('Save as draft');
        expect(h.createOperation).toHaveBeenCalledTimes(1);
        expect(h.createOperation.mock.calls[0][0]).toMatchObject({ name: 'OP LANTERN', payoutMode: 'role' });
    });
});
