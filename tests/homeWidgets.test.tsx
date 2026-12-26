import { parseIntelPageSize } from '../lib/intelReads';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, cleanup, within, waitFor, act } from '@testing-library/react';
import React from 'react';
import {
    ServiceRequestStatus as S, UrgencyLevel as U, OperationStatus as O, OperationType, PhaseStatus, RSVPStatus,
    ThreatLevel,
    ApplicationStatus, JobPostingStatus,
} from '../types';
import type {
    DutyMode, DutyShiftWire, HydratedHRApplication, HydratedOperation, HydratedServiceRequest,
    JobPosting, User, GovernmentBranch, GovernmentElection, GovernmentPosition, GovernmentPositionHolder,
    ServiceTypeConfig, OperationPhase,
} from '../types';
import type { RequestCounts } from '../lib/requestStates';

// =============================================================================
// The nine widget bodies, re-cut to design 1a (the fold).
// =============================================================================
// Each body is the REAL component rendered against mocked hooks. Pinned here:
//   - a body shows at most five rows (wide and narrow alike) and NO foot: an empty body
//     is exactly ONE line and nothing else.
//   - a status word on a chip takes the REGISTRY hue, never the caller's: the module states
//     1a draws — Standing, Proposed, Delivered, In progress, Candidacy / Voting / Runoff /
//     Debate, Stalled, Open, Enrolled — are registered in lib/statusVocabulary.ts.
//   - over the pickup target is ALERT on every home row, as on the queue and the detail.
//   - MY ASSIGNED WORK lists only the viewer's rows; the service icon is the org's own, in the
//     service's stored colour; the rail is the status tone;
//   - ON DUTY NOW: mode off says so; shifts stripped with a count > 0 say the names are not
//     yours to see; a clock that ran out reads lapsed HERE and is not listed; a row's person
//     is the member chip, a link to THEIR record only when the viewer can open records and
//     the member is on the roster; a board that could not be read says so.
//   - LIVE OPERATIONS: the status chip is the kit's; the clock ticks from `now`; a scheduled op
//     the viewer has not answered reads RSVP →, which OPENS the operation;
//   - INTEL: a caution's summary never carries its reason or notes; its status word takes the
//     registry hue; a bulletin's summary is its body as plain text;
//   - the visibility filters folded from the old panels still hold (clearance, markers,
//     owner / manage bypass; a bulletin above clearance is absent);
//   - GOVERNMENT is the citizen strip: three lines at most (what needs me, what changed for me, what was decided),
//     each opening its record; a failed line says so in its place, a failed read in one line.
//   - the lazy slice (gov_citizen) is asked for on mount.

const NOW = Date.parse('2026-09-21T12:00:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const ahead = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

const ME = 7;

const h = vi.hoisted(() => ({
    currentUser: null as User | null,
    permissions: [] as string[],
    requests: [] as HydratedServiceRequest[],
    requestCounts: null as RequestCounts | null,
    // The requests window's provenance: null until a read of the requests landed.
    requestsMeta: null as null | { cap: number; returned: number; saturated: boolean; oldestIncludedAt: string | null; oldestIncludedId: string | null },
    refreshRequests: vi.fn(async () => undefined),
    // The strip's counts watch, now the OPEN QUEUE widget's while it is up: its stop is what the effect returns.
    watchRequestCounts: vi.fn((): (() => void) => () => undefined),
    operations: [] as HydratedOperation[],
    opsLoaded: true,
    opsUnavailable: false,
    orgMeta: null as null | { features: Record<string, { enabled?: boolean }> },
    refreshOperations: vi.fn(async () => undefined),
    intelReads: { bulletins: () => ({ intelBulletins: [] }) as unknown, advisories: () => ({ intelAdvisories: [] }) as unknown },
    openIntel: vi.fn(),
    dutyMode: 'availability' as DutyMode,
    onDutyCount: 0,
    shifts: [] as DutyShiftWire[],
    allUsers: [] as User[],
    dutyUnknown: false,
    hrApplicants: [] as HydratedHRApplication[],
    hrJobs: [] as JobPosting[],
    elections: [] as GovernmentElection[],
    positions: [] as GovernmentPosition[],
    positionHolders: [] as GovernmentPositionHolder[],
    branches: [] as GovernmentBranch[],
    // My courses reads academy_learning (one empty read: no course, no date).
    academyLearning: {
        resume: { state: 'ok', data: null }, dates: { state: 'ok', data: { runs: [], watches: [] } },
        asks: { state: 'ok', data: { rows: [], meta: { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null } } },
        held: { state: 'ok', data: [] }, counts: { state: 'ok', data: { finished: 0, withdrawn: 0 } },
    } as unknown,
    serviceTypes: [] as ServiceTypeConfig[],
    refreshGovernment: vi.fn(async () => {}),
    rpcAction: vi.fn(async (_action: string, _payload?: unknown): Promise<unknown> => []),
    viewRequestDetails: vi.fn(),
    viewOperationDetails: vi.fn(),
    setSelectedBulletin: vi.fn(),
    setActiveView: vi.fn(),
    viewMemberProfile: vi.fn(),
    // The citizen strip reads gov_citizen and opens Government records.
    govCitizen: {
        needsMe: { state: 'ok', data: [] },
        changedForMe: { state: 'ok', data: { rows: [], meta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null } } },
        decided: { state: 'ok', data: [] },
    } as unknown,
    govReads: [] as string[],
    openGovernment: vi.fn(),
    // The People Ops widget's two reads, and its door.
    peopleReads: { needs: () => ({}) as unknown, openings: () => ({}) as unknown },
    openPeopleOps: vi.fn(),
}));

/** The viewer's date formatter, fixed so the metas are assertable: `T(<iso>)` and `t(<iso>)`. */
const fmt = Object.assign(
    (iso?: string | null) => (iso ? `T(${iso})` : '—'),
    { time: (iso?: string | null) => (iso ? `t(${iso})` : '—'), date: (iso?: string | null) => (iso ? `d(${iso})` : '—'), prefs: {} },
);

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser, hasPermission: (p: string) => h.permissions.includes(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({ hydratedServiceRequests: h.requests, requestCounts: h.requestCounts, requestsMeta: h.requestsMeta, watchRequestCounts: h.watchRequestCounts }),
}));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({ operations: h.operations, operationsLoaded: h.opsLoaded, operationsUnavailable: h.opsUnavailable }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ dutyMode: h.dutyMode, onDutyCount: h.onDutyCount, shifts: h.shifts, allUsers: h.allUsers, dutyUnknown: h.dutyUnknown }),
}));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: h.hrApplicants, hrJobs: h.hrJobs }) }));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({
        governmentElections: h.elections, governmentFloor: { elections: null, bills: null, motions: null },
        governmentPositions: h.positions, governmentPositionHolders: h.positionHolders, governmentBranches: h.branches,
        refreshGovernment: h.refreshGovernment,
        governmentsFeatureConfig: null,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: h.serviceTypes }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction, orgMeta: h.orgMeta, refreshOperations: h.refreshOperations, refreshRequests: h.refreshRequests }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        viewRequestDetails: h.viewRequestDetails, viewOperationDetails: h.viewOperationDetails,
        setSelectedBulletin: h.setSelectedBulletin, setActiveView: h.setActiveView, openIntel: h.openIntel,
        viewMemberProfile: h.viewMemberProfile, openGovernment: h.openGovernment, openPeopleOps: h.openPeopleOps,
    }),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.govReads.push(subset);
            if (subset.startsWith('intel_bulletins')) return h.intelReads.bulletins();
            if (subset.startsWith('intel_advisories')) return h.intelReads.advisories();
            if (subset === 'people_needs_you&view=home') return h.peopleReads.needs();
            if (subset === 'people_openings') return h.peopleReads.openings();
            if (subset === 'academy_learning') return { academyLearning: structuredClone(h.academyLearning) };
            if (subset !== 'gov_citizen' || h.govCitizen === 'fail') throw Object.assign(new Error('down'), { status: 500 });
            return structuredClone(h.govCitizen);
        },
    },
}));

import AssignedWorkWidget from '../components/views/home/widgets/AssignedWorkWidget';
import OnDutyNowWidget from '../components/views/home/widgets/OnDutyNowWidget';
import { MemberChipRosterContext } from '../components/shared/ui/surface/memberChipRoster';
import OperationsWidget from '../components/views/home/widgets/OperationsWidget';
import OpenQueueWidget, { OPEN_QUEUE_READ_BOUND_MS } from '../components/views/home/widgets/OpenQueueWidget';
import { SKELETON_DELAY_MS } from '../components/shared/ui/surface/useShownAfter';
import IntelWidget from '../components/views/home/widgets/IntelWidget';
import { HOME_WIDGETS, widgetAvailability } from '../components/views/home/widgetRegistry';
import PeopleOpsWidget from '../components/views/home/widgets/PeopleOpsWidget';
import MarketplaceWidget from '../components/views/home/widgets/MarketplaceWidget';
import GovernmentWidget from '../components/views/home/widgets/GovernmentWidget';
import { SubsetWatchContext } from '../contexts/useWatchSubset';
import { OwedVotesHandContext } from '../hooks/useActionRequired';
import { TonightVoteContext } from '../components/views/home/tonightVote';
import { countingWatch } from './helpers/countingWatch';
import MyCoursesWidget from '../components/views/home/widgets/MyCoursesWidget';
import {
    HOME_ROW_CAP, capRows, excerptOf, initialsOf, refOf, serviceGlyph, spanWord, statusChip, toneOf,
} from '../components/views/home/widgets/rowHelpers';
import { fitColourForGround, MARK_FLOOR } from '../lib/orgTheme';

/** A hex as the DOM reports an inline colour (`rgb(r, g, b)`). */
const rgbOf = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
import { STATUS_WORDS } from '../lib/statusVocabulary';
import { ChipLinksProvider } from '../components/layout/ChipLinksProvider';

/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;

// ── builders ────────────────────────────────────────────────────────────────

const user = (id: number, name: string, over: Partial<User> = {}): User => ({
    id, name, avatarUrl: '', rsiHandle: name.toLowerCase(), role: 'Member', isDuty: false, permissions: [], createdAt: ago(60 * 24 * 30),
    clearanceLevel: { id: 1, level: 1, name: 'L1' }, limitingMarkers: [],
    ...over,
} as unknown as User);

let seq = 0;
const request = (over: Partial<HydratedServiceRequest> & { id?: string } = {}): HydratedServiceRequest => {
    seq += 1;
    const id = over.id ?? `SR-${(100000 + seq).toString(36).toUpperCase().padStart(6, '0')}`;
    return {
        id, serviceType: 'Medical Evac', location: 'Daymar surface', description: '', status: S.Submitted, urgency: U.Medium,
        threatLevel: ThreatLevel.Low, createdAt: ago(10), updatedAt: ago(10), rated: false, assignedMembers: [], assignedMemberIds: [],
        statusHistory: [],
        ...over,
    } as unknown as HydratedServiceRequest;
};

