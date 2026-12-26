import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render as rtlRender, screen, cleanup, waitFor, within, fireEvent } from '@testing-library/react';
import type { User } from '../types';
import type { PeopleInterviewRow } from '../lib/peopleOpsReads';

// =============================================================================
// The roster card everywhere, on People Ops: casework and recruitment
// =============================================================================
// Each person People Ops shows by id carries the chip's own link to the record and its card on hover and focus, on the
// chip's gate (a member on the roster, for a viewer who may open records), and nowhere else:
//   - the Casework register: the subject (a member) and the owner;
//   - the case file: who wrote a log entry, and the owner on a case read as its row;
//   - Recruitment's list: the applicant (a member who applied; a Client applicant is the name alone) and the recruiter;
//   - the interviews (the page's and the case's): each other member sitting, "you" left as words.
// A viewer who may not open member records gets every name as it was, no link and no card.

const h = vi.hoisted(() => ({ canOpen: true, viewMemberProfile: vi.fn(), replacePeopleOps: vi.fn() }));

vi.mock('../hooks/useJumpTo', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../hooks/useJumpTo')>()),
    useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }),
}));
vi.mock('../lib/viewGates', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/viewGates')>()),
    canOpenView: (view: string) => (view === 'member-record' ? h.canOpen : true),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ viewMemberProfile: h.viewMemberProfile, replacePeopleOps: h.replacePeopleOps, peopleOpsPage: 'casework', peopleOpsTab: null }),
}));
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } = await import('../components/shared/ui');
const { default: CaseworkRegister } = await import('../components/views/peopleOps/casework/CaseworkRegister');
const { landCaseworkPage } = await import('../components/views/peopleOps/peopleOpsClient');
const { default: CaseFileView } = await import('../components/views/peopleOps/caseFile/CaseFileView');
const { landPeopleCase } = await import('../components/views/peopleOps/caseFile/caseFileModel');
const { default: RecruitmentPage } = await import('../components/views/peopleOps/recruitment/RecruitmentPage');
const { default: InterviewsPage } = await import('../components/views/peopleOps/interviews/InterviewsPage');
const { default: CaseInterviews } = await import('../components/views/peopleOps/interviews/CaseInterviews');

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const person = (id: number, name: string) => ({ id, name, avatarUrl: `/${id}.png`, rsiHandle: name.toLowerCase().replace(/\s+/g, ''), createdAt: '2021-07-14T00:00:00Z' }) as unknown as User;

const ME = 7;
const OWNER = 10;
const WRITER = 11;
const SUBJECT = 20;
const BRANDT = 9;
const CLIENT = 99; // a Client applicant: never on the roster (lib/directory.ts leaves the Client role out)
const roster = { ...EMPTY_MEMBER_CHIP_ROSTER, byId: new Map([[OWNER, person(OWNER, 'Olga Owner')], [WRITER, person(WRITER, 'Wren Writer')], [SUBJECT, person(SUBJECT, 'Ilya Brandt')], [BRANDT, person(BRANDT, 'Brandt')]]) as never };
const inRoster = (node: React.ReactNode) => render(<MemberChipRosterContext value={roster}>{node}</MemberChipRosterContext>);
const link = (name: string) => screen.queryByRole('link', { name: `Open ${name}'s record` });

afterEach(cleanup);
beforeEach(() => { h.canOpen = true; });

