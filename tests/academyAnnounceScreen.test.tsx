import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, act, fireEvent } from '@testing-library/react';

// =============================================================================
// The member's Announce it on their certificate's line of the training record. Drawn exactly where the reader sent
// `announcedAt` (the server sends it to the member alone, when they may announce): offered while it is null, Announced
// with its date once it is a time, absent (never greyed) on every other line and for every other reader. Each outcome is
// said in words on the line: posted, Announced; no channel, no bot and a failed post, the server's own words.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    answer: {} as unknown,
    reads: [] as string[],
    rpcs: [] as Array<{ action: string; payload: unknown }>,
    rpc: null as null | (() => Promise<unknown>),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            return structuredClone(h.answer);
        },
    },
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        rpcAction: async (action: string, payload: unknown) => {
            h.rpcs.push({ action, payload });
            return h.rpc ? h.rpc() : undefined;
        },
    }),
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

import TrainingRecordPage from '../components/views/academy/transcript/TrainingRecord';
import { ACADEMY_WORDS } from '../lib/academy';

const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const cert = (id: number, name: string, more: Record<string, unknown> = {}) => ({
    certificate: { id, name }, awardedAt: '2026-09-22T09:00:00Z', reviewedAt: null, currency: 'current', dueAt: null, awardedBy: person(8, 'T. Aldren'), ...more,
});
const record = (certificates: unknown[]) => ({
    academyTranscript: { member: person(42, 'Deke Ruhl'), certificates, withdrawnCertificates: [{ name: 'Flight Basics', at: '2026-08-01T09:00:00Z', by: person(8, 'T. Aldren') }], enrolments: [], attendanceEverywhere: true },
});

const mount = async () => {
    render(<TrainingRecordPage id="42" />);
    await act(async () => undefined);
};
const lineOf = (name: string) => screen.getAllByTestId('training-record-certificate').find((l) => l.textContent?.includes(name))!;

beforeEach(() => {
    h.reads = [];
    h.rpcs = [];
    h.rpc = null;
    h.answer = record([cert(9, 'SAR Pilot II', { announcedAt: null }), cert(3, 'Medic', { announcedAt: '2026-10-01T10:00:00Z' })]);
});

describe('where Announce it is drawn', () => {
    it('only on the member\'s own held certificate not yet announced: a live control, never greyed', async () => {
        await mount();
        const control = within(lineOf('SAR Pilot II')).getByTestId('training-record-announce');
        expect(control).toHaveTextContent('Announce it');
        expect(control).toHaveAccessibleName('Announce SAR Pilot II');
        expect(control).not.toBeDisabled();
        expect(control).not.toHaveAttribute('aria-disabled');
        expect(control.className).not.toMatch(/opacity|grayscale|cursor-not-allowed/);
        expect(control.closest('[data-print-hide]')).not.toBeNull();
        // Sweep: on a phone Announce it and Announced each take a row of their own, the same place on every line.
        expect(control).toHaveClass('max-md:basis-full');
        expect(within(lineOf('Medic')).getByTestId('training-record-announced')).toHaveClass('max-md:basis-full');
        // An announced certificate says so, with its date, and offers nothing.
        const done = lineOf('Medic');
        expect(within(done).queryByTestId('training-record-announce')).toBeNull();
        expect(within(done).getByTestId('training-record-announced')).toHaveTextContent('Announced d(2026-10-01)');
        // A withdrawn certificate's line offers nothing.
        expect(within(screen.getByTestId('training-record-withdrawn')).queryByTestId('training-record-announce')).toBeNull();
        expect(screen.getAllByTestId('training-record-announce')).toHaveLength(1);
    });

    it('hidden on every line when the reader was sent no announcedAt (another reader, or a member who may not announce)', async () => {
        h.answer = record([cert(9, 'SAR Pilot II'), cert(3, 'Medic')]);
        await mount();
        expect(screen.getAllByTestId('training-record-certificate')).toHaveLength(2);
        expect(screen.queryByTestId('training-record-announce')).toBeNull();
        expect(screen.queryByTestId('training-record-announced')).toBeNull();
    });
});

