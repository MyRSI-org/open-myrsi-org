
import React, { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import BootSplash from './components/shared/BootSplash';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { DataProvider, defaultIconUrl } from './contexts/DataContext';
import { useDataField } from './contexts/useDataField';
import { normalizeHexColor } from './lib/color';
import { accentRampVars, doorThemeOf, SKY_VAR_NAMES } from './lib/orgTheme';
import TenantSurface from './components/layout/TenantSurface';
import { ShellTopStackSlot } from './components/layout/shellTopStack';
import { DataCoreProvider } from './contexts/DataCoreContext';
import { MembersProvider } from './contexts/MembersContext';
import { DutyLineProvider } from './contexts/DutyLineProvider';
import { ConfigProvider, useConfig } from './contexts/ConfigContext';
import { OperationsProvider } from './contexts/OperationsContext';
import { IntelProvider } from './contexts/IntelContext';
import { HRProvider } from './contexts/HRContext';
import { WarehouseProvider } from './contexts/WarehouseContext';
import { FleetProvider } from './contexts/FleetContext';
import { GovernmentProvider } from './contexts/GovernmentContext';
import { RequestsProvider } from './contexts/RequestsContext';
import { AnnouncementsProvider } from './contexts/AnnouncementsContext';
import { FinancesProvider } from './contexts/FinancesContext';
import { QuartermasterProvider } from './contexts/QuartermasterContext';
import { UIProvider, useUIActions, useUIPlace, useModalState, useShellFlags, useToasts, useConfirmState, useSoundVolume } from './contexts/UIContext';
import { RadioProvider } from './contexts/RadioContext';
import { SearchProvider } from './contexts/SearchContext';
import { PersistentNotificationsProvider } from './contexts/PersistentNotificationsContext';
import { HIDPTTProvider } from './contexts/HIDPTTContext';
import { ReportSheetProvider } from './components/help/report/ReportSheetHost';
import { HelpPanelProvider } from './components/help/panel/helpPanelContext';
import HelpPanel from './components/help/HelpPanel';
import { EamProvider } from './contexts/EamContext';
import { MarketplaceLiveWorkProvider } from './contexts/MarketplaceLiveWorkContext';
import { ReadMemoryProvider } from './contexts/ReadMemoryProvider';
import { ActionRequiredProvider } from './contexts/ActionRequiredProvider';
import { HydratedServiceRequest, type EamTemplateKey, type HydratedHRApplication } from './types';
import type { UnitTab } from './lib/addressable';
import type { ViewGateContext } from './lib/navManifest';
import { EAM_SEND_PERMISSION } from './lib/eam';
import { BROADCASTS_NOTICES_PERMISSION, canOpenGovernmentAddress, canOpenPeopleOpsAddress } from './lib/navManifest';
import { canOpenView } from './lib/viewGates';
import { clientFrameRoutes, memberFrameRoutes, pageOwnsFrame } from './lib/shellFrame';
import { preloadable } from './lib/preloadable';
import { registerDialogCode, registerViewCode, type DialogKey, type ScreenCode } from './lib/screenPreload';
import { peekBootAddress } from './lib/addressable';
import { preloadBootAddress } from './lib/bootAddress';
import { useAddressHold, useShellNavigate } from './hooks/useAddressHold';
import { heldOnMarketplace } from './lib/marketplaceLiveWork';
import { useViewGateContext } from './hooks/useJumpTo';
import { ChipLinksProvider } from './components/layout/ChipLinksProvider';
import ShellGovernment from './components/layout/ShellGovernment';
import Sidebar from './components/layout/Sidebar';
import Header from './components/layout/Header';
import ClientTopBar from './components/layout/ClientTopBar';
import ClientFooter from './components/views/client/ClientFooter';
import { SHELL_MAIN_ID } from './components/layout/shellIds';
import { focusPageStart, handFocusToNewPage } from './components/layout/handFocusToMain';
import AddressableRecords from './components/layout/AddressableRecords';
import ScreenCodeHost from './components/layout/ScreenCodeHost';
import RecordPrimeHost from './components/layout/RecordPrimeHost';
import { MeViewEntry } from './components/views/personnel/record/recordCode';
import HeldCard from './components/layout/HeldCard';
import JumpTo from './components/layout/JumpTo';
import JumpToSources from './components/layout/JumpToSources';
import ToastHost, { type ToastItem } from './components/shared/ui/surface/Toast';
import apiService from './services/apiService';
import { bootAnswerAged } from './lib/bootRead';
// The critical realtime surfaces (the EAM takeover, band and card / op-alert), the New request modal
// and the always-mounted ConfirmDialog stay EAGER: an emergency message must never wait on a chunk
// download. Every other modal loads on its own (lib/preloadable.tsx), off the dashboard boot chunk.
import CreateRequestModal from './components/modals/CreateRequestModal';
import EamTakeover from './components/eam/EamTakeover';
import EamBandStack from './components/eam/EamBandStack';
import EamMessageCard from './components/eam/EamMessageCard';
import OperationAlertModal from './components/modals/OperationAlertModal';
import ConfirmDialog from './components/modals/ConfirmDialog';
import { useHandleChangeDismissed } from './hooks/useHandleChangeDismissed';
import { useSetupWizardHeld } from './hooks/useSetupWizardHold';
import RadioOverlay from './components/ui/RadioOverlay';
import RadioWidget from './components/ui/RadioWidget';
import { useDockToastOffset } from './components/ui/radio/dockMedia';
import NotificationListener from './components/utility/NotificationListener';
import DeployUpdateBanner from './components/utility/DeployUpdateBanner';
import { ErrorBoundary } from './components/utility/ErrorBoundary';
import RouteSkeleton, { RouteLoadingBar } from './components/shared/ui/surface/RouteSkeleton';
import TenantShellSkeleton from './components/layout/TenantShellSkeleton';
import OfflineBanner from './components/layout/OfflineBanner';
import AlertsPrompt from './components/layout/AlertsPrompt';
import OrgCapEnforcement from './components/ui/OrgCapEnforcement';

// Every screen's code loads on its own and is drawn directly once it is here (lib/preloadable.tsx: never Suspense, whose
// reveal costs 300 ms on a first open). A view draws the route skeleton until then (nothing for 200 ms), a dialog nothing;
// Home, the first page after the cold boot, its own archetype (TenantShellSkeleton).
const view = <T extends React.ComponentType<any>>(load: () => Promise<{ default: T }>) => preloadable(load, { fallback: <RouteSkeleton />, reload: true });
const homeView = <T extends React.ComponentType<any>>(load: () => Promise<{ default: T }>) => preloadable(load, { fallback: <TenantShellSkeleton />, reload: true });
const dialog = <T extends React.ComponentType<any>>(load: () => Promise<{ default: T }>) => preloadable(load, { reload: true });

const OrgPublicPage = preloadable(() => import('./components/public/OrgPublicPage'), { fallback: <BootSplash />, reload: true });
// The one wizard, three journeys: the pre-session steps, the signed-in setup steps and the
// handle change. Lazy like the door — none of them is on the dashboard's boot path, and the
// setup steps carry the door itself (the identity step's live preview).
const OnboardingWizard = preloadable(() => import('./components/views/onboarding/OnboardingWizard'), { fallback: <BootSplash />, reload: true });
const SetupWizard = preloadable(() => import('./components/views/onboarding/setup/SetupWizard'), { fallback: <BootSplash />, reload: true });
const HandleChangeJourney = preloadable(() => import('./components/views/onboarding/HandleChangeJourney'), { fallback: <BootSplash />, reload: true });
const NotSetUp = preloadable(() => import('./components/open/NotSetUp'), { fallback: <BootSplash />, reload: true });

// --- Modals with code of their own (interaction-only): nothing is drawn while one loads ---
const TriageRequestModal = dialog(() => import('./components/modals/TriageRequestModal'));
const DispatchModal = dialog(() => import('./components/modals/DispatchModal'));
// The one EAM composer, opened by ModalRegistry's `openIssueEamModal`.
const EamComposer = dialog(() => import('./components/eam/EamComposer'));
const DeleteAccountModal = dialog(() => import('./components/modals/DeleteAccountModal'));
const AwardSingleCertificationModal = dialog(() => import('./components/modals/AwardSingleCertificationModal'));
const AwardSingleCommendationModal = dialog(() => import('./components/modals/AwardSingleCommendationModal'));
const AddConductEntryModal = dialog(() => import('./components/modals/AddConductEntryModal'));
const ExternalToolModal = dialog(() => import('./components/modals/ExternalToolModal'));
const SyncUsersModal = dialog(() => import('./components/modals/SyncUsersModal'));
const ScheduleInterviewModal = dialog(() => import('./components/modals/hr/ScheduleInterviewModal'));
const CreateJobModal = dialog(() => import('./components/modals/hr/CreateJobModal'));
const ManageSpecializationsModal = dialog(() => import('./components/modals/ManageSpecializationsModal'));
const CompleteRequestModal = dialog(() => import('./components/modals/CompleteRequestModal'));
const AddResponderModal = dialog(() => import('./components/modals/AddResponderModal'));
const CreateAdHocRequestModal = dialog(() => import('./components/modals/CreateAdHocRequestModal'));
const UpdateRequestModal = dialog(() => import('./components/modals/UpdateRequestModal'));
const UnitModal = dialog(() => import('./components/modals/UnitModal'));
const NoticeModal = dialog(() => import('./components/modals/NoticeModal'));
const RateRequestModal = dialog(() => import('./components/modals/RateRequestModal'));
const OnlyCitizensOverlay = dialog(() => import('./components/shared/OnlyCitizensOverlay'));
/** A request's record is open: the code of what it opens is started with it (its keys open two of them, with nothing to hover). */
const useStarted = (...codes: readonly ScreenCode[]) => {
    const codesRef = useRef(codes);
    useEffect(() => { for (const c of codesRef.current) void c.preload(); }, []);
};
// --- The views ---
const WikiView = view(() => import('./components/views/wiki/WikiView'));
const OperationTemplatesPage = view(() => import('./components/views/operations/templates/OperationTemplatesPage'));
const DashboardView = homeView(() => import('./components/views/operations/DashboardView'));
const ServiceRequestsView = view(() => import('./components/views/operations/ServiceRequestsView'));
const DutyRosterView = view(() => import('./components/views/personnel/DutyRosterView'));
const OrganisationView = view(() => import('./components/views/organisation/OrganisationView'));
const UnitPage = view(() => import('./components/views/personnel/unit/UnitPage'));
const AdminPanelView = view(() => import('./components/views/admin/AdminPanelView'));
// The member's own surface (`me`), a member's file (`member-record`) and Settings on its own (`profile` / a member
// landing on `account`) — Personnel. The `me` entry is shared with `member-record`, which draws it for you
// (recordCode.ts: the same options as `view`).
const MeView = MeViewEntry;
const MemberRecordView = view(() => import('./components/views/personnel/record/MemberRecordView'));
const SettingsTab = view(() => import('./components/views/personnel/SettingsTab'));
const ServiceRequestDetailView = view(() => import('./components/views/operations/ServiceRequestDetailView'));
const HelpHub = view(() => import('./components/views/help/HelpHub'));
const TermsOfServiceView = view(() => import('./components/views/help/TermsOfServiceView'));
const ChangeLogView = view(() => import('./components/views/help/ChangeLogView'));
// What's working, any member's, never a Client's (its nav gate and the server's Client denial).
const StatusView = view(() => import('./components/views/status/StatusView'));
// Every member's week, never a Client's (its nav gate and the server's Client denial).
const WeekView = view(() => import('./components/views/week/WeekView'));
// Needs you on a page of its own, the bell's feed.
const NeedsYouPage = view(() => import('./components/views/needsYou/NeedsYouPage'));
// The centre (lanes and the month) and the create page.
const OperationsCentre = view(() => import('./components/views/operations/centre/OperationsCentre'));
// v16 Events EB: Operations' two tabs (the board, Events), an event's page and the New event form.
const EventsRoute = view(() => import('./components/views/events/EventsRoute'));
const CreateOperationView = view(() => import('./components/views/operations/create/CreateOperationView'));
const OperationDetailView = view(() => import('./components/views/operations/OperationDetailView'));
const SettleRoute = view(() => import('./components/views/finances/settle/SettleRoute'));
const ExternalToolsView = view(() => import('./components/views/tools/ExternalToolsView'));
const RadioControlView = view(() => import('./components/views/tools/RadioControlView'));
const DispatchCenterView = view(() => import('./components/views/operations/DispatchCenterView'));
const CommsLogPage = view(() => import('./components/views/operations/dispatch/CommsLogPage'));
// Intelligence is one view with pages on the kit ModuleHeader.
const IntelView = view(() => import('./components/views/intel/shell/IntelView'));
// People Ops (formerly the HR hub) on the kit module header; it mounts the v15 HR bodies at its addresses.
const PeopleOpsView = view(() => import('./components/views/peopleOps/shell/PeopleOpsView'));
const AcademyView = view(() => import('./components/views/academy/shell/AcademyView'));
// v15's vetting and transfer case files open the case file (`&case=<uuid>`).
const LegacyCaseRedirect = view(() => import('./components/views/peopleOps/caseFile/LegacyCaseRedirect'));
const SearchPage = view(() => import('./components/views/search/SearchPage'));
const FleetManagerView = view(() => import('./components/views/fleet/FleetManagerView'));
// Alliances on the kit module header.
const AlliancesShell = view(() => import('./components/views/alliances/shell/AlliancesShell'));
const GovernmentView = view(() => import('./components/views/government/GovernmentView'));
// The Marketplace on the kit module header.
const MarketplaceShell = view(() => import('./components/views/marketplace/shell/MarketplaceShell'));
const BlueprintsView = view(() => import('./components/views/blueprints/BlueprintsView'));
const FinancesView = view(() => import('./components/views/finances/FinancesView'));
const QuartermasterView = view(() => import('./components/views/quartermaster/QuartermasterView'));
const WarehouseView = view(() => import('./components/views/warehouse/WarehouseView'));
// Logistics — the hub (org and member versions), below level, Places, the movements ledger, the era.
const LogisticsView = view(() => import('./components/views/logistics/LogisticsView'));
// OPERATE › Broadcasts — the EAM log and who didn't get it (reads `?eam=` itself).
const BroadcastsView = view(() => import('./components/views/broadcasts/BroadcastsView'));

// The client app. The same view keys as the member app where the screen is the same address
// — `dashboard`, `requests`, `request-detail` — plus `account`; a Client is routed to these
// in `ActiveView` and never to the member view behind the same key. On its own like every
// other view.
const ClientHomeView = homeView(() => import('./components/views/client/ClientHomeView'));
const ClientRequestsView = view(() => import('./components/views/client/ClientRequestsView'));
const ClientThreadView = view(() => import('./components/views/client/ClientThreadView'));
const ClientAccountView = view(() => import('./components/views/client/ClientAccountView'));

import PlatformNoticeSlot from './components/ui/PlatformNoticeSlot';
import PlatformDownScreen from './components/ui/PlatformDownScreen';
import ActionButton from './components/shared/ui/surface/ActionButton';
import PlatformOutageScreen from './components/ui/PlatformOutageScreen';
import { writeThemeColour } from './lib/ground';
import { syncHeadIconLinks } from './lib/headIconLinks';

const AppScreens: React.FC = () => {
    const {
        currentUser, pendingUser, isLoadingAuth, isInitialized, needsSetup,
        authError, clearAuthError,
        handleLogin,
        orgNotFound,
        banNotice,
        platformOutage,
        bootError,
        slug,
        hasPermission,
    } = useAuth();

    // The tier, read once, to pick WHICH app renders — never a gate on its own, and from
    // the server's fact (the system Client role id in orgMeta), not the name-derived
    // tier (lib/clientTier.ts). The gate context is the manifest's, the same four facts
    // the sidebar, the address bar and the palette answer from.
    const gateCtx = useViewGateContext();
    const isClient = gateCtx.isClient;

    // The two tab-scoped facts the onboarding gates read beside the server's: "Keep working as
    // @old for now" and the SetupWizard's hold through its DONE step.
    const handleChangeDismissed = useHandleChangeDismissed();
    const setupWizardHeld = useSetupWizardHeld();

    // The template the EAM composer opens on: a holder's Stand down from the band opens it on the
    // Stand down template; the header button and the console open it blank (the template clears
    // when the composer closes).
    const [eamComposerTemplate, setEamComposerTemplate] = useState<EamTemplateKey | undefined>(undefined);
    // …and the live message that Stand down names (the band it was pressed on).
    const [eamComposerTarget, setEamComposerTarget] = useState<string | undefined>(undefined);
    const onEamComposerClosed = useCallback(() => {
        setEamComposerTemplate(undefined);
        setEamComposerTarget(undefined);
    }, []);

    // The fields this shell reads, each re-rendering it only when it changes (never on every slice's change).
    const brandingConfig = useDataField('brandingConfig');
    const openGraphConfig = useDataField('openGraphConfig');
    const notifyDbConnected = useDataField('notifyDbConnected');
    const platformSettings = useDataField('platformSettings');
    const { themeConfig, orgSuspended, setupState, maintenance } = useConfig();
    // Where the viewer is (a route change) and the movers (one value for the tree's life). Never which dialog is open, a
    // shell flag, a toast or the question: each of those has its own layer below, so none of them redraws the open page.
    const { activeView, govRecord, selectedUnitDetailId, unitTab, selectedHRApplicant, peopleOpsCase } = useUIPlace();
    const { setActiveView, switchUnitTab, replaceUnitTab, setIsIssueEamModalOpen, openModal, setIsRateRequestModalOpen, addToast } = useUIActions();

    // The closed page (PLATFORM MAINTENANCE, below): the server's answer on this boot rules, else the settings flag.
    const maintenanceOn = maintenance ? maintenance.on : platformSettings?.maintenance_mode === true;
    const closedPageUp = maintenanceOn && maintenance?.bypass !== true;

    // 1. The live stream (GET /api/live through DataCore, lib/liveClient.ts) once the session names its org. The boot
    // carries no Supabase address or key: no browser code opens a Supabase channel. A close stops the stream (its
    // `closed`, or the door's 503); the page lifting in place (the heartbeat, no reload) opens it here, and its first
    // `ready` runs the resync, whether the close stopped a stream or the tab booted into it. So does the first `ready` of a tab
    // whose boot answer the document had asked for seconds before this code ran: what was signalled in between reached nobody
    // here. start() does nothing while the stream runs.
    const stoodClosedRef = useRef(false);
    useEffect(() => {
        if (closedPageUp) {
            stoodClosedRef.current = true;
        } else if (currentUser?.organizationId) {
            const recover = stoodClosedRef.current || bootAnswerAged();
            stoodClosedRef.current = false;
            void (recover ? notifyDbConnected(currentUser.organizationId, { recover }) : notifyDbConnected(currentUser.organizationId));
        }
        // Nothing of Alliances is read at boot (the v15 bundle is retired); its pages read their own.
    }, [notifyDbConnected, currentUser?.organizationId, closedPageUp]);

    // Sync Metadata & Open Graph (Client Side Failsafe)
    useEffect(() => {
        // The server already injected correct per-tenant <title>/favicon/OG tags
        // via SSR. Until real branding has loaded, brandingConfig is still the
        // seed ({ name: '', iconUrl: defaultIconUrl }); running now would clobber
        // the correct SSR meta with generic defaults and then re-correct, a
        // visible favicon/tab-title flash. Skip until real branding lands.
        if (brandingConfig?.name === '' && brandingConfig?.iconUrl === defaultIconUrl) return;

        const title = openGraphConfig?.title || brandingConfig?.name || 'Operations Dashboard';
        const description = openGraphConfig?.description || 'Secure Operations Terminal';
        // The status bar: the org's own colour, else the chrome of the ground the body wears (TenantSurface's layout effect has put
        // it there), marked as the house default so the member's ground moves it (lib/ground.ts), as the server wrote it.
        const ownThemeColor = normalizeHexColor(openGraphConfig?.themeColor) || normalizeHexColor(brandingConfig?.themeColor) || null;
        const iconUrl = openGraphConfig?.faviconUrl || brandingConfig?.iconUrl || '/icon.svg';
        const ogImage = openGraphConfig?.imageUrl || iconUrl;

        const updateMeta = (name: string, content: string, attribute: 'name' | 'property' = 'name') => {
            let element = document.querySelector(`meta[${attribute}="${name}"]`);
            if (!element) {
                element = document.createElement('meta');
                element.setAttribute(attribute, name);
                document.head.appendChild(element);
            }
            element.setAttribute('content', content);
        };

        document.title = title;
        updateMeta('description', description);
        writeThemeColour(ownThemeColor);
        updateMeta('og:title', title, 'property');
        updateMeta('og:description', description, 'property');
        updateMeta('og:image', ogImage, 'property');
        updateMeta('og:site_name', brandingConfig?.name || 'Operations Dashboard', 'property');
        updateMeta('og:type', 'website', 'property');

        // The tab and home-screen icons as the server wrote them: the org's own, or the MyRSI set where it has none or
        // carries a platform stand-in (the seeder's crossed swords).
        syncHeadIconLinks(document, openGraphConfig?.faviconUrl || brandingConfig?.iconUrl);

        // Per-org accent theme, LEGACY half: override the sky ramp on the root element (inline
        // wins over the SSR :root block), or clear it when disabled — read by the views not
        // yet on the token layer. The surface half (`--sf-accent*`) is applied by
        // TenantSurface on the console root, where the cascade requires it. Re-validate
        // before touching CSSOM (defense-in-depth; the var NAMES are fixed literals). Then
        // drop the SSR block (both rules) so a later disable/change fully reverts — dev (no
        // SSR) relies on this path entirely.
        const root = document.documentElement;
        const accent = themeConfig?.enabled ? normalizeHexColor(themeConfig?.accent) : null;
        const ramp = accent ? accentRampVars(accent) : null;
        if (ramp) { for (const [k, v] of Object.entries(ramp)) root.style.setProperty(k, v); }
        else { for (const k of SKY_VAR_NAMES) root.style.removeProperty(k); }
        document.getElementById('__org_theme__')?.remove();

    }, [brandingConfig, openGraphConfig, themeConfig]);

    // --- REDIRECT ON ROLE CHANGE (e.g. demotion from Member to Client) ---
    const prevRoleRef = useRef(currentUser?.role);
    useEffect(() => {
        if (!currentUser) return;
        const prevRole = prevRoleRef.current;
        prevRoleRef.current = currentUser.role;
        if (prevRole && prevRole !== currentUser.role) {
            // Role changed: redirect to dashboard to avoid showing views the user no longer has access to
            setActiveView('dashboard');
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: keyed on currentUser?.role only; whole-object dep would re-fire on every profile field change.
    }, [currentUser?.role, setActiveView]);

    // The sidebar is the member's to fold. No page collapses it on arrival or opens it on leaving.

    // A page that scrolls in <main> itself (Home, a Client's My account) opens at its top: its code is usually here
    // already, so it replaces the last one in the one commit and nothing in between brings the scroll back.
    const mainRef = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        if (mainRef.current) mainRef.current.scrollTop = 0;
    }, [activeView]);

    // A view change hands focus to the new page's h1 (components/layout/handFocusToMain.ts), never on the first page the tab
    // opens on (focus starts at the top of the document there, where the skip link is).
    const viewSeenRef = useRef<string | null>(null);
    useEffect(() => {
        const was = viewSeenRef.current;
        viewSeenRef.current = activeView;
        if (was === null || was === activeView) return undefined;
        return handFocusToNewPage();
    }, [activeView]);

    // A viewer on a view the gate refuses (a deep link to a member view; Marketplace flipped off under them by a
    // features_update; the perm revoked) is NAVIGATED home, so the header's name, the sidebar's active row and the main's
    // framing all follow — the switch below paints the home for the one render before this lands. Six member modules became
    // switchable (Admin › Modules), and a member left sitting on Operations after it is switched off would otherwise keep a view
    // whose every read now 403s. Unknown and ungated views stay open (canOpenView's contract). Government asks its one rule (a
    // case or a judgment opens for any member who is not a Client: the case-only frame). A viewer on the Marketplace while it is
    // off for them is held there until its live-work reads answer, and while one could not be read (the shell says Unavailable
    // with Try again), never sent home on a "not known".
    useEffect(() => {
        if (activeView === 'marketplace' && heldOnMarketplace(gateCtx.marketplace)) return;
        // A People Ops case opens for any member who is not a Client (the case-only frame: whom a case waits on reads it).
        const may = activeView === 'government' ? canOpenGovernmentAddress(govRecord, gateCtx)
            : activeView === 'people-ops' ? canOpenPeopleOpsAddress(peopleOpsCase, gateCtx) : canOpenView(activeView, gateCtx);
        if (currentUser && !may) setActiveView('dashboard');
    }, [currentUser, activeView, gateCtx, setActiveView, govRecord, peopleOpsCase]);

    // A boot address naming a record or a page (a push tap, a shared link): the page's code starts with the boot read, and Home
    // stays unmounted until the address has settled, so nothing of Home is read or drawn on the way (hooks/useAddressHold.ts).
    // Meanwhile the frame is the page's own (its name, its sidebar row, its edges). A page the viewer may not open holds nothing.
    useEffect(() => { preloadBootAddress(peekBootAddress()); }, []);
    // Judged once, when the boot has answered (a sign-in has its member before that): with the org's modules and roles.
    const shellUser = isInitialized && !isLoadingAuth ? currentUser?.id ?? null : null;
    const { heldView, settleAddress, declineAddress, declined } = useAddressHold(shellUser, activeView, gateCtx);
    const frameView = heldView ?? activeView;
    // Any press of the sidebar or the header declines a boot address still out: the member's navigation wins over a late answer.
    const goTo = useShellNavigate(declineAddress, setActiveView);

    const openRateRequestModal = useCallback((req: HydratedServiceRequest) => openModal(setIsRateRequestModalOpen, req), [openModal, setIsRateRequestModalOpen]);
    const onUnitBack = useCallback(() => setActiveView('org-chart'), [setActiveView]);

    // The cold boot's one node until the boot has answered (BootSplash adopts the server's; its waits run from navigation
    // start). A boot read that was ended (SessionContext bootError) is the same node saying it could not reach the org.
    if (bootError || !isInitialized || isLoadingAuth) {
        return <BootSplash branding={brandingConfig} failed={bootError === true} cold />;
    }

    // MYRSI IS DOWN: the server answers and its database does not, or nothing answers. Before every other gate:
    // nothing below could load. The page reloads itself once MyRSI answers again.
    if (platformOutage) return <PlatformOutageScreen orgName={brandingConfig?.name} reading={platformOutage} />;

    // The three faces of the front door: the org's public page carries the refusals and
    // the sign-in in ONE shell, so a person who has been refused still knows whose door
    // they are at. The boot branding is the OFF projection's whole content when the
    // server withholds the page (a suspended org).
    const doorBranding = { name: brandingConfig?.name || '', iconUrl: brandingConfig?.iconUrl || '' };
    // The door wears the org's chosen ground (with its accent, or the platform's), on its OWN root (DoorShell spreads
    // groundRootProps), dark or light: never the member's own ground, which the body wears for the dashboard (TenantSurface).
    const doorTheme = doorThemeOf(themeConfig);

    // ORG SUSPENDED — the FIRST gate after the splash. The boot payload for a
    // suspended org is `{ suspended: true, brandingConfig }` and nothing else, so
    // there is no currentUser, no org state and nothing to mount: this covers both
    // the unauthenticated "unavailable" case (in place of the login screen) and the
    // authenticated case (a member whose session is still live). Early return, not
    // an overlay — nothing below mounts. The door with the ORG OFFLINE card.
    if (orgSuspended) {
        return <OrgPublicPage onLoginClick={handleLogin} branding={doorBranding} theme={doorTheme} refusal={{ kind: 'org_offline' }} />;
    }
    if (orgNotFound) return <NotSetUp />;
    // ORG BAN — must sit ABOVE the `!currentUser` branch below. The server withholds
    // the session for a banned member, so currentUser is null and a gate placed any
    // lower is unreachable: they would land on the login screen instead of being told
    // why they are locked out. Early return, not an overlay — nothing below mounts.
    // The door with the BANNED card wrapping Bans' notice.
    if (banNotice) {
        return <OrgPublicPage onLoginClick={handleLogin} branding={doorBranding} theme={doorTheme} refusal={{ kind: 'banned', notice: banNotice }} />;
    }
    // THE ONE WIZARD, pre-session half. A pending identity (the Discord callback answered
    // isNewUser) walks RSI HANDLE → VERIFY; when the org has no admin yet the same shell opens on
    // CLAIM first (the founding journey — six steps on one rail). These two gates render the SAME
    // wizard — it reads the identity in hand itself, so their order is not load-bearing any more
    // (the legacy views' was); the journey is keyed inside the wizard, so a flip mid-flight
    // remounts it clean.
    if (pendingUser) {
        return <OnboardingWizard journey={needsSetup ? 'founding' : 'member'} />;
    }
    // No admin yet and no identity in hand: the CLAIM card with the Discord button (or the
    // not-configured banner). A signed-in member on an admin-less org lands here too and claims
    // through org:claim — the same card, the code field instead of the button.
    if (needsSetup) {
        return <OnboardingWizard journey="founding" />;
    }
    // PLATFORM MAINTENANCE, in the platform's own voice. Who passes is the SERVER's answer on this caller's boot
    // (`maintenance.bypass`, lib/maintenanceAdmin.ts) — never a role: `role` is derived from admin:access, a seeded
    // Dispatcher default the server does NOT let through, so the old role gate booted a Dispatcher into a dashboard whose
    // every read and write then 503'd. A boot that carried no answer — a visitor, a member the server holds out — never
    // passes. Once the server has answered, its answer rules: the settings flag is read only when no answer came (a boot
    // without the key), so a flag the boot carried before Open up never closes the tab of the operator it let through. A
    // window draws from its own public projection; the bare close's stored words are drawn only with no window, and a
    // close met by a refused save draws that refusal's words, never the boot's out-of-date ones.
    if (closedPageUp) {
        const bareWords = maintenance?.message !== undefined ? maintenance.message : platformSettings?.maintenance_message;
        return (
            <PlatformDownScreen
                window={maintenance?.window ?? null}
                message={maintenance?.window ? null : bareWords}
                orgName={brandingConfig?.name}
                orgIconUrl={brandingConfig?.iconUrl === defaultIconUrl ? null : brandingConfig?.iconUrl}
                footerAction={currentUser ? undefined : <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={handleLogin}>Admin sign-in</ActionButton>}
            />
        );
    }

    if (!currentUser) {
        // The door, in whichever mode the org switched it to (its notices ride the projection).
        // /login escape hatch: internal users bypass the public page — the OFF-mode card is
        // forced, whatever the switch. A FAILED Discord callback must be seen: authError renders
        // in the sign-in card, on the door, so an org with its page on no longer bounces a
        // redirect-mismatch / bad-secret / state-check failure back to a page with no message.
        const forcedLogin = typeof window !== 'undefined' && window.location.pathname === '/login';
        return <OrgPublicPage onLoginClick={handleLogin} branding={doorBranding} theme={doorTheme} forceOff={forcedLogin} authError={authError} onDismissAuthError={clearAuthError} maintenance={maintenance} />;
    }

    // A HANDLE CHANGE in flight: the two-step card, in the same shell, watching the new profile for
    // the code. The server never locked them out — `rsi_handle` is untouched until the verify
    // promotes it — so "Keep working as @old for now" is a real exit: a tab-scoped flag that hides
    // this page until the change completes, is cancelled, or they ask for it again from their
    // profile. Sits ABOVE the setup gate: a founder mid-handle-change finishes that first.
    if (currentUser.rsiHandlePending && !handleChangeDismissed) {
        return <HandleChangeJourney />;
    }

    // FIRST-TIME SETUP, signed-in half: IDENTITY → ALERTS → FEATURES → DONE for an admin while the
    // org's setup was started and not finished. The server's fact is `settings.setupState`
    // (`startedAt` written at the claim, `completedAt` at FINISH or "Finish later"); a pre-v16 org
    // has no row and never routes here. The HOLD keeps the wizard mounted through its DONE step
    // after FINISH has written `completedAt` (hooks/useSetupWizardHold) — it never widens the
    // permission half: a Client, or a member without the perms, sees the dashboard whatever the
    // setup row says. Hide, don't block. The brief's gate is `admin:config:branding`;
    // `admin:config:features` is required BESIDE it because that is the permission behind
    // `admin:complete_setup`; FINISH and "Finish later" both; a custom role holding branding alone
    // waits on the dashboard).
    const setupPending = !!setupState?.startedAt && !setupState?.completedAt;
    const canRunSetup = hasPermission('admin:config:branding') && hasPermission('admin:config:features');
    if ((setupPending || setupWizardHeld) && canRunSetup) {
        return <SetupWizard />;
    }

    // Every routed page owns its frame (full height, no padding: its header across the top, its own scroller, its width from
    // the kit PageBody); Home, and a Client's Home and My account, sit on main's padding and scroll in it
    // (lib/shellFrame.ts). A key no page answers draws Home, so it takes Home's frame. A Client's shared member pages (Help,
    // the legal pages, Settings, Marketplace, Blueprints) fall through to the member switch: their frame too. A member on a
    // key they may not open is drawn Home for the render before the redirect above lands: Home's frame then, by the
    // redirect's own question (the Marketplace held while its live work is read stays the Marketplace's).
    const memberMayOpenFrame = isClient ? false
        : (frameView === 'marketplace' && heldOnMarketplace(gateCtx.marketplace))
            || (frameView === 'government' ? canOpenGovernmentAddress(govRecord, gateCtx)
                : frameView === 'people-ops' ? canOpenPeopleOpsAddress(peopleOpsCase, gateCtx) : canOpenView(frameView, gateCtx));
    // A Client's foot bar stands under <main>: it, not <main>, meets the screen's foot, so it clears the home indicator and the
    // phone's dock line, and <main> keeps only its own padding (never the inset twice).
    const footed = isClient && heldView === null;
    const fullScreen = pageOwnsFrame(frameView, isClient, isClient ? clientFrameRoutes(canOpenView(frameView, gateCtx), VIEW_CODE, CLIENT_VIEW_CODE) : memberFrameRoutes(memberMayOpenFrame, VIEW_CODE));
    // The admin console replaces the sidebar and the header with its own top bar and rail. The top stack (EAM
    // bands, MyRSI's notices) stays above it.
    const consoleMode = frameView === 'admin' && !isClient;

    // The page's area, the same under a member's header and a Client's top bar.
    const mainArea = (
        // outline-hidden: <main> is never a tab stop, but the top slot hands it focus when the last MyRSI band
        // is dismissed (components/ui/PlatformNoticeSlot.tsx) — that hand-over draws no ring round the page.
        // data-main-view: a view change (NavigationContext → lib/motion.ts) names this area `main-view` for the
        // length of the page transition, so the page cross-fades while the header and the sidebar stay put.
        <main ref={mainRef} id={SHELL_MAIN_ID} data-main-view="" data-capture-content="" className={`flex-1 flex flex-col relative outline-hidden ${footed ? (fullScreen ? 'overflow-hidden h-full [--bar-inset-bottom:0px]' : 'overflow-y-auto p-4 md:p-6 lg:p-8 scroll-pb-4 md:scroll-pb-6 lg:scroll-pb-8 [--bar-inset-bottom:0px]') : fullScreen ? 'overflow-hidden h-full pb-[calc(var(--dock-line-h)+max(var(--shell-inset-bottom),var(--shell-bottom-nav,0px)))] [--bar-inset-bottom:0px]' : 'overflow-y-auto p-4 md:p-6 lg:p-8 pb-[calc(1rem+var(--dock-line-h)+max(var(--shell-inset-bottom),var(--shell-bottom-nav,0px)))] md:pb-[calc(1.5rem+var(--dock-line-h)+var(--shell-inset-bottom))] lg:pb-[calc(2rem+var(--dock-line-h)+var(--shell-inset-bottom))] scroll-pb-[calc(1rem+var(--dock-line-h)+max(var(--shell-inset-bottom),var(--shell-bottom-nav,0px)))] md:scroll-pb-[calc(1.5rem+var(--dock-line-h)+var(--shell-inset-bottom))] lg:scroll-pb-[calc(2rem+var(--dock-line-h)+var(--shell-inset-bottom))]'}`}>
            {/* A followed link to a page the member cannot open, at the top of the page they stay on. */}
            {!isClient && <HeldCard activeView={activeView} inset={fullScreen} />}
            <div key={activeView} className={`flex-1 ${fullScreen ? 'h-full' : 'min-h-full'}`}>
                <ErrorBoundary>
                    <ActiveView
                        activeView={activeView} held={heldView !== null} isClient={isClient} gateCtx={gateCtx} hasPermission={hasPermission}
                        selectedUnitDetailId={selectedUnitDetailId} unitTab={unitTab} switchUnitTab={switchUnitTab} replaceUnitTab={replaceUnitTab}
                        onUnitBack={onUnitBack} peopleOpsCase={peopleOpsCase} selectedHRApplicant={selectedHRApplicant}
                        openRateRequestModal={openRateRequestModal}
                    />
                </ErrorBoundary>
            </div>
        </main>
    );

    return (
        <div className="flex flex-col h-dvh pt-(--shell-inset-top) bg-ground font-sans overflow-hidden" data-shell-root="">
            {/* The first stop on the page, seen only when it has focus: past the top stack, the sidebar and the bar. */}
            <a
                href={`#${SHELL_MAIN_ID}`}
                onClick={(e) => { e.preventDefault(); focusPageStart(); }}
                className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-[calc(0.75rem+var(--shell-inset-top))] focus:z-modal focus:rounded-lg focus:bg-panel focus:px-4 focus:py-3 focus:text-[13px] focus:font-semibold focus:text-ink focus:shadow-lift focus:outline-2 focus:outline-solid focus:outline-accent-line"
                data-testid="skip-to-content"
            >
                Skip to content
            </a>
            {/* A press that opens a record starts its read: the viewer and the gate, before the address bar's boot. */}
            <RecordPrimeHost selfId={currentUser.id} gate={gateCtx} />
            {/* Address bar: reads ?view=&<entity>= once after auth, mirrors navigation back. */}
            <AddressableRecords onSettled={settleAddress} declined={declined} />
            {heldView === null && <ShellGovernment activeView={activeView} gate={gateCtx} />}
            <ScreenCodeHost activeView={activeView} />
            {/* ⌘K is the member app's (no palette, no shortcut, in the client app). Not
                   mounted for a Client rather than emptied: the hook owns the window listener.  */}
            {!isClient && <JumpToSources><JumpTo onNavigate={declineAddress} /></JumpToSources>}

            {/* THE TOP STACK: one full-width column ABOVE the
                   sidebar and the content, in the page's flow, so it pushes the app down and nothing floats over it. In
                   order: the org's command voice, MyRSI's notices, then the shell's own strips — the over-cap grace
                   strip for an admin, and the deploy prompt, which portals into the slot
                   (components/layout/shellTopStack.ts). The lockout overlays the cap check can render instead are fixed
                   over the whole page, as before. The stack holds one EAM band and one platform notice whole (19rem:
                   they measure 293 px at 390, tests/shellTopStack.test.tsx), or 45% of a short viewport: past that it
                   scrolls on its own, and the app keeps the rest of the screen. A plain block with no z-index, transform
                   or filter, so a fixed descendant still covers the viewport. */}
            <div data-testid="shell-top-stack" className="shrink-0 max-h-[min(19rem,45dvh)] overflow-y-auto overscroll-contain">
                {!isClient && (
                    <EamBandStack
                        onStandDown={(eamId) => {
                            setEamComposerTemplate('stand_down');
                            setEamComposerTarget(eamId);
                            setIsIssueEamModalOpen(true);
                        }}
                    />
                )}
                <PlatformNoticeSlot />
                {activeView !== 'admin' && <OrgCapEnforcement />}
                <ShellTopStackSlot />
                <OfflineBanner />
                <AlertsPrompt onTurnedOn={() => addToast('Alerts are on for this device', null, '', { variant: 'success' })} />
            </div>
            {/* Code on its way (lib/chunkPending.ts). */}
            <RouteLoadingBar />

            {consoleMode ? (
                // The console is its own screen under the top stack — no dashboard sidebar or header. Its foot clears the
                // home indicator and the phone's dock line, as <main> does, so its save bars sit on it.
                <main id={SHELL_MAIN_ID} className="flex-1 min-h-0 flex flex-col relative outline-hidden pb-[calc(var(--dock-line-h)+var(--shell-inset-bottom))] [--bar-inset-bottom:0px]" data-testid="console-main" data-capture-content="">
                    <ErrorBoundary>
                        {heldView !== null ? <RouteSkeleton /> : <AdminPanelView />}
                    </ErrorBoundary>
                </main>
            ) : isClient ? (
                // Direction A, the org's front desk: a Client is served in the org's own top bar, their places across it, and
                // the page under it at full width. No sidebar and no member header: a member keeps both exactly as they are
                // (the branch below).
                <div className="flex flex-1 min-h-0 flex-col">
                    <ClientTopBar activeView={frameView} setActiveView={goTo} gate={gateCtx} />
                    <div className="flex flex-1 min-h-0">
                        <div className="flex-1 flex flex-col min-w-0 relative">
                            {mainArea}
                        </div>
                        <HelpPanel activeView={activeView} />
                    </div>
                    {/* The client's foot, under every client page at the foot of the window. */}
                    {footed && <ClientFooter page={frameView} onTerms={() => goTo('tos')} />}
                </div>
            ) : (
            <ShellFrame frameView={frameView} goTo={goTo} activeView={activeView}>{mainArea}</ShellFrame>
            )}

            <ToastLayer />

            {/* Global Modals */}
            {/* The emergency message: the takeover stays mounted for a member (it opens
                   itself from the provider's live list), and the card shows one opened from a link.
                   Neither exists in the Client app.  */}
            {!isClient && <EamTakeover />}
            {!isClient && <EamMessageCard />}
            <AlertLayer />
            <ModalHost isClient={isClient} hasPermission={hasPermission} eamTemplate={eamComposerTemplate} eamTarget={eamComposerTarget} onEamClosed={onEamComposerClosed} />

            <RadioOverlay />
            <RadioWidget />
            <NotificationListener />
        </div>
    );
}

