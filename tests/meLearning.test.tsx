import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, act, fireEvent, cleanup } from '@testing-library/react';

// =============================================================================
// Me › Learning (`?view=me&tab=learning`) replaces MeView's v15 My learning tab. Parity first: what the v15 tab
// did, and where each one is now.
//   1. It listed the member's enrolments (Continue, Ready to start, Completed, then the withdrawn behind a fold): the
//      training record lists every enrolment with its state, the withdrawn ones included.
//   2. Each row opened the enrolment (lesson ticks, verdicts, Withdraw): each enrolment's Open opens the player at its
//      address, the member's own only.
//   3. An empty list offered "Browse the catalogue": the catalogue is always one click away, a record with no course too.
//   4. It read `academy_my` through AcademyContext: me › Learning reads `academy_transcript` for the member alone.
//   5. Each row's lesson count is the player's (and Learning's resume line): Open Learning is one click away.
// =============================================================================

const SELF = 5;
const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => iso, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    answer: {} as unknown,
    reads: [] as string[],
    openAcademy: vi.fn(),
    fail: false,
    relay: null as null | (() => void),
}));
vi.mock('../hooks/useAcademyMemberRelay', () => ({ useAcademyMemberRelay: (f: () => void) => { h.relay = f; } }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (h.fail) throw Object.assign(new Error('down'), { status: 500 });
            return structuredClone(h.answer);
        },
    },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, permissions: ['academy:view'] }, hasPermission: (p: string) => p === 'academy:view' }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import MeLearning from '../components/views/academy/transcript/MeLearning';
import TrainingRecordPage, { TrainingRecordOf } from '../components/views/academy/transcript/TrainingRecord';
import { academyEnrolmentLink, academyPageLink } from '../lib/academyLinks';

const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const enrolment = (n: number, status: string, title: string) => ({
    enrollmentId: `00000000-0000-4000-8000-00000000000${n}`, courseId: `00000000-0000-4000-8000-0000000000c${n}`, courseTitle: title,
    sessionId: `00000000-0000-4000-8000-0000000000a${n}`, runTitle: `Intake ${n}`, isImplicit: false, status,
    enrolledAt: '2026-09-01T10:00:00Z', verdicts: [], recommended: null, completed: null, awarded: null,
});
const ENROLMENTS = [
    enrolment(1, 'in_progress', 'Field Medic I'),
    enrolment(2, 'enrolled', 'Rescue Pilot'),
    enrolment(3, 'completed', 'Flight Basics'),
    enrolment(4, 'withdrawn', 'Salvage Ops'),
];
const transcript = (enrolments: unknown[]) => ({
    academyTranscript: {
        member: person(SELF, 'Pilot Five'), certificates: [], withdrawnCertificates: [], enrolments, attendanceEverywhere: true,
    },
});

const mount = async (ui: React.ReactElement) => {
    const r = render(ui);
    await act(async () => undefined);
    return r;
};

beforeEach(() => {
    h.answer = transcript(ENROLMENTS);
    h.reads = [];
    h.fail = false;
    h.openAcademy.mockClear();
});

describe('me › Learning: the v15 My learning tab, kept or one click away', () => {
    it('reads the member\'s own training record and nothing else (never academy_my)', async () => {
        await mount(<MeLearning />);
        expect(h.reads).toEqual([`academy_transcript&member=${SELF}`]);
        expect(screen.getByTestId('training-record')).toBeInTheDocument();
    });

    it('lists every enrolment with its state, the withdrawn one included (v15 groups and the withdrawn fold)', async () => {
        await mount(<MeLearning />);
        const blocks = screen.getAllByTestId('training-record-enrolment');
        expect(blocks.map((b) => b.getAttribute('data-status'))).toEqual(['in_progress', 'enrolled', 'completed', 'withdrawn']);
        expect(blocks.map((b) => within(b).getByRole('link', { name: /^(Field Medic I|Rescue Pilot|Flight Basics|Salvage Ops)$/ }).textContent))
            .toEqual(['Field Medic I', 'Rescue Pilot', 'Flight Basics', 'Salvage Ops']);
    });

    it('each enrolment opens the player at its own address (v15 rows opened the enrolment: ticks, verdicts, Withdraw)', async () => {
        await mount(<MeLearning />);
        const opens = screen.getAllByTestId('training-record-open');
        expect(opens).toHaveLength(ENROLMENTS.length);
        const medic = screen.getByRole('link', { name: 'Open Field Medic I' });
        expect(medic).toHaveAttribute('href', academyEnrolmentLink(ENROLMENTS[0].enrollmentId));
        // An Open never prints: the document prints alone.
        expect(medic).toHaveAttribute('data-print-hide');
        fireEvent.click(medic);
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'enrolment', id: ENROLMENTS[0].enrollmentId } });
        fireEvent.click(screen.getByRole('link', { name: 'Open Salvage Ops' }));
        expect(h.openAcademy).toHaveBeenLastCalledWith(null, { record: { kind: 'enrolment', id: ENROLMENTS[3].enrollmentId } });
    });

    it('the catalogue and Learning are one click away, a record with no course too (v15 empty state)', async () => {
        h.answer = transcript([]);
        await mount(<MeLearning />);
        expect(screen.getByText('No courses taken.')).toBeInTheDocument();
        const catalogue = screen.getByRole('link', { name: 'Browse the catalogue' });
        expect(catalogue).toHaveAttribute('href', academyPageLink('catalogue'));
        fireEvent.click(catalogue);
        expect(h.openAcademy).toHaveBeenCalledWith('catalogue');
        const learning = screen.getByRole('link', { name: 'Open Learning' });
        expect(learning).toHaveAttribute('href', academyPageLink('learning'));
        fireEvent.click(learning);
        expect(h.openAcademy).toHaveBeenLastCalledWith('learning');
    });

    // Sweep: the Academy's record page is the member's own when its member is the reader, so each enrolment opens there too.
    it('the Academy record page of the reader\'s own record offers Open; another member\'s offers none', async () => {
        await mount(<TrainingRecordPage id={String(SELF)} />);
        expect(screen.getAllByTestId('training-record-open')).toHaveLength(ENROLMENTS.length);
        cleanup();
        h.answer = { academyTranscript: { ...(transcript(ENROLMENTS).academyTranscript), member: person(42, 'Deke Ruhl') } };
        await mount(<TrainingRecordPage id="42" />);
        expect(screen.getAllByTestId('training-record-enrolment')).toHaveLength(ENROLMENTS.length);
        expect(screen.queryByTestId('training-record-open')).toBeNull();
    });

    it('a read again that fails behind the record keeps it and says so, on the Academy record page and on me › Learning', async () => {
        for (const ui of [<TrainingRecordPage key="page" id={String(SELF)} />, <TrainingRecordOf key="of" memberId={SELF} own />]) {
            cleanup();
            h.fail = false;
            await mount(ui);
            expect(screen.queryByTestId('record-again-failed')).toBeNull();
            h.fail = true;
            await act(async () => { h.relay?.(); });
            expect(screen.getByTestId('record-again-failed')).toHaveTextContent("Couldn't read this page again.");
            expect(screen.getAllByTestId('training-record-enrolment')).toHaveLength(ENROLMENTS.length);
        }
    });

    it('Open is the member\'s own: the same document for another reader draws none', async () => {
        await mount(<TrainingRecordOf memberId={42} />);
        expect(screen.getAllByTestId('training-record-enrolment')).toHaveLength(ENROLMENTS.length);
        expect(screen.queryByTestId('training-record-open')).toBeNull();
    });
});
