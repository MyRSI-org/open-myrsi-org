import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup, within } from '@testing-library/react';
import { OperationStatus, type HydratedOperation } from '../types';
import { RETURNS, TAB_HOMES, type HomeAudience, type HomeStatus } from '../components/views/operations/shell/tabMap';
import { OPERATION_DETAIL_REFRESH_EVENT, announceDetailChanged } from '../components/views/operations/debrief/debriefClient';
import apiService from '../services/apiService';
import { dropHandedRead, readOperationForAddress } from '../components/views/operations/addressRead';
import { closed, lantern, thresher } from './fixtures/opShellFixtures';
import { operationPageOpen } from '../lib/operations/openPage';

// =============================================================================
// The shell (OperationDetailView) as SMEAC tabs
// =============================================================================
// Tabs S · M · E · A · C, then Live (from go-live) and Debrief (at close), in that order, letters and words, never
// S-numbers. A tab that does not apply is ABSENT (never dimmed). The status picks the tab it opens on (Situation,
// Live, Debrief); an address that names a tab is honoured while the tab exists, and picking the status's own again
// follows the status. One command control in the header (Publish / Go live / Close / Reopen) for the staff, Go live
// and Close for a deputy, nothing for anyone else. Every old destination and every return built here has a home
// drawn for its audience (shell/tabMap.ts): a home deleted is a failing test. The PIN stub draws no tabs.

const h = vi.hoisted(() => ({
    me: { id: 1, name: 'Rhea Voss', organizationId: 'org-1' } as { id: number; name: string; organizationId: string },
    perms: new Set<string>(['operations:view', 'operations:manage', 'operations:create']),
    detail: null as unknown,
    rpc: vi.fn(),
    apiRpc: vi.fn(),
    confirm: vi.fn(async () => true),
    ops: {} as Record<string, unknown>,
    members: [] as Array<{ id: number; name: string }>,
    eligible: null as unknown,
}));

const nav = vi.hoisted(() => {
    let tab: string | null = null;
    const subs = new Set<() => void>();
    return {
        get: () => tab,
        set: (t: string | null) => { tab = t; subs.forEach((f) => f()); },
        reset: () => { tab = null; },
        sub: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
        setSpy: vi.fn(),
        replaceSpy: vi.fn(),
    };
});

vi.mock('../hooks/useNow', () => ({ useNow: () => new Date(Date.parse('2026-09-15T17:50:00Z')) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s?: string | null) => `T(${s ?? ''})`, { date: (s?: string | null) => `D(${(s ?? '').slice(0, 10)})`, time: (s?: string | null) => `t(${s ?? ''})`, prefs: { timezone: 'UTC' } });
    return {
        useAuth: () => ({ currentUser: h.me, hasPermission: (p: string) => h.perms.has(p) }),
        useFormatDate: () => fmt,
    };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, orgMeta: { features: {} }, refreshOperations: vi.fn(async () => undefined), ensureFleetLoaded: vi.fn(async () => undefined) }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => h.ops, useOperationsConfig: () => ({ debriefLockDays: 14 }) }));
vi.mock('../contexts/NavigationContext', async () => {
    const R = await import('react');
    return {
        useNavigation: () => {
            const operationTab = R.useSyncExternalStore(nav.sub, nav.get, nav.get);
            return {
                operationTab, setOperationTab: (t: string | null) => { nav.setSpy(t); nav.set(t); },
                replaceOperationTab: (t: string | null) => { nav.replaceSpy(t); nav.set(t); },
                viewOperationDetails: vi.fn(), viewMemberProfile: vi.fn(),
            };
        },
    };
});
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: h.members, securityClearances: [], limitingMarkers: [], units: [], dutyMode: 'off', shiftFor: () => null, myShift: null, memberById: new Map() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ discordConfig: null, radioConfig: null, starCommsConfig: null }) }));
// The parts other slices own (and test): drawn as marks here.
vi.mock('../components/views/operations/seats/SeatBoard', () => ({ default: ({ mode }: { mode: string }) => <div data-testid="seat-board" data-mode={mode} /> }));
vi.mock('../components/views/operations/debrief/DebriefPhase', () => ({ default: ({ readOnly }: { readOnly?: boolean }) => <div data-testid="debrief-phase" data-readonly={readOnly ? '' : undefined} /> }));
vi.mock('../components/views/operations/debrief/LedgerPayout', () => ({ default: () => <div data-testid="ledger-payout" /> }));
vi.mock('../components/views/operations/OpRadioPanel', () => ({ default: () => null }));
// The shell's drop of the op net (tests/opShellMoves.test.tsx drives it against the dock's room set).
vi.mock('../components/views/operations/useOpNetDrop', () => ({ useOpNetDrop: () => undefined }));
vi.mock('../components/views/operations/board/TacticalBoard', () => ({ default: () => <div data-testid="tactical-board" /> }));
vi.mock('../components/eam/EamComposer', () => ({ default: () => null }));
vi.mock('../components/views/tools/StarCommsNetsPanel', () => ({ default: () => null }));

const { default: OperationDetailView } = await import('../components/views/operations/OperationDetailView');

const MEMBER = { staff: false, deputy: false, onRoster: true };
const STAFF = { staff: true, deputy: false, onRoster: true };
const DEPUTY = { staff: false, deputy: true, onRoster: true };
const ALLY_OFFICER = { staff: false, deputy: false, onRoster: false, allyOfficer: true };

