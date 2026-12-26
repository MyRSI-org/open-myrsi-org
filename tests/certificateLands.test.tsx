import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, act, cleanup } from '@testing-library/react';

// Signature touch 07: a certificate lands. On the member's own training record a certificate newly awarded to them opens on
// the kit AwardSeal's moment once (never again on a reload), with Announce it only where the reader sent the line's
// announcedAt; with Reduce motion the seal stands still and the ticks are not drawn. The member's own file lands it too (its
// Awards tab, from the training record read it already makes), and either screen marks it.

const DAY = 24 * 60 * 60 * 1000;

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    answer: {} as unknown,
    me: 42,
}));
vi.mock('../services/apiService', () => ({
    default: { getStateSubset: async () => structuredClone(h.answer) },
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: async () => undefined, orgMeta: { features: { academy: { enabled: true } } } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: () => undefined }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: h.me }, hasPermission: () => true }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import TrainingRecordPage from '../components/views/academy/transcript/TrainingRecord';
import AwardsTrainingRecord from '../components/views/academy/transcript/AwardsTrainingRecord';
import { awardKey, landingAward, LANDING_WINDOW_MS } from '../components/views/academy/transcript/certificateLands';

const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const cert = (id: number, name: string, more: Record<string, unknown> = {}) => ({
    certificate: { id, name }, awardedAt: ago(DAY), reviewedAt: null, currency: 'current', dueAt: null, awardedBy: person(8, 'T. Aldren'), ...more,
});
const record = (certificates: unknown[], memberId = 42) => ({
    academyTranscript: { member: person(memberId, 'Deke Ruhl'), certificates, withdrawnCertificates: [], enrolments: [], attendanceEverywhere: true },
});

const mount = async () => {
    const r = render(<TrainingRecordPage id="42" />);
    await act(async () => undefined);
    return r;
};
const moment = () => screen.queryByTestId('certificate-lands');

beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-motion');
    h.me = 42;
    h.answer = record([cert(9, 'Field dispatcher', { announcedAt: null }), cert(3, 'Medic', { awardedAt: ago(40 * DAY), announcedAt: null })]);
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    document.documentElement.removeAttribute('data-motion');
});

describe('a certificate lands on the member\'s own record', () => {
    it('the newly awarded certificate opens on the AwardSeal moment: its name, who issued it, the ticks, and Announce it', async () => {
        await mount();
        const m = moment()!;
        expect(m).not.toBeNull();
        expect(m.querySelector('[data-award-moment]')).not.toBeNull();
        expect(m).toHaveTextContent('Field dispatcher');
        expect(m).not.toHaveTextContent('Medic');
        expect(within(m).getByTestId('member-chip')).toHaveTextContent('T. Aldren');
        expect(m.querySelector('[data-award-glyph]')).toHaveClass('sf-award-seal');
        expect(m.querySelectorAll('[data-award-tick]')).toHaveLength(12);
        expect(within(m).getByTestId('training-record-announce')).toHaveAccessibleName('Announce Field dispatcher');
        expect(m).toHaveAttribute('data-print-hide');
    });

    it("The landing line's Announce it is the moment's, never a second one on the line; another line keeps its own", async () => {
        await mount();
        const lines = screen.getAllByTestId('training-record-certificate');
        const field = lines.find((l) => /Field dispatcher/.test(l.textContent ?? ''))!;
        const medic = lines.find((l) => /Medic/.test(l.textContent ?? ''))!;
        expect(within(field).queryByTestId('training-record-announce')).toBeNull();
        expect(within(medic).getByTestId('training-record-announce')).toBeInTheDocument();
    });

    it('plays once: the next opening (a reload) draws the plain record', async () => {
        const first = await mount();
        expect(moment()).not.toBeNull();
        first.unmount();
        await mount();
        expect(moment()).toBeNull();
        expect(screen.getAllByTestId('training-record-certificate')).toHaveLength(2);
    });

    it('with Reduce motion the seal stands still and the ticks are not drawn; the words carry it', async () => {
        document.documentElement.setAttribute('data-motion', 'reduce');
        await mount();
        const m = moment()!;
        expect(m.querySelectorAll('[data-award-tick]')).toHaveLength(0);
        expect(m).toHaveTextContent('Field dispatcher');
    });

    it('no announce act sent for the line: no Announce it, never greyed', async () => {
        h.answer = record([cert(9, 'Field dispatcher')]);
        await mount();
        expect(moment()).not.toBeNull();
        expect(within(moment()!).queryByTestId('training-record-announce')).toBeNull();
    });

    it('another member\'s record never lands, nor does an old award', async () => {
        h.me = 7;
        await mount();
        expect(moment()).toBeNull();
        cleanup();
        h.me = 42;
        h.answer = record([cert(3, 'Medic', { awardedAt: ago(40 * DAY) })]);
        await mount();
        expect(moment()).toBeNull();
    });

    it('storage that cannot be read lands nothing (never a moment on every load)', async () => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        await mount();
        expect(moment()).toBeNull();
    });
});