/** What ActiveView is handed: the view, its gate facts and the place facts the switch reads. Each is a value or a mover. */
interface ActiveViewProps {
    activeView: string;
    /** A boot address is still out (hooks/useAddressHold.ts): the route skeleton until it settles. */
    held: boolean;
    isClient: boolean;
    gateCtx: ViewGateContext;
    hasPermission: (permission: string) => boolean;
    selectedUnitDetailId: number | null;
    unitTab: UnitTab;
    switchUnitTab: (tab: UnitTab) => void;
    replaceUnitTab: (tab: UnitTab) => void;
    onUnitBack: () => void;
    peopleOpsCase: string | null;
    selectedHRApplicant: HydratedHRApplication | null;
    openRateRequestModal: (req: HydratedServiceRequest) => void;
}

/**
 * The page on screen, memoised on the view and the facts its switch reads, so a render of the shell for anything else (a
 * dialog, a flag, the boot's fields) never redraws it. Each route reads what it needs itself: its own record, through the
 * place (a route wrapper), and the movers (`useUIActions`), never the whole UI surface.
 */
const ActiveView = memo(function ActiveView({
    activeView, held, isClient, gateCtx, hasPermission, selectedUnitDetailId, unitTab, switchUnitTab, replaceUnitTab, onUnitBack,
    peopleOpsCase, selectedHRApplicant, openRateRequestModal,
}: ActiveViewProps) {
    if (held) return <RouteSkeleton />;
    // The tier's home: every fallback in the switch lands here, so a Client can never be
    // handed the member dashboard by a key nothing renders.
    const home = isClient
        ? <ClientHomeView openRateRequestModal={openRateRequestModal} />
        : <DashboardView />;
    // The client app: the four client screens on their keys, and a member view a Client
    // may not open — the deep-link gate's answer, so the switch and the sidebar agree —
    // lands on the client home rather than in a member shell that does not exist for
    // them. What a Client MAY open besides (Marketplace, Blueprints, the settings page,
    // Help, the legal pages) falls through to the shared cases below.
    if (isClient) {
        if (!canOpenView(activeView, gateCtx)) return home;
        switch (activeView) {
            case 'dashboard': return home;
            case 'requests': return <ClientRequestsView />;
            case 'request-detail': return <ClientThreadViewWrapper />;
            case 'account': return <ClientAccountView />;
        }
    }
    switch (activeView) {
        case 'dashboard': return home;
        case 'requests': return <RequestsListViewWrapper />;
        case 'people-ops': return <PeopleOpsView />;
        // Academy needs academy:view — the member baseline rung of the ladder
        // (manage ⊇ instruct ⊇ view). Without it every academy read is refused
        // and the hub would render an empty shell firing denied requests, so it
        // falls back to the dashboard rather than mounting a view that cannot fetch
        // anything. A Client never reaches this case: the Academy is the org's
        // internal training programme, the manifest refuses it to them, and the
        // tier branch above already sent them home.
        case 'academy': return hasPermission('academy:view') ? <AcademyView /> : home;
        case 'wiki': return <WikiView />;
        // The v15 applicant and internal-job views are gone; a stale stored id opens its case file, else the landing.
        case 'applicant-detail': return <LegacyCaseRedirect storedKey="selected_applicant_id" />;
        case 'internal-transfer-detail': return <LegacyCaseRedirect storedKey="selected_transfer_id" />;
        case 'internal-job-detail': return <LegacyCaseRedirect storedKey="selected_job_app_id" />;
        // The v15 application file is retired onto the case file: its key opens the case it names in place (replaced),
        // whose own read decides (the ONE 404); naming none, People Ops' landing.
        case 'case-file-detail': return <LegacyCaseRedirect caseId={peopleOpsCase} />;
        case 'security-vetting': return <LegacyCaseRedirect caseId={selectedHRApplicant?.id ?? null} />;
        case 'profile': return <SettingsTab standalone />;
        // `account` is the client's My account (routed above); a member landing on the
        // key — a link written from a client session, say — gets their own settings.
        case 'account': return <SettingsTab standalone />;
        case 'me': return <MeView />;
        case 'roster': return <DutyRosterView />;
        case 'org-chart': return <OrganisationView />;
        case 'unit-detail': return selectedUnitDetailId != null
            ? <UnitPage unitId={selectedUnitDetailId} onBack={onUnitBack} tab={unitTab} onTab={switchUnitTab} onKeyTab={replaceUnitTab} />
            : <OrganisationView />;
        case 'admin': return <AdminPanelView />;
        // Caution Notes is the Index's advisory filter now (the `warrants` key is read as that address and never becomes the view).
        case 'intel': return <IntelView />;
        // v16 Events EB: the board or Events, the New event form (behind operations:create) and an event's page, which reads
        // itself (the ONE 404); all three on the Operations gate (lib/navManifest.ts). components/views/events/EventsRoute.tsx.
        case 'operations':
        case 'event-new':
        case 'event-detail': return <EventsRoute view={activeView} />;
        // The create page is a view (`?view=operation-new`), behind operations:create; a viewer
        // without it lands on the centre, which offers no New operation either.
        case 'operation-new': return hasPermission('operations:create') ? <CreateOperationView /> : <OperationsCentre />;
        // The templates are a page of the module (`?view=operation-templates`), on the Operations gate.
        case 'operation-templates': return <OperationTemplatesPage />;
        case 'fleet': return <FleetManagerView />;
        case 'alliances': return <AlliancesShell />;
        case 'government': return <GovernmentView />;
        case 'marketplace': return <MarketplaceShell />;
        case 'blueprints': return <BlueprintsView />;
        case 'finances': return <FinancesView />;
        case 'quartermaster': return <QuartermasterView />;
        case 'warehouse': return <WarehouseView />;
        // The Logistics roof — the hub and its pages (each view key gated in lib/navManifest.ts LOGISTICS_PAGES).
        case 'logistics': return <LogisticsView page="hub" />;
        case 'logistics-short': return <LogisticsView page="short" />;
        case 'logistics-places': return <LogisticsView page="places" />;
        case 'logistics-movements': return <LogisticsView page="movements" />;
        case 'logistics-era': return <LogisticsView page="era" />;
        // Warehouse's pages after Stock and Blueprints' after Requests (each gated in LOGISTICS_PAGES).
        case 'warehouse-withdrawals': return <WarehouseView page="withdrawals" />;
        case 'warehouse-catalogue': return <WarehouseView page="catalogue" />;
        case 'warehouse-movements': return <WarehouseView page="movements" />;
        case 'blueprints-craftable': return <BlueprintsView page="craftable" />;
        case 'blueprints-registry': return <BlueprintsView page="registry" />;
        // Quartermaster's pages after the armoury (each gated in LOGISTICS_PAGES).
        case 'quartermaster-requests': return <QuartermasterView page="requests" />;
        case 'quartermaster-catalogue': return <QuartermasterView page="catalogue" />;
        case 'quartermaster-record': return <QuartermasterView page="record" />;
        case 'help': return <HelpHub />;
        case 'tos': return <TermsOfServiceView />;
        case 'changelog': return <ChangeLogView />;
        case 'whats-coming': return <HelpHub />;
        case 'status': return canOpenView('status', gateCtx) ? <StatusView /> : home;
        case 'week': return canOpenView('week', gateCtx) ? <WeekView /> : home;
        case 'needs-you': return <NeedsYouPage />;
        case 'radio-control': return <RadioControlView />;
        // OPERATE › Broadcasts: the org's one voice, on `admin:broadcast:eam` OR `admin:config:notices`, never a
        // Client (its nav gate). Behind its gate HERE too, like the Academy, so a viewer the effect above is about to
        // send home never mounts a view whose every read the server refuses; the view draws each half on its own.
        case 'broadcasts': return canOpenView('broadcasts', gateCtx) && (hasPermission(EAM_SEND_PERMISSION) || hasPermission(BROADCASTS_NOTICES_PERMISSION)) ? <BroadcastsView /> : home;
        case 'dispatch': return <DispatchCenterView />;
        // A Client never reaches it (canOpenView above).
        case 'comms-log': return <CommsLogPage />;
        case 'external-tools': return <ExternalToolsView />;
        case 'search': return <SearchPage />;
        case 'operation-detail': return <OperationDetailViewWrapper />;
        case 'operation-settle': return <SettleRoute />;
        case 'request-detail': return <RequestDetailViewWrapper />;
        case 'member-record': return <MemberRecordView />;
        default: return home;
    }
});