function opsMethods() {
    const ok = vi.fn(async () => undefined);
    return {
        operations: [] as HydratedOperation[],
        updateOperationDetails: ok, updateOperationStatus: vi.fn(async () => undefined), deleteOperation: ok, issueOrder: ok,
        addOperationTimelineEntry: ok, leaveOperation: ok, removeOperationParticipant: ok, grantRun: ok, revokeRun: ok,
        extractTemplateFromOperation: vi.fn(async () => ({})), createOperationTemplate: ok, nudge: vi.fn(async () => ({ nudged: [] })),
        resetOperationReadiness: ok, setElementStatus: ok, advancePhase: ok, toggleParticipantReady: ok, updateParticipantLiveStatus: ok,
        joinOperation: ok, addOperationParticipant: ok, updateOperationParticipant: ok, releaseSeat: vi.fn(async () => ({ left: true })),
    };
}

beforeEach(() => {
    nav.reset();
    nav.setSpy.mockClear();
    nav.replaceSpy.mockClear();
    h.me ={ id: 1, name: 'Rhea Voss', organizationId: 'org-1' };
    h.perms = new Set(['operations:view', 'operations:manage', 'operations:create']);
    h.ops = opsMethods();
    h.members = [];
    h.eligible = null;
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
    h.rpc.mockReset();
    vi.spyOn(apiService, 'rpc').mockImplementation(h.apiRpc);
    h.rpc.mockImplementation(async (action: string) => {
        if (action === 'operation:get_details') {
            if (h.detail instanceof Error) throw h.detail;
            return h.detail;
        }
        if (action === 'discord:list_guild_channels') return { channels: [] };
        if (action === 'operation:get_eligible_members') return h.eligible;
        return null;
    });
});
afterEach(() => { cleanup(); });

async function open(op: HydratedOperation, onBack = vi.fn()) {
    h.detail = op;
    const utils = render(<OperationDetailView operation={op} onBack={onBack} />);
    await waitFor(() => expect(screen.queryByTestId('op-loading')).toBeNull());
    return utils;
}

const shown = () => screen.getByTestId('operation-detail').getAttribute('data-tab');
const tabKeys = () => within(screen.getByRole('tablist', { name: 'Operation' })).getAllByRole('tab').map((t) => t.getAttribute('data-testid')?.replace('op-tab-', ''));
const tab = (key: string) => screen.getByTestId(`op-tab-${key}`);

describe('a record its address has already read', () => {
    const details = () => h.rpc.mock.calls.filter(([action]) => action === 'operation:get_details').length;
    const asker = { mayHoldInvite: true, stillWanted: () => true };
    const hand = async (op: HydratedOperation) => {
        h.apiRpc.mockResolvedValue({ data: op });
        await readOperationForAddress(op.id, asker);
    };
    /** Refused, and opened on its row all the same (an invitation, saving paused). */
    const refuse = async (op: HydratedOperation, code: 'OP_NOT_FOUND' | 'PLATFORM_PAUSED') => {
        const message = code === 'OP_NOT_FOUND' ? 'Operation not found or access denied.' : 'Saving is paused for maintenance.';
        h.apiRpc.mockRejectedValue(Object.assign(new Error(message), { status: code === 'OP_NOT_FOUND' ? 404 : 403, code, body: { message, code } }));
        vi.spyOn(apiService, 'getOperation').mockResolvedValue(op);
        await readOperationForAddress(op.id, asker);
    };
    const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

    it('opens whole on that answer, in its first paint, and reads nothing more', async () => {
        const op = lantern({ viewer: STAFF });
        await hand(op);
        render(<OperationDetailView operation={op} onBack={vi.fn()} />);
        expect(screen.queryByTestId('op-loading')).toBeNull();
        expect(screen.getByTestId('op-tab-body-situation')).toBeInTheDocument();
        await flush();
        expect(details()).toBe(0);
    });

    it('draws it and reads again when the operation changed on the way over', async () => {
        const op = lantern({ viewer: STAFF });
        await hand(op);
        announceDetailChanged(op.id);
        h.detail = op;
        render(<OperationDetailView operation={op} onBack={vi.fn()} />);
        expect(screen.queryByTestId('op-loading')).toBeNull();
        await flush();
        expect(details()).toBe(1);
    });

    it('hears its own refresh from the moment it takes the answer, and a later visit reads for itself', async () => {
        const op = lantern({ viewer: STAFF });
        await hand(op);
        h.detail = op;
        const { unmount } = render(<OperationDetailView operation={op} onBack={vi.fn()} />);
        await flush();
        announceDetailChanged(op.id);
        await flush();
        expect(details()).toBe(1);
        unmount();
        render(<OperationDetailView operation={op} onBack={vi.fn()} />);
        expect(screen.getByTestId('op-loading')).toBeInTheDocument();
        await flush();
        expect(details()).toBe(2);
    });

    it('was refused, and opened on its row: no longer available, in its first paint, and the refusal is not asked for again', async () => {
        const op = lantern({ viewer: STAFF });
        await refuse(op, 'OP_NOT_FOUND');
        h.detail = op;
        render(<OperationDetailView operation={op} onBack={vi.fn()} />);
        expect(screen.getByTestId('op-unavailable')).toBeInTheDocument();
        await flush();
        expect(details()).toBe(0);
        // The invitation is accepted: its own refresh reads it.
        announceDetailChanged(op.id);
        await flush();
        expect(details()).toBe(1);
        expect(screen.getByTestId('op-tab-body-situation')).toBeInTheDocument();
    });

    it('was refused while saving is paused: the header from its row, the words, and Try again', async () => {
        const op = lantern({ viewer: STAFF });
        await refuse(op, 'PLATFORM_PAUSED');
        h.detail = op;
        render(<OperationDetailView operation={op} onBack={vi.fn()} />);
        await flush();
        expect(details()).toBe(0);
        // Past the skeleton's delay, so a wait that were drawn would be on screen.
        await act(async () => { await new Promise((r) => setTimeout(r, 250)); });
        expect(screen.queryByRole('status', { name: 'Reading the operation' })).toBeNull();
        expect(screen.getByText("Couldn't read the operation.")).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await flush();
        expect(details()).toBe(1);
        expect(screen.queryByText("Couldn't read the operation.")).toBeNull();
    });

    it('was refused, and changed on the way over: it reads', async () => {
        const op = lantern({ viewer: STAFF });
        await refuse(op, 'OP_NOT_FOUND');
        announceDetailChanged(op.id);
        h.detail = op;
        render(<OperationDetailView operation={op} onBack={vi.fn()} />);
        await flush();
        expect(details()).toBe(1);
        expect(screen.getByTestId('op-tab-body-situation')).toBeInTheDocument();
    });

    it('takes no other operation\'s', async () => {
        const op = lantern({ viewer: STAFF });
        await hand({ ...op, id: '9e20a4bb-2222-4c9a-8e00-000000000002' });
        h.detail = op;
        render(<OperationDetailView operation={op} onBack={vi.fn()} />);
        expect(screen.getByTestId('op-loading')).toBeInTheDocument();
        await flush();
        expect(details()).toBe(1);
        dropHandedRead('9e20a4bb-2222-4c9a-8e00-000000000002');
    });
});

