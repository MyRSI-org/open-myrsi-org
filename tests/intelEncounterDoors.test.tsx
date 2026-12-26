import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, within, cleanup, waitFor } from '@testing-library/react';
import type { HydratedOperation, HydratedServiceRequest } from '../types';
import type { OpAbilities } from '../components/views/operations/shell/shellModel';

// WHY THIS INVARIANT MATTERS
// --------------------------
// Logging an encounter is ONE gesture wherever the member already is: the CAD subject strip, the MDT peek, the live op's strip, the debrief's "Who did you meet?", ⌘K (tests/jumpTo.test.tsx) and
// the phone sheet. Every door files through the one writer, `intel:log_encounter`, with what the door knows filled in: the strip's SEEN NOW in one tap (1l, "one tap, no form", with Undo), every
// other door through the same sheet. A door is hidden (never greyed) from a viewer the writer would refuse (no `intel:create`, a Client), and the live op's door is the HOST org's alone: an ally's
// member files at home, never into the host's Intelligence.

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    currentUser: { id: 5, name: 'Pilot Five', role: 'Member', organizationId: 'org-ours' } as Record<string, unknown>,
    rpc: vi.fn(),
    getStateSubset: vi.fn(),
    addToast: vi.fn(),
}));

const iso = (v?: string | null) => String(v ?? '');
const FMT = Object.assign(iso, { date: iso, time: iso, prefs: {} });

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => FMT,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {} }, rpcAction: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: null, governmentConfig: null }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [], dutyMode: 'off', myShift: null }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ advancePhase: vi.fn(), toggleParticipantReady: vi.fn(), updateParticipantLiveStatus: vi.fn() }) }));
vi.mock('../components/views/operations/OpRadioPanel', () => ({ default: () => <div data-testid="op-radio-mock" /> }));
vi.mock('../components/views/operations/OpDiscordChannel', () => ({ OpChannelPeople: () => null }));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc, getStateSubset: h.getStateSubset } }));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const SubjectStrip = (await import('../components/views/operations/dispatch/SubjectStrip')).default;
const MDTPanel = (await import('../components/views/operations/dispatch/MDTPanel')).default;
const LiveStrip = (await import('../components/views/operations/run/LiveStrip')).default;
const YouBar = (await import('../components/views/operations/run/YouBar')).default;
const WhoDidYouMeet = (await import('../components/views/operations/debrief/WhoDidYouMeet')).default;
const { opEncounterLine } = await import('../components/views/operations/run/opEncounter');
const LogSightingModal = (await import('../components/views/intel/collection/LogSightingModal')).default;

const SUBJECT = '5ab1ec70-0000-4000-8000-000000000001';
const sheet = () => screen.queryByTestId('intel-sighting-modal');
const fileIt = () => fireEvent.click(screen.getByTestId('intel-sighting-submit'));

const incident = (over: Partial<HydratedServiceRequest> = {}): HydratedServiceRequest => ({
    id: 'SR-AB12CD', clientId: 9, client: { id: 9, name: 'Ghost Light', rsiHandle: 'ghost', avatarUrl: '' },
    serviceType: 'Rescue', location: 'Yela, L1 approach', status: 'Submitted', createdAt: '2026-10-16T10:00:00.000Z',
    assessment: 'hostile', ...over,
} as unknown as HydratedServiceRequest);

const op = (over: Partial<HydratedOperation> = {}): HydratedOperation => ({
    id: 'op-1', name: 'Night Lift', status: 'Active', organizationId: 'org-ours', participants: [], liveStatus: null,
    activeStartTime: '2026-10-16T09:00:00.000Z', activeEndTime: '2026-10-16T11:00:00.000Z', locationText: 'Stanton L1', ...over,
} as unknown as HydratedOperation);

const abilities = (over: Partial<OpAbilities> = {}): OpAbilities => ({
    meId: 5, staff: false, deputy: false, runStaff: false, onRoster: true, allyOfficer: false, host: true,
    prelive: false, live: true, concluded: false, editOrder: false, editSettings: false, ...over,
});

beforeEach(() => {
    h.perms = new Set(['intel:view', 'intel:create']);
    h.currentUser = { id: 5, name: 'Pilot Five', role: 'Member', organizationId: 'org-ours' };
    vi.clearAllMocks();
    // The dispatcher's answer as it is sent (api/services.ts): the handler's result is `data`.
    h.rpc.mockResolvedValue({ success: true, data: { id: 'rec-1' } });
    h.getStateSubset.mockReturnValue(new Promise(() => {}));
});
afterEach(() => cleanup());

