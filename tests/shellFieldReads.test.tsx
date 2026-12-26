import React, { Profiler } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { DataContextType } from '../types';

// =============================================================================
// The always-mounted shell reads the data value field by field (useDataField), never whole, so it re-renders only when a
// field it reads changes. The REAL Header (with the real bell inside), Sidebar, HeaderNotificationsBell and
// JumpToSources, under the field store DataProvider gives (contexts/dataFieldContext.ts), with useData() refused: a shell
// file, or a helper hook it calls, that goes back to the whole value fails here at its first render. Commits counted with
// a React Profiler: a field none of them reads commits nothing, one each reads commits once. AddressableRecords and
// DashboardApp's AppContent are held the same way in their own harnesses (tests/addressableRecords.test.tsx,
// tests/dashboardGates.test.tsx).
// =============================================================================

vi.mock('../contexts/DataContext', () => ({
    useData: () => { throw new Error('the shell read the whole data value (useData); it reads by field (useDataField)'); },
}));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    const user = { id: 7, name: 'Ghostlight Vance', avatarUrl: '/a.png', role: 'Member', isDuty: false, rank: { name: 'Ensign' }, timezone: 'UTC', dateFormat: 'DD/MM/YYYY' };
    const noop = () => Promise.resolve();
    const auth = {
        currentUser: user, logout: () => undefined, hasPermission: (p: string) => permissionSatisfied(['warehouse:view', 'user:toggle_duty', 'request:dispatch', 'operations:view'], p),
        idleTime: 0, startDuty: noop, topUpDuty: noop, endDuty: noop, formCrew: noop, joinCrew: noop, leaveCrew: noop,
    };
    const fmt = { prefs: { dateFormat: 'DD/MM/YYYY', timezone: 'UTC' }, formatDate: (s: string) => s, formatDateTime: (s: string) => s };
    return { useAuth: () => auth, useFormatDate: () => fmt };
});
vi.mock('../contexts/ConfigContext', () => {
    const config = { brandingConfig: { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30 }, radioConfig: {}, starCommsConfig: {}, serviceTypes: [], serverBuildVersion: null };
    return { useConfig: () => config };
});
vi.mock('../contexts/GovernmentContext', () => {
    const gov = { governmentsFeatureConfig: { enabled: false } };
    return { useGovernment: () => gov };
});
vi.mock('../hooks/usePWAInstall', () => {
    const pwa = { canInstall: false, isInstalled: false, promptInstall: () => undefined };
    return { usePWAInstall: () => pwa };
});
vi.mock('../contexts/MembersContext', () => {
    const members = {
        allUsers: [], dutyMode: 'off', onDutyCount: 0, specializationTags: [], elements: [], elementsUnknown: false, elementsWithheld: false,
        myElement: null, myWatch: null, myWatchUnknown: false, myShift: null, dutyReads: 0,
    };
    return { useMembers: () => members };
});
vi.mock('../contexts/NotificationContext', () => {
    const notification = { volume: 50, setVolume: () => undefined, addToast: () => undefined, playSound: () => undefined };
    return { useNotification: () => notification };
});
vi.mock('../contexts/NavigationContext', () => {
    const nav = {
        isRadioOpen: false, setIsRadioOpen: () => undefined, isTogglingDuty: false, openMe: () => undefined,
        openFinances: () => undefined, openPeopleOps: () => undefined, setActiveView: () => undefined,
    };
    return { useNavigation: () => nav };
});
vi.mock('../contexts/ModalRegistryContext', () => {
    const registry = { openIssueEamModal: () => undefined };
    return { useModalRegistry: () => registry };
});
vi.mock('../contexts/RadioContext', () => {
    const radio = { isConnected: false, isTransmitting: false, activeSpeakers: [], nets: [], talkRoom: null };
    return { useRadio: () => radio };
});
vi.mock('../contexts/PersistentNotificationsContext', () => {
    const inbox = { markAllRead: () => undefined };
    return { usePersistentNotifications: () => inbox };
});
vi.mock('../hooks/useActionRequired', () => {
    const feed = { needsYou: [], happened: [], openActionCount: 0, unreadCount: 0 };
    return { useActionRequired: () => feed };
});
vi.mock('../lib/audioCache', () => ({ playCachedSound: () => undefined }));
vi.mock('../contexts/OperationsContext', () => {
    const ops = { operations: [] };
    return { useOperations: () => ops };
});
vi.mock('../contexts/RequestsContext', () => {
    const requests = { hydratedServiceRequests: [] };
    return { useRequests: () => requests };
});
vi.mock('../contexts/EamContext', () => {
    const openEam = async () => undefined;
    return { useOpenEam: () => openEam };
});
vi.mock('../components/shared/ui/surface/memberChipRoster', async (orig) => {
    const real = await orig<typeof import('../components/shared/ui/surface/memberChipRoster')>();
    return { ...real, useMemberChipRoster: () => real.EMPTY_MEMBER_CHIP_ROSTER };
});