const operation = (over: Partial<HydratedOperation> & { id: string; name: string }): HydratedOperation => ({
    ownerId: 99, status: O.Scheduled, type: OperationType.PvE, description: '', createdAt: ago(120), updatedAt: ago(120), isSpecial: false, clearanceLevel: 0,
    limitingMarkers: [], participants: [], log: [], scheduledStart: ahead(180), locationText: 'Stanton',
    ...over,
} as unknown as HydratedOperation);

const participant = (userId: number, timeLeft?: string, rsvpStatus?: RSVPStatus, avatarUrl = '') =>
    ({ userId, user: user(userId, `Unit ${userId}`, { avatarUrl }), timeJoined: ago(30), timeLeft, isReady: false, rsvpStatus });

const phase = (id: number, status: PhaseStatus, sortOrder: number): OperationPhase => ({
    id, operationId: 'op', name: `Phase ${id}`, phaseType: 'sequential', sortOrder, status, createdAt: ago(100),
});

const shift = (over: Partial<DutyShiftWire> & Pick<DutyShiftWire, 'id' | 'userId' | 'state'>): DutyShiftWire => ({
    capability: null, startedAt: ago(60), endsAt: ahead(120), toppedUpAt: null,
    endedAt: null, endedReason: null, clearedBy: null,
    ...over,
});

const application = (over: Partial<HydratedHRApplication> & { id: string; applicantName: string }): HydratedHRApplication => ({
    applicantDiscordId: '', rsiHandle: over.applicantName.toLowerCase(), status: ApplicationStatus.Applied, createdAt: ago(60 * 24), interviews: [], logs: [],
    ...over,
} as unknown as HydratedHRApplication);

const posting = (over: Partial<JobPosting> & { id: string; title: string }): JobPosting => ({
    department: 'Flight', description: '', requirements: [], status: JobPostingStatus.Open, createdAt: ago(60 * 24 * 3),
    ...over,
} as unknown as JobPosting);

const branch = (over: Partial<GovernmentBranch> & { id: number; name: string }): GovernmentBranch => ({
    organizationId: 'org', branchType: 'executive', sortOrder: over.id, createdAt: ago(60 * 24),
    ...over,
} as unknown as GovernmentBranch);

const position = (over: Partial<GovernmentPosition> & { id: number; name: string }): GovernmentPosition => ({
    organizationId: 'org', fillMethod: 'appointed', maxHolders: 1, sortOrder: over.id, permissionsGranted: [],
    canProposeLegislation: false, canVoteLegislation: false, canVetoLegislation: false, canCallElections: false, createdAt: ago(60 * 24),
    ...over,
} as unknown as GovernmentPosition);

const holder = (over: Partial<GovernmentPositionHolder> & { id: number; positionId: number; userId: number }): GovernmentPositionHolder => ({
    organizationId: 'org', user: user(over.userId, `Holder ${over.userId}`), startedAt: '2026-09-01T00:00:00Z', createdAt: ago(60 * 24),
    ...over,
} as unknown as GovernmentPositionHolder);

// ── queries ─────────────────────────────────────────────────────────────────

const rows = () => screen.queryAllByTestId('widget-row');
const titles = () => rows().map((r) => r.querySelector('span.text-ink')?.textContent);
/** The 1a re-cut has no foot: nothing in a body wears the old foot's wash. */
const foot = () => document.querySelector('p.bg-ground-2');
/** A row's ONE mono meta line (the block under the title) — a chip is mono too, so the selector names the block. */
const meta = (row: HTMLElement) => row.querySelector('span.block.font-mono');
/** A row's 3px rail — the state at a glance; the chip beside it says the word. */
const rail = (row: HTMLElement) => row.querySelector('span.w-\\[3px\\]') as HTMLElement;
/** The kit chip that carries `label` (a title may share the word), so its hue class can be read. */
const chip = (row: HTMLElement, label: string): HTMLElement => {
    const el = within(row).getAllByText(label).find((e) => e.classList.contains('rounded-[5px]'));
    if (!el) throw new Error(`no chip reads ${label}`);
    return el as HTMLElement;
};

/** Exactly ONE line, and nothing else — the 1a empty body. */
const expectOneLine = (container: HTMLElement, text: string) => {
    expect(container.children).toHaveLength(1);
    const line = container.firstElementChild as HTMLElement;
    expect(line.tagName).toBe('P');
    expect(line).toHaveTextContent(text);
    expect(rows()).toHaveLength(0);
    expect(foot()).toBeNull();
};

beforeEach(() => {
    seq = 0;
    h.currentUser = user(ME, 'Kael', { permissions: [] });
    h.permissions = [];
    h.requests = [];
    h.requestCounts = null;
    h.requestsMeta = { cap: 500, returned: 0, saturated: false, oldestIncludedAt: null, oldestIncludedId: null };
    h.refreshRequests.mockReset().mockImplementation(async () => undefined);
    h.operations = [];
    h.opsLoaded = true;
    h.opsUnavailable = false;
    h.orgMeta = null;
    h.intelReads = { bulletins: () => ({ intelBulletins: [] }), advisories: () => ({ intelAdvisories: [] }) };
    h.openIntel.mockClear();
    h.dutyMode = 'availability';
    h.onDutyCount = 0;
    h.shifts = [];
    h.allUsers = [];
    h.dutyUnknown = false;
    h.hrApplicants = [];
    h.hrJobs = [];
    h.peopleReads = { needs: () => needsAnswer(), openings: () => ({ peopleOpenings: [], peopleOpeningsMeta: null, peopleOpeningsAudience: 'member' }) };
    h.openPeopleOps.mockReset();
    h.elections = [];
    h.positions = [];
    h.positionHolders = [];
    h.branches = [];
    h.serviceTypes = [];
    vi.clearAllMocks();
    h.rpcAction.mockImplementation(async () => []);
});
afterEach(cleanup);

// =============================================================================

describe('rowHelpers — the shapes every body shares', () => {
    it('caps rows at five, wide and narrow alike, and counts what it held back', () => {
        const nine = Array.from({ length: 9 }, (_, i) => i);
        expect(HOME_ROW_CAP).toBe(5);
        expect(capRows(nine)).toEqual({ shown: [0, 1, 2, 3, 4], total: 9, held: 4 });
        expect(capRows([1, 2])).toEqual({ shown: [1, 2], total: 2, held: 0 });
    });

    it('a status chip takes the registry hue and renders an unregistered word as Unknown', () => {
        expect(statusChip('Available')).toEqual({ label: 'Available', tone: 'ok' });
        expect(statusChip('tasked')).toEqual({ label: 'Tasked', tone: 'warn' });
        expect(statusChip('Needs triage')).toEqual({ label: 'Needs triage', tone: 'warn' });
        expect(statusChip('Pending review')).toEqual({ label: 'Unknown', tone: 'mute' });
        expect(statusChip(null)).toEqual({ label: 'Unknown', tone: 'mute' });
    });

    it('the module states 1a draws are registered under an existing hue — never a caller-chosen one', () => {
        expect(statusChip('Standing')).toEqual({ label: 'Standing', tone: 'alert' });
        expect(statusChip('Proposed')).toEqual({ label: 'Proposed', tone: 'warn' });
        expect(statusChip('Stalled')).toEqual({ label: 'Stalled', tone: 'warn' });
        expect(statusChip('Delivered')).toEqual({ label: 'Delivered', tone: 'ok' });
        expect(statusChip('Open')).toEqual({ label: 'Open', tone: 'ok' });
        expect(statusChip('In progress')).toEqual({ label: 'In progress', tone: 'info' });
        expect(statusChip('Enrolled')).toEqual({ label: 'Enrolled', tone: 'info' });
        for (const stage of ['Candidacy', 'Runoff', 'Debate']) expect(statusChip(stage)).toEqual({ label: stage, tone: 'info' });
        expect(statusChip('Voting')).toEqual({ label: 'Voting', tone: 'warn' });
        // Case-insensitive: a raw enum value or an upper-cased chip still finds its row.
        expect(statusChip('in progress')).toEqual({ label: 'In progress', tone: 'info' });
        expect(statusChip('STANDING').tone).toBe('alert');
        // No hue was invented: every word sits in the one list.
        const all = Object.values(STATUS_WORDS).flat();
        for (const w of ['Standing', 'Proposed', 'Stalled', 'Delivered', 'Open', 'In progress', 'Enrolled', 'Candidacy', 'Voting', 'Runoff', 'Debate']) {
            expect(all).toContain(w);
        }
    });

    it('maps the kit hues onto the rail tones one to one — the ladder keeps its four rungs, neutral reads mute', () => {
        expect(toneOf('risk')).toBe('risk');
        expect(toneOf('alert')).toBe('alert');
        expect(toneOf('neutral')).toBe('mute');
        expect(toneOf('accent')).toBe('accent');
    });

    it('prints the REF the queue prints', () => {
        expect(refOf('SR-9F4D2E')).toBe('REF-9F4D2E');
        expect(refOf('sr-abc123')).toBe('REF-ABC123');
        expect(refOf('0123456789')).toBe('REF-01234567');
    });

    it('the service glyph is the org\'s icon in its stored colour; the file glyph, uncoloured, when the org has none', () => {
        const types = [
            { id: 1, name: 'Medical Evac', icon: 'fa-kit-medical', color: '#fb7185', isActive: true },
            { id: 2, name: 'Tow', icon: 'fa-truck-ramp-box', color: '   ', isActive: true },
            { id: 3, name: 'Blank', icon: '', color: '#000', isActive: true },
        ];
        expect(serviceGlyph(types, 'Medical Evac')).toEqual({ icon: 'fa-kit-medical', style: { color: '#fb7185' } });
        expect(serviceGlyph(types, 'Tow')).toEqual({ icon: 'fa-truck-ramp-box' });
        expect(serviceGlyph(types, 'Blank')).toEqual({ icon: 'fa-file-invoice' });
        expect(serviceGlyph(types, 'Unknown')).toEqual({ icon: 'fa-file-invoice' });
    });

    it('light mode: the stored colour is fitted for a mark on the ground worn, drawn as stored where it clears; a colour with no hex is left out on light', () => {
        const types = [
            { id: 1, name: 'Medical Evac', icon: 'fa-kit-medical', color: '#38bdf8', isActive: true },
            { id: 2, name: 'Tow', icon: 'fa-truck-ramp-box', color: 'skyblue', isActive: true },
            { id: 3, name: 'Deep', icon: 'fa-anchor', color: '#1f2a44', isActive: true },
        ];
        const sky = fitColourForGround('#38bdf8', 'light', MARK_FLOOR)!;
        expect(sky.adjusted).toBe(true);
        expect(serviceGlyph(types, 'Medical Evac', 'light')).toEqual({ icon: 'fa-kit-medical', style: { color: sky.color } });
        expect(serviceGlyph(types, 'Medical Evac', 'dark')).toEqual({ icon: 'fa-kit-medical', style: { color: '#38bdf8' } });
        // a navy picked on light clears there as stored, and stands under 3:1 on dark: dark lifts it (lib/orgTheme.ts pickedColour)
        const deep = fitColourForGround('#1f2a44', 'dark', MARK_FLOOR)!;
        expect(deep.adjusted).toBe(true);
        expect(serviceGlyph(types, 'Deep', 'dark')).toEqual({ icon: 'fa-anchor', style: { color: deep.color } });
        expect(serviceGlyph(types, 'Deep', 'light')).toEqual({ icon: 'fa-anchor', style: { color: '#1f2a44' } });
        expect(serviceGlyph(types, 'Tow', 'light')).toEqual({ icon: 'fa-truck-ramp-box' });
        expect(serviceGlyph(types, 'Tow', 'dark')).toEqual({ icon: 'fa-truck-ramp-box', style: { color: 'skyblue' } });
    });

    it('an excerpt is one plain line: tags stripped, entities read, whitespace folded, cut at 140 on an ellipsis', () => {
        expect(excerptOf('<p>Hostile <b>interdiction</b>&nbsp;on the&amp;approach.</p><p>Two birds turned back.</p>')).toBe('Hostile interdiction on the&approach. Two birds turned back.');
        expect(excerptOf('  a \n\n b\t c ')).toBe('a b c');
        expect(excerptOf(null)).toBe('');
        const long = 'x'.repeat(200);
        const cut = excerptOf(long);
        expect(cut).toHaveLength(140);
        expect(cut.endsWith('…')).toBe(true);
        expect(excerptOf('y'.repeat(140))).toHaveLength(140);
    });

    it('initials and spans read as the canvas prints them', () => {
        expect(initialsOf('Kael Drexler')).toBe('KD');
        expect(initialsOf('Mira')).toBe('M');
        expect(initialsOf('')).toBe('?');
        expect(spanWord(160 * 60_000)).toBe('2H 40M');
        expect(spanWord(41 * 60_000)).toBe('41M');
    });
});