/**
 * The member's frame: the sidebar, the header and Help round the page. It reads the two frame flags itself, so a press of the
 * sidebar's collapse or the phone's menu redraws the frame and never the page it holds (handed in as `children`, the same
 * element across those renders).
 */
function ShellFrame({ frameView, goTo, activeView, children }: { frameView: string; goTo: (view: string) => void; activeView: string; children: React.ReactNode }) {
    const { isMobileSidebarOpen, isSidebarCollapsed } = useShellFlags();
    const { setIsMobileSidebarOpen, setIsSidebarCollapsed } = useUIActions();
    return (
        <div className="flex flex-1 min-h-0">
            <Sidebar
                activeView={frameView}
                setActiveView={goTo}
                isSidebarCollapsed={isSidebarCollapsed}
                setIsSidebarCollapsed={setIsSidebarCollapsed}
                isMobileOpen={isMobileSidebarOpen}
                setIsMobileOpen={setIsMobileSidebarOpen}
            />

            <div className="flex-1 flex flex-col min-w-0 relative">
                <Header
                    activeView={frameView}
                    setActiveView={goTo}
                    toggleMobileSidebar={() => setIsMobileSidebarOpen(!isMobileSidebarOpen)}
                    isMobileSidebarOpen={isMobileSidebarOpen}
                />
                {children}
            </div>
            {/* Help here, beside the page and never over it; a phone's is a modeless sheet. */}
            <HelpPanel activeView={activeView} />
        </div>
    );
}