describe('which tabs exist (absent, never dimmed)', () => {
    it('S M E A C before go-live; Live joins at go-live; Debrief at close, in that order', async () => {
        await open(lantern({ status: OperationStatus.Planning }));
        expect(tabKeys()).toEqual(['situation', 'mission', 'execution', 'admin', 'command']);
        cleanup();
        await open(lantern());
        expect(tabKeys()).toEqual(['situation', 'mission', 'execution', 'admin', 'command']);
        cleanup();
        await open(thresher({ viewer: STAFF }));
        expect(tabKeys()).toEqual(['situation', 'mission', 'execution', 'admin', 'command', 'live']);
        cleanup();
        await open(closed({ viewer: STAFF }));
        expect(tabKeys()).toEqual(['situation', 'mission', 'execution', 'admin', 'command', 'live', 'debrief']);
    });

    it("the tabs are the kit TabStrip's page tabs: they wrap, nothing round them scrolls sideways, and the panel is the selected tab's", async () => {
        await open(closed({ viewer: STAFF }));
        const strip = screen.getByRole('tablist', { name: 'Operation' });
        expect(strip).toHaveAttribute('data-tab-variant', 'tabs');
        expect(strip.className).toMatch(/(^|\s)flex-wrap(\s|$)/);
        for (let el: HTMLElement | null = strip; el; el = el.parentElement) expect(el.className).not.toMatch(/overflow-x-auto|min-w-max/);
        const selected = within(strip).getByRole('tab', { selected: true });
        expect(document.getElementById(selected.getAttribute('aria-controls') ?? '')).toHaveAttribute('aria-labelledby', selected.id);
        // Navigation never speaks in mono caps.
        for (const t of within(strip).getAllByRole('tab')) expect(t.className).not.toMatch(/uppercase/);
        // A phone's 44px tap floor on every tab (the strip passes no phoneGrid).
        for (const t of within(strip).getAllByRole('tab')) expect(t.className.split(/\s+/)).toContain('max-md:min-h-11');
    });

    it('each tab is its letter (or glyph) and its word: SMEAC letters, never an S-number', async () => {
        await open(closed({ viewer: MEMBER }));
        const words = within(screen.getByRole('tablist', { name: 'Operation' })).getAllByRole('tab').map((t) => t.textContent);
        expect(words).toEqual(['SSituation', 'MMission', 'EExecution', 'AAdmin & Logistics', 'CCommand & Signal', 'Live', 'Debrief']);
        expect(document.body.textContent).not.toMatch(/\bS[1-7]\b/);
    });

    it('the same tabs for every viewer of the status: a member, a deputy, an ally officer', async () => {
        for (const viewer of [MEMBER, DEPUTY, ALLY_OFFICER]) {
            await open(thresher({ viewer }));
            expect(tabKeys()).toEqual(['situation', 'mission', 'execution', 'admin', 'command', 'live']);
            cleanup();
        }
    });

    it('Live says it is running while Active; a blocking checklist line marks its tab for those who move the status', async () => {
        await open(thresher({ viewer: MEMBER }));
        expect(tab('live')).toHaveTextContent('Now');
        cleanup();
        await open(lantern({ status: OperationStatus.Planning, commsPlan: [], description: '' }));
        const gap = (key: string) => tab(key).querySelector('[data-gap]');
        expect(gap('mission')).not.toBeNull();
        expect(gap('command')).not.toBeNull();
        expect(gap('situation')).toBeNull();
        expect(tab('mission')).toHaveTextContent(': needs work');
        cleanup();
        // A member moves nothing, so no gap is theirs to see.
        await open(lantern({ status: OperationStatus.Planning, commsPlan: [], description: '', viewer: MEMBER }));
        expect(gap('mission')).toBeNull();
    });
});