// =============================================================================

describe('MY ASSIGNED WORK', () => {
    const seedMine = () => {
        h.requests = [
            request({ id: 'SR-LEAD01', assignedMemberIds: [ME, 3], leadResponderId: ME, status: S.InProgress, urgency: U.Critical, createdAt: ago(90), acceptedAt: ago(70) }),
            request({ id: 'SR-CREW02', serviceType: 'Ship Recovery', location: 'Hurston lanes', assignedMemberIds: [ME, 4], leadResponderId: 4, leadResponder: user(4, 'Mira Sovik'), status: S.Accepted, urgency: U.Low, createdAt: ago(20), acceptedAt: ago(5) }),
            request({ id: 'SR-OTHER3', assignedMemberIds: [4], leadResponderId: 4, status: S.Accepted }),
            request({ id: 'SR-DONE04', assignedMemberIds: [ME], leadResponderId: ME, status: S.Success, closedAt: ago(1) }),
            request({ id: 'SR-NONE05', assignedMemberIds: [] }),
        ];
        h.operations = [
            operation({ id: 'op-1', name: 'Nightjar', status: O.Scheduled, participants: [participant(ME)], scheduledStart: '2026-09-21T20:30:00Z', type: OperationType.PvP, locationText: 'Pyro' }),
            operation({ id: 'op-2', name: 'Left it', status: O.Active, participants: [participant(ME, ago(5))] }),
            operation({ id: 'op-3', name: 'Concluded', status: O.Concluded, participants: [participant(ME)] }),
            operation({ id: 'op-4', name: 'Not mine', status: O.Active, participants: [participant(4)] }),
        ];
    };

    it('lists only the viewer\'s rows: crewed active requests, then operations they hold a seat in — and no foot', () => {
        seedMine();
        render(<AssignedWorkWidget size="S" now={NOW} />);
        expect(titles()).toEqual(['Ship Recovery · Hurston lanes', 'Medical Evac · Daymar surface', 'Nightjar']);
        expect(screen.queryByText(/Left it|Concluded|Not mine/)).toBeNull();
        expect(foot()).toBeNull();
    });

    it('the meta names the viewer\'s part — LEAD with the crew count, RESPONDER with the lead\'s name; an op names its type and place', () => {
        seedMine();
        render(<AssignedWorkWidget size="S" now={NOW} />);
        const [crewRow, leadRow, opRow] = rows();
        expect(leadRow).toHaveTextContent('REF-LEAD01 · LEAD · 2 RESPONDERS');
        expect(crewRow).toHaveTextContent('REF-CREW02 · RESPONDER · LEAD MIRA SOVIK');
        expect(opRow).toHaveTextContent('OPERATION · PVP · PYRO');
    });

    it('the rail is the STATUS tone (the registry\'s hue), the chips the pickup clock in words and the 9 word', () => {
        seedMine();
        render(<AssignedWorkWidget size="S" now={NOW} />);
        const [crewRow, leadRow, opRow] = rows();
        // En route is ok in the registry; Accepted is info; the op row is accent.
        expect(rail(leadRow).className).toContain('bg-ok');
        expect(rail(crewRow).className).toContain('bg-info');
        expect(rail(opRow).className).toContain('bg-accent');
        // Critical target is 60 min; it was picked up after 20 — inside, and accepted: no clock chip at all.
        expect(within(leadRow).queryByText('OVERDUE')).toBeNull();
        expect(within(leadRow).queryByText(/LEFT$/)).toBeNull();
        expect(within(leadRow).getByText('En route')).toBeInTheDocument();
        expect(within(crewRow).getByText('Accepted')).toBeInTheDocument();
        expect(within(opRow).getByText('Scheduled')).toBeInTheDocument();
    });

    it('OVERDUE is ALERT — the queue\'s and the detail\'s hue for the same fact; "<n> LEFT" is ok while the clock runs', () => {
        h.requests = [
            request({ id: 'SR-LATE01', assignedMemberIds: [ME], leadResponderId: ME, status: S.Triaged, urgency: U.Critical, createdAt: ago(75) }),
            request({ id: 'SR-FINE02', assignedMemberIds: [ME], leadResponderId: ME, status: S.Triaged, urgency: U.High, createdAt: ago(30) }),
            request({ id: 'SR-TOOK03', assignedMemberIds: [ME], leadResponderId: ME, status: S.Accepted, urgency: U.Critical, createdAt: ago(120), acceptedAt: ago(30) }),
        ];
        render(<AssignedWorkWidget size="S" now={NOW} />);
        const late = rows().find((r) => r.textContent?.includes('REF-LATE01')) as HTMLElement;
        const fine = rows().find((r) => r.textContent?.includes('REF-FINE02')) as HTMLElement;
        const took = rows().find((r) => r.textContent?.includes('REF-TOOK03')) as HTMLElement;
        expect(chip(late, 'OVERDUE').className).toContain('text-alert');
        expect(chip(late, 'OVERDUE').className).not.toContain('text-risk');
        expect(chip(fine, '3H 30M LEFT').className).toContain('text-ok');
        expect(within(fine).queryByText('OVERDUE')).toBeNull();
        // Picked up 90 minutes after filing against a 60-minute target: the late pickup stays a fact, in alert.
        expect(chip(took, 'OVERDUE').className).toContain('text-alert');
        expect(within(took).queryByText(/LEFT$/)).toBeNull();
    });

    it('shows at most five rows whatever the stored size says, and says how many more (review fix: the strip\'s ASSIGNED figure)', () => {
        h.requests = Array.from({ length: 9 }, (_, i) => request({ id: `SR-R${i}`, assignedMemberIds: [ME], leadResponderId: ME, createdAt: ago(i) }));
        for (const size of ['S', 'M', 'L'] as const) {
            const { unmount } = render(<AssignedWorkWidget size={size} now={NOW} />);
            expect(rows()).toHaveLength(5);
            expect(foot()).toBeNull();
            expect(screen.getByTestId('widget-more')).toHaveTextContent(/^4 more assigned to you$/);
            unmount();
        }
        // An operation seat counts too; five or fewer draws no line.
        h.operations = [operation({ id: 'op-9', name: 'Nightjar', status: O.Scheduled, participants: [participant(ME)] })];
        const withOp = render(<AssignedWorkWidget size="S" now={NOW} />);
        expect(screen.getByTestId('widget-more')).toHaveTextContent(/^5 more assigned to you$/);
        withOp.unmount();
        h.operations = [];
        h.requests = h.requests.slice(0, 5);
        render(<AssignedWorkWidget size="S" now={NOW} />);
        expect(rows()).toHaveLength(5);
        expect(screen.queryByTestId('widget-more')).toBeNull();
    });

    it('verify fix: while operations are still being read or could not be read, how many more is a floor, never an exact figure', () => {
        h.permissions = ['operations:view'];
        h.requests = Array.from({ length: 9 }, (_, i) => request({ id: `SR-R${i}`, assignedMemberIds: [ME], leadResponderId: ME, createdAt: ago(i) }));
        // Still being read: the operations half is not held yet.
        h.opsLoaded = false;
        const loading = render(<AssignedWorkWidget size="S" now={NOW} />);
        expect(rows()).toHaveLength(5);
        expect(screen.getByTestId('widget-more')).toHaveTextContent(/^4\+ more assigned to you$/);
        loading.unmount();
        // Could not be read: a floor, beside the unread line.
        h.opsUnavailable = true;
        const failed = render(<AssignedWorkWidget size="S" now={NOW} />);
        expect(screen.getByTestId('widget-more')).toHaveTextContent(/^4\+ more assigned to you$/);
        expect(screen.getByTestId('widget-unread')).toHaveTextContent("Operations couldn't be read.");
        failed.unmount();
        // Landed: the exact figure.
        h.opsUnavailable = false;
        h.opsLoaded = true;
        render(<AssignedWorkWidget size="S" now={NOW} />);
        expect(screen.getByTestId('widget-more')).toHaveTextContent(/^4 more assigned to you$/);
    });

    it('a row opens its record through the navigation hook', () => {
        seedMine();
        render(<AssignedWorkWidget size="S" now={NOW} />);
        const [crewRow, , opRow] = rows();
        fireEvent.click(crewRow);
        expect(h.viewRequestDetails).toHaveBeenCalledTimes(1);
        expect(h.viewRequestDetails.mock.calls[0][0]).toMatchObject({ id: 'SR-CREW02' });
        // dispatch-3: the record goes back to Home.
        expect(h.viewRequestDetails.mock.calls[0][1]).toEqual({ label: 'Home' });
        fireEvent.click(opRow);
        expect(h.viewOperationDetails.mock.calls[0][0]).toMatchObject({ id: 'op-1' });
    });

    it('operations that could not be read: never "nothing assigned", the requests held stay, and Try again reads them', async () => {
        h.permissions = ['operations:view'];
        h.opsUnavailable = true;
        const none = render(<AssignedWorkWidget size="S" now={NOW} />);
        expect(none.container).not.toHaveTextContent('Nothing is assigned to you.');
        expect(screen.getByTestId('widget-unread')).toHaveTextContent("Operations couldn't be read.");
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        expect(h.refreshOperations).toHaveBeenCalledTimes(1);
        none.unmount();
        h.requests = [request({ id: 'SR-HELD01', assignedMemberIds: [ME] })];
        const held = render(<AssignedWorkWidget size="S" now={NOW} />);
        expect(rows()).toHaveLength(1);
        expect(screen.getByTestId('widget-unread')).toBeInTheDocument();
        held.unmount();
        h.requests = [];
        h.opsUnavailable = false;
        h.opsLoaded = false;
        const waiting = render(<AssignedWorkWidget size="S" now={NOW} />);
        expect(waiting.container).not.toHaveTextContent('Nothing is assigned to you.');
    });

    it('with nothing assigned the body is ONE line and nothing else', () => {
        const { container } = render(<AssignedWorkWidget size="S" now={NOW} />);
        expectOneLine(container, 'Nothing is assigned to you.');
    });

    it('the icon is the org\'s own for the service, in the service\'s stored colour; the file glyph, uncoloured, when the org has none', () => {
        h.serviceTypes = [{ id: 1, name: 'Medical Evac', icon: 'fa-kit-medical', color: '#fb7185', isActive: true }];
        h.requests = [
            request({ id: 'SR-MED001', assignedMemberIds: [ME] }),
            request({ id: 'SR-OTH002', serviceType: 'Tow', assignedMemberIds: [ME] }),
        ];
        render(<AssignedWorkWidget size="S" now={NOW} />);
        const med = document.querySelector('i.fa-kit-medical') as HTMLElement;
        const oth = document.querySelector('i.fa-file-invoice') as HTMLElement;
        expect(med).not.toBeNull();
        expect(med.style.color).toBe('rgb(251, 113, 133)');
        expect(oth).not.toBeNull();
        expect(oth.style.color).toBe('');
    });

    it('light mode: on the light ground the icon wears the stored colour fitted for a mark, and follows the body back to dark', async () => {
        h.serviceTypes = [{ id: 1, name: 'Medical Evac', icon: 'fa-kit-medical', color: '#fb7185', isActive: true }];
        h.requests = [request({ id: 'SR-MED001', assignedMemberIds: [ME] })];
        const fitted = fitColourForGround('#fb7185', 'light', MARK_FLOOR)!.color;
        expect(fitted).not.toBe('#fb7185');
        document.body.setAttribute('data-ground', 'light');
        try {
            render(<AssignedWorkWidget size="S" now={NOW} />);
            const med = () => document.querySelector('i.fa-kit-medical') as HTMLElement;
            expect(med().style.color).toBe(rgbOf(fitted));
            document.body.removeAttribute('data-ground');
            await waitFor(() => expect(med().style.color).toBe('rgb(251, 113, 133)'));
            document.body.setAttribute('data-ground', 'light');
            await waitFor(() => expect(med().style.color).toBe(rgbOf(fitted)));
        } finally {
            document.body.removeAttribute('data-ground');
        }
    });
});