/** The operation alert and the Only Citizens overlay: their own readers of the shell flags, so neither redraws the page. */
function AlertLayer() {
    const { operationAlert, isOnlyCitizensOpen } = useShellFlags();
    const { setOperationAlert, setIsOnlyCitizensOpen } = useUIActions();
    const brandingConfig = useDataField('brandingConfig');
    const volume = useSoundVolume();
    return (
        <>
            {operationAlert && <OperationAlertModal key={operationAlert.key} message={operationAlert.message} senderName={operationAlert.senderName} operationId={operationAlert.operationId} sentAt={operationAlert.sentAt} onClose={() => setOperationAlert(null)} soundUrl={brandingConfig.assignmentSoundUrl} volume={volume} />}
            {isOnlyCitizensOpen && <OnlyCitizensOverlay onClose={() => setIsOnlyCitizensOpen(false)} />}
        </>
    );
}

/** What ModalHost is handed by the shell: the tier and the gate for the EAM composer, and the composer's opening facts. */
interface ModalHostProps {
    isClient: boolean;
    hasPermission: (permission: string) => boolean;
    eamTemplate: EamTemplateKey | undefined;
    eamTarget: string | undefined;
    onEamClosed: () => void;
}

/**
 * The global dialogs: the one reader of which dialog is open, so opening or closing one redraws this host and never the page
 * under it. Each dialog reads its record from the place (the selected request, member, unit and the rest).
 */