const { createDataFieldStore, DataFieldContext } = await import('../contexts/dataFieldContext');
const Header = (await import('../components/layout/Header')).default;
const Sidebar = (await import('../components/layout/Sidebar')).default;
const HeaderNotificationsBell = (await import('../components/layout/HeaderNotificationsBell')).default;
const JumpToSources = (await import('../components/layout/JumpToSources')).default;

afterEach(() => { cleanup(); });

const BASE = {
    orgMeta: { features: { warehouse: { enabled: true }, operations: { enabled: true } }, clientRoleId: 3, memberCount: 2 },
    governmentsFeatureConfig: { enabled: false },
    hydratedServiceRequests: [],
    wikiPages: [],
    platformSettings: { maintenance_mode: false },
} as unknown as DataContextType;

/** Mounts `ui` under a field store and counts the commits a change of one field makes. */
function mountUnderStore(ui: React.ReactNode) {
    const store = createDataFieldStore(BASE);
    let commits = 0;
    render(
        <DataFieldContext value={store}>
            <Profiler id="shell" onRender={() => { commits += 1; }}>{ui}</Profiler>
        </DataFieldContext>,
    );
    /** Sets one field to a new value and answers the commits it caused. */
    const change = <K extends keyof DataContextType>(key: K, value: DataContextType[K]): number => {
        const before = commits;
        act(() => store.set({ ...store.get(), [key]: value }));
        return commits - before;
    };
    return { change };
}

const wikiPage = { id: 'p1', parentPageId: null, title: 'Standing orders', classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-11-01T00:00:00Z' };
const movedOrgMeta = () => ({ ...(BASE.orgMeta as object), memberCount: 3 }) as DataContextType['orgMeta'];

describe('The real shell reads the data value by field', () => {
    it('Header (and its bell): the Wiki tree and the platform settings commit nothing; orgMeta commits once', () => {
        const { change } = mountUnderStore(
            <Header activeView="dashboard" setActiveView={() => undefined} toggleMobileSidebar={() => undefined} isMobileSidebarOpen={false} />,
        );
        expect(change('wikiPages', [wikiPage] as unknown as DataContextType['wikiPages'])).toBe(0);
        expect(change('platformSettings', { maintenance_mode: true } as DataContextType['platformSettings'])).toBe(0);
        expect(change('orgMeta', movedOrgMeta())).toBe(1);
    });

    it('Sidebar: the Wiki tree commits nothing; orgMeta and the requests commit once each', () => {
        const { change } = mountUnderStore(
            <Sidebar activeView="dashboard" setActiveView={() => undefined} isSidebarCollapsed={false} setIsSidebarCollapsed={() => undefined} isMobileOpen={false} setIsMobileOpen={() => undefined} />,
        );
        expect(change('wikiPages', [wikiPage] as unknown as DataContextType['wikiPages'])).toBe(0);
        expect(change('orgMeta', movedOrgMeta())).toBe(1);
        expect(change('hydratedServiceRequests', [] as DataContextType['hydratedServiceRequests'])).toBe(1);
    });

    it('HeaderNotificationsBell: the requests commit nothing; orgMeta commits once', () => {
        const { change } = mountUnderStore(<HeaderNotificationsBell />);
        expect(change('hydratedServiceRequests', [] as DataContextType['hydratedServiceRequests'])).toBe(0);
        expect(change('orgMeta', movedOrgMeta())).toBe(1);
    });

    it('JumpToSources: the requests and the platform settings commit nothing; the Wiki tree commits once', () => {
        const { change } = mountUnderStore(<JumpToSources><span /></JumpToSources>);
        expect(change('hydratedServiceRequests', [] as DataContextType['hydratedServiceRequests'])).toBe(0);
        expect(change('platformSettings', { maintenance_mode: true } as DataContextType['platformSettings'])).toBe(0);
        expect(change('wikiPages', [wikiPage] as unknown as DataContextType['wikiPages'])).toBe(1);
    });
});