describe('the Casework register', () => {
    const page = landCaseworkPage({
        peopleCasework: [
            { id: uuid(1), withheld: false, level: 'full', canWrite: true, kind: 'conduct', tier: 'routine', subject: { userId: SUBJECT, name: 'Ilya Brandt', handle: null }, ladderStage: 'reported', stageId: null, ownerId: OWNER, outcome: null, createdAt: new Date(NOW - 5 * DAY).toISOString(), stageDueAt: null, overdue: false },
            { id: uuid(2), withheld: false, level: 'full', canWrite: true, kind: 'conduct', tier: 'routine', subject: { userId: null, name: 'Somebody Outside', handle: null }, ladderStage: 'reported', stageId: null, ownerId: null, outcome: null, createdAt: new Date(NOW - 4 * DAY).toISOString(), stageDueAt: null, overdue: false },
        ],
        peopleCaseworkMeta: { cap: 25, returned: 2, saturated: false, oldestIncludedAt: null },
        peopleCaseworkNext: null,
    });
    const show = async () => {
        const onOpen = vi.fn();
        inRoster(<CaseworkRegister load={vi.fn(async () => page)} now={NOW} canOpen={() => true} onOpen={onOpen} />);
        await waitFor(() => expect(screen.getAllByText('Ilya Brandt').length).toBeGreaterThan(0));
        return onOpen;
    };

    it('the subject who is a member and the owner carry the link and the card; the press on the name opens the record, not the case', async () => {
        const onOpen = await show();
        const subject = link('Ilya Brandt') as HTMLElement;
        expect(subject).not.toBeNull();
        expect(link('Olga Owner')).not.toBeNull();
        // Somebody with no member id is the name alone.
        expect(link('Somebody Outside')).toBeNull();
        fireEvent.focus(subject.parentElement as HTMLElement);
        expect(document.querySelector('[data-member-peek]')).toHaveTextContent('Ilya Brandt');
        fireEvent.click(subject);
        expect(h.viewMemberProfile).toHaveBeenCalledWith(expect.objectContaining({ id: SUBJECT }));
        expect(onOpen).not.toHaveBeenCalled();
    });

    it('a viewer who may not open member records reads the same names, with no link', async () => {
        h.canOpen = false;
        await show();
        expect(screen.queryAllByRole('link')).toHaveLength(0);
        expect(screen.getAllByText('Olga Owner').length).toBeGreaterThan(0);
    });
});

describe('the case file', () => {
    const base = { caseId: uuid(5), now: NOW, selfId: ME, can: (p: string) => p === 'hr:recruiter', act: vi.fn(async () => ({})), onPeopleOps: vi.fn(), onCasework: vi.fn(), members: [], clearances: [], ranks: [], units: [], finances: true, government: true };

    it('who wrote a log entry carries the link and the card', async () => {
        const read = landPeopleCase({
            peopleCase: {
                view: 'full', canWrite: true,
                caseFile: {
                    id: uuid(5), kind: 'conduct', sensitivity: 'routine', subjectName: 'Ilya Brandt', subjectHandle: null, subjectUserId: SUBJECT,
                    applicantUserId: null, complainantUserId: null, complainantWithheld: false, ownerId: OWNER, ladderStage: 'reported',
                    courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null,
                    allegation: 'Left a rescue early.', createdAt: new Date(NOW - 10 * DAY).toISOString(), stageDueAt: null,
                },
                entries: [{ id: 'e1', kind: 'note', internal: false, message: 'Spoke to them.', authorId: WRITER, statementBy: null, named: null, link: null, action: 'entry', createdAt: new Date(NOW - DAY).toISOString(), editedAt: null }],
                entriesNext: null, accessList: [], recused: [], recusedComplete: true, courtRef: null, appealId: null,
            },
        });
        inRoster(<CaseFileView {...base} load={vi.fn(async () => read)} />);
        await waitFor(() => expect(screen.getByText('Spoke to them.')).toBeInTheDocument());
        expect(link('Wren Writer')).not.toBeNull();
    });

    it("the owner on a case read as its row carries the link and the card", async () => {
        const read = landPeopleCase({ peopleCase: { view: 'row', caseRow: { id: uuid(5), kind: 'conduct', tier: 'restricted', subject: { name: 'Ilya Brandt' }, ladderStage: 'reported', ownerId: OWNER, outcome: null, createdAt: '2026-10-08T12:00:00Z' } } });
        inRoster(<CaseFileView {...base} load={vi.fn(async () => read)} />);
        await waitFor(() => expect(screen.getByTestId('case-row-owner')).toBeInTheDocument());
        expect(within(screen.getByTestId('case-row-owner')).getByRole('link', { name: "Open Olga Owner's record" })).toBeInTheDocument();
    });
});