describe('the tab it opens on, and the address', () => {
    it('Situation before go-live, Live while it runs, Debrief once closed', async () => {
        await open(lantern({ status: OperationStatus.Planning }));
        expect(shown()).toBe('situation');
        cleanup();
        await open(lantern());
        expect(shown()).toBe('situation');
        cleanup();
        await open(thresher({ viewer: STAFF }));
        expect(shown()).toBe('live');
        cleanup();
        await open(closed({ viewer: STAFF }));
        expect(shown()).toBe('debrief');
        expect(screen.getByTestId('debrief-phase').hasAttribute('data-readonly')).toBe(false);
    });

    it('an address that names a tab is honoured; one that names a tab this status has not falls back to its own', async () => {
        nav.set('execution');
        await open(thresher({ viewer: MEMBER }));
        expect(shown()).toBe('execution');
        expect(tab('execution')).toHaveAttribute('aria-selected', 'true');
        cleanup();
        // A tab that was honoured is never corrected.
        expect(nav.replaceSpy).not.toHaveBeenCalled();
        nav.set('debrief');
        await open(thresher({ viewer: MEMBER }));
        expect(shown()).toBe('live');
        // The address stops naming the tab it does not draw, in place (a correction, not a new entry).
        await waitFor(() => expect(nav.replaceSpy).toHaveBeenCalledWith(null));
        expect(nav.get()).toBeNull();
        expect(nav.setSpy).not.toHaveBeenCalled();
        cleanup();
        nav.replaceSpy.mockClear();
        nav.set('live');
        await open(lantern());
        expect(shown()).toBe('situation');
        await waitFor(() => expect(nav.replaceSpy).toHaveBeenCalledWith(null));
    });

    it('a tab picks itself; picking the status\'s own tab again follows the status (no tab in the address)', async () => {
        await open(thresher({ viewer: MEMBER }));
        fireEvent.click(tab('mission'));
        expect(nav.setSpy).toHaveBeenLastCalledWith('mission');
        expect(shown()).toBe('mission');
        fireEvent.click(tab('live'));
        expect(nav.setSpy).toHaveBeenLastCalledWith(null);
        expect(shown()).toBe('live');
    });

    it('arrow keys move along the strip (roving tabindex), and the panel is labelled by its tab', async () => {
        await open(lantern());
        const s = tab('situation');
        expect(s).toHaveAttribute('tabindex', '0');
        expect(tab('mission')).toHaveAttribute('tabindex', '-1');
        fireEvent.keyDown(s, { key: 'ArrowRight' });
        expect(shown()).toBe('mission');
        fireEvent.keyDown(tab('mission'), { key: 'End' });
        expect(shown()).toBe('command');
        expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'op-tab-command');
    });

    it('Live\'s own links open tabs: the closed log\'s "Open the debrief"', async () => {
        nav.set('live');
        await open(closed({ viewer: STAFF }));
        fireEvent.click(screen.getByRole('button', { name: 'Open the debrief' }));
        expect(shown()).toBe('debrief');
    });
});