function ModalHost({ isClient, hasPermission, eamTemplate, eamTarget, onEamClosed }: ModalHostProps) {
    const {
        isCreateModalOpen, setIsCreateModalOpen,
        isAdHocModalOpen, setIsAdHocModalOpen,
        isCompleteModalOpen, setIsCompleteModalOpen,
        isAddResponderModalOpen, setIsAddResponderModalOpen,
        isRateRequestModalOpen, setIsRateRequestModalOpen,
        isUpdateRequestModalOpen, setIsUpdateRequestModalOpen,
        isUnitModalOpen, setIsUnitModalOpen,
        isNoticeModalOpen, setIsNoticeModalOpen, noticeAgain,
        isTriageModalOpen, setIsTriageModalOpen,
        isDispatchModalOpen, setIsDispatchModalOpen,
        isDeleteAccountModalOpen, setIsDeleteAccountModalOpen,
        isAddConductEntryModalOpen, setIsAddConductEntryModalOpen,
        isAwardSingleCertModalOpen, setIsAwardSingleCertModalOpen,
        isAwardSingleCommendModalOpen, setIsAwardSingleCommendModalOpen,
        isExternalToolModalOpen, setIsExternalToolModalOpen,
        isSyncUsersModalOpen, setIsSyncUsersModalOpen,
        isManageSpecializationsModalOpen, setIsManageSpecializationsModalOpen,
        isIssueEamModalOpen, setIsIssueEamModalOpen,
        isScheduleInterviewModalOpen, setIsScheduleInterviewModalOpen,
        isCreateJobModalOpen, setIsCreateJobModalOpen,
    } = useModalState();
    const {
        selectedRequest, selectedUser, selectedHRApplicant,
        editingUnit, editingNotice, editingExternalTool, editingJob, editingInterview,
    } = useUIPlace();
    return (
        <>
            {/* The EAM composer: only for a member holding `admin:broadcast:eam`, never a Client. */}
            {isIssueEamModalOpen && !isClient && hasPermission(EAM_SEND_PERMISSION) && (
                <EamComposer
                    open={isIssueEamModalOpen}
                    onClose={() => {
                        setIsIssueEamModalOpen(false);
                        onEamClosed();
                    }}
                    template={eamTemplate}
                    eamId={eamTarget}
                />
            )}
            {isCreateModalOpen && <CreateRequestModal isOpen={isCreateModalOpen} onClose={() => setIsCreateModalOpen(false)} />}
            {isAdHocModalOpen && <CreateAdHocRequestModal isOpen={isAdHocModalOpen} onClose={() => setIsAdHocModalOpen(false)} />}
            {isCompleteModalOpen && selectedRequest && <CompleteRequestModal isOpen={isCompleteModalOpen} onClose={() => setIsCompleteModalOpen(false)} request={selectedRequest} />}
            {isAddResponderModalOpen && selectedRequest && <AddResponderModal isOpen={isAddResponderModalOpen} onClose={() => setIsAddResponderModalOpen(false)} request={selectedRequest} />}
            {isUpdateRequestModalOpen && selectedRequest && <UpdateRequestModal isOpen={isUpdateRequestModalOpen} onClose={() => setIsUpdateRequestModalOpen(false)} request={selectedRequest} />}
            {isRateRequestModalOpen && selectedRequest && <RateRequestModal isOpen={isRateRequestModalOpen} onClose={() => setIsRateRequestModalOpen(false)} request={selectedRequest} />}
            {isTriageModalOpen && selectedRequest && <TriageRequestModal isOpen={isTriageModalOpen} onClose={() => setIsTriageModalOpen(false)} request={selectedRequest} />}
            {isDispatchModalOpen && selectedRequest && <DispatchModal isOpen={isDispatchModalOpen} onClose={() => setIsDispatchModalOpen(false)} request={selectedRequest} />}
            {isDeleteAccountModalOpen && <DeleteAccountModal isOpen={isDeleteAccountModalOpen} onClose={() => setIsDeleteAccountModalOpen(false)} />}
            {isAddConductEntryModalOpen && selectedUser && <AddConductEntryModal isOpen={isAddConductEntryModalOpen} onClose={() => setIsAddConductEntryModalOpen(false)} user={selectedUser} />}
            {isAwardSingleCertModalOpen && selectedUser && <AwardSingleCertificationModal isOpen={isAwardSingleCertModalOpen} onClose={() => setIsAwardSingleCertModalOpen(false)} user={selectedUser} />}
            {isAwardSingleCommendModalOpen && selectedUser && <AwardSingleCommendationModal isOpen={isAwardSingleCommendModalOpen} onClose={() => setIsAwardSingleCommendModalOpen(false)} user={selectedUser} />}
            {isUnitModalOpen && <UnitModal isOpen={isUnitModalOpen} onClose={() => setIsUnitModalOpen(false)} unit={editingUnit} />}
            {isNoticeModalOpen && <NoticeModal isOpen={isNoticeModalOpen} onClose={() => setIsNoticeModalOpen(false)} notice={editingNotice} again={noticeAgain} />}
            {isExternalToolModalOpen && <ExternalToolModal isOpen={isExternalToolModalOpen} onClose={() => setIsExternalToolModalOpen(false)} tool={editingExternalTool} />}
            {isSyncUsersModalOpen && <SyncUsersModal isOpen={isSyncUsersModalOpen} onClose={() => setIsSyncUsersModalOpen(false)} />}
            {isCreateJobModalOpen && <CreateJobModal isOpen={isCreateJobModalOpen} onClose={() => setIsCreateJobModalOpen(false)} job={editingJob} />}
            {isScheduleInterviewModalOpen && <ScheduleInterviewModal isOpen={isScheduleInterviewModalOpen} onClose={() => setIsScheduleInterviewModalOpen(false)} applicant={selectedHRApplicant} editingInterview={editingInterview} />}
            {isManageSpecializationsModalOpen && <ManageSpecializationsModal isOpen={isManageSpecializationsModalOpen} onClose={() => setIsManageSpecializationsModalOpen(false)} />}
        </>
    );
}

