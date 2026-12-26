import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

// =============================================================================
// One h1 per screen, owned by the page's ModuleHeader or PageBar; the top bar carries nothing view-specific and no
// heading. A representative page of each module (its header as the module draws it: the kit ModuleHeader under the
// module's own definition, the tab modules' TabModuleHeader, a record's PageBar, and two real views whose roots used to
// fade in) inside the REAL shell: exactly one h1, inside <main>, none in the bar or the sidebar. No view root fades in on
// its own (the page transition is the view change's; a second fade doubled it).
// =============================================================================

vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    const user = { id: 7, name: 'Ghostlight Vance', avatarUrl: '/a.png', role: 'Member', isDuty: false, rank: { name: 'Ensign' }, timezone: 'UTC', dateFormat: 'DD/MM/YYYY' };
    const noop = () => Promise.resolve();
    return {
        useAuth: () => ({
            currentUser: user, logout: () => undefined, hasPermission: (p: string) => permissionSatisfied(['warehouse:view', 'user:toggle_duty', 'request:dispatch', 'operations:view'], p),
            idleTime: 0, startDuty: noop, topUpDuty: noop, endDuty: noop, formCrew: noop, joinCrew: noop, leaveCrew: noop,
        }),
        useFormatDate: () => ({ prefs: { dateFormat: 'DD/MM/YYYY', timezone: 'UTC' }, formatDate: (s: string) => s, formatDateTime: (s: string) => s }),
    };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: { warehouse: { enabled: true }, operations: { enabled: true } }, clientRoleId: 3 }, hydratedServiceRequests: [], governmentsFeatureConfig: { enabled: false } }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: 'Lyra Org', iconUrl: '/icon.svg', dutyTimeoutMinutes: 30 }, radioConfig: {}, starCommsConfig: {}, serviceTypes: [], serverBuildVersion: null }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../hooks/usePWAInstall', () => ({ usePWAInstall: () => ({ canInstall: false, isInstalled: false, promptInstall: () => undefined }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: [], dutyMode: 'off', onDutyCount: 0, specializationTags: [], elements: [], elementsUnknown: false, elementsWithheld: false,
        myElement: null, myWatch: null, myWatchUnknown: false, myShift: null, dutyReads: 0,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ volume: 50, setVolume: () => undefined, addToast: () => undefined, playSound: () => undefined }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        isRadioOpen: false, setIsRadioOpen: () => undefined, isTogglingDuty: false, openMe: () => undefined,
        openFinances: () => undefined, openPeopleOps: () => undefined, setActiveView: () => undefined,
    }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: () => undefined }) }));
vi.mock('../contexts/RadioContext', () => ({ useRadio: () => ({ isConnected: false, isTransmitting: false, activeSpeakers: [], nets: [], talkRoom: null }) }));
vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotifications: () => ({ markAllRead: () => undefined }) }));
vi.mock('../hooks/useActionRequired', () => ({ useActionRequired: () => ({ needsYou: [], happened: [], openActionCount: 0, unreadCount: 0 }) }));
vi.mock('../lib/audioCache', () => ({ playCachedSound: () => undefined }));

const Header = (await import('../components/layout/Header')).default;
const Sidebar = (await import('../components/layout/Sidebar')).default;
const { ModuleHeader, PageBar } = await import('../components/shared/ui');
const { TabModuleHeader } = await import('../components/shared/nav/TabModuleNav');
const { MODULE_NAV, TAB_MODULE_NAV } = await import('../lib/moduleNav');
const TermsOfServiceView = (await import('../components/views/help/TermsOfServiceView')).default;

afterEach(() => { cleanup(); });

/** DashboardApp's frame: the sidebar, then the column holding the bar and <main>. */
function Shell({ view, children }: { view: string; children: React.ReactNode }) {
    return (
        <div data-shell-root="">
            <Sidebar activeView={view} setActiveView={() => undefined} isSidebarCollapsed={false} setIsSidebarCollapsed={() => undefined} isMobileOpen={false} setIsMobileOpen={() => undefined} />
            <div>
                <Header activeView={view} setActiveView={() => undefined} toggleMobileSidebar={() => undefined} isMobileSidebarOpen={false} />
                <main id="main" data-capture-content=""><div key={view}>{children}</div></main>
            </div>
        </div>
    );
}

function oneH1(title: string) {
    const all = [...document.querySelectorAll('h1')];
    expect(all.map((h) => h.textContent?.trim()), 'one h1 on the screen').toEqual([title]);
    expect(screen.getByRole('main').contains(all[0])).toBe(true);
    expect(screen.getByTestId('shell-header').querySelector('h1, h2, [role="heading"]')).toBeNull();
    expect(screen.getByRole('complementary', { name: 'Sidebar' }).querySelector('h1')).toBeNull();
    expect(screen.getByRole('main').querySelector('.animate-fade-in')).toBeNull();
}

describe('one h1 per screen, inside the real shell', () => {
    for (const [key, def] of Object.entries(MODULE_NAV)) {
        it(`${def.label}: the module's header is the one h1`, () => {
            const sections = def.sections.map((s, i) => ({ key: s.key, label: s.label, icon: s.icon, current: i === 0, onSelect: () => undefined }));
            render(<Shell view={key}><ModuleHeader icon={def.icon} title={def.label} sections={sections} sectionsLabel={def.label} /></Shell>);
            oneH1(def.label);
        });
    }

    for (const key of Object.keys(TAB_MODULE_NAV) as Array<keyof typeof TAB_MODULE_NAV>) {
        it(`${TAB_MODULE_NAV[key].label}: the tab module's header is the one h1`, () => {
            render(<Shell view={key}><TabModuleHeader module={key} sections={[]} here={null} onTab={() => undefined} /></Shell>);
            oneH1(TAB_MODULE_NAV[key].label);
        });
    }

    it('a record page: its PageBar\'s last crumb is the one h1, and the bar names nobody', () => {
        render(<Shell view="member-record"><PageBar icon="fa-users" crumbs={[{ label: 'Personnel', onClick: () => undefined }, { label: 'Mercer Kade' }]} /></Shell>);
        oneH1('Mercer Kade');
        expect(screen.getByTestId('shell-header')).not.toHaveTextContent('Mercer Kade');
    });

    it('Terms for clients (a real view, a page of Help): one h1, Help\'s header\'s, and its root does not fade in', () => {
        render(<Shell view="tos"><TermsOfServiceView /></Shell>);
        oneH1('Help');
    });
});
