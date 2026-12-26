import type { ConsolePageId } from '../../../../../lib/adminConsole/pages';
import type { Preloadable } from '../../../../../lib/preloadable';
import { registerConsoleCode } from '../../../../../lib/screenPreload';
import { consolePageCode } from './consolePageCode';
import type { ConsolePageComponent, ConsolePageRenderProps } from './types';

/**
 * The console's registry: every page id (lib/adminConsole/pages.ts) → the ONE component that draws it
 * (tests/adminConsoleClientGate.test.ts holds the two in step). Each area's file is loaded only when one of its
 * pages opens, or is about to (lib/screenPreload.ts: the rail, the area's tabs and Jump to name the page here).
 * Slices 3–5 replace their area's file, keeping its component names; this map does not change.
 */
export const named = <K extends string>(load: () => Promise<Record<K, ConsolePageComponent>>, name: K) =>
    consolePageCode(async () => {
        // An area whose file is gone (a deploy) comes back missing, not rejected: no component, which preloadable reads as the failed load.
        const area = await load() as Record<K, ConsolePageComponent> | undefined;
        return { default: area?.[name] as ConsolePageComponent };
    });

const people = () => import('./people');
const structure = () => import('./structure');
const connections = () => import('./connections');
const publicFace = () => import('./publicFace');
const platform = () => import('./platform');

export const CONSOLE_REGISTRY: Readonly<Record<ConsolePageId, Preloadable<ConsolePageRenderProps>>> = Object.freeze({
    home: consolePageCode(() => import('../home/HomePage')),
    'people.members': named(people, 'MembersPage'),
    'people.clients': named(people, 'ClientsPage'),
    'people.bans': named(people, 'BansPage'),
    'people.sets': named(people, 'SetsPage'),
    'people-asks': named(people, 'AccessAsksPage'),
    'people.recruiting': named(people, 'RecruitingPage'),
    'people.onboarding': named(people, 'OnboardingCasesPage'),
    'people.protocols': named(people, 'ProtocolsPage'),
    structure: named(structure, 'StructureIndexPage'),
    'structure.units': named(structure, 'UnitsPage'),
    'structure.ranks': named(structure, 'RanksPage'),
    'structure.positions': named(structure, 'PositionsPage'),
    'structure.classification': named(structure, 'ClassificationPage'),
    'structure.credentials': named(structure, 'CredentialsPage'),
    'structure.government': named(structure, 'GovernmentPage'),
    'structure.office_grants': named(structure, 'OfficeGrantsPage'),
    modules: consolePageCode(() => import('../modules/ModulesPage')),
    connections: named(connections, 'ConnectionsIndexPage'),
    'connections.discord': named(connections, 'DiscordPage'),
    'connections.radio': named(connections, 'RadioPage'),
    'connections.ai': named(connections, 'AiPage'),
    'connections.intel': named(connections, 'IntelFeedsPage'),
    'connections.links': named(connections, 'LinksPage'),
    'connections.status': named(connections, 'WhatsWorkingPage'),
    'public.name': named(publicFace, 'IdentityPage'),
    'public.page': named(publicFace, 'PublicPagePage'),
    'public.legal': named(publicFace, 'ClientsPage'),
    'public.sounds': named(publicFace, 'SoundsPage'),
    'public.preview': named(publicFace, 'LinkPreviewPage'),
    'platform.capacity': consolePageCode(() => import('../platform/CapacityPage')),
    'platform.servicetypes': named(platform, 'ServiceTypesPage'),
    'platform.data': consolePageCode(() => import('../platform/DataPage')),
    'platform.support': consolePageCode(() => import('../support/MemberReportsPage')),
    'platform.audit': consolePageCode(() => import('../platform/AuditLogPage')),
    analytics: consolePageCode(() => import('../analytics/AnalyticsPage')),
});

registerConsoleCode(CONSOLE_REGISTRY);