/**
 * The toast stack: its own reader of the stack, so a toast redraws this layer and never the open page. The kit host owns the
 * stack, its timers, hover/focus pause and Esc-clears-all. The radio dock sits at right-6; with it open the stack sits to its
 * left (not on a phone, where it is a sheet).
 */
function ToastLayer() {
    const toasts = useToasts();
    const hydratedServiceRequests = useDataField('hydratedServiceRequests');
    const { removeToast, addToast, viewRequestDetails } = useUIActions();
    const { isRadioOpen } = useShellFlags();
    const dockToastOffset = useDockToastOffset(isRadioOpen);

    // "View details" on a toast. The list copy is preferred; a request the browser has not
    // hydrated yet (a staff new_request toast lands before the refetch) resolves through the
    // same gated by-id fetch the address bar uses, and the server's null gets the same
    // honest notice rather than a click that goes nowhere.
    const handleToastClick = (toast: ToastItem) => {
        const id = toast.requestId;
        if (!id) return;
        const req = hydratedServiceRequests.find(r => r.id === id);
        if (req) { viewRequestDetails(req); return; }
        const couldNotOpen = (description: string) => addToast(
            'That request could not be opened',
            <i className="fa-solid fa-link-slash"></i>,
            'bg-warn/10 text-warn border-warn/50',
            { variant: 'warning', description },
        );
        void apiService.getServiceRequest(id).then((row) => {
            if (row && typeof row === 'object' && (row as { id?: unknown }).id === id) {
                viewRequestDetails(row as HydratedServiceRequest);
                return;
            }
            couldNotOpen('It may no longer exist, or it is outside what you can see.');
        }).catch(() => couldNotOpen('The server did not answer. Try again.'));
    };

    return <ToastHost toasts={toasts} onDismiss={removeToast} onAction={handleToastClick} offset={dockToastOffset} />;
}

