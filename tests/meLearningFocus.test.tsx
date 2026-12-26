import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';
import { recordFor, recordFetch } from './fixtures/memberRecordPayload';

// Signature touch 07, verify fix 1: on My record › Awards a landed certificate's "Open your training record" replaces the
// Awards panel (and the button that held focus) with Learning. Keyboard focus is handed to the Learning tab once it is
// drawn, never left to fall to <body>. The REAL NavigationProvider and MeView, Academy on.

const SELF = 5;
const DAY = 24 * 60 * 60 * 1000;
const h = vi.hoisted(() => ({
    permissions: new Set<string>(['academy:view']),
    features: { academy: { enabled: true } } as Record<string, unknown>,
    fmt: Object.assign((iso?: string | null) => String(iso ?? ''), {
        prefs: { timezone: 'UTC', dateFormat: 'iso_24h' },
        date: (iso?: string | null) => String(iso ?? '').slice(0, 10),
        time: (iso?: string | null) => String(iso ?? '').slice(11, 16),
    }),
}));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ syncCurrentUserRoles: vi.fn() }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: SELF, name: 'Pilot Five', role: 'Member', roleId: 2, permissions: ['academy:view'] }, hasPermission: (p: string) => h.permissions.has(p), syncCurrentUserRoles: vi.fn() }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: 1, features: h.features }, rpcAction: async () => undefined }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [{ id: SELF, name: 'Pilot Five' }], dutyMode: 'off', shiftFor: () => null, units: [], securityClearances: [] }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrTransfers: [], hrRead: { answered: true, applicants: true, interviews: true, transfers: true, failed: false }, refreshHR: vi.fn(async () => undefined) }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: vi.fn(), openTransferModal: vi.fn(), openRequestClearanceModal: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span>{person?.name ?? ''}</span> }));
vi.mock('../components/views/personnel/profile/ProfileTab', () => ({ default: () => <div data-testid="profile-tab" /> }));
vi.mock('../components/views/personnel/SettingsTab', () => ({ default: () => <div data-testid="settings-tab" /> }));
vi.mock('../components/views/academy/transcript/MeLearning', () => ({ default: () => <div data-testid="learning-tab">Learning body</div> }));

const { NavigationProvider } = await import('../contexts/NavigationContext');
const MeView = (await import('../components/views/personnel/record/MeView')).default;

const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const transcript = {
    academyTranscript: {
        member: person(SELF, 'Pilot Five'),
        certificates: [{ certificate: { id: 9, name: 'Field dispatcher' }, awardedAt: new Date(Date.now() - DAY).toISOString(), reviewedAt: null, currency: 'current', dueAt: null, awardedBy: person(8, 'T. Aldren') }],
        withdrawnCertificates: [], enrolments: [], attendanceEverywhere: true,
    },
};

beforeEach(() => {
    window.localStorage.clear();
    const base = recordFetch({ [SELF]: recordFor(SELF, 'Pilot Five', { isSelf: true }) }, []);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('subset=academy_transcript')) return new Response(JSON.stringify(transcript), { status: 200, headers: { 'Content-Type': 'application/json' } });
        return base(input);
    }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Open your training record hands keyboard focus on (verify fix 1)', () => {
    it('from a landed certificate on Awards: Learning opens and the Learning tab holds focus, never <body>', async () => {
        render(<NavigationProvider><MeView /></NavigationProvider>);
        fireEvent.click(screen.getByRole('tab', { name: /Awards/ }));
        const moment = await screen.findByTestId('certificate-lands');
        const open = within(moment).getByRole('button', { name: 'Open your training record' });
        open.focus();
        expect(document.activeElement).toBe(open);
        await act(async () => { open.click(); });
        expect(screen.getByTestId('learning-tab')).toBeInTheDocument();
        expect(open.isConnected).toBe(false);
        const learning = screen.getByRole('tab', { name: 'Learning' });
        expect(learning).toHaveAttribute('aria-selected', 'true');
        expect(document.activeElement).toBe(learning);
    });

    it('a plain tab change moves no focus of its own (only the certificate\'s button hands it on)', async () => {
        render(<NavigationProvider><MeView /></NavigationProvider>);
        await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Learning' })); });
        expect(screen.getByTestId('learning-tab')).toBeInTheDocument();
        expect(document.activeElement).not.toBe(screen.getByRole('tab', { name: 'Learning' }));
    });
});
