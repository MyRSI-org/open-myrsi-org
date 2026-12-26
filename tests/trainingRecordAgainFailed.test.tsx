import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';

// ui-lows (from the sweep-academy verify probe): a failed read again behind a shown training record is said, on the
// Academy record page and on me > Learning (TrainingRecordOf), as the course, player, run and workspace pages say it.

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    answer: {} as unknown,
    fail: false,
    reads: [] as string[],
    rpc: null as null | (() => Promise<unknown>),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (h.fail) throw Object.assign(new Error('down'), { status: 500 });
            return structuredClone(h.answer);
        },
    },
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: async () => (h.rpc ? h.rpc() : undefined) }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: () => undefined }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 42 }, hasPermission: () => true }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import TrainingRecordPage, { TrainingRecordOf } from '../components/views/academy/transcript/TrainingRecord';

const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const cert = (id: number, name: string, more: Record<string, unknown> = {}) => ({
    certificate: { id, name }, awardedAt: '2026-09-22T09:00:00Z', reviewedAt: null, currency: 'current', dueAt: null, awardedBy: person(8, 'T. Aldren'), ...more,
});
const record = (certificates: unknown[]) => ({
    academyTranscript: { member: person(42, 'Deke Ruhl'), certificates, withdrawnCertificates: [], enrolments: [], attendanceEverywhere: true },
});

beforeEach(() => {
    h.reads = []; h.fail = false; h.rpc = null;
    h.answer = record([cert(9, 'SAR Pilot II', { announcedAt: null })]);
});

describe('the training record says a failed read again', () => {
    it('after Announce lands, a read again that fails is said (as the course, player, run and workspace pages do)', async () => {
        render(<TrainingRecordPage id="42" />);
        await act(async () => undefined);
        expect(screen.getByTestId('training-record-page')).toBeInTheDocument();
        h.rpc = async () => ({ certificationId: 9, announcedAt: '2026-10-29T10:00:00Z' });
        h.fail = true;
        const before = h.reads.length;
        await act(async () => { fireEvent.click(screen.getByTestId('training-record-announce')); });
        await act(async () => undefined);
        expect(h.reads.length).toBeGreaterThan(before); // the read again was made, and failed
        expect(screen.getByTestId('training-record-certificate')).toBeInTheDocument(); // the old record kept
        // The claim under test: the failure is said.
        expect(screen.queryByTestId('record-again-failed')).not.toBeNull();
    });

    it('me > Learning (TrainingRecordOf) says it too, and not before a read again fails', async () => {
        render(<TrainingRecordOf memberId={42} own />);
        await act(async () => undefined);
        expect(screen.queryByTestId('record-again-failed')).toBeNull();
        h.rpc = async () => ({ certificationId: 9, announcedAt: '2026-10-29T10:00:00Z' });
        h.fail = true;
        await act(async () => { fireEvent.click(screen.getByTestId('training-record-announce')); });
        await act(async () => undefined);
        expect(screen.getByTestId('training-record-certificate')).toBeInTheDocument();
        expect(screen.queryByTestId('record-again-failed')).not.toBeNull();
    });
});