// =============================================================================

describe('ON DUTY NOW', () => {
    const seedBoard = () => {
        h.allUsers = [
            user(1, 'Mira Sovik', { avatarUrl: 'https://cdn.example/mira.png' }),
            user(2, 'Tam Vance', { rank: { id: 1, name: 'Flight Lead', iconUrl: '', sortOrder: 1 } }),
            user(3, 'Rook Idris'),
            user(4, 'Cid'),
        ];
        h.shifts = [
            shift({ id: 's3', userId: 3, state: 'tasked', capability: 'Medic' }),
            shift({ id: 's1', userId: 1, state: 'available', capability: 'Pilot' }),
            shift({ id: 's2', userId: 2, state: 'available' }),
            shift({ id: 's4', userId: 4, state: 'lapsed', endsAt: ago(30), endedAt: ago(30), endedReason: 'expired' }),
        ];
        h.onDutyCount = 3;
    };

    it('lists the live shifts joined to the roster, who can go now first: avatar or initials, the name, the role word, the dot with its word', () => {
        seedBoard();
        render(<OnDutyNowWidget size="S" now={NOW} />);
        expect(titles()).toEqual(['Mira Sovik', 'Tam Vance', 'Rook Idris']);
        const [mira, tam, rook] = rows();
        // The role word: the shift's capability, else the member's rank, else nothing.
        expect(mira).toHaveTextContent('Pilot');
        expect(tam).toHaveTextContent('Flight Lead');
        expect(rook).toHaveTextContent('Medic');
        // The dot is a hue; the word beside it (visually hidden) says the state.
        expect(within(mira).getByText('Available')).toBeInTheDocument();
        expect(mira.querySelector('span.bg-ok')).not.toBeNull();
        expect(within(rook).getByText('Tasked')).toBeInTheDocument();
        expect(rook.querySelector('span.bg-warn')).not.toBeNull();
        // Avatar when the member has one; initials otherwise.
        expect(mira.querySelector('img')?.getAttribute('src')).toBe('https://cdn.example/mira.png');
        expect(tam.querySelector('img')).toBeNull();
        expect(tam).toHaveTextContent('TV');
        expect(screen.queryByText('Cid')).toBeNull();
        expect(foot()).toBeNull();
    });

    it('a shift whose clock ran out since the fetch reads lapsed here and is not listed', () => {
        h.allUsers = [user(1, 'Ann'), user(2, 'Bob')];
        h.shifts = [
            shift({ id: 's1', userId: 1, state: 'available' }),
            shift({ id: 's2', userId: 2, state: 'available', endsAt: ago(1) }),
        ];
        h.onDutyCount = 2;
        render(<OnDutyNowWidget size="S" now={NOW} />);
        expect(titles()).toEqual(['Ann']);
    });

    it('drops a shift whose member is not on the roster the viewer holds', () => {
        h.allUsers = [user(1, 'Ann')];
        h.shifts = [shift({ id: 's1', userId: 1, state: 'available' }), shift({ id: 's9', userId: 42, state: 'available' })];
        h.onDutyCount = 2;
        render(<OnDutyNowWidget size="S" now={NOW} />);
        expect(titles()).toEqual(['Ann']);
    });

    it('shows at most five rows', () => {
        h.allUsers = Array.from({ length: 9 }, (_, i) => user(i + 1, `M${i + 1}`));
        h.shifts = h.allUsers.map((u) => shift({ id: `s${u.id}`, userId: u.id, state: 'available' }));
        h.onDutyCount = 9;
        render(<OnDutyNowWidget size="L" now={NOW} />);
        expect(rows()).toHaveLength(5);
    });

    it('mode off is ONE line; shifts stripped with a count above zero keep the count and say the names are not yours; nobody says so', () => {
        seedBoard();
        h.dutyMode = 'off';
        const off = render(<OnDutyNowWidget size="S" now={NOW} />);
        expectOneLine(off.container, 'This org does not run shifts.');
        off.unmount();
        h.dutyMode = 'availability';
        h.shifts = [];
        h.onDutyCount = 4;
        const stripped = render(<OnDutyNowWidget size="S" now={NOW} />);
        expectOneLine(stripped.container, '4 on duty. Names are not yours to see.');
        stripped.unmount();
        h.onDutyCount = 0;
        const nobody = render(<OnDutyNowWidget size="S" now={NOW} />);
        expectOneLine(nobody.container, 'Nobody is on duty.');
    });

    // The person on a row is the member chip. It links to THEIR record (never the roster) when the
    // viewer can open records AND the member is on the roster MembersProvider publishes; otherwise
    // it is their name. The row itself is never a control.
    it('a row\'s person links to their record only when openable and on the roster — otherwise it is their name', () => {
        seedBoard();
        h.permissions = ['user:toggle_duty', 'user:view:roster'];
        // Outside the roster provider (nobody is known): names, no links, no row control.
        const plain = render(<OnDutyNowWidget size="S" now={NOW} />);
        expect(rows().every((r) => r.tagName === 'DIV')).toBe(true);
        expect(plain.container.querySelector('a, button')).toBeNull();
        plain.unmount();
        // Inside it, with Rook missing from the directory (a Client, say): Mira and Tam link, Rook does not.
        const byId = new Map(h.allUsers.filter((u) => u.id !== 3).map((u) => [u.id, u] as const));
        render(
            <MemberChipRosterContext value={{ byId, shiftFor: () => null, shiftsVisible: true, clientRoleId: null, prefs: {} }}>
                <OnDutyNowWidget size="S" now={NOW} />
            </MemberChipRosterContext>,
        );
        const [mira, tam, rook] = rows();
        expect(within(mira).getByRole('link', { name: "Open Mira Sovik's record" })).toHaveAttribute('href', '?view=member-record&member=1');
        expect(within(tam).getByRole('link')).toHaveAttribute('href', '?view=member-record&member=2');
        expect(within(rook).queryByRole('link')).toBeNull();
        expect(rook).toHaveTextContent('Rook Idris');
        fireEvent.click(within(mira).getByRole('link'));
        expect(h.viewMemberProfile).toHaveBeenCalledWith(h.allUsers[0]);
        expect(h.setActiveView).not.toHaveBeenCalled();
    });

    it('a board that could not be read says so, never "nobody is on duty"', () => {
        seedBoard();
        h.shifts = [];
        h.onDutyCount = 0;
        h.dutyUnknown = true;
        const { container } = render(<OnDutyNowWidget size="S" now={NOW} />);
        expectOneLine(container, "Couldn't read duty.");
    });
});

// =============================================================================