describe('the CAD subject strip (12d, replaces the MDT warrant row): the client on each live incident, SEEN NOW', () => {
    it('SEEN NOW files in ONE tap (1l: "one tap, no form"): the client, \'s place and, through the writer; no sheet', async () => {
        render(<SubjectStrip requests={[incident()]} />);
        const strip = screen.getByRole('region', { name: 'Subject strip' });
        expect(strip).toHaveTextContent('ghost');
        expect(strip).toHaveTextContent('Client on incident REF-AB12CD');
        fireEvent.click(within(strip).getByRole('button', { name: 'Seen now: log an encounter with ghost' }));
        // A second tap while the first is in flight files nothing twice.
        fireEvent.click(within(strip).getByRole('button', { name: 'Seen now: log an encounter with ghost' }));
        expect(sheet()).toBeNull();
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('intel:log_encounter', {
            handle: 'ghost', subjectKind: 'person', placeText: 'Yela, L1 approach', requestId: 'SR-AB12CD',
        }));
        expect(h.rpc).toHaveBeenCalledTimes(1);
        // Said in a toast with Undo, which is the filer's own take-back of that record.
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Encounter logged', expect.anything(), '', expect.objectContaining({
            description: 'ghost, seen now at Yela, L1 approach. It waits for an officer to accept it.',
            action: expect.objectContaining({ label: 'Undo' }),
        })));
        const opts = h.addToast.mock.calls.find((c) => c[0] === 'Encounter logged')?.[3] as { action: { onClick: () => void } };
        opts.action.onClick();
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('intel:withdraw_report', { reportId: 'rec-1' }));
    });

    it('a SEEN NOW the writer refuses is said in its words, and nothing is offered to undo', async () => {
        h.rpc.mockRejectedValueOnce(Object.assign(new Error('Intelligence is off for this org.'), { status: 403 }));
        render(<SubjectStrip requests={[incident()]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Seen now: log an encounter with ghost' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('It was not logged', null, '', expect.objectContaining({ variant: 'error' })));
        expect(h.addToast.mock.calls.some((c) => c[0] === 'Encounter logged')).toBe(false);
    });

    it('never scrolls inside itself: the first rows are drawn whole and the rest wait behind "Show n more"', () => {
        const clients = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6'].map((handle, i) => incident({
            id: `SR-${handle.toUpperCase()}0000`, clientId: 20 + i,
            client: { id: 20 + i, name: handle, rsiHandle: handle, avatarUrl: '' } as HydratedServiceRequest['client'],
        }));
        render(<SubjectStrip requests={clients} />);
        expect(document.querySelectorAll('[data-subject]')).toHaveLength(4);
        expect(screen.getAllByTestId('strip-seen-now')).toHaveLength(4);
        fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
        expect(document.querySelectorAll('[data-subject]')).toHaveLength(6);
        expect(screen.getByRole('button', { name: 'Show fewer' })).toHaveAttribute('aria-expanded', 'true');
    });

    it('SEEN NOW is hidden without intel:create; the strip itself is the intel:view reader\'s (the words are theirs)', () => {
        h.perms = new Set(['intel:view']);
        const { unmount } = render(<SubjectStrip requests={[incident()]} />);
        expect(screen.getByRole('region', { name: 'Subject strip' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Seen now/ })).toBeNull();
        unmount();
        h.perms = new Set(['intel:create']);
        render(<SubjectStrip requests={[incident()]} />);
        expect(screen.queryByRole('region', { name: 'Subject strip' })).toBeNull();
    });

    it('carries only clients the server sent a word for, never the viewer\'s own request, one row per client, worst first', () => {
        render(<SubjectStrip requests={[
            incident({ id: 'SR-WATCH1', clientId: 11, client: { id: 11, name: 'Sable', rsiHandle: 'SableVoss', avatarUrl: '' } as HydratedServiceRequest['client'], assessment: 'watch' }),
            incident(),
            incident({ id: 'SR-GHOST2' }),
            incident({ id: 'SR-NONE01', clientId: 12, client: { id: 12, name: 'Quiet', rsiHandle: 'quiet', avatarUrl: '' } as HydratedServiceRequest['client'], assessment: undefined }),
            incident({ id: 'SR-MINE01', clientId: 5, client: { id: 5, name: 'Pilot Five', rsiHandle: 'pilot5', avatarUrl: '' } as HydratedServiceRequest['client'] }),
        ]} />);
        const rows = Array.from(document.querySelectorAll('[data-subject]')).map((el) => el.getAttribute('data-subject'));
        expect(rows).toEqual(['ghost', 'sablevoss']);
        expect(document.querySelector('[data-subject="ghost"]')).toHaveTextContent('Client on incident REF-AB12CD and 1 more');
    });
});

