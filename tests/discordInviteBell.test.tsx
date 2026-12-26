import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { PersistentNotification } from '../types';

// =============================================================================
// An invite onto a Discord net is joined in Discord, and the dock draws no Discord invite, so its bell row opens the channel
// itself (`metadata.discordJoinHref`, the exact shape of Discord's channel address) instead of a dock with nothing in it. Any
// other row (a LiveKit invite, a bad address) opens its link as before. The REAL hook and bell against a mocked spine.
// =============================================================================

const FMT = vi.hoisted(() => ({ fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }) }));
const { spine, nav } = vi.hoisted(() => ({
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
    nav: { setActiveView: vi.fn(), setIsRadioOpen: vi.fn() },
}));

vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotifications: () => spine }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ hydratedServiceRequests: [], orgMeta: { features: {} }, rpcAction: vi.fn(async () => []) }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [] }) }));
vi.mock('../contexts/IntelContext', () => ({ useIntel: () => ({ activeBulletins: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentElections: [], governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, role: 'Member' }, hasPermission: () => false }),
    useFormatDate: () => FMT.fmt,
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ ...nav, viewRequestDetails: vi.fn(), setSelectedBulletin: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn() } }));

const HeaderNotificationsBell = (await import('../components/layout/HeaderNotificationsBell')).default;
const { ActionRequiredProvider } = await import('../contexts/ActionRequiredProvider');
const { discordJoinHrefOf, DISCORD_JOIN_HREF_RE } = await import('../lib/notificationSpine');

const HREF = 'https://discord.com/channels/200000000000000002/400000000000000001';
let nextId = 900;
const row = (over: Partial<PersistentNotification>): PersistentNotification => ({
    id: nextId++, type: 'comms_move', title: 'A notice', body: '', link: 'radio', metadata: {}, readAt: null,
    createdAt: new Date(Date.now() - 60_000).toISOString(), kind: 'fyi', category: 'ops_duty', source: 'comms_move', sourceId: null,
    resolvedAt: null, resolvedBy: null, voice: null, recipients: null, ...over,
});

let opened: ReturnType<typeof vi.fn>;
beforeEach(() => {
    opened = vi.fn();
    vi.stubGlobal('open', opened);
    nav.setActiveView.mockClear();
    nav.setIsRadioOpen.mockClear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function openRow(title: string) {
    render(<HeaderNotificationsBell />, { wrapper: ActionRequiredProvider });
    fireEvent.click(screen.getByRole('button', { name: /Notifications/ }));
    fireEvent.click(screen.getByText(title));
}

describe('a Discord invite\'s bell row opens the channel', () => {
    it('the row carrying the channel\'s address opens it in Discord, and not the dock', () => {
        spine.notifications = [row({ title: 'You\'re invited to Hangar Bay', body: 'Join it in Discord.', sourceId: 'm1', metadata: { discordJoinHref: HREF } })];
        openRow('You\'re invited to Hangar Bay');
        expect(opened).toHaveBeenCalledWith(HREF, '_blank', 'noopener,noreferrer');
        expect(nav.setIsRadioOpen).not.toHaveBeenCalled();
        expect(nav.setActiveView).not.toHaveBeenCalled();
    });

    it('a LiveKit invite (no address) opens its link as before, never a window', () => {
        spine.notifications = [row({ title: 'You\'re invited to Rescue 1', body: 'Open the radio to join.', sourceId: 'm2' })];
        openRow('You\'re invited to Rescue 1');
        expect(opened).not.toHaveBeenCalled();
    });

    it('an address of any other shape is no address', () => {
        for (const bad of ['https://evil.example/channels/1/2', `${HREF}/extra`, 'http://discord.com/channels/200000000000000002/400000000000000001', 42, null]) {
            expect(discordJoinHrefOf({ discordJoinHref: bad }), String(bad)).toBeNull();
        }
        expect(discordJoinHrefOf(null)).toBeNull();
        expect(discordJoinHrefOf({ discordJoinHref: HREF })).toBe(HREF);
        expect(DISCORD_JOIN_HREF_RE.test(HREF)).toBe(true);
    });
});