describe('LIVE OPERATIONS', () => {
    it('shows Active and Scheduled operations the viewer can see, Active first — clearance and markers gate the rest', () => {
        h.operations = [
            operation({ id: 'sched', name: 'Scheduled one', status: O.Scheduled, createdAt: ago(10) }),
            operation({ id: 'active', name: 'Active one', status: O.Active, createdAt: ago(500), activeStartTime: ago(134), participants: [participant(1), participant(2), participant(3, ago(5))] }),
            operation({ id: 'high', name: 'Above clearance', status: O.Active, clearanceLevel: 3 }),
            operation({ id: 'marked', name: 'Marked', status: O.Active, limitingMarkers: [{ id: 9, name: 'X', code: 'X' }] }),
            operation({ id: 'mine', name: 'Mine, marked', status: O.Active, ownerId: ME, createdAt: ago(600), limitingMarkers: [{ id: 9, name: 'X', code: 'X' }] }),
            operation({ id: 'special', name: 'Special', status: O.Scheduled, isSpecial: true, clearanceLevel: 9 }),
            operation({ id: 'planning', name: 'Planning', status: O.Planning }),
            operation({ id: 'concluded', name: 'Concluded', status: O.Concluded }),
        ];
        render(<OperationsWidget size="S" now={NOW} />);
        expect(titles()).toEqual(['Active one', 'Mine, marked', 'Scheduled one', 'Special']);
        expect(foot()).toBeNull();
    });

    it('the status chip is the kit\'s StatusChip — the registry\'s hue, the word only (no pulse: that is reserved for Live)', () => {
        h.operations = [
            operation({ id: 'active', name: 'Active one', status: O.Active, activeStartTime: ago(10) }),
            operation({ id: 'sched', name: 'Scheduled one', status: O.Scheduled }),
        ];
        render(<OperationsWidget size="S" now={NOW} />);
        const [active, sched] = rows();
        const activeChip = within(active).getByText('Active');
        expect(activeChip).toHaveAttribute('data-status', 'Active');
        expect(activeChip.className).toContain('text-ok');
        expect(activeChip.className).not.toContain('animate-pulse-live');
        const schedChip = within(sched).getByText('Scheduled');
        expect(schedChip).toHaveAttribute('data-status', 'Scheduled');
        expect(schedChip.className).toContain('text-info');
    });

    it('the meta is TYPE · LOCATION · PHASE n OF m when a phase is current, else STARTS IN for a scheduled op', () => {
        h.operations = [
            operation({
                id: 'phased', name: 'Ironshade', status: O.Active, activeStartTime: ago(30), type: OperationType.Mixed, locationText: 'Stanton',
                phases: [phase(3, PhaseStatus.Pending, 2), phase(1, PhaseStatus.Completed, 0), phase(2, PhaseStatus.Active, 1)],
            }),
            operation({ id: 'sched', name: 'Night Shift Patrol', status: O.Scheduled, type: OperationType.PvE, locationText: 'Crusader', scheduledStart: ahead(160), createdAt: ago(1) }),
            operation({ id: 'unset', name: 'Someday', status: O.Scheduled, scheduledStart: undefined, locationText: undefined, createdAt: ago(2) }),
            operation({ id: 'nophase', name: 'Bare active', status: O.Active, activeStartTime: ago(5), createdAt: ago(3), phases: [phase(1, PhaseStatus.Completed, 0)] }),
        ];
        render(<OperationsWidget size="S" now={NOW} />);
        const byName = (name: string) => rows().find((r) => r.textContent?.includes(name)) as HTMLElement;
        expect(byName('Ironshade')).toHaveTextContent('MIXED · STANTON · PHASE 2 OF 3');
        expect(byName('Night Shift Patrol')).toHaveTextContent('PVE · CRUSADER · STARTS IN 2H 40M');
        expect(byName('Someday')).toHaveTextContent('PVE · NOT YET SCHEDULED');
        // An active op with no current phase: type and place; the clock on the right is the elapsed reading.
        expect(byName('Bare active')).toHaveTextContent('PVE · STANTON');
        expect(byName('Bare active')).not.toHaveTextContent('PHASE');
    });

    it('an Active op carries a live elapsed clock that ticks from `now`; a Scheduled op does not', () => {
        h.operations = [
            operation({ id: 'active', name: 'Active one', status: O.Active, activeStartTime: ago(134) }),
            operation({ id: 'sched', name: 'Scheduled one', status: O.Scheduled }),
        ];
        const { rerender } = render(<OperationsWidget size="S" now={NOW} />);
        const [active, sched] = rows();
        expect(within(active).getByTestId('op-clock')).toHaveTextContent('2H 14M');
        expect(within(sched).queryByTestId('op-clock')).toBeNull();
        rerender(<OperationsWidget size="S" now={NOW + 60_000} />);
        expect(within(rows()[0]).getByTestId('op-clock')).toHaveTextContent('2H 15M');
        rerender(<OperationsWidget size="S" now={NOW + 47 * 60_000} />);
        expect(within(rows()[0]).getByTestId('op-clock')).toHaveTextContent('3H 1M');
    });

    it('a Scheduled op the viewer has not answered reads RSVP → and it OPENS the operation; an answered one, and an Active one, do not', () => {
        h.operations = [
            operation({ id: 'unasked', name: 'Not asked', status: O.Scheduled, createdAt: ago(1) }),
            operation({ id: 'pending', name: 'Pending', status: O.Scheduled, participants: [participant(ME, undefined, RSVPStatus.Pending)], createdAt: ago(2) }),
            operation({ id: 'answered', name: 'Answered', status: O.Scheduled, participants: [participant(ME, undefined, RSVPStatus.Accepted)], createdAt: ago(3) }),
            operation({ id: 'declined', name: 'Declined', status: O.Scheduled, participants: [participant(ME, undefined, RSVPStatus.Declined)], createdAt: ago(4) }),
            operation({ id: 'active', name: 'Running', status: O.Active, activeStartTime: ago(5), createdAt: ago(5) }),
        ];
        render(<OperationsWidget size="S" now={NOW} />);
        const byName = (name: string) => rows().find((r) => r.textContent?.includes(name)) as HTMLElement;
        expect(within(byName('Not asked')).getByRole('button', { name: 'RSVP →' })).toBeInTheDocument();
        expect(within(byName('Pending')).getByRole('button', { name: 'RSVP →' })).toBeInTheDocument();
        expect(within(byName('Answered')).queryByRole('button', { name: 'RSVP →' })).toBeNull();
        expect(within(byName('Declined')).queryByRole('button', { name: 'RSVP →' })).toBeNull();
        expect(within(byName('Running')).queryByRole('button', { name: 'RSVP →' })).toBeNull();
        fireEvent.click(within(byName('Not asked')).getByRole('button', { name: 'RSVP →' }));
        expect(h.viewOperationDetails).toHaveBeenCalledTimes(1);
        expect(h.viewOperationDetails.mock.calls[0][0]).toMatchObject({ id: 'unasked' });
    });

    it('the crew is three stacked avatars and +N; a member who left is not counted', () => {
        h.operations = [
            operation({ id: 'op', name: 'Crewed', status: O.Active, activeStartTime: ago(5), participants: [
                participant(1, undefined, undefined, 'https://cdn.example/one.png'), participant(2), participant(3), participant(4), participant(5), participant(6, ago(1)),
            ] }),
            operation({ id: 'solo', name: 'Nobody yet', status: O.Scheduled, createdAt: ago(1) }),
        ];
        render(<OperationsWidget size="S" now={NOW} />);
        const crew = within(rows()[0]).getByTestId('op-crew');
        expect(crew).toHaveAttribute('aria-label', '5 on the crew');
        expect(crew.querySelectorAll('img')).toHaveLength(1);
        expect(crew.children).toHaveLength(4);
        expect(crew).toHaveTextContent('U2U3+2');
        expect(within(rows()[1]).queryByTestId('op-crew')).toBeNull();
    });

    it('operations:manage sees everything; a matching marker set opens a marked op', () => {
        h.operations = [
            operation({ id: 'high', name: 'Above clearance', status: O.Active, clearanceLevel: 3 }),
            operation({ id: 'marked', name: 'Marked', status: O.Active, limitingMarkers: [{ id: 9, name: 'X', code: 'X' }] }),
        ];
        h.permissions = ['operations:manage'];
        const first = render(<OperationsWidget size="S" now={NOW} />);
        expect(titles()).toEqual(['Above clearance', 'Marked']);
        first.unmount();
        h.permissions = [];
        h.currentUser = user(ME, 'Kael', { limitingMarkers: [{ id: 9, name: 'X', code: 'X' }] });
        render(<OperationsWidget size="S" now={NOW} />);
        expect(titles()).toEqual(['Marked']);
    });

    it('could not be read, or not read yet, is never "No operation is scheduled or running."', async () => {
        h.permissions = ['operations:view'];
        h.opsUnavailable = true;
        const failed = render(<OperationsWidget size="S" now={NOW} />);
        expect(failed.container).not.toHaveTextContent('No operation is scheduled or running.');
        expect(screen.getByTestId('widget-unread')).toHaveTextContent("Operations couldn't be read.");
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        expect(h.refreshOperations).toHaveBeenCalledTimes(1);
        failed.unmount();
        h.opsUnavailable = false;
        h.opsLoaded = false;
        const waiting = render(<OperationsWidget size="S" now={NOW} />);
        expect(waiting.container).not.toHaveTextContent('No operation is scheduled or running.');
        waiting.unmount();
        h.opsLoaded = true;
        const none = render(<OperationsWidget size="S" now={NOW} />);
        expectOneLine(none.container, 'No operation is scheduled or running.');
    });

    it('a refresh that fails over the rows on hand keeps them, with the refresh line and Try again', async () => {
        h.permissions = ['operations:view'];
        h.operations = [operation({ id: 'op-1', name: 'Nightjar', status: O.Active })];
        h.opsUnavailable = true;
        const view = render(<OperationsWidget size="S" now={NOW} />);
        expect(titles()).toEqual(['Nightjar']);
        expect(view.container).not.toHaveTextContent("Operations couldn't be read.");
        const line = screen.getByTestId('widget-unread');
        expect(line).toHaveTextContent("Couldn't refresh.");
        await act(async () => { fireEvent.click(within(line).getByRole('button', { name: 'Try again' })); });
        expect(h.refreshOperations).toHaveBeenCalled();
    });

    it("Rides the Operations switch in the registry, as Intelligence does: off, it is the tray's switched-off group and the page draws none of it", () => {
        const ctx = (perms: string[], features: Record<string, unknown>) => ({ hasPermission: (p: string) => perms.includes(p), features } as never);
        expect(HOME_WIDGETS.operations.feature).toBe('operations');
        expect(widgetAvailability(HOME_WIDGETS.operations, ctx(['operations:view'], { operations: { enabled: false } }))).toBe('feature');
        expect(widgetAvailability(HOME_WIDGETS.intel, ctx(['intel:view'], { intel: { enabled: false } }))).toBe('feature');
        expect(widgetAvailability(HOME_WIDGETS.operations, ctx(['operations:view'], {}))).toBe('ok');
        expect(widgetAvailability(HOME_WIDGETS.operations, ctx([], {}))).toBe('permission');
        // The widget no longer says it is switched off itself: the registry keeps it off the page.
        h.permissions = ['operations:view'];
        h.orgMeta = { features: { operations: { enabled: false } } };
        h.operations = [];
        const view = render(<OperationsWidget size="S" now={NOW} />);
        expect(view.container).not.toHaveTextContent('Operations is switched off.');
    });

    it('shows at most five rows; ONE line when nothing runs; the name opens the operation', () => {
        h.operations = Array.from({ length: 9 }, (_, i) => operation({ id: `op${i}`, name: `Op ${i}`, status: O.Scheduled, createdAt: ago(i) }));
        const many = render(<OperationsWidget size="S" now={NOW} />);
        expect(rows()).toHaveLength(5);
        many.unmount();
        h.operations = [];
        const none = render(<OperationsWidget size="S" now={NOW} />);
        expectOneLine(none.container, 'No operation is scheduled or running.');
        none.unmount();
        h.operations = [operation({ id: 'op-1', name: 'Nightjar' })];
        render(<OperationsWidget size="S" now={NOW} />);
        fireEvent.click(within(rows()[0]).getByTestId('op-open'));
        expect(h.viewOperationDetails.mock.calls[0][0]).toMatchObject({ id: 'op-1' });
    });
});

// =============================================================================

