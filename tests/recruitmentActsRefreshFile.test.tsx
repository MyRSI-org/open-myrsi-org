import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';

// =============================================================================
// An act on Recruitment's list changed the application but the screens that read the hr subset kept the status it was
// read with, because nothing read it again. Each act now reads it again, so a reader of the held application (here a
// stand-in beside the real People Ops; the v15 application file that stood there retired) shows the act's status at
// once. The server here answers as lib/db/hrRecruitment.ts now writes (tests/recruitmentFileStatusInStep.test.ts holds
// that half). Finding 2: the case page's decision card says where to decide without the roadmap.
// =============================================================================

const S = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const CASE = '00000000-0000-4000-8000-000000000161';
const STAGES = [
    { id: S(1), name: 'Applied', stageType: 'review', position: 0, dueDays: null },
    { id: S(2), name: 'Screening', stageType: 'screening', position: 1, dueDays: null },
    { id: S(3), name: 'Decision', stageType: 'decision', position: 2, dueDays: null },
];
const WORD: Record<string, string> = { review: 'Applied', screening: 'Screening', decision: 'Interviewing' };
const wordOf = (stageId: string) => WORD[STAGES.find((s) => s.id === stageId)!.stageType];

type Card = { outcome: string | null; stageId: string; status: string };
const h = vi.hoisted(() => {
    const listeners = new Set<() => void>();
    const state = {
        server: null as unknown as { outcome: string | null; stageId: string; status: string },
        held: [] as Record<string, unknown>[],
        listeners,
        subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
        none: [] as unknown[],
        fetching: {} as Record<string, boolean>,
        perms: ['hr:view', 'hr:recruiter'],
        fmt: Object.assign((s: string) => s, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
        hrRead: { answered: true, applicants: true, interviews: true, transfers: true, failed: false },
        acts: [] as string[],
    };
    return state;
});

/** The hr subset as the server answers it now: the one application, with the row's status. */
const fileRow = (c: Card) => ({
    id: CASE, applicantName: 'Nova Reyes', applicantDiscordId: '', rsiHandle: 'novareyes', status: c.status,
    referralSource: 'WEBSITE_APPLICATION', linkedUserId: null, createdAt: '2026-11-01T00:00:00Z', interviews: [], logs: [],
});
const refreshHR = vi.fn(async () => { h.held = [fileRow(h.server)]; h.listeners.forEach((l) => l()); });
const peers = { rpcAction: vi.fn(async () => null), refreshHR, refreshMainState: vi.fn(), optimisticUpdate: vi.fn(), fetchUserDetail: vi.fn(async () => null) };
const ORG_META = { features: { hr: { enabled: true } }, clientRoleId: 1, memberCount: 1, memberLimit: 50 };

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Rec Ruiter', role: 'Admin', roleId: 4, rsiHandle: 'rec', permissions: h.perms }, hasPermission: (p: string) => h.perms.includes(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ ...peers, isFetching: h.fetching, orgMeta: ORG_META, units: h.none, ranks: h.none, certifications: h.none, specializationTags: h.none }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => () => undefined }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/HRContext', async () => {
    const R = await import('react');
    return {
        useHR: () => {
            const hrApplicants = R.useSyncExternalStore(h.subscribe, () => h.held);
            return { hrApplicants, hrJobs: h.none, hrInterviews: h.none, hrTransfers: h.none, hrTemplates: h.none, hrRead: h.hrRead };
        },
    };
});
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: h.none, allUsers: h.none, securityClearances: h.none, limitingMarkers: h.none, units: h.none, roles: h.none, ranks: h.none,
        updateUserClearance: vi.fn(), promoteUserToMember: vi.fn(), updateUserRecord: vi.fn(), dutyMode: 'off', shiftFor: () => null,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ hrConfig: {} }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({
        openCreateJobModal: vi.fn(), openScheduleInterviewModal: vi.fn(), openEditInterviewModal: vi.fn(), openConductInterviewModal: vi.fn(),
        openWindow: vi.fn(), openGenericCaseFileModal: vi.fn(), setIsManageSpecializationsModalOpen: vi.fn(),
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        peopleOpsPage: 'recruitment', peopleOpsTab: 'board', peopleOpsAct: null, peopleOpsCase: null,
        openPeopleOps: vi.fn(), replacePeopleOps: vi.fn(), clearPeopleOpsAct: vi.fn(), openConsole: vi.fn(),
        setActiveView: vi.fn(), viewMemberProfile: vi.fn(),
    }),
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    MemberAvatar: () => <span data-avatar="" />,
    MemberPeek: ({ children }: { children?: React.ReactNode }) => <span data-member-face="">{children}</span>,
    default: ({ person }: { person?: { name: string } | null }) => <span data-member-chip="">{person?.name ?? ''}</span>,
}));
vi.mock('../components/views/peopleOps/peopleOpsClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/peopleOps/peopleOpsClient')>()),
    readNeedsYou: async () => { throw new Error('not under test'); },
    readInterviews: async () => ({ rows: [], next: null }),
    readCaseInterviews: async () => ({ rows: [], next: null }),
    readDeclineCooldownDays: async () => 0,
    readRecruitment: async () => ({
        rows: h.server.outcome === null || h.server.outcome === 'on_hold' ? [{
            id: CASE, withheld: false, level: 'full', canWrite: true, kind: 'application', tier: 'routine',
            subject: { userId: null, name: 'Nova Reyes', handle: 'novareyes' }, ladderStage: null, stageId: h.server.stageId, ownerId: null,
            outcome: h.server.outcome, createdAt: '2026-11-01T00:00:00Z', stageDueAt: null, overdue: false,
            card: { source: 'discord', vacancyId: null, matchMet: null, matchTotal: null, sponsorship: 'none', stageEnteredAt: '2026-11-01T00:00:00Z', priorBan: null },
        }] : [],
        next: null,
        stages: STAGES,
    }),
    // The server's answer to each card act, as lib/db/hrRecruitment.ts now writes the one row.
    peopleOpsAct: async (action: string, payload: Record<string, unknown>) => {
        h.acts.push(action);
        const c = h.server;
        if (action === 'hr:resume') h.server = { ...c, outcome: null, status: wordOf(c.stageId) };
        else if (action === 'hr:hold') h.server = { ...c, outcome: 'on_hold', status: 'On Hold' };
        else if (action === 'hr:move_stage') h.server = { ...c, stageId: String(payload.toStageId), status: wordOf(String(payload.toStageId)) };
        else if (action === 'hr:decline_application') h.server = { ...c, outcome: 'declined', status: 'Rejected' };
        else if (action === 'hr:accept_application') h.server = { ...c, outcome: 'accepted', status: 'Hired' };
        else throw new Error(`unexpected ${action}`);
        return { caseId: CASE };
    },
}));