describe('the MDT peek: a handle looked up, at peek depth, with the gesture among its acts', () => {
    it('finds the handle\'s own row and Log sighting opens the gesture on that subject, filing by its id', async () => {
        h.getStateSubset.mockResolvedValue({ intelIndex: [
            { id: 'other', kind: 'person', handle: 'ghostly', word: 'clear', confidence: null, clearsAll: true, records: 1, lastAt: null, openAdvisory: false, nextStepAt: null },
            { id: SUBJECT, kind: 'person', handle: 'Ghost', word: 'hostile', confidence: 'confirmed', clearsAll: true, records: 4, lastAt: null, openAdvisory: true, nextStepAt: null },
        ] });
        render(<MDTPanel target="ghost" canViewIntel onChangeTarget={vi.fn()} />);
        const found = await screen.findByTestId('mdt-found');
        expect(h.getStateSubset).toHaveBeenCalledWith('intel_index&q=ghost&limit=100');
        expect(found).toHaveTextContent('Ghost');
        expect(found).toHaveTextContent('4 records');
        fireEvent.click(within(found).getByTestId('mdt-log-sighting'));
        const suggested = within(sheet() as HTMLElement).getByTestId('intel-sighting-suggested');
        expect(suggested).toHaveTextContent('Ghost');
        // 1l's card wears the subject's hue (HOSTILE: risk); a suggestion files only once it is confirmed.
        expect(suggested).toHaveAttribute('data-hue', 'risk');
        expect(screen.getByTestId('intel-sighting-submit')).toBeDisabled();
        fireEvent.click(screen.getByTestId('intel-sighting-confirm'));
        fileIt();
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('intel:log_encounter', expect.objectContaining({ subjectId: SUBJECT })));
    });

    it('nothing on file the reader can read is said so, and the gesture still files by the handle', async () => {
        h.getStateSubset.mockResolvedValue({ intelIndex: [] });
        render(<MDTPanel target="nobody" canViewIntel onChangeTarget={vi.fn()} />);
        expect(await screen.findByTestId('mdt-none')).toHaveTextContent('Nothing on file you can read for this handle.');
        fireEvent.click(screen.getByTestId('mdt-log-sighting'));
        fireEvent.click(screen.getByTestId('intel-sighting-confirm'));
        fileIt();
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('intel:log_encounter', expect.objectContaining({ handle: 'nobody', subjectKind: 'person' })));
    });

    it('a lookup that fails says so with Try again, never "nothing on file"', async () => {
        h.getStateSubset.mockRejectedValueOnce(new Error('offline'));
        render(<MDTPanel target="ghost" canViewIntel onChangeTarget={vi.fn()} />);
        expect(await screen.findByTestId('mdt-failed')).toHaveTextContent("Couldn't look this handle up.");
        expect(screen.queryByTestId('mdt-none')).toBeNull();
    });

    it('Log sighting is hidden without intel:create', async () => {
        h.perms = new Set(['intel:view']);
        h.getStateSubset.mockResolvedValue({ intelIndex: [] });
        render(<MDTPanel target="nobody" canViewIntel onChangeTarget={vi.fn()} />);
        await screen.findByTestId('mdt-none');
        expect(screen.queryByTestId('mdt-log-sighting')).toBeNull();
    });
});