// "The queue is clear." only over a read of the requests that answered and a window that is whole.
describe('OPEN QUEUE says clear only when the read says so', () => {
    it('before the requests answer: no "clear", the wait, and the widget asks once; landed whole: clear', async () => {
        h.requestsMeta = null;
        let land: () => void = () => undefined;
        h.refreshRequests.mockImplementation(() => new Promise<undefined>((done) => { land = () => done(undefined); }));
        const view = render(<OpenQueueWidget size="S" now={NOW} />);
        expect(view.container).not.toHaveTextContent('The queue is clear.');
        expect(await screen.findByRole('status', { name: 'Reading the queue' })).toBeInTheDocument();
        expect(h.refreshRequests).toHaveBeenCalledTimes(1);
        h.requestsMeta = { cap: 500, returned: 3, saturated: false, oldestIncludedAt: null, oldestIncludedId: null };
        await act(async () => { land(); });
        view.rerender(<OpenQueueWidget size="S" now={NOW} />);
        expectOneLine(view.container, 'The queue is clear.');
        expect(h.refreshRequests).toHaveBeenCalledTimes(1);
    });

    it('a read that landed nothing: the unavailable line with Try again, which reads again', async () => {
        h.requestsMeta = null;
        h.refreshRequests.mockRejectedValue(new Error('HTTP 502'));
        const view = render(<OpenQueueWidget size="S" now={NOW} />);
        await act(async () => undefined);
        expect(view.container).not.toHaveTextContent('The queue is clear.');
        const unread = screen.getByTestId('widget-unread');
        expect(unread).toHaveTextContent("The queue couldn't be read.");
        fireEvent.click(within(unread).getByRole('button', { name: 'Try again' }));
        expect(h.refreshRequests).toHaveBeenCalledTimes(2);
    });

    it('Try again that lands: focus goes to the widget\'s heading, never to the body', async () => {
        h.requestsMeta = null;
        h.refreshRequests.mockRejectedValue(new Error('HTTP 502'));
        const framed = () => <section data-widget="open_queue" aria-label="OPEN QUEUE"><h2>OPEN QUEUE</h2><OpenQueueWidget size="S" now={NOW} /></section>;
        const view = render(framed());
        await act(async () => undefined);
        const again = within(screen.getByTestId('widget-unread')).getByRole('button', { name: 'Try again' });
        again.focus();
        h.refreshRequests.mockResolvedValue(undefined);
        await act(async () => { fireEvent.click(again); });
        h.requestsMeta = { cap: 500, returned: 3, saturated: false, oldestIncludedAt: null, oldestIncludedId: null };
        await act(async () => { view.rerender(framed()); });
        expect(screen.queryByTestId('widget-unread')).toBeNull();
        expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'OPEN QUEUE' }));
    });

    it('An ask a newer read overtook resolves with nothing landed: the wait stays, never the unread line', async () => {
        h.requestsMeta = null;
        h.refreshRequests.mockImplementation(async () => undefined);
        const view = render(<OpenQueueWidget size="S" now={NOW} />);
        await act(async () => undefined);
        expect(h.refreshRequests).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('widget-unread')).toBeNull();
        expect(await screen.findByRole('status', { name: 'Reading the queue' })).toBeInTheDocument();
        expect(view.container).not.toHaveTextContent("The queue couldn't be read.");
    });

    it('overtaken, then the newer read failed elsewhere; past the bound, the unread line with Try again; a window that lands draws as before', async () => {
        vi.useFakeTimers();
        try {
            h.requestsMeta = null;
            h.refreshRequests.mockImplementation(async () => undefined);
            const view = render(<OpenQueueWidget size="S" now={NOW} />);
            await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_QUEUE_READ_BOUND_MS - 1); });
            expect(screen.getByRole('status', { name: 'Reading the queue' })).toBeInTheDocument();
            await act(async () => { await vi.advanceTimersByTimeAsync(1); });
            const unread = screen.getByTestId('widget-unread');
            expect(unread).toHaveTextContent("The queue couldn't be read.");
            expect(screen.queryByRole('status', { name: 'Reading the queue' })).toBeNull();
            fireEvent.click(within(unread).getByRole('button', { name: 'Try again' }));
            expect(h.refreshRequests).toHaveBeenCalledTimes(2);
            // The wait draws after the kit's delay (a wait under it draws nothing).
            await act(async () => { await vi.advanceTimersByTimeAsync(SKELETON_DELAY_MS); });
            expect(screen.getByRole('status', { name: 'Reading the queue' })).toBeInTheDocument();
            // The window lands inside the bound: the list as before, and the bound never fires over it.
            h.requests = [request({ id: 'SR-OPEN01', status: S.Submitted, urgency: U.Medium, createdAt: ago(5) })];
            h.requestsMeta = { cap: 500, returned: 1, saturated: false, oldestIncludedAt: null, oldestIncludedId: null };
            view.rerender(<OpenQueueWidget size="S" now={NOW} />);
            await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_QUEUE_READ_BOUND_MS * 2); });
            expect(screen.getAllByTestId('widget-row')).toHaveLength(1);
            expect(screen.queryByTestId('widget-unread')).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('An ask that failed (told through onFailed, never a rejection) says the queue could not be read, with Try again', async () => {
        h.requestsMeta = null;
        h.refreshRequests.mockImplementation((async (opts?: { onFailed?: () => void }) => { opts?.onFailed?.(); }) as never);
        render(<OpenQueueWidget size="S" now={NOW} />);
        await act(async () => undefined);
        const unread = screen.getByTestId('widget-unread');
        expect(unread).toHaveTextContent("The queue couldn't be read.");
        fireEvent.click(within(unread).getByRole('button', { name: 'Try again' }));
        expect(h.refreshRequests).toHaveBeenCalledTimes(2);
    });

    it('a cut window with no open row shown is never "clear"', () => {
        h.requestsMeta = { cap: 500, returned: 500, saturated: true, oldestIncludedAt: '2026-11-01T00:00:00Z', oldestIncludedId: 'x' };
        const view = render(<OpenQueueWidget size="S" now={NOW} />);
        expect(view.container).not.toHaveTextContent('The queue is clear.');
        expectOneLine(view.container, 'None open in the latest 500 requests.');
        expect(h.refreshRequests).not.toHaveBeenCalled();
    });
});

describe('OPEN QUEUE', () => {
    it('lists the open rows, critical first then newest, with the crew count, the pickup clock (ALERT) and the status word', () => {
        h.serviceTypes = [{ id: 1, name: 'Medical Evac', icon: 'fa-kit-medical', color: '#fb7185', isActive: true }];
        h.requests = [
            request({ id: 'SR-OLD001', status: S.Submitted, urgency: U.Medium, createdAt: ago(60) }),
            request({ id: 'SR-CRIT02', status: S.Triaged, urgency: U.Critical, createdAt: ago(90), assignedMemberIds: [1, 2] }),
            request({ id: 'SR-NEW003', status: S.Accepted, urgency: U.Low, createdAt: ago(3), assignedMemberIds: [1] }),
            request({ id: 'SR-Q00004', status: S.Submitted, queuedReason: 'no_units', urgency: U.High, createdAt: ago(30) }),
            request({ id: 'SR-DONE05', status: S.Success, urgency: U.Critical, createdAt: ago(5) }),
            request({ id: 'SR-STOP06', status: S.Cancelled, urgency: U.Critical, createdAt: ago(5) }),
        ];
        render(<OpenQueueWidget size="S" now={NOW} />);
        const ids = rows().map((r) => r.textContent?.match(/REF-\w{6}/)?.[0]);
        expect(ids).toEqual(['REF-CRIT02', 'REF-NEW003', 'REF-Q00004', 'REF-OLD001']);
        const [crit, fresh, queued, old] = rows();
        expect(crit).toHaveTextContent('REF-CRIT02 · CRITICAL · FILED 2H AGO · 2 CREW');
        expect(chip(crit, 'OVERDUE').className).toContain('text-alert');
        expect(chip(crit, 'OVERDUE').className).not.toContain('text-risk');
        expect(within(crit).getByText('Triaged')).toBeInTheDocument();
        expect(rail(crit).className).toContain('bg-risk');
        expect((crit.querySelector('i.fa-kit-medical') as HTMLElement).style.color).toBe('rgb(251, 113, 133)');
        expect(fresh).toHaveTextContent('1 CREW');
        expect(within(fresh).queryByText('OVERDUE')).toBeNull();
        expect(within(queued).getByText('Queued')).toBeInTheDocument();
        expect(old).toHaveTextContent('NO CREW');
        expect(within(old).getByText('Needs triage')).toBeInTheDocument();
        expect(foot()).toBeNull();
    });

    it('light mode: on the light ground a row\'s service icon wears the stored colour fitted for a mark', () => {
        h.serviceTypes = [{ id: 1, name: 'Medical Evac', icon: 'fa-kit-medical', color: '#fb7185', isActive: true }];
        h.requests = [request({ id: 'SR-CRIT02', status: S.Triaged, urgency: U.Critical, createdAt: ago(90) })];
        document.body.setAttribute('data-ground', 'light');
        try {
            render(<OpenQueueWidget size="S" now={NOW} />);
            const [crit] = rows();
            expect((crit.querySelector('i.fa-kit-medical') as HTMLElement).style.color).toBe(rgbOf(fitColourForGround('#fb7185', 'light', MARK_FLOOR)!.color));
        } finally {
            document.body.removeAttribute('data-ground');
        }
    });

    it('review fix: past five rows it says how many more are open: the held count while whole, the server\'s over a cut window, a floor before it counted', () => {
        const META = { cap: 500, returned: 9, saturated: false, oldestIncludedAt: null, oldestIncludedId: null };
        const counts = (open: number): RequestCounts => ({ open, needs_triage: 0, accepted: 0, en_route: 0, queued: 0, closed_today: 0, all: open });
        h.requests = [
            ...Array.from({ length: 9 }, (_, i) => request({ id: `SR-R${i}`, status: S.Submitted, createdAt: ago(i) })),
            request({ id: 'SR-DONE9', status: S.Success, createdAt: ago(1) }),
        ];
        // The window is whole: the rows' own count (nine open, the closed one not counted), whatever the server said.
        h.requestsMeta = META;
        h.requestCounts = counts(500);
        const whole = render(<OpenQueueWidget size="S" now={NOW} />);
        expect(rows()).toHaveLength(5);
        expect(screen.getByTestId('widget-more')).toHaveTextContent(/^4 more open$/);
        expect(h.watchRequestCounts).toHaveBeenCalledTimes(1);
        whole.unmount();
        // A cut window: the server's head count (the strip's OPEN QUEUE figure before the Bridge).
        h.requestsMeta = { ...META, returned: 500, saturated: true };
        h.requestCounts = counts(40);
        const cut = render(<OpenQueueWidget size="S" now={NOW} />);
        expect(screen.getByTestId('widget-more')).toHaveTextContent(/^35 more open$/);
        cut.unmount();
        // A cut window the server has not counted: what is held past the five, as a floor.
        h.requestCounts = null;
        const uncounted = render(<OpenQueueWidget size="S" now={NOW} />);
        expect(screen.getByTestId('widget-more')).toHaveTextContent(/^4\+ more open$/);
        uncounted.unmount();
        // Five open or fewer, whole: no line.
        h.requestsMeta = META;
        h.requests = h.requests.slice(0, 5);
        render(<OpenQueueWidget size="S" now={NOW} />);
        expect(screen.queryByTestId('widget-more')).toBeNull();
    });

    it('shows at most five rows; a clear queue is ONE line; a row opens the request', () => {
        h.requests = Array.from({ length: 9 }, (_, i) => request({ id: `SR-R${i}`, createdAt: ago(i) }));
        const many = render(<OpenQueueWidget size="L" now={NOW} />);
        expect(rows()).toHaveLength(5);
        many.unmount();
        h.requests = [];
        const clear = render(<OpenQueueWidget size="S" now={NOW} />);
        expectOneLine(clear.container, 'The queue is clear.');
        clear.unmount();
        h.requests = [request({ id: 'SR-ONE001' })];
        render(<OpenQueueWidget size="S" now={NOW} />);
        fireEvent.click(rows()[0]);
        expect(h.viewRequestDetails.mock.calls[0][0]).toMatchObject({ id: 'SR-ONE001' });
        expect(h.viewRequestDetails.mock.calls[0][1]).toEqual({ label: 'Home' });
    });
});