/**
 * The open request kept in step with the live list: its own reader of the requests, so a change to them redraws this and
 * never the open page; a row that changed lands on the record through the selected request, as before.
 */
function SelectedRequestSync() {
    const hydratedServiceRequests = useDataField('hydratedServiceRequests');
    const { selectedRequest } = useUIPlace();
    const { setSelectedRequest } = useUIActions();
    useEffect(() => {
        if (selectedRequest) {
            const updatedRequest = hydratedServiceRequests.find(r => r.id === selectedRequest.id);
            if (updatedRequest && updatedRequest !== selectedRequest) {
                setSelectedRequest(updatedRequest);
            }
        }
    }, [hydratedServiceRequests, selectedRequest, setSelectedRequest]);
    return null;
}

/**
 * The app's one question (NotificationContext `confirm()`, the kit's "Discard your changes?"), drawn on every screen, the
 * signed-in early returns included: Alt+B opens the report sheet over the handle change and the setup wizard, and a question
 * nothing draws never answers.
 */
function ConfirmHost() {
    const confirmState = useConfirmState();
    const { closeConfirm } = useUIActions();
    return (
        <ConfirmDialog
            isOpen={confirmState.isOpen}
            options={confirmState.options}
            onConfirm={() => { if (confirmState.resolve) confirmState.resolve(true); closeConfirm(); }}
            onCancel={() => { if (confirmState.resolve) confirmState.resolve(false); closeConfirm(); }}
        />
    );
}

export const AppContent: React.FC = () => (
    <>
        <AppScreens />
        <SelectedRequestSync />
        <ConfirmHost />
    </>
);

/**
 * Each view key's code, beside the switch that draws it (ActiveView above): what the sidebar, Jump to and the idle pass
 * start before the page is opened (lib/screenPreload.ts). tests/viewCode.test.tsx holds every place and address the nav names
 * in here, or named there as having no code of its own. Only code: each screen's gates stay the switch's and the server's.
 */
const VIEW_CODE: Readonly<Record<string, ScreenCode>> = Object.freeze({
    dashboard: DashboardView,
    requests: ServiceRequestsView,
    'request-detail': ServiceRequestDetailView,
    'people-ops': PeopleOpsView,
    academy: AcademyView,
    wiki: WikiView,
    'applicant-detail': LegacyCaseRedirect,
    'internal-transfer-detail': LegacyCaseRedirect,
    'internal-job-detail': LegacyCaseRedirect,
    'security-vetting': LegacyCaseRedirect,
    'case-file-detail': LegacyCaseRedirect,
    profile: SettingsTab,
    account: SettingsTab,
    me: MeView,
    roster: DutyRosterView,
    'member-record': MemberRecordView,
    'org-chart': OrganisationView,
    'unit-detail': UnitPage,
    admin: AdminPanelView,
    intel: IntelView,
    operations: EventsRoute,
    'event-new': EventsRoute,
    'event-detail': EventsRoute,
    'operation-new': CreateOperationView,
    'operation-templates': OperationTemplatesPage,
    'operation-detail': OperationDetailView,
    'operation-settle': SettleRoute,
    fleet: FleetManagerView,
    alliances: AlliancesShell,
    government: GovernmentView,
    marketplace: MarketplaceShell,
    blueprints: BlueprintsView,
    'blueprints-craftable': BlueprintsView,
    'blueprints-registry': BlueprintsView,
    finances: FinancesView,
    quartermaster: QuartermasterView,
    'quartermaster-requests': QuartermasterView,
    'quartermaster-catalogue': QuartermasterView,
    'quartermaster-record': QuartermasterView,
    warehouse: WarehouseView,
    'warehouse-withdrawals': WarehouseView,
    'warehouse-catalogue': WarehouseView,
    'warehouse-movements': WarehouseView,
    logistics: LogisticsView,
    'logistics-short': LogisticsView,
    'logistics-places': LogisticsView,
    'logistics-movements': LogisticsView,
    'logistics-era': LogisticsView,
    help: HelpHub,
    tos: TermsOfServiceView,
    changelog: ChangeLogView,
    'whats-coming': HelpHub,
    status: StatusView,
    week: WeekView,
    'needs-you': NeedsYouPage,
    'radio-control': RadioControlView,
    broadcasts: BroadcastsView,
    dispatch: DispatchCenterView,
    'comms-log': CommsLogPage,
    'external-tools': ExternalToolsView,
    search: SearchPage,
});

/** The Client app's own screens on the keys it shares with the member app (ActiveView's first switch). */
const CLIENT_VIEW_CODE: Readonly<Record<string, ScreenCode>> = Object.freeze({
    dashboard: ClientHomeView,
    requests: ClientRequestsView,
    'request-detail': ClientThreadView,
    account: ClientAccountView,
});

const DIALOG_CODE: Readonly<Record<DialogKey, ScreenCode>> = Object.freeze({
    triage: TriageRequestModal,
    dispatch: DispatchModal,
    eam: EamComposer,
    'award-cert': AwardSingleCertificationModal,
    'award-commend': AwardSingleCommendationModal,
    conduct: AddConductEntryModal,
    'create-job': CreateJobModal,
    interview: ScheduleInterviewModal,
    'ad-hoc': CreateAdHocRequestModal,
    rate: RateRequestModal,
    unit: UnitModal,
    notice: NoticeModal,
});
registerViewCode(VIEW_CODE, CLIENT_VIEW_CODE);
registerDialogCode(DIALOG_CODE);

const OperationDetailViewWrapper = () => {
    const { selectedOperation } = useUIPlace();
    const { setActiveView } = useUIActions();
    useEffect(() => { if (!selectedOperation) setActiveView('operations'); }, [selectedOperation, setActiveView]);
    if (!selectedOperation) return null;
    // A PIN operation the viewer is off the roster of arrives as the stub (an address, a notice). It has
    // no record to show until the code: the centre opens on its code dialog.
    if ((selectedOperation as { withheld?: unknown }).withheld === 'code') return <OperationsCentre key={selectedOperation.id} codeFor={selectedOperation} />;
    // Keyed: another operation (Back, a link) is another record, never the last one's detail under this one's name.
    return <OperationDetailView key={selectedOperation.id} operation={selectedOperation} onBack={() => setActiveView('operations')} />;
}