// Direction B: a roster member's door is the You bar's; someone not on the roster has it in the strip.
describe('the live op\'s You bar and strip: a contact beside the comms, the host org\'s members only', () => {
    const strip = (over: Partial<OpAbilities> = {}) => <LiveStrip operation={op()} abilities={abilities({ onRoster: false, ...over })} show="desk" onShow={vi.fn()} />;
    const you = (over: Partial<OpAbilities> = {}) => <YouBar operation={op()} abilities={abilities(over)} onTakeSeat={vi.fn()} />;

    it('Log contact opens the gesture with the op\'s place, said as the op\'s: from the You bar, and from the strip off the roster', () => {
        for (const door of [you(), strip()]) {
            const { unmount } = render(door);
            fireEvent.click(screen.getByTestId('live-log-contact'));
            expect(sheet()).not.toBeNull();
            expect(screen.getByTestId('intel-file-place')).toHaveTextContent('Stanton L1');
            expect(screen.getByTestId('intel-sighting-place-from')).toHaveTextContent('From the op you are on');
            unmount();
        }
    });

    it('is hidden for an ally\'s member, and without intel:create', () => {
        for (const [door, frame] of [[you({ host: false }), 'you-bar'], [strip({ host: false }), 'live-strip']] as const) {
            const { unmount } = render(door);
            expect(screen.getByTestId(frame)).toBeInTheDocument();
            expect(screen.queryByTestId('live-log-contact')).toBeNull();
            unmount();
        }
        h.perms = new Set(['intel:view']);
        for (const door of [you(), strip()]) {
            const { unmount } = render(door);
            expect(screen.queryByTestId('live-log-contact')).toBeNull();
            unmount();
        }
    });
});

describe('the debrief\'s "Who did you meet?": the gesture with the op\'s place and its end', () => {
    // The Intelligence directions (vignette 03): under the head, the op it files from (name, place, when it ran), never an
    // explainer; a part the op lacks is left out. Killed by putting the explainer back or dropping the line.
    it('says the op it files from, quietly, and nothing about itself', () => {
        render(<WhoDidYouMeet operation={op({ status: 'Concluded' } as Partial<HydratedOperation>)} readOnly={false} />);
        expect(screen.getByTestId('debrief-who-met-op')).toHaveTextContent('Night Lift · Stanton L1 · 2026-10-16T09:00:00.000Z to 2026-10-16T11:00:00.000Z');
        expect(screen.getByTestId('debrief-who-met')).not.toHaveTextContent(/goes on file for the next crew/);
        expect(opEncounterLine({ name: '', locationText: null, location: null, activeEndTime: '2026-10-16T11:00:00.000Z' } as never, (iso) => iso.slice(11, 16))).toBe('Ended 11:00');
        expect(opEncounterLine({ name: '  ', locationText: '', location: null } as never, (iso) => iso)).toBeNull();
    });

    it('opens the gesture and files with when the op ended', async () => {
        render(<WhoDidYouMeet operation={op({ status: 'Concluded' } as Partial<HydratedOperation>)} readOnly={false} />);
        expect(screen.getByRole('region', { name: 'Who did you meet?' })).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('debrief-log-encounter'));
        expect(screen.getByTestId('intel-sighting-place-from')).toHaveTextContent('From the op you were on');
        fireEvent.change(screen.getByTestId('intel-sighting-subject-handle'), { target: { value: 'Marrow_Vex' } });
        fileIt();
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('intel:log_encounter', expect.objectContaining({
            handle: 'Marrow_Vex', placeText: 'Stanton L1', occurredAt: '2026-10-16T11:00:00.000Z',
        })));
    });

    it('is hidden for an ally\'s member, on the dimmed preview, and without intel:create', () => {
        const { unmount } = render(<WhoDidYouMeet operation={op({ organizationId: 'org-ally' } as Partial<HydratedOperation>)} readOnly={false} />);
        expect(screen.queryByTestId('debrief-who-met')).toBeNull();
        unmount();
        const second = render(<WhoDidYouMeet operation={op()} readOnly />);
        expect(screen.queryByTestId('debrief-who-met')).toBeNull();
        second.unmount();
        h.perms = new Set(['intel:view']);
        render(<WhoDidYouMeet operation={op()} readOnly={false} />);
        expect(screen.queryByTestId('debrief-who-met')).toBeNull();
    });

    it('a Client never gets a door, whatever their role holds', () => {
        h.currentUser = { id: 5, name: 'Pilot Five', role: 'Client', organizationId: 'org-ours' };
        render(<WhoDidYouMeet operation={op()} readOnly={false} />);
        expect(screen.queryByTestId('debrief-who-met')).toBeNull();
    });
});

describe('the phone sheet: the gesture is the kit Modal, which is the bottom sheet below 768px', () => {
    it('one dialog, the sheet\'s layout on a phone, the same writer', () => {
        render(<LogSightingModal open onClose={vi.fn()} />);
        const dialog = document.querySelector('dialog') as HTMLElement;
        expect(dialog).toContainElement(sheet());
        // The kit's sheet: anchored to the bottom, full width, below md.
        expect(dialog.className).toMatch(/max-md:mt-auto/);
        expect(dialog.className).toMatch(/max-md:w-full/);
    });
});