describe("Recruitment's list", () => {
    const S1 = uuid(301);
    const row = (n: number, subject: { userId: number | null; name: string }, ownerId: number | null) => ({
        id: uuid(400 + n), withheld: false as const, level: 'full' as const, canWrite: true, kind: 'application', tier: 'routine',
        subject: { ...subject, handle: null }, ladderStage: null, stageId: S1, ownerId, outcome: 'on_hold',
        createdAt: new Date(NOW - DAY).toISOString(), stageDueAt: null, overdue: false,
        card: { source: 'discord' as never, vacancyId: null, matchMet: null, matchTotal: null, sponsorship: 'none', stageEnteredAt: null, priorBan: null },
    });
    const rows = [row(1, { userId: SUBJECT, name: 'Ilya Brandt' }, OWNER), row(2, { userId: CLIENT, name: 'Cara Client' }, null)];
    const load = vi.fn(async () => ({ rows: rows as never, next: null, stages: [{ id: S1, name: 'Applied', stageType: 'review', position: 0, dueDays: 7 }] }));

    it('the applicant who is a member and the recruiter carry the link and the card; a Client applicant is the name alone', async () => {
        const { container } = inRoster(
            <RecruitmentPage load={load} act={vi.fn(async () => ({}))} now={NOW} timeZone="UTC" can={(p) => p === 'hr:recruiter'} openings={[]} positionsOf={() => []}
                memberCount={10} memberLimit={20} cooldownDays={14} onOpen={vi.fn()} onToast={vi.fn()} />,
        );
        const held = await waitFor(() => {
            const el = container.querySelector('[data-stage-outcome="on_hold"]') as HTMLButtonElement | null;
            expect(el).not.toBeNull();
            return el as HTMLButtonElement;
        });
        fireEvent.click(held);
        const table = await screen.findByRole('table', { name: 'Applications on hold' });
        await waitFor(() => expect(within(table).getByText('Cara Client')).toBeInTheDocument());
        expect(within(table).getByRole('link', { name: "Open Ilya Brandt's record" })).toHaveTextContent('Ilya Brandt');
        expect(within(table).getByRole('link', { name: "Open Olga Owner's record" })).toBeInTheDocument();
        expect(within(table).queryByRole('link', { name: "Open Cara Client's record" })).toBeNull();
    });
});

describe('the interviews', () => {
    const names: Record<number, string> = { [ME]: 'Pilot Seven', [BRANDT]: 'Brandt', [OWNER]: 'Olga Owner' };
    const nameOf = (id: number) => names[id] ?? 'A member';
    const iv = (over: Partial<PeopleInterviewRow> = {}): PeopleInterviewRow => ({
        id: uuid(501), withheld: false, applicationId: uuid(5), candidateName: 'Nils Aberg', scheduledAt: '2026-10-18T20:30:00Z',
        completedAt: null, status: 'Scheduled', templateId: 3, interviewerId: ME, panelIds: [BRANDT], mayWrite: true, mayView: true, ...over,
    });

    it("the page's line keeps the viewer as you and hangs each other member sitting in the link and the card", async () => {
        const load = vi.fn(async () => ({ rows: [iv()], next: null }));
        inRoster(
            <InterviewsPage load={load as never} loadSheet={vi.fn()} act={vi.fn()} viewerId={ME} can={(p) => p === 'hr:recruiter'} now={NOW} timeZone="UTC"
                protocolOf={() => ({ name: 'SAR Screening', questions: 2 })} nameOf={nameOf} onSchedule={vi.fn()} onReschedule={vi.fn()} />,
        );
        const line = await waitFor(() => {
            const el = document.querySelector('[data-interview-line]');
            expect(el).not.toBeNull();
            return el as HTMLElement;
        });
        expect(line).toHaveTextContent('SAR Screening · 2 questions · you + Brandt');
        expect(within(line).getByRole('link', { name: "Open Brandt's record" })).toHaveTextContent('Brandt');
        expect(within(line).getAllByRole('link')).toHaveLength(1);
    });

    it("the case's interviews name the lead and the panel in the link and the card", async () => {
        inRoster(
            <CaseInterviews caseId={uuid(5)} load={vi.fn(async () => [iv({ interviewerId: OWNER, panelIds: [BRANDT] })])} loadSheet={vi.fn()} act={vi.fn()} viewerId={ME}
                can={(p) => p === 'hr:recruiter'} now={NOW} timeZone="UTC" protocolOf={() => ({ name: 'Joining chat', questions: 1 })} nameOf={nameOf}
                loadInterviewers={vi.fn(async () => [])} confirm={vi.fn(async () => true)} onSchedule={vi.fn()} onReschedule={vi.fn()} onRefused={vi.fn()} />,
        );
        const line = await waitFor(() => {
            const el = document.querySelector('[data-interview-line]');
            expect(el).not.toBeNull();
            return el as HTMLElement;
        });
        expect(line).toHaveTextContent('Joining chat · 1 question · Olga Owner + Brandt');
        expect(within(line).getByRole('link', { name: "Open Olga Owner's record" })).toBeInTheDocument();
        expect(within(line).getByRole('link', { name: "Open Brandt's record" })).toBeInTheDocument();
    });
});