// =============================================================================

describe('INTEL & CAUTIONS', () => {
    // Two reads of Intelligence's own (the server's gate), never the v15 slices.
    const bulletinRow = (over: Record<string, unknown> & { id: string; title: string }) => ({
        body: '', severity: 'watch', threatLevel: 'Low', location: null, level: 0, markers: [], durationMinutes: 60, expiresAt: ahead(60),
        filedAt: null, live: true, renewals: 0, renewalsUnsighted: 0, lastRenewedAt: null, subject: null, author: null, own: false,
        sharedWithAllies: false, fromAlly: null, createdAt: ago(5), ...over,
    });
    const advisoryRow = (over: Record<string, unknown> & { id: string; handle: string }) => ({
        subject: { id: `5ab1ec70-0000-4000-8000-00000000000${over.id.slice(-1)}`, kind: 'person', handle: over.handle }, severity: 'caution',
        instruction: null, reason: 'SECRET REASON', note: 'SECRET NOTE', open: true, level: 0, markers: [], foreign: false, issuedBy: null,
        sourceLabel: null, createdAt: ago(60), reviewDueAt: null, closedAt: null, closedReason: null, closedBy: null, own: false, ...over,
    });
    const answer = async () => { await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); }); };

    it('reads the live bulletins and the open advisories; bulletins first, then advisories, the subject through the SubjectChip', async () => {
        h.intelReads.bulletins = () => ({ intelBulletins: [bulletinRow({ id: 'b1', title: 'Pirates at Yela', severity: 'hostile', body: '<p>Hostile interdiction on the <b>Stanton-L1</b> approach.</p>' })] });
        h.intelReads.advisories = () => ({ intelAdvisories: [advisoryRow({ id: 'a1', handle: 'BadActor', severity: 'high', instruction: 'Do not engage single-ship.' })] });
        render(<IntelWidget size="S" now={NOW} />);
        await answer();
        expect(h.govReads).toEqual(expect.arrayContaining(['intel_bulletins&state=live', 'intel_advisories&state=open']));
        // The server's own rule, not a copy of the string: asking for a size it refuses left this widget unread for everyone.
        for (const read of h.govReads.filter((r: string) => r.startsWith('intel_'))) expect(parseIntelPageSize(new URLSearchParams(read).get('limit') ?? undefined)).not.toBeNull();
        const [yela, bad] = rows();
        expect(within(yela).getByTestId('intel-target')).toHaveTextContent('Pirates at Yela');
        expect(within(yela).getByTestId('intel-word')).toHaveTextContent('Hostile');
        expect(within(yela).getByTestId('intel-word').className).toContain('text-risk');
        expect(within(yela).getByTestId('intel-summary')).toHaveTextContent('Hostile interdiction on the Stanton-L1 approach.');
        expect(yela.querySelector('b')).toBeNull();
        // The advisory's subject is the kit chip (drawn inside the row, never a second link), its word the severity.
        expect(bad.querySelector('[data-subject-chip]')).not.toBeNull();
        expect(within(bad).getByTestId('intel-target')).toHaveTextContent('BadActor');
        expect(within(bad).queryByRole('link')).toBeNull();
        expect(within(bad).getByTestId('intel-word')).toHaveTextContent('High');
        expect(rail(bad).className).toContain('bg-risk');
        expect(within(bad).getByTestId('intel-summary')).toHaveTextContent(/^Do not engage single-ship.$/);
        expect(foot()).toBeNull();
    });

    it("an advisory's reason and notes are never on the widget", async () => {
        h.intelReads.advisories = () => ({ intelAdvisories: [advisoryRow({ id: 'a1', handle: 'Lurker', reason: 'Kidnapping ring', note: 'Seen in a Cutlass' })] });
        render(<IntelWidget size="S" now={NOW} />);
        await answer();
        expect(within(rows()[0]).getByTestId('intel-summary')).toHaveTextContent(/^ADVISORY$/);
        for (const secret of ['Kidnapping', 'Cutlass']) expect(screen.queryByText(new RegExp(secret))).toBeNull();
    });

    it('a bulletin row opens the Bulletins page; an advisory row opens its subject', async () => {
        h.intelReads.bulletins = () => ({ intelBulletins: [bulletinRow({ id: 'b1', title: 'Pirates at Yela' })] });
        h.intelReads.advisories = () => ({ intelAdvisories: [advisoryRow({ id: 'a1', handle: 'BadActor' })] });
        render(<IntelWidget size="S" now={NOW} />);
        await answer();
        fireEvent.click(rows()[0]);
        expect(h.openIntel).toHaveBeenCalledWith('bulletins');
        fireEvent.click(rows()[1]);
        expect(h.openIntel).toHaveBeenCalledWith('index', { subject: '5ab1ec70-0000-4000-8000-000000000001' });
    });

    it('a read that failed says so in its own line, never "quiet"; the other read still draws', async () => {
        h.intelReads.bulletins = () => { throw Object.assign(new Error('down'), { status: 500 }); };
        h.intelReads.advisories = () => ({ intelAdvisories: [advisoryRow({ id: 'a1', handle: 'BadActor' })] });
        render(<IntelWidget size="S" now={NOW} />);
        await answer();
        expect(rows()).toHaveLength(1);
        expect(screen.getByTestId('intel-unread')).toHaveTextContent('Couldn’t read the live bulletins.');
        expect(screen.queryByText('The intel net is quiet.')).toBeNull();
    });

    it('shows at most five rows, and ONE line when both reads answered with nothing', async () => {
        h.intelReads.advisories = () => ({ intelAdvisories: Array.from({ length: 9 }, (_, i) => advisoryRow({ id: `a${i}`, handle: `T${i}` })) });
        const many = render(<IntelWidget size="L" now={NOW} />);
        await answer();
        expect(rows()).toHaveLength(5);
        many.unmount();
        h.intelReads.advisories = () => ({ intelAdvisories: [] });
        const quiet = render(<IntelWidget size="S" now={NOW} />);
        await answer();
        expectOneLine(quiet.container, 'The intel net is quiet.');
    });

    it('rides the Intelligence switch and intel:view alone (a filer reads none of it)', () => {
        const ctx = (perms: string[], features: Record<string, unknown>) => ({ hasPermission: (p: string) => perms.includes(p), features } as never);
        expect(widgetAvailability(HOME_WIDGETS.intel, ctx(['intel:view'], {}))).toBe('ok');
        expect(widgetAvailability(HOME_WIDGETS.intel, ctx(['intel:create'], {}))).toBe('permission');
        expect(widgetAvailability(HOME_WIDGETS.intel, ctx(['intel:view'], { intel: { enabled: false } }))).toBe('feature');
    });
});

// =============================================================================

/** `people_needs_you` as the server answers it: `interviews` of the viewer's own (every other band empty). */
function needsAnswer(interviews: Array<Record<string, unknown>> = []) {
    const band = (rows: unknown[]) => ({ rows, meta: null, more: false });
    return { peopleNeedsYou: { owed: band([]), interviews: band(interviews), owned: null, unclaimed: null, month: null } };
}

describe('PEOPLE OPS', () => {
    const interview = (id: string) => ({ id, withheld: false, applicationId: `c-${id}`, candidateName: `Cand ${id}`, scheduledAt: new Date(NOW + 86_400_000).toISOString(), completedAt: null, status: 'Scheduled', templateId: null, interviewerId: 5, panelIds: [] });

    it('your count first (it opens Needs you), then the openings (each opens Openings)', async () => {
        h.peopleReads = {
            needs: () => needsAnswer([interview('i1'), interview('i2')]),
            openings: () => ({ peopleOpenings: [{ id: 'v1', title: 'Medic', department: 'Medical' }, { id: 'v2', title: 'Pilot', department: '' }], peopleOpeningsMeta: null, peopleOpeningsAudience: 'member' }),
        };
        render(<PeopleOpsWidget size="S" now={NOW} />);
        await waitFor(() => expect(titles()).toEqual(['2 waiting on you', 'Medic', 'Pilot']));
        const [count, medic, pilot] = rows();
        expect(medic).toHaveTextContent('OPENING · MEDICAL');
        expect(pilot).toHaveTextContent('OPENING');
        fireEvent.click(count);
        expect(h.openPeopleOps).toHaveBeenCalledWith('needs-you');
        fireEvent.click(medic);
        expect(h.openPeopleOps).toHaveBeenLastCalledWith('openings');
    });

    it('a read that failed is one line saying so, never a zero or "nothing waits"', async () => {
        h.peopleReads = { needs: () => { throw new Error('down'); }, openings: () => ({ peopleOpenings: [] }) };
        render(<PeopleOpsWidget size="S" now={NOW} />);
        await waitFor(() => expect(titles()).toEqual(['Couldn\'t read People Ops. Try again.']));
        expect(screen.queryByText(/Nothing in People Ops/)).toBeNull();
    });

    it('rides the People Ops switch and hr:view', () => {
        const ctx = (perms: string[], features: Record<string, unknown>) => ({ hasPermission: (p: string) => perms.includes(p), features } as never);
        expect(HOME_WIDGETS.recruitment.title).toBe('PEOPLE OPS');
        expect(widgetAvailability(HOME_WIDGETS.recruitment, ctx(['hr:view'], {}))).toBe('ok');
        expect(widgetAvailability(HOME_WIDGETS.recruitment, ctx([], {}))).toBe('permission');
        expect(widgetAvailability(HOME_WIDGETS.recruitment, ctx(['hr:view'], { hr: { enabled: false } }))).toBe('feature');
    });
});

// MARKETPLACE: tests/marketplaceWidget.test.tsx.

// =============================================================================