describe('the header: one command control', () => {
    const control = () => screen.queryByTestId('op-move');

    it('per status, for the staff: Publish (Go live now beside it), Go live (Back to draft beside it), Close, Reopen', async () => {
        await open(lantern({ status: OperationStatus.Planning }));
        expect(control()).toHaveTextContent('Publish');
        fireEvent.click(screen.getByTestId('op-command-more'));
        expect(await screen.findByTestId('op-move-goLive')).toHaveTextContent('Go live now');
        cleanup();
        await open(lantern());
        expect(control()).toHaveTextContent('Go live');
        fireEvent.click(screen.getByTestId('op-command-more'));
        expect(await screen.findByTestId('op-move-unpublish')).toHaveTextContent('Back to draft');
        cleanup();
        await open(thresher({ viewer: STAFF }));
        expect(control()).toHaveTextContent('Close');
        cleanup();
        await open(closed({ viewer: STAFF }));
        expect(control()).toHaveTextContent('Reopen');
    });

    it('a deputy goes live and closes, nothing else; a member, an ally officer and a closed op past its lock get no control', async () => {
        await open(lantern({ viewer: DEPUTY }));
        expect(control()).toHaveTextContent('Go live');
        fireEvent.click(screen.getByTestId('op-command-more'));
        expect(screen.queryByTestId('op-move-unpublish')).toBeNull();
        cleanup();
        await open(thresher({ viewer: DEPUTY }));
        expect(control()).toHaveTextContent('Close');
        cleanup();
        for (const op of [lantern({ viewer: MEMBER }), thresher({ viewer: MEMBER }), thresher({ viewer: ALLY_OFFICER }), lantern({ status: OperationStatus.Planning, viewer: MEMBER })]) {
            await open(op);
            expect(control()).toBeNull();
            cleanup();
        }
        await open(closed({ viewer: STAFF, debriefLocksAt: '2026-09-01T00:00:00.000Z' }));
        expect(control()).toBeNull();
        cleanup();
        await open(closed({ viewer: STAFF, settledAt: '2026-09-15T17:00:00.000Z' }));
        expect(control()).toBeNull();
    });

    it('Publish with gaps names them and sends nothing; the checklist says what is missing and where to fix it', async () => {
        await open(lantern({ status: OperationStatus.Planning, commsPlan: [], description: '' }));
        expect(screen.getByTestId('op-command-gaps')).toHaveTextContent('2');
        fireEvent.click(control() as HTMLElement);
        expect(await screen.findByTestId('op-command-refusal')).toHaveTextContent('Not ready to publish: no mission line, no comms net.');
        expect(h.ops.updateOperationStatus).not.toHaveBeenCalled();
        const list = await screen.findByTestId('op-checklist');
        const comms = within(list).getByText('A comms net').closest('li') as HTMLElement;
        fireEvent.click(within(comms).getByRole('button', { name: /Fix/ }));
        expect(shown()).toBe('command');
        // Fixed elsewhere and read again: the old "not ready" words go.
        h.detail = lantern({ status: OperationStatus.Planning, description: 'Sweep the belt.' });
        window.dispatchEvent(new CustomEvent('app:realtime:operation-detail-refresh', { detail: { operationId: (h.detail as HydratedOperation).id } }));
        await waitFor(() => expect(screen.getByTestId('op-command-gaps')).toHaveTextContent('1'));
        expect(screen.queryByTestId('op-command-refusal')).toBeNull();
    });

    it('go live from a published op needs no seat and no net (publish only); it asks first, then moves and follows the status', async () => {
        const op = lantern({ commsPlan: [], shipSlots: [] });
        await open(op);
        expect(screen.queryByTestId('op-command-gaps')).toBeNull();
        fireEvent.click(control() as HTMLElement);
        await waitFor(() => expect(h.ops.updateOperationStatus).toHaveBeenCalledWith(op.id, OperationStatus.Active));
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Go live now?' }));
        expect(nav.setSpy).toHaveBeenLastCalledWith(null);
    });

    it('the server\'s refusal is shown in its words; a declined confirm sends nothing', async () => {
        const op = lantern();
        (h.ops.updateOperationStatus as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Only the host org can change that.'));
        await open(op);
        fireEvent.click(control() as HTMLElement);
        expect(await screen.findByTestId('op-command-refusal')).toHaveTextContent('Only the host org can change that.');
        cleanup();
        h.confirm.mockImplementation(async () => false);
        (h.ops.updateOperationStatus as ReturnType<typeof vi.fn>).mockClear();
        await open(closed({ viewer: STAFF }));
        fireEvent.click(control() as HTMLElement);
        await waitFor(() => expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Reopen the operation?' })));
        expect(h.ops.updateOperationStatus).not.toHaveBeenCalled();
    });

    it('the start time is fixed in the order\'s details: Fix opens them in place (the staff\'s only)', async () => {
        await open(lantern({ status: OperationStatus.Planning, scheduledStart: undefined, scheduledEnd: undefined }));
        fireEvent.click(screen.getByTestId('op-command-more'));
        const start = within(await screen.findByTestId('op-checklist')).getByText('A start time').closest('li') as HTMLElement;
        fireEvent.click(within(start).getByRole('button', { name: /Fix/ }));
        expect(await screen.findByTestId('order-details')).toHaveTextContent('The order · Name, time and place');
    });
});

describe('the rest of the header', () => {
    it('leads with the kit PageBar: Operations (the way back) › the name; the name as its author wrote it is the one h1', async () => {
        const onBack = vi.fn();
        await open(lantern({ name: 'Op Lantern — night sweep' }), onBack);
        const bar = screen.getByTestId('op-bar');
        expect(bar).toHaveAttribute('data-page-bar');
        // The bar names no heading; the record's title is the page's one h1, in the author's own case.
        expect(within(bar).queryByRole('heading')).toBeNull();
        expect(document.querySelectorAll('h1')).toHaveLength(1);
        const title = screen.getByRole('heading', { level: 1 });
        expect(title).toBe(screen.getByTestId('op-title'));
        expect(title).toHaveTextContent('Op Lantern');
        expect(title.className).not.toMatch(/\buppercase\b/);
        expect(within(bar).getByText('Op Lantern')).toBeInTheDocument();
        // No arrow button of its own: the crumb is the way back.
        expect(screen.queryByRole('button', { name: 'Back to operations' })).toBeNull();
        fireEvent.click(within(bar).getByRole('button', { name: 'Operations' }));
        expect(onBack).toHaveBeenCalledTimes(1);
    });

    it('names the op, says its status, its facts and its commanders', async () => {
        await open(lantern({ runDeputies: [{ userId: 2, name: 'Kael Drexler' }] }));
        expect(screen.getByTestId('op-title')).toHaveTextContent('OP LANTERN');
        expect(screen.getByTestId('op-status-line')).toHaveTextContent('Scheduled');
        expect(screen.getByTestId('op-status-line')).toHaveTextContent('starts Tue 20:00 · in 2h 10m');
        expect(screen.getByTestId('op-facts')).toHaveTextContent('Night SAR sweep · 15 SEP 20:00');
        const commanders = screen.getByTestId('op-commanders');
        expect(commanders).toHaveTextContent('Commanders');
        expect(commanders).toHaveTextContent('Rhea Voss');
        expect(commanders).toHaveTextContent('Kael Drexler');
    });

    // The Operations sweep: the list row carries no deputies, so before the detail lands the head said "Commander" alone.
    it('before the detail lands the deputies are not known: "Command", never "Commander" alone; the read then says which', async () => {
        let land: (op: HydratedOperation) => void = () => undefined;
        h.rpc.mockImplementation(async (action: string) => (action === 'operation:get_details' ? new Promise<HydratedOperation>((r) => { land = r; }) : null));
        const row = { ...lantern() } as HydratedOperation & Record<string, unknown>;
        delete row.runDeputies;
        render(<OperationDetailView operation={row} onBack={vi.fn()} />);
        const commanders = screen.getByTestId('op-commanders');
        expect(within(commanders).getByText('Command')).toBeInTheDocument();
        expect(commanders).not.toHaveTextContent(/Commanders?\b/);
        await act(async () => { land(lantern()); });
        await waitFor(() => expect(within(screen.getByTestId('op-commanders')).getByText('Commander')).toBeInTheDocument());
    });

    it('Deputies the detail could not read are said so in the header and in Administer, never the commander alone', async () => {
        h.detail = lantern({ runDeputies: [], runDeputiesUnavailable: true });
        render(<OperationDetailView operation={lantern()} onBack={vi.fn()} />);
        await waitFor(() => expect(screen.queryByTestId('op-loading')).toBeNull());
        const commanders = screen.getByTestId('op-commanders');
        expect(within(commanders).getByText("Couldn't read the deputies.")).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('op-gear'));
        const dialog = await screen.findByTestId('administer');
        expect(within(dialog).getByText("Couldn't read the deputies.")).toBeInTheDocument();
        expect(within(dialog).queryByRole('button', { name: 'Add a deputy' })).toBeNull();
        const refreshed: string[] = [];
        const onRefresh = (e: Event) => { refreshed.push((e as CustomEvent<{ operationId: string }>).detail.operationId); };
        window.addEventListener(OPERATION_DETAIL_REFRESH_EVENT, onRefresh);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
        window.removeEventListener(OPERATION_DETAIL_REFRESH_EVENT, onRefresh);
        expect(refreshed).toEqual([lantern().id]);
    });

    it('the pen (before go-live) and the gear are the staff\'s alone: hidden, never greyed', async () => {
        await open(lantern({ viewer: MEMBER }));
        expect(screen.queryByTestId('op-gear')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Edit the name, time and place' })).toBeNull();
        cleanup();
        await open(lantern());
        expect(screen.getByTestId('op-gear')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Edit the name, time and place' })).toBeInTheDocument();
        cleanup();
        await open(thresher({ viewer: STAFF }));
        expect(screen.getByTestId('op-gear')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Edit the name, time and place' })).toBeNull();
        cleanup();
        await open(thresher({ viewer: DEPUTY }));
        expect(screen.queryByTestId('op-gear')).toBeNull();
    });

    it('after close the gear keeps the record: no visibility, no deputies, no reopen (that is the header\'s), no delete', async () => {
        await open(closed({ viewer: STAFF }));
        fireEvent.click(screen.getByTestId('op-gear'));
        const dialog = await screen.findByTestId('administer');
        expect(within(dialog).queryByText('Who can see it')).toBeNull();
        expect(within(dialog).queryByText('RUN deputies')).toBeNull();
        expect(within(dialog).queryByRole('button', { name: 'Reopen' })).toBeNull();
        expect(within(dialog).queryByRole('button', { name: 'Delete the operation' })).toBeNull();
        expect(dialog).toHaveTextContent('An operation that ran stays on the record.');
    });

    it('the gear opens Administer with who can see it, the deputies and delete', async () => {
        await open(lantern());
        fireEvent.click(screen.getByTestId('op-gear'));
        const dialog = await screen.findByTestId('administer');
        expect(within(dialog).getByText('Who can see it')).toBeInTheDocument();
        expect(within(dialog).getByText('RUN deputies')).toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: 'Delete the operation' })).toBeInTheDocument();
    });

    it("Add a deputy offers only who the server would grant, asked as the picker opens", async () => {
        h.members = [{ id: 2, name: 'Kael Drexler' }, { id: 7, name: 'Mira Sovik' }, { id: 9, name: 'Client Kade' }];
        h.eligible = { seat: [2, 7], deputy: [7], saturated: false };
        await open(lantern());
        fireEvent.click(screen.getByTestId('op-gear'));
        const dialog = await screen.findByTestId('administer');
        expect(h.rpc.mock.calls.some(([a]) => a === 'operation:get_eligible_members')).toBe(false);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add a deputy' }));
        const picker = await screen.findByRole('dialog', { name: 'Add a deputy' });
        expect(await within(picker).findByRole('button', { name: /Mira Sovik/ })).toBeInTheDocument();
        expect(within(picker).queryByRole('button', { name: /Kael Drexler|Client Kade/ })).toBeNull();
    });
});

describe('every old destination, and every return built here, has a home drawn for its audience', () => {
    const viewerFor = (audience: HomeAudience) => (audience === 'member' ? MEMBER : STAFF);
    // A command list to draw (the tree and the live reassignment sit on it).
    const commandNodes = [
        { id: 1, operationId: 'op', label: 'SAR element', nodeType: 'unit', posX: 0, posY: 0, sortOrder: 0, createdAt: '2026-09-14T12:00:00.000Z' },
        { id: 2, operationId: 'op', label: 'Lead', nodeType: 'position', parentId: 1, posX: 0, posY: 0, sortOrder: 1, createdAt: '2026-09-14T12:00:00.000Z', assignedUserId: 2, assignedUser: { id: 2, name: 'Kael Drexler', avatarUrl: '' } },
    ];
    const opFor = (status: HomeStatus, audience: HomeAudience) => {
        const base = status === 'Active' ? thresher : status === 'Concluded' ? closed : lantern;
        return base({ status: status as OperationStatus, viewer: viewerFor(audience), commandNodes } as Partial<HydratedOperation>);
    };
    const openOn = async (home: string, status: HomeStatus, audience: HomeAudience) => {
        // A member who flies sees their HUD; the staff see the wall.
        h.me = audience === 'member' && home === 'live' ? { id: 2, name: 'Kael Drexler', organizationId: 'org-1' } : { id: 1, name: 'Rhea Voss', organizationId: 'org-1' };
        h.perms = audience === 'member' ? new Set(['operations:view']) : new Set(['operations:view', 'operations:manage']);
        nav.set(home === 'header' ? null : home);
        await open(opFor(status, audience));
        if (home !== 'header') expect(shown()).toBe(home);
    };

    for (const home of TAB_HOMES) {
        it(`${home.tab} → ${home.home}`, async () => {
            await openOn(home.home, home.status, home.audience);
            expect(document.querySelector(`[data-op-home="${home.anchor}"]`), `${home.tab}: [data-op-home="${home.anchor}"]`).not.toBeNull();
        });
    }

    // Every return inside the shell that draws without data of its own. Held elsewhere: the centre's two (#8, #9) by
    // tests/opCalendarViews.test.tsx; the seat requests (#39, drawn only while an ask is open) and Paid (#42, a paid
    // payout) by tests/opRosterPanel.test.tsx and tests/opLedgerSettled.test.tsx.
    const HELD_ELSEWHERE = new Set(['seat-asks', 'paid']);
    for (const ret of RETURNS.filter((r) => r.home !== 'centre' && !HELD_ELSEWHERE.has(r.anchor))) {
        it(`#${ret.row} ${ret.what} returns → ${ret.home}`, async () => {
            await openOn(ret.home, ret.status, ret.audience);
            expect(document.querySelector(`[data-op-home="${ret.anchor}"]`), `#${ret.row}: [data-op-home="${ret.anchor}"]`).not.toBeNull();
        });
    }

    it('the ten returns are listed, each with the slice that builds it', () => {
        expect(RETURNS.map((r) => r.row)).toEqual([8, 9, 14, 24, 25, 37, 39, 42, 55, 65]);
        expect(new Set(RETURNS.map((r) => r.anchor)).size).toBe(RETURNS.length);
    });

    it('a member is shown no staff home: no gear, no wall, no ledger', async () => {
        h.perms = new Set(['operations:view']);
        await open(lantern({ viewer: MEMBER }));
        expect(document.querySelector('[data-op-home="administer"]')).toBeNull();
        cleanup();
        h.me = { id: 2, name: 'Kael Drexler', organizationId: 'org-1' };
        await open(thresher({ viewer: MEMBER }));
        expect(document.querySelector('[data-op-home="wall"]')).toBeNull();
        expect(document.querySelector('[data-op-home="ledger"]')).toBeNull();
        expect(screen.getByTestId('member-hud')).toBeInTheDocument();
    });
});

describe('the detail read', () => {
    it('a missing operation says it is no longer available', async () => {
        h.detail = null;
        const onBack = vi.fn();
        render(<OperationDetailView operation={lantern()} onBack={onBack} />);
        expect(await screen.findByTestId('op-unavailable')).toHaveTextContent('This operation is no longer available.');
        fireEvent.click(screen.getByRole('button', { name: 'Back to operations' }));
        expect(onBack).toHaveBeenCalled();
    });

    it('a page that said the operation is no longer available asks nothing on an id-less relay; one naming it reads it', async () => {
        h.detail = null;
        render(<OperationDetailView operation={lantern()} onBack={vi.fn()} />);
        expect(await screen.findByTestId('op-unavailable')).toHaveTextContent('This operation is no longer available.');
        const reads = () => h.rpc.mock.calls.filter(([a]) => a === 'operation:get_details').length;
        expect(reads()).toBe(1);
        for (let i = 0; i < 6; i++) act(() => { window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail: {} })); });
        act(() => { window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail: { operationId: 'another' } })); });
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(reads()).toBe(1);
        expect(screen.getByTestId('op-unavailable')).toBeInTheDocument();
        // Its own refresh (an invitation accepted) still reads it.
        act(() => { window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail: { operationId: lantern().id } })); });
        await waitFor(() => expect(reads()).toBe(2));
    });

    it('a page that is drawn reads again on a relay naming no operation', async () => {
        await open(lantern());
        const reads = () => h.rpc.mock.calls.filter(([a]) => a === 'operation:get_details').length;
        expect(reads()).toBe(1);
        act(() => { window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail: {} })); });
        await waitFor(() => expect(reads()).toBe(2));
    });

    it('the PIN stub asks for its code again: no tabs, no header, no intent bar', async () => {
        h.detail = { withheld: 'code' };
        render(<OperationDetailView operation={lantern()} onBack={vi.fn()} />);
        expect(await screen.findByTestId('op-unavailable')).toHaveTextContent('This operation needs its code.');
        expect(screen.getByRole('button', { name: 'Enter the code' })).toBeInTheDocument();
        expect(screen.queryByRole('tablist')).toBeNull();
        expect(screen.queryByTestId('intent-bar')).toBeNull();
        expect(screen.queryByTestId('op-header')).toBeNull();
    });

    // The shell's top bar draws no h1, so a record page that read nothing keeps its own bar and its one heading.
    it('gone and withheld keep the record page bar: exactly one h1, naming no operation, and its crumb goes back', async () => {
        for (const detail of [null, { withheld: 'code' }]) {
            h.detail = detail;
            const onBack = vi.fn();
            const view = render(<OperationDetailView operation={lantern()} onBack={onBack} />);
            const page = await screen.findByTestId('op-unavailable');
            const h1s = document.querySelectorAll('h1');
            expect(h1s).toHaveLength(1);
            expect(h1s[0]).toHaveTextContent(/^Operation$/);
            expect(h1s[0].closest('[data-page-bar]')).not.toBeNull();
            expect(page).not.toHaveTextContent(lantern().name);
            fireEvent.click(within(page.querySelector('[data-page-bar]') as HTMLElement).getByRole('button', { name: 'Operations' }));
            expect(onBack).toHaveBeenCalledTimes(1);
            view.unmount();
        }
    });

    // Acts on this operation settle the list on this one row while its page is on screen, and on the list otherwise.
    it('its page is held open for exactly as long as it is on screen', async () => {
        const op = lantern();
        expect(operationPageOpen(op.id)).toBe(false);
        const { unmount } = await open(op);
        expect(operationPageOpen(op.id)).toBe(true);
        unmount();
        expect(operationPageOpen(op.id)).toBe(false);
    });

    it('reads again on its own refresh event only; a refresh that fails keeps the last read and says so', async () => {
        await open(lantern());
        const reads = () => h.rpc.mock.calls.filter(([a]) => a === 'operation:get_details').length;
        expect(reads()).toBe(1);
        act(() => { window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail: { operationId: 'another' } })); });
        expect(reads()).toBe(1);
        h.detail = new Error('Network down');
        act(() => { window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail: { operationId: lantern().id } })); });
        await waitFor(() => expect(reads()).toBe(2));
        expect(await screen.findByText("Couldn't refresh: this may be out of date.")).toBeInTheDocument();
        expect(screen.getByTestId('op-tab-body-situation')).toBeInTheDocument();
    });
});