describe("a certificate lands on the member's own file", () => {
    const mountFile = async (onOpenRecord?: () => void) => {
        const r = render(<AwardsTrainingRecord memberId={42} onOpenRecord={onOpenRecord} />);
        await act(async () => undefined);
        return r;
    };

    it('the Awards tab lands it from the training record read, with Announce it and Open your training record', async () => {
        const open = vi.fn();
        await mountFile(open);
        const m = moment()!;
        expect(m).not.toBeNull();
        expect(m).toHaveTextContent('Field dispatcher');
        expect(within(m).getByTestId('training-record-announce')).toBeInTheDocument();
        act(() => within(m).getByRole('button', { name: 'Open your training record' }).click());
        expect(open).toHaveBeenCalledTimes(1);
    });

    it('lands once across both screens: after the file, the training record opens plain', async () => {
        const file = await mountFile(() => undefined);
        expect(moment()).not.toBeNull();
        file.unmount();
        await mount();
        expect(moment()).toBeNull();
    });

    it("The training record opened under the moment lands no second one, and Announce it is the moment's alone", async () => {
        await mountFile(() => undefined);
        act(() => screen.getByTestId('awards-training-record-link').click());
        expect(screen.getByTestId('training-record')).toBeInTheDocument();
        expect(screen.getAllByTestId('certificate-lands')).toHaveLength(1);
        const announces = screen.getAllByTestId('training-record-announce').map((b) => b.getAttribute('aria-label') ?? b.textContent);
        expect(announces.filter((n) => /Field dispatcher/.test(String(n)))).toHaveLength(1);
        expect(announces.filter((n) => /Medic/.test(String(n)))).toHaveLength(1);
    });

    it("no opener passed: no Open your training record; another member's file never lands", async () => {
        await mountFile();
        expect(within(moment()!).queryByTestId('certificate-lands-open')).toBeNull();
        cleanup();
        window.localStorage.clear();
        h.me = 7;
        await mountFile(() => undefined);
        expect(screen.getByTestId('awards-training-record')).toBeInTheDocument();
        expect(moment()).toBeNull();
    });
});

describe('which award lands', () => {
    const a = (id: number, awardedAt: string) => ({ certificate: { id }, awardedAt });

    it('the newest inside the window and not yet shown; a certificate awarded again lands again', () => {
        const now = Date.now();
        const old = a(1, new Date(now - LANDING_WINDOW_MS - DAY).toISOString());
        const older = a(2, new Date(now - 3 * DAY).toISOString());
        const newest = a(3, new Date(now - DAY).toISOString());
        expect(landingAward([old, older, newest], new Set(), now)).toBe(newest);
        expect(landingAward([old, older, newest], new Set([awardKey(newest)]), now)).toBe(older);
        expect(landingAward([old], new Set(), now)).toBeNull();
        const again = a(3, new Date(now - 60_000).toISOString());
        expect(landingAward([again], new Set([awardKey(newest)]), now)).toBe(again);
        expect(landingAward([newest], null, now)).toBeNull();
    });
});