describe('GOVERNMENT: the citizen strip', () => {
    const META = { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null };
    const ORDER = {
        id: 'aaaaaaaa-0000-4000-8000-000000000001', number: 'EO-3', title: 'Medical kit back within 48 hours', status: 'active',
        effectiveAt: '2026-09-17T00:00:00Z', expiresAt: null, issuedAt: '2026-09-17T00:00:00Z', revokedAt: null, createdAt: '2026-09-17T00:00:00Z',
        issuer: null, issuerOffice: null, appliesToAll: false, appliesTo: [{ unitId: 10, label: 'Medical' }],
    };
    const citizen = (over: Record<string, unknown> = {}) => ({
        needsMe: { state: 'ok', data: [] },
        changedForMe: { state: 'ok', data: { rows: [], meta: META } },
        decided: { state: 'ok', data: [] },
        ...over,
    });
    const full = () => citizen({
        needsMe: { state: 'ok', data: [
            { kind: 'election', id: 12, title: 'Treasurer by-election', closesAt: new Date(NOW + 2 * 86_400_000).toISOString() },
            { kind: 'bill', id: 4, title: 'Hangar Bill', closesAt: null },
        ] },
        changedForMe: { state: 'ok', data: { rows: [ORDER, { ...ORDER, id: 'aaaaaaaa-0000-4000-8000-000000000002', title: 'Second order' }], meta: { ...META, returned: 2 } } },
        decided: { state: 'ok', data: [
            { kind: 'bill', id: 9, title: 'Salvage Levy Act', outcome: 'Passed', at: '2026-09-04T00:00:00Z' },
            { kind: 'motion', id: 3, title: 'Older', outcome: 'Failed', at: '2026-09-01T00:00:00Z' },
        ] },
    });
    beforeEach(() => { h.govReads = []; h.openGovernment.mockReset(); h.refreshGovernment.mockClear(); });
    // The wait is the kit's skeleton (bars, no words): the strip has landed once it draws words and the wait is gone.
    const landed = (container: HTMLElement) => waitFor(() => {
        expect(container.querySelector('[data-skeleton-rows]')).toBeNull();
        expect(container.textContent).not.toBe('');
    });
    const strip = async (answer: unknown) => {
        h.govCitizen = answer;
        const out = render(<GovernmentWidget size="S" now={NOW} />);
        await landed(out.container);
        return out;
    };

    it('three lines, never more: what needs me (Vote, the soonest, and how many more), what changed for me (Read it), what was decided', async () => {
        await strip(full());
        expect(document.querySelectorAll('[data-testid^="gov-strip-"]')).toHaveLength(3);
        const needs = screen.getByTestId('gov-strip-needs');
        expect(needs).toHaveTextContent("You haven't voted in the Treasurer by-election");
        // A meta line: no full stop.
        expect(needs).toHaveTextContent('Closes in 2 days · 1 more vote waiting');
        expect(needs).not.toHaveTextContent('days.');
        expect(within(needs).getByText('Vote').className).toContain('bg-accent');
        expect(rail(needs).className).toContain('bg-warn');
        const changed = screen.getByTestId('gov-strip-changed');
        expect(changed).toHaveTextContent('A new order applies to your unit');
        expect(changed).toHaveTextContent('Medical kit back within 48 hours · issued d(2026-09-17T00:00:00Z) · 1 more order');
        expect(changed).not.toHaveTextContent('waiting');
        expect(within(changed).getByText('Read it')).toBeInTheDocument();
        const decided = screen.getByTestId('gov-strip-decided');
        expect(decided).toHaveTextContent('Salvage Levy Act passed');
        expect(decided).not.toHaveTextContent('Older');
        // It reads the strict strip; a member who may not vote never asks for the government bundle.
        expect(h.govReads).toEqual(['gov_citizen']);
        expect(h.refreshGovernment).not.toHaveBeenCalled();
        // The titles and metas wrap to two lines rather than cutting their noun.
        expect(needs.querySelector('.line-clamp-2')).not.toBeNull();
        expect(needs.querySelector('.truncate')).toBeNull();
    });

    it('The vote handed up to Tonight is the soonest still open; one that closed before the read reloads hides no later one', async () => {
        const report = vi.fn();
        h.govCitizen = citizen({ needsMe: { state: 'ok', data: [
            { kind: 'election', id: 12, title: 'Closed already', closesAt: new Date(NOW - 60_000).toISOString() },
            { kind: 'bill', id: 4, title: 'Hangar Bill', closesAt: null },
            { kind: 'bill', id: 5, title: 'Salvage Bill', closesAt: new Date(NOW + 2 * 3_600_000).toISOString() },
        ] } });
        const out = render(<TonightVoteContext value={report}><GovernmentWidget size="S" now={NOW} /></TonightVoteContext>);
        await landed(out.container);
        await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'bill-5', title: 'Salvage Bill' })));
    });

    it('The strip holds no watch on the government bundle, whoever reads it (the bell holds its own)', async () => {
        const w = countingWatch();
        h.govCitizen = full();
        h.permissions = ['gov:view', 'gov:participate'];
        const voter = render(<SubsetWatchContext value={w.watch}><GovernmentWidget size="S" now={NOW} /></SubsetWatchContext>);
        await landed(voter.container);
        expect(w.held('government')).toBe(0);
        voter.unmount();
    });

    it('A member who may vote: no bundle is asked, and the strip hands its owed votes up to the bell as they land', async () => {
        h.permissions = ['gov:view', 'gov:participate'];
        const hand = vi.fn();
        h.govCitizen = full();
        const out = render(<OwedVotesHandContext value={hand}><GovernmentWidget size="S" now={NOW} /></OwedVotesHandContext>);
        await landed(out.container);
        expect(h.refreshGovernment).not.toHaveBeenCalled();
        expect(h.govReads).toEqual(['gov_citizen']);
        // Handed up in an effect, after the words are drawn: waited for, never assumed to have run by then.
        await vi.waitFor(() => expect(hand).toHaveBeenCalledTimes(1));
        expect(hand).toHaveBeenLastCalledWith(full().needsMe.data);
        out.unmount();
        // A needs-me line that failed vouches for nothing: null, never an empty list.
        hand.mockClear();
        h.govCitizen = citizen({ needsMe: { state: 'unavailable' } });
        const failed = render(<OwedVotesHandContext value={hand}><GovernmentWidget size="S" now={NOW} /></OwedVotesHandContext>);
        await landed(failed.container);
        await vi.waitFor(() => expect(hand).toHaveBeenCalled());
        expect(hand).toHaveBeenLastCalledWith(null);
        expect(hand).not.toHaveBeenCalledWith([]);
        failed.unmount();
        // A read that failed whole vouches for nothing either: null (an earlier opening's list never stands in for it).
        hand.mockClear();
        h.govCitizen = 'fail';
        const down = render(<OwedVotesHandContext value={hand}><GovernmentWidget size="S" now={NOW} /></OwedVotesHandContext>);
        await vi.waitFor(() => expect(hand).toHaveBeenCalled());
        expect(hand).toHaveBeenLastCalledWith(null);
        down.unmount();
    });

    it('orders past the window it read say "24+ more", never a count it cannot vouch for', async () => {
        const rows = Array.from({ length: 25 }, (_, i) => ({ ...ORDER, id: `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}` }));
        await strip(citizen({ changedForMe: { state: 'ok', data: { rows, meta: { ...META, returned: 25, saturated: true } } } }));
        expect(screen.getByTestId('gov-strip-changed')).toHaveTextContent('24+ more orders');
    });

    it('each line opens its record: the election\'s booth, the order, the decided bill on the statute book', async () => {
        await strip(full());
        fireEvent.click(screen.getByTestId('gov-strip-needs'));
        expect(h.openGovernment).toHaveBeenLastCalledWith('elections', { kind: 'election', id: '12' });
        fireEvent.click(screen.getByTestId('gov-strip-changed'));
        expect(h.openGovernment).toHaveBeenLastCalledWith('orders', { kind: 'order', id: ORDER.id });
        fireEvent.click(screen.getByTestId('gov-strip-decided'));
        expect(h.openGovernment).toHaveBeenLastCalledWith('statute', { kind: 'bill', id: '9' });
    });

    it('a line with nothing to say is left out; a line whose read failed says so in its place, never as nothing', async () => {
        await strip(citizen({ needsMe: { state: 'unavailable' }, decided: { state: 'ok', data: [{ kind: 'order', id: ORDER.id, title: 'EO', outcome: 'Revoked', at: '2026-09-02T00:00:00Z' }] } }));
        expect(screen.getByTestId('gov-strip-needs-unavailable')).toHaveTextContent("Couldn't check the votes you owe.");
        expect(screen.queryByTestId('gov-strip-changed')).toBeNull();
        expect(screen.getByTestId('gov-strip-decided')).toHaveTextContent('EO revoked');
        // A failed line is not a control.
        expect(screen.getByTestId('gov-strip-needs-unavailable').tagName).not.toBe('BUTTON');
    });

    it('a read that failed whole is ONE line with Try again, which reads again', async () => {
        await strip('fail');
        expect(screen.getByTestId('gov-strip-failed')).toHaveTextContent("Government couldn't be read just now.");
        expect(document.querySelectorAll('[data-testid="gov-strip-needs"]')).toHaveLength(0);
        h.govCitizen = full();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByTestId('gov-strip-needs')).toBeInTheDocument();
        expect(h.govReads).toEqual(['gov_citizen', 'gov_citizen']);
    });

    // The court's work on me leads line 1 (a hearing has a clock), the rest of both counted; a failed court read says so
    // in its own line, never as nothing owed.
    it("the court's work leads what needs me, opening its case; the votes still waiting are counted", async () => {
        const CASE = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
        await strip({ ...full(), justice: { state: 'ok', data: [{ kind: 'answer', caseId: CASE, ref: '2026-04', dueAt: new Date(NOW + 3 * 86_400_000).toISOString() }] } });
        expect(document.querySelectorAll('[data-testid^="gov-strip-"]')).toHaveLength(3);
        const court = screen.getByTestId('gov-strip-court');
        expect(court).toHaveTextContent('Case 2026-04 waits on your answer');
        expect(court).toHaveTextContent('Due in 3 days · 2 more waiting');
        expect(screen.queryByTestId('gov-strip-needs')).toBeNull();
        fireEvent.click(court);
        expect(h.openGovernment).toHaveBeenLastCalledWith('cases', { kind: 'case', id: CASE });
    });

    it("a court read that failed says so in its place, beside the vote it did read; nothing is not 'nothing owed'", async () => {
        await strip({ ...full(), justice: { state: 'unavailable' } });
        expect(screen.getByTestId('gov-strip-court-unavailable')).toHaveTextContent("Couldn't check what the court needs from you.");
        expect(screen.getByTestId('gov-strip-needs')).toBeInTheDocument();
        cleanup();
        const { container } = await strip({ ...citizen(), justice: { state: 'unavailable' } });
        expect(container).not.toHaveTextContent('Nothing in Government needs you');
        expect(screen.getByTestId('gov-strip-court-unavailable')).toBeInTheDocument();
    });

    it('nothing owed, nothing changed and nothing decided (every line read) is ONE honest line', async () => {
        const { container } = await strip(citizen());
        expectOneLine(container, 'Nothing in Government needs you, and nothing has been decided yet.');
    });
});

// =============================================================================

describe('every body, empty, is ONE line and nothing else', () => {
    it('all nine render exactly one line, no rows and no foot', async () => {
        h.permissions = ['marketplace:contract'];
        // The Marketplace's v16 reads answer a page (`{ rows }`); every other read here a list.
        h.rpcAction.mockImplementation(async (action: string) => (action.startsWith('marketplace:') ? { rows: [] } : []));
        const bodies = [AssignedWorkWidget, OnDutyNowWidget, OperationsWidget, OpenQueueWidget, IntelWidget, PeopleOpsWidget, MarketplaceWidget, GovernmentWidget, MyCoursesWidget];
        for (const Body of bodies) {
            const { container, unmount } = render(<Body size="S" now={NOW} />);
            // The wait is the kit's skeleton (bars, no words, drawn after its delay): the body has landed once the wait is gone
            // and its line is drawn.
            await waitFor(() => {
                expect(container.querySelector('[data-skeleton-rows]')).toBeNull();
                expect(container.querySelector('p')).not.toBeNull();
            });
            expect(container.children).toHaveLength(1);
            expect(container.firstElementChild?.tagName).toBe('P');
            expect(container.firstElementChild?.textContent?.trim().length).toBeGreaterThan(10);
            expect(rows()).toHaveLength(0);
            expect(foot()).toBeNull();
            unmount();
        }
    });
});