/**
 * The requests list. Triage and Dispatch on a row raise the registry's flags with that row as the request. Leaving the list
 * (a row's record, the sidebar, Jump to, Back) lowers both, so a dialog whose code lands after the list has gone never opens
 * over another request's record or the next view. While the list is on screen nothing lowers them.
 */
const RequestsListViewWrapper = () => {
    const { openModal, setIsCreateModalOpen, setIsAdHocModalOpen, setIsTriageModalOpen, setIsDispatchModalOpen } = useUIActions();
    useEffect(() => () => { setIsTriageModalOpen(false); setIsDispatchModalOpen(false); }, [setIsTriageModalOpen, setIsDispatchModalOpen]);
    return (
        <ServiceRequestsView
            openCreateModal={() => setIsCreateModalOpen(true)}
            openAdHocModal={() => setIsAdHocModalOpen(true)}
            openTriageModal={(req: HydratedServiceRequest) => openModal(setIsTriageModalOpen, req)}
            openDispatchModal={(req: HydratedServiceRequest) => openModal(setIsDispatchModalOpen, req)}
        />
    );
};

/**
 * The member's request record. The wrapper reads which dialog is open only to say whether one of the record's six is asked;
 * the record itself (RequestRecord, memoised on that one fact) reads the place and the movers, so a dialog that is not the
 * record's own, a shell flag or a toast never redraws it.
 */
const RequestDetailViewWrapper = () => {
    const { isCompleteModalOpen, isRateRequestModalOpen, isAddResponderModalOpen, isUpdateRequestModalOpen, isTriageModalOpen, isDispatchModalOpen } = useModalState();
    // The record's six dialogs: one asked for counts as up before its code has drawn it, and leaving lowers them all.
    const dialogAsked = isCompleteModalOpen || isRateRequestModalOpen || isAddResponderModalOpen || isUpdateRequestModalOpen || isTriageModalOpen || isDispatchModalOpen;
    return <RequestRecord dialogAsked={dialogAsked} />;
};

const RequestRecord = memo(function RequestRecord({ dialogAsked }: { dialogAsked: boolean }) {
    const { selectedRequest, requestBackLabel, requestBackMemberId } = useUIPlace();
    const {
        setActiveView, openModal, returnFromRequest,
        setIsCompleteModalOpen, setIsRateRequestModalOpen, setIsAddResponderModalOpen, setIsUpdateRequestModalOpen, setIsTriageModalOpen, setIsDispatchModalOpen,
    } = useUIActions();
    useStarted(CompleteRequestModal, UpdateRequestModal, AddResponderModal, RateRequestModal);
    useEffect(() => { if (!selectedRequest) setActiveView('requests'); }, [selectedRequest, setActiveView]);
    const closeDialogs = useCallback(() => {
        for (const lower of [setIsCompleteModalOpen, setIsRateRequestModalOpen, setIsAddResponderModalOpen, setIsUpdateRequestModalOpen, setIsTriageModalOpen, setIsDispatchModalOpen]) lower(false);
    }, [setIsCompleteModalOpen, setIsRateRequestModalOpen, setIsAddResponderModalOpen, setIsUpdateRequestModalOpen, setIsTriageModalOpen, setIsDispatchModalOpen]);
    // Leaving the record by any way (the sidebar, Jump to, a link) lowers what it asked for: a dialog whose code lands
    // after the record has gone never opens over the next view. Moving to another request's record keeps this view
    // mounted, so a change of record lowers them too; a press on the record names its own request, the same id.
    // (closeDialogs holds the registry's state setters alone, so it is the same function for the record's life.)
    useEffect(() => closeDialogs, [closeDialogs, selectedRequest?.id]);
    // The record's openers, one function each for the record's life (the movers never change).
    const openCompleteModal = useCallback((req: HydratedServiceRequest) => openModal(setIsCompleteModalOpen, req), [openModal, setIsCompleteModalOpen]);
    const openRateRequestModal = useCallback((req: HydratedServiceRequest) => openModal(setIsRateRequestModalOpen, req), [openModal, setIsRateRequestModalOpen]);
    const openAddResponderModal = useCallback((req: HydratedServiceRequest) => openModal(setIsAddResponderModalOpen, req), [openModal, setIsAddResponderModalOpen]);
    const openUpdateStatusModal = useCallback((req: HydratedServiceRequest) => openModal(setIsUpdateRequestModalOpen, req), [openModal, setIsUpdateRequestModalOpen]);
    const openTriageModal = useCallback((req: HydratedServiceRequest) => openModal(setIsTriageModalOpen, req), [openModal, setIsTriageModalOpen]);
    const openDispatchModal = useCallback((req: HydratedServiceRequest) => openModal(setIsDispatchModalOpen, req), [openModal, setIsDispatchModalOpen]);
    if (!selectedRequest) return null;
    // Keyed: another request is another record. Its own Stand down, Refuse reason, cheatsheet and pending act never carry to
    // the next one (Back, a push tap, a link); a refresh of the same request keeps it mounted.
    return (
        <ServiceRequestDetailView
            key={selectedRequest.id}
            request={selectedRequest}
            dialogAsked={dialogAsked}
            closeDialogs={closeDialogs}
            // dispatch-3: the way back is where the record was opened from (Dispatch, Home, a client), else Service requests.
            onBack={returnFromRequest}
            backLabel={requestBackLabel}
            backMemberId={requestBackMemberId}
            openCompleteModal={openCompleteModal}
            openRateRequestModal={openRateRequestModal}
            openAddResponderModal={openAddResponderModal}
            openUpdateStatusModal={openUpdateStatusModal}
            openTriageModal={openTriageModal}
            openDispatchModal={openDispatchModal}
        />
    );
});

/**
 * The client's thread (canvas 4b) on `request-detail`, mirroring RequestDetailViewWrapper:
 * the open request is the shell's `selectedRequest` (kept in step with the realtime slice
 * above), and no open request means back to My requests. The rating ask is the same modal
 * the member detail opens; nothing else on the member wrapper applies to a Client.
 */
const ClientThreadViewWrapper = () => {
    const { selectedRequest } = useUIPlace();
    const { setActiveView, openModal, setIsRateRequestModalOpen } = useUIActions();
    useStarted(RateRequestModal);
    useEffect(() => { if (!selectedRequest) setActiveView('requests'); }, [selectedRequest, setActiveView]);
    // As the member's record: leaving the thread, or a move to another request, lowers a Rate asked while its code loads,
    // so it never opens over the next view or for the next request.
    const lower = useCallback(() => setIsRateRequestModalOpen(false), [setIsRateRequestModalOpen]);
    useEffect(() => lower, [lower, selectedRequest?.id]);
    if (!selectedRequest) return null;
    return (
        <ClientThreadView
            request={selectedRequest}
            onBack={() => setActiveView('requests')}
            openRateRequestModal={(req: HydratedServiceRequest) => openModal(setIsRateRequestModalOpen, req)}
        />
    );
};

const DashboardApp: React.FC<{ subdomain: string | null }> = ({ subdomain }) => (
    <UIProvider>
        <DataCoreProvider>
            <MembersProvider><DutyLineProvider>
                <ConfigProvider>
                    <OperationsProvider>
                        <IntelProvider>
                            <HRProvider>
                                <WarehouseProvider>
                                    <FleetProvider>
                                            <GovernmentProvider>
                                                <RequestsProvider>
                                                    <AnnouncementsProvider>
                                                        <FinancesProvider>
                                                            <QuartermasterProvider>
                                                                <DataProvider>
                                                                    <AuthProvider>
                                                                    <ReadMemoryProvider>
                                                                    <PersistentNotificationsProvider>
                                                                    {/* The Marketplace's live work, read only while it is off for the viewer. */}
                                                                    <MarketplaceLiveWorkProvider>
                                                                    {/* The chips' gate, answered once for every chip in the tenant tree (chipLinks.ts). */}
                                                                    <ChipLinksProvider>
                                                                    {/* The emergency message's reader. In the tree for every
                                                                           viewer so it hears the boot bundle; it attaches (listens, reads,
                                                                           rings) only for a signed-in member who is not a Client.  */}
                                                                    <EamProvider>
                                                                        <HIDPTTProvider>
                                                                            <RadioProvider>
                                                                                <SearchProvider>
                                                                                    {/* Alt+B and the report sheets, inside the PTT provider; the sheets sit in <body>.
                                                                                           which TenantSurface marks as the surface (its tokens).  */}
                                                                                    <ReportSheetProvider>
                                                                                    {/* The one surface root for the whole tenant tree .
                                                                                           every early-return view in AppContent renders inside it.  */}
                                                                                    {/* Help here's open state, the header icon's door and `?`. */}
                                                                                    <HelpPanelProvider>
                                                                                    <ActionRequiredProvider><TenantSurface>
                                                                                        <AppContent />
                                                                                        <DeployUpdateBanner />
                                                                                    </TenantSurface></ActionRequiredProvider>
                                                                                    </HelpPanelProvider>
                                                                                    </ReportSheetProvider>
                                                                                </SearchProvider>
                                                                            </RadioProvider>
                                                                        </HIDPTTProvider>
                                                                    </EamProvider>
                                                                    </ChipLinksProvider>
                                                                    </MarketplaceLiveWorkProvider>
                                                                    </PersistentNotificationsProvider>
                                                                    </ReadMemoryProvider>
                                                                    </AuthProvider>
                                                                </DataProvider>
                                                            </QuartermasterProvider>
                                                        </FinancesProvider>
                                                    </AnnouncementsProvider>
                                                </RequestsProvider>
                                            </GovernmentProvider>
                                    </FleetProvider>
                                </WarehouseProvider>
                            </HRProvider>
                        </IntelProvider>
                    </OperationsProvider>
                </ConfigProvider>
            </DutyLineProvider></MembersProvider>
        </DataCoreProvider>
    </UIProvider>
);

export default DashboardApp;
