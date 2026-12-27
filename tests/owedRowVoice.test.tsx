import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const FMT = vi.hoisted(() => ({ fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }) }));
import { render as renderBare, screen, fireEvent, within } from '@testing-library/react';
import type { PersistentNotification } from '../types';

// =============================================================================
// Who is speaking, on the bell's and the needs-you rail's rows. The spine row carries `voice` (001's column: `org` = an
// EAM, `build` = a release notice); hooks/useActionRequired carries it onto the item and both renderers hand it to the kit
// OwedRow, which draws the kit VoiceMark: first on the bell's kind line, at the start of the rail's one meta line. A
// module's own notice (no voice) and a value the spine never writes wear no mark. The REAL hook, bell, rail and kit
// against a mocked spine and contexts.
// =============================================================================

const { spine, perms } = vi.hoisted(() => ({
    spine: {
        notifications: [] as unknown[],
        unreadCount: 0,
        openActionCount: 0,
        loaded: true,
        refresh: vi.fn(async () => undefined),
        markRead: vi.fn(async () => undefined),
        markAllRead: vi.fn(async () => undefined),
        deleteNotification: vi.fn(async () => undefined),
    },
    perms: new Set<string>(),
}));

vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotifications: () => spine }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ hydratedServiceRequests: [], orgMeta: { features: {} }, rpcAction: vi.fn(async () => []) }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [] }) }));
vi.mock('../contexts/IntelContext', () => ({ useIntel: () => ({ activeBulletins: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentElections: [], governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, role: 'Member' }, hasPermission: (p: string) => perms.has(p) }),
    useFormatDate: () => FMT.fmt,
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn(), viewRequestDetails: vi.fn(), setSelectedBulletin: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn() } }));

import HeaderNotificationsBell from '../components/layout/HeaderNotificationsBell';
import NeedsYouRail from '../components/views/home/NeedsYouRail';
import { ActionRequiredProvider } from '../contexts/ActionRequiredProvider';

const render = (ui: React.ReactElement) => renderBare(ui, { wrapper: ActionRequiredProvider });

const HOUR = 60 * 60_000;
let nextId = 500;
const row = (over: Partial<PersistentNotification> & { agoMs: number }): PersistentNotification => {
    const { agoMs, ...rest } = over;
    return {
        id: nextId++, type: 'push', title: 'A notice', body: '', link: null, metadata: {}, readAt: null,
        createdAt: new Date(Date.now() - agoMs).toISOString(), kind: 'fyi', category: 'about_me', source: null, sourceId: null,
        resolvedAt: null, resolvedBy: null, voice: null, recipients: null, ...rest,
    };
};

/** The EAM's bell row (lib/db/eam.ts: fyi, emergency, voice org), an owed uplift row (voice build), a module's own notice. */
function fixture() {
    const eam = row({ title: 'Emergency message from Kael Drexler', body: 'Open it now.', category: 'emergency', source: 'eam', sourceId: 'e1', type: 'eam', voice: 'org', agoMs: HOUR });
    const owedBuild = row({ title: '6 hull placements couldn’t be moved', body: 'Listed, not lost.', kind: 'action', category: 'work', source: 'uplift', sourceId: 'u1', voice: 'build', recipients: 1, agoMs: 2 * HOUR });
    const moduleRow = row({ title: 'A deposit was confirmed', category: 'work', source: 'finance', sourceId: 'f1', agoMs: 3 * HOUR });
    const strange = row({ title: 'A row with a voice the spine never writes', category: 'work', source: 'odd', sourceId: 'o1', voice: 'marketing' as unknown as 'org', agoMs: 4 * HOUR });
    spine.notifications = [eam, owedBuild, moduleRow, strange];
    spine.openActionCount = 1;
    return { eam, owedBuild, moduleRow, strange };
}

const listRowFor = (title: string): HTMLElement => {
    const el = screen.getByText(title).closest('[role="listitem"]');
    expect(el, `the row for "${title}"`).not.toBeNull();
    return el as HTMLElement;
};

beforeEach(() => {
    spine.notifications = [];
    spine.openActionCount = 0;
    perms.clear();
});

describe('the bell: the voice word first on the kind line', () => {
    it('an EAM row wears EAM (heard as "Emergency message from your org"); an owed release row wears RELEASE; a module notice wears none', () => {
        fixture();
        render(<HeaderNotificationsBell />);
        fireEvent.click(screen.getByRole('button', { name: /Notifications/ }));

        const eam = listRowFor('Emergency message from Kael Drexler');
        const eamMark = eam.querySelector('[data-voice]');
        expect(eamMark).toHaveAttribute('data-voice', 'org');
        expect(within(eam).getByText('EAM')).toHaveAttribute('aria-hidden', 'true');
        expect(within(eam).getByText('Emergency message from your org')).toHaveClass('sr-only');
        // First on the kind line: the mark comes before the kind chip (FYI) and the age.
        const kindLine = eamMark?.parentElement as HTMLElement;
        expect(kindLine.firstElementChild).toBe(eamMark);
        expect(within(kindLine).getByText('FYI')).toBeInTheDocument();

        const owed = listRowFor('6 hull placements couldn’t be moved');
        expect(owed.querySelector('[data-voice]')).toHaveAttribute('data-voice', 'build');
        expect(within(owed).getByText('RELEASE')).toBeInTheDocument();

        expect(listRowFor('A deposit was confirmed').querySelector('[data-voice]')).toBeNull();
        expect(listRowFor('A row with a voice the spine never writes').querySelector('[data-voice]')).toBeNull();
    });
});

describe('the needs-you rail: the voice word at the start of the one meta line', () => {
    it('the owed release row carries RELEASE first in its meta line; the rail never draws a kind line', () => {
        fixture();
        render(<NeedsYouRail />);
        const rail = screen.getByRole('region', { name: 'Action required' });
        const owed = within(rail).getByText('6 hull placements couldn’t be moved').closest('[role="listitem"]') as HTMLElement;
        const meta = owed.querySelector('[data-owed-meta]') as HTMLElement;
        expect(meta.firstElementChild).toHaveAttribute('data-voice', 'build');
        expect(meta).toHaveTextContent(/RELEASE/);
        expect(meta).toHaveTextContent(/Listed, not lost\./);
        expect(within(owed).queryByText('Action')).toBeNull();
    });

    it('only owed work reaches the rail: the EAM (an fyi) and the module notice are not on it', () => {
        fixture();
        render(<NeedsYouRail />);
        const rail = screen.getByRole('region', { name: 'Action required' });
        expect(within(rail).queryByText('Emergency message from Kael Drexler')).toBeNull();
        expect(within(rail).getAllByRole('listitem')).toHaveLength(1);
    });
});