// ── Add to calendar on the header's More: a Blob, no request ──────────────────────────────
describe("the header's More", () => {
    const scheduled = (over: Record<string, unknown> = {}) => lantern({ status: OperationStatus.Scheduled, scheduledStart: '2026-12-01T20:00:00.000Z', scheduledEnd: '2026-12-01T22:00:00.000Z', viewer: MEMBER, ...over });

    it("offers Add to calendar to a member with nothing else to do, and saves a file with no server call", async () => {
        const blobs: Blob[] = [];
        const revoke = URL.revokeObjectURL;
        const create = URL.createObjectURL;
        URL.createObjectURL = ((b: Blob) => { blobs.push(b); return 'blob:x'; }) as typeof URL.createObjectURL;
        URL.revokeObjectURL = (() => undefined) as typeof URL.revokeObjectURL;
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        try {
            await open(scheduled());
            h.rpc.mockClear();
            fireEvent.click(screen.getByTestId('op-more'));
            fireEvent.click(await screen.findByTestId('op-add-to-calendar'));
            expect(click).toHaveBeenCalledTimes(1);
            expect(blobs).toHaveLength(1);
            expect(h.rpc).not.toHaveBeenCalled();
            expect(await blobs[0].text()).toContain('DTSTART:20261201T200000Z');
        } finally {
            click.mockRestore();
            URL.createObjectURL = create;
            URL.revokeObjectURL = revoke;
        }
    });

    it('no menu at all on a closed operation, with no start, or on a withheld stub: hidden, never greyed', async () => {
        for (const over of [{ status: OperationStatus.Concluded }, { scheduledStart: undefined, scheduledEnd: undefined }, { withheld: 'code' }]) {
            await open(scheduled(over));
            expect(screen.queryByTestId('op-more'), JSON.stringify(over)).toBeNull();
            cleanup();
        }
    });
});