describe('each outcome in words', () => {
    it('posted: the action names the certificate alone, the line says Announced, and the record is read again', async () => {
        h.rpc = async () => ({ certificationId: 9, announcedAt: '2026-10-29T10:00:00Z' });
        await mount();
        const reads = h.reads.length;
        await act(async () => { fireEvent.click(within(lineOf('SAR Pilot II')).getByTestId('training-record-announce')); });
        expect(h.rpcs).toEqual([{ action: 'academy:announce_certificate', payload: { certificationId: 9 } }]);
        expect(within(lineOf('SAR Pilot II')).getByTestId('training-record-announced')).toHaveTextContent('Announced d(2026-10-29)');
        expect(within(lineOf('SAR Pilot II')).queryByTestId('training-record-announce')).toBeNull();
        expect(h.reads.length).toBeGreaterThan(reads);
    });

    /** A refusal as apiService throws it: the words, with the code beside them. */
    const refusal = (code: keyof typeof ACADEMY_WORDS) => Object.assign(new Error(ACADEMY_WORDS[code].words), { code });

    for (const code of ['ANNOUNCE_NO_CHANNEL', 'ANNOUNCE_NO_BOT', 'ANNOUNCE_FAILED'] as const) {
        it(`${code}: the server's words on the line, and Announce it stays to try again (no second read)`, async () => {
            h.rpc = async () => { throw refusal(code); };
            await mount();
            const reads = h.reads.length;
            await act(async () => { fireEvent.click(within(lineOf('SAR Pilot II')).getByTestId('training-record-announce')); });
            const line = lineOf('SAR Pilot II');
            expect(within(line).getByRole('status')).toHaveTextContent(ACADEMY_WORDS[code].words);
            expect(within(line).getByTestId('training-record-announce')).toHaveTextContent('Announce it');
            expect(within(line).queryByTestId('training-record-announced')).toBeNull();
            expect(h.reads.length).toBe(reads);
        });
    }

    for (const code of ['CERT_ANNOUNCED', 'ANNOUNCE_UNCONFIRMED'] as const) {
        it(`${code}: the record is read again and the line redrawn as Announced, the words kept; Announce it gone`, async () => {
            h.rpc = async () => {
                // Announced elsewhere (another device), or kept as announced when Discord did not confirm: the server says so.
                h.answer = record([cert(9, 'SAR Pilot II', { announcedAt: '2026-10-29T09:00:00Z' }), cert(3, 'Medic', { announcedAt: '2026-10-01T10:00:00Z' })]);
                throw refusal(code);
            };
            await mount();
            const reads = h.reads.length;
            await act(async () => { fireEvent.click(within(lineOf('SAR Pilot II')).getByTestId('training-record-announce')); });
            await act(async () => undefined);
            expect(h.reads.length).toBeGreaterThan(reads);
            const line = lineOf('SAR Pilot II');
            expect(within(line).queryByTestId('training-record-announce')).toBeNull();
            expect(within(line).getByTestId('training-record-announced')).toHaveTextContent('Announced d(2026-10-29)');
            expect(within(line).getByRole('status')).toHaveTextContent(ACADEMY_WORDS[code].words);
        });
    }

    it('CERT_NOT_HELD (withdrawn while the record was open): the record is read again and the line is gone', async () => {
        h.rpc = async () => {
            h.answer = record([cert(3, 'Medic', { announcedAt: '2026-10-01T10:00:00Z' })]);
            throw refusal('CERT_NOT_HELD');
        };
        await mount();
        await act(async () => { fireEvent.click(within(lineOf('SAR Pilot II')).getByTestId('training-record-announce')); });
        await act(async () => undefined);
        const lines = screen.getAllByTestId('training-record-certificate').map((l) => l.textContent ?? '');
        expect(lines.some((t) => t.includes('SAR Pilot II'))).toBe(false);
        expect(screen.queryByTestId('training-record-announce')).toBeNull();
    });

    it('a refusal as apiService throws it, its request reference on the end: the words alone, never the id', async () => {
        h.rpc = async () => { throw Object.assign(new Error(`${ACADEMY_WORDS.ANNOUNCE_FAILED.words} (ref: 9f3c2a71-5b0e-4d2a-8c11-2f7a9e0b4d6c)`), { code: 'ANNOUNCE_FAILED' }); };
        await mount();
        await act(async () => { fireEvent.click(within(lineOf('SAR Pilot II')).getByTestId('training-record-announce')); });
        const words = within(lineOf('SAR Pilot II')).getByRole('status');
        expect(words).toHaveTextContent(ACADEMY_WORDS.ANNOUNCE_FAILED.words);
        expect(words.textContent).not.toMatch(/ref:|9f3c2a71/);
    });

    // Sweep: the status region is there, empty, before the press, and the refusal's words land in that same region.
    it('the status region is mounted empty before the press; the words land in it, never in a region mounted with them', async () => {
        h.rpc = async () => { throw refusal('ANNOUNCE_NO_CHANNEL'); };
        await mount();
        const before = within(lineOf('SAR Pilot II')).getByRole('status');
        expect(before.textContent).toBe('');
        await act(async () => { fireEvent.click(within(lineOf('SAR Pilot II')).getByTestId('training-record-announce')); });
        const after = within(lineOf('SAR Pilot II')).getByRole('status');
        expect(after).toBe(before);
        expect(after).toHaveTextContent(ACADEMY_WORDS.ANNOUNCE_NO_CHANNEL.words);
    });

    it('the words for a refusal with none: a plain retry line', async () => {
        h.rpc = async () => { throw new Error(''); };
        await mount();
        await act(async () => { fireEvent.click(within(lineOf('SAR Pilot II')).getByTestId('training-record-announce')); });
        expect(within(lineOf('SAR Pilot II')).getByRole('status')).toHaveTextContent("That didn't go through. Try again.");
    });
});
