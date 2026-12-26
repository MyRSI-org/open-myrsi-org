import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { recordFor } from './fixtures/memberRecordPayload';
import { PROBATION_VISIBLE_PERMS } from '../lib/personnelVisibility';
import { NEEDS_REVIEW_WORDS } from '../lib/certCurrency';

// =============================================================================
// The member record's Awards tab.
//   - A certificate past its refresh interval says "Needs review" from the server's `needsReview`; the member keeps it.
//   - The training record's link is shown only to the readers `academy_transcript` admits: the member, a Learning
//     Manager, an instructor of a run the member is on, and the service-file readers, who need no Academy permission.
//     Whether the viewer is one is the READER's answer: the link is drawn on its 200 and never on its ONE 404 (an
//     instructor of none of the member's runs holds academy:instruct and is still refused). Nobody who cannot be
//     admitted is asked at all (a plain member, a Client, the Academy off). A failed read says so, with Try again.
//   - The link opens the document in place (a service-file reader may not open the Academy view).
// =============================================================================

const MEMBER = 42;
const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    selfId: 5,
    roleId: 2,
    features: { academy: { enabled: true } } as Record<string, unknown>,
    status: 200 as number,
    reads: [] as string[],
    openAcademy: vi.fn(),
    fmt: Object.assign((iso: string) => iso, { date: (iso: string) => iso.slice(0, 10), time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

vi.mock('../contexts/DataCoreContext', () => ({ useMemberUpdates: () => undefined }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: h.selfId, name: 'Viewer', role: 'Member', roleId: h.roleId, permissions: [...h.perms] },
        hasPermission: (p: string) => h.perms.has(p),
    }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: 1, features: h.features } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], dutyMode: 'off', shiftFor: () => null }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span>{person?.name ?? ''}</span> }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (h.status !== 200) throw Object.assign(new Error('refused'), { status: h.status });
            return {
                academyTranscript: {
                    member: { id: MEMBER, name: 'Ann Able', avatarUrl: null }, certificates: [], withdrawnCertificates: [], enrolments: [],
                    attendanceEverywhere: true,
                },
            };
        },
    },
}));

const MemberRecord = (await import('../components/views/personnel/record/MemberRecord')).default;
const AwardsTrainingRecord = (await import('../components/views/academy/transcript/AwardsTrainingRecord')).default;

const RECORD = recordFor(MEMBER, 'Ann Able', {
    certifications: [
        { id: 1, name: 'Combat medic', awardedAt: '2025-06-01T00:00:00Z', awardedBy: { id: 40, name: 'Cdr Vale' } },
        { id: 3, name: 'Flight basics', awardedAt: '2024-02-01T00:00:00Z', awardedBy: { id: 40, name: 'Cdr Vale' }, needsReview: true },
    ],
});

const showAwards = async (memberId = MEMBER) => {
    render(
        <MemberRecord
            userId={memberId}
            source={{ status: 'ready', record: { ...RECORD, subject: { ...RECORD.subject, id: memberId, isSelf: memberId === h.selfId } }, retry: vi.fn(), seq: 0 }}
            tab="awards"
            onTab={vi.fn()}
            awardsExtra={<AwardsTrainingRecord memberId={memberId} />}
        />,
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const link = () => screen.queryByRole('button', { name: 'Training record' });
const asked = () => h.reads.filter((r) => r.startsWith('academy_transcript'));

beforeEach(() => {
    h.perms = new Set();
    h.selfId = 5;
    h.roleId = 2;
    h.features = { academy: { enabled: true } };
    h.status = 200;
    h.reads = [];
});
afterEach(() => cleanup());

describe('the Awards tab: needs review', () => {
    it('a certificate past its interval says Needs review, from the server\'s needsReview; the others do not', async () => {
        await showAwards();
        const marks = screen.getAllByTestId('certification-needs-review');
        expect(marks).toHaveLength(1);
        expect(marks[0]).toHaveTextContent(NEEDS_REVIEW_WORDS);
        expect(marks[0].closest('li')).toHaveTextContent('Flight basics');
    });
});

describe('the Awards tab: the training record link, on the reader\'s answer', () => {
    it('a service-file reader with no Academy permission is asked, and sees the link on the reader\'s 200', async () => {
        h.perms = new Set(['admin:user:update']);
        await showAwards();
        expect(asked()).toEqual([`academy_transcript&member=${MEMBER}`]);
        expect(link()).toBeInTheDocument();
    });

    it('every service-file permission alone asks the reader (the server\'s own literal set)', async () => {
        for (const p of PROBATION_VISIBLE_PERMS) {
            h.perms = new Set([p]);
            h.reads = [];
            await showAwards();
            expect(asked(), p).toHaveLength(1);
            expect(link(), p).toBeInTheDocument();
            cleanup();
        }
    });

    it('a Learning Manager and the member themselves see the link', async () => {
        h.perms = new Set(['academy:view', 'academy:manage']);
        await showAwards();
        expect(link()).toBeInTheDocument();
        cleanup();
        h.perms = new Set(['academy:view']);
        h.selfId = MEMBER;
        await showAwards(MEMBER);
        expect(link()).toBeInTheDocument();
    });

    it('an instructor of none of the member\'s runs gets the ONE 404, and no link: academy:instruct alone is not the answer', async () => {
        h.perms = new Set(['academy:view', 'academy:instruct']);
        h.status = 404;
        await showAwards();
        expect(asked()).toHaveLength(1);
        expect(link()).toBeNull();
        expect(screen.queryByTestId('awards-training-record-unavailable')).toBeNull();
    });

    it('anyone else is never asked and sees nothing: a plain member, a Client, any reader with the Academy off', async () => {
        h.perms = new Set(['academy:view', 'hr:view']);
        await showAwards();
        expect(asked()).toEqual([]);
        expect(link()).toBeNull();
        cleanup();
        h.perms = new Set(['admin:user:update']);
        h.roleId = 1;
        await showAwards();
        expect(asked()).toEqual([]);
        expect(link()).toBeNull();
        cleanup();
        h.roleId = 2;
        h.features = {};
        await showAwards();
        expect(asked()).toEqual([]);
        expect(link()).toBeNull();
    });

    it('a read that failed says so with Try again, never a confident nothing', async () => {
        h.perms = new Set(['academy:manage']);
        h.status = 500;
        await showAwards();
        expect(link()).toBeNull();
        expect(screen.getByTestId('awards-training-record-unavailable')).toHaveTextContent("Couldn't read the training record.");
        h.status = 200;
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        expect(link()).toBeInTheDocument();
    });

    it('the link opens the training record in place, from the read already made', async () => {
        h.perms = new Set(['admin:user:update']);
        await showAwards();
        expect(screen.queryByTestId('training-record')).toBeNull();
        fireEvent.click(link()!);
        expect(link()).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByTestId('training-record')).toBeInTheDocument();
        expect(asked()).toHaveLength(1);
    });
});