// An operation with a clearance or a caveat is a classified record, so the report's picture draws the whole page as shapes; an
// open operation is not marked.
describe('the report\'s picture', () => {
    it('an operation with a clearance or a caveat marks the page classified; an open one does not', async () => {
        await open(lantern({ clearanceLevel: 3 }));
        expect(screen.getByTestId('operation-detail').getAttribute('data-capture-view')).toBe('classified');
        cleanup();
        await open(lantern({ limitingMarkers: [{ id: 4, name: 'Eyes only', code: 'EO' }] }));
        expect(screen.getByTestId('operation-detail').getAttribute('data-capture-view')).toBe('classified');
        cleanup();
        await open(lantern());
        expect(screen.getByTestId('operation-detail').hasAttribute('data-capture-view')).toBe(false);
    });
});

describe('The relation the page is drawn with (lib/support/drawnRelation.ts), held only while it is on screen', () => {
    it("the server's viewer flags as a tie, and the debrief's Awards panel to an award holder; forgotten when the page goes", async () => {
        const { drawnRelationOf } = await import('../lib/support/drawnRelation');
        const live = thresher({ viewer: DEPUTY });
        const first = await open(live);
        expect(drawnRelationOf('operation', live.id)).toEqual({ tie: 'deputy' });
        first.unmount();
        expect(drawnRelationOf('operation', live.id)).toBeNull();
        h.perms.add('admin:award:commendation');
        const done = closed({ viewer: { staff: false, deputy: false, onRoster: true } });
        await open(done);
        expect(drawnRelationOf('operation', done.id)).toEqual({ tie: 'roster', awards: true });
    });
    it('with a link chip in the order, the targets it drew live (a withheld chip draws none)', async () => {
        const { drawnRelationOf } = await import('../lib/support/drawnRelation');
        const REC = 'd0000000-0000-4000-8000-000000000001';
        const linked = thresher({
            viewer: DEPUTY, situation: 'Meet at [[record]] and [[member]]',
            textLinks: { situation: [{ text: 'Meet at ' }, { link: { kind: 'record', id: REC, nid: 'n1', title: 'Bay 3', meta: null } }, { text: ' and ' }, { link: { kind: 'member', nid: 'n2' } }] },
        });
        await open(linked);
        expect(drawnRelationOf('operation', linked.id)).toEqual({ tie: 'deputy', links: true, reads: [`record:${REC}`] });
    });
});