const PeopleOpsView = (await import('../components/views/peopleOps/shell/PeopleOpsView')).default;
const { useHR } = await import('../contexts/HRContext');
const { decisionsFor } = await import('../components/views/peopleOps/caseFile/caseFileModel');

/** A screen that reads the held application from the hr subset (the interview form, Recruitment's other lists). */
function HeldApplication() {
    const { hrApplicants } = useHR();
    const row = hrApplicants.find((a) => a.id === CASE);
    return <div data-testid="held-application"><span>{row?.status ?? ''}</span></div>;
}

/** People Ops on Recruitment's List, with a reader of the held application beside it. Answers its status line. */
async function mount(start: Card) {
    h.server = start;
    h.held = [fileRow(start)];
    const { container } = render(<><PeopleOpsView /><HeldApplication /></>);
    fireEvent.click(await screen.findByRole('radio', { name: 'List' }));
    // The List's Any is every application (its name says so); a decided one stays on it with its outcome.
    await screen.findByRole('table', { name: 'Applications' }).catch(() => undefined);
    const file = () => screen.getByTestId('held-application');
    await waitFor(() => expect(within(file()).getByText(start.status)).toBeInTheDocument());
    return { container, file };
}
const verb = async (name: string) => {
    const b = await waitFor(() => {
        const found = document.querySelector(`[data-verb="${name}"]`) as HTMLElement | null;
        expect(found).not.toBeNull();
        return found as HTMLElement;
    });
    fireEvent.click(b);
};

beforeEach(() => {
    h.acts = [];
    refreshHR.mockClear();
});
afterEach(() => { cleanup(); });

describe("Recruitment's list acts: the held application shows the act's status at once (the hr subset read again)", () => {
    it('Resume: the file leaves On Hold for the stage it went back to', async () => {
        const { file } = await mount({ outcome: 'on_hold', stageId: S(1), status: 'On Hold' });
        await verb('resume');
        await waitFor(() => expect(within(file()).getByText('Applied')).toBeInTheDocument());
        expect(within(file()).queryByText('On Hold')).toBeNull();
        expect(h.acts).toEqual(['hr:resume']);
    });

    it('Hold: the file reads On Hold', async () => {
        const { file } = await mount({ outcome: null, stageId: S(1), status: 'Applied' });
        await verb('hold');
        await waitFor(() => expect(within(file()).getByText('On Hold')).toBeInTheDocument());
        expect(h.acts).toEqual(['hr:hold']);
    });

    it('Move to next stage: the file reads the new stage', async () => {
        const { file } = await mount({ outcome: null, stageId: S(1), status: 'Applied' });
        await verb('next');
        await waitFor(() => expect(within(file()).getByText('Screening')).toBeInTheDocument());
        expect(h.acts).toEqual(['hr:move_stage']);
    });

    it('Decline: the file reads Rejected', async () => {
        const { file } = await mount({ outcome: null, stageId: S(2), status: 'Screening' });
        await verb('decline');
        fireEvent.change(await screen.findByTestId('decline-dialog-reason'), { target: { value: 'Not yet' } });
        fireEvent.click(screen.getByTestId('decline-dialog-submit'));
        await waitFor(() => expect(within(file()).getByText('Rejected')).toBeInTheDocument());
        expect(h.acts).toEqual(['hr:decline_application']);
    });

    it('Accept: the file reads Hired', async () => {
        const { file } = await mount({ outcome: null, stageId: S(3), status: 'Interviewing' });
        await verb('accept');
        fireEvent.click(await screen.findByTestId('accept-dialog-submit'));
        await waitFor(() => expect(within(file()).getByText('Hired')).toBeInTheDocument());
        expect(h.acts).toEqual(['hr:accept_application']);
    });
});

describe("the case page's acts say what follows, without the roadmap", () => {
    it("an application decides on its own file now (no trip to the application file): Decline is offered once the card's stage is read, in plain words", () => {
        const bare = decisionsFor({ kind: 'application', outcome: null, ladderStage: null, canWrite: true, can: (p) => p === 'hr:recruiter' });
        expect(bare.map((d) => d.key)).toEqual([]);
        const out = decisionsFor({ kind: 'application', outcome: null, ladderStage: null, canWrite: true, can: (p) => p === 'hr:recruiter', application: { final: false, next: null } });
        expect(out.map((d) => d.key)).toEqual(['application_decline']);
        for (const d of out) expect(d.consequence).not.toMatch(/until|rebuilt|application file/i);
    });
});
