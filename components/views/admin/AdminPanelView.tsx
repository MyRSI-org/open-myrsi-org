import React, { useEffect, useMemo } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useData } from '../../../contexts/DataContext';
import { useMembers } from '../../../contexts/MembersContext';
import { useNavigation } from '../../../contexts/NavigationContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { canOpenConsolePage } from '../../../lib/navManifest';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import { ActionButton, Panel } from '../../shared/ui';
import { ErrorBoundary } from '../../utility/ErrorBoundary';
import ConsoleFrame from './console/shell/ConsoleFrame';
import { ConsoleHomeProvider, useConsoleHome } from './console/shell/ConsoleHomeContext';
import { useConsoleAddress } from './console/shell/useConsoleAddress';
import { CONSOLE_REGISTRY } from './console/registry';
import type { ConsolePageId } from '../../../lib/adminConsole/pages';

/**
 * The admin console's entry. The console is one view with pages (`?view=admin&page=…&item=…`,
 * lib/addressable.ts), drawn full screen by ConsoleFrame, with each page from the registry (console/registry).
 *
 * THE GATE: any console page's permission enters; a viewer who holds none is refused here whatever brought them.
 * A page the viewer cannot open is never drawn: the address bar refuses it on arrival and on Back, and if a
 * permission is withdrawn while a page is open the console goes Home and the address follows it.
 */
function ConsoleBody() {
    const ctx = useViewGateContext();
    const { page, item, open } = useConsoleAddress();
    const { currentUser } = useAuth();
    const { brandingConfig } = useConfig();
    const { roles } = useMembers();
    const { setActiveView } = useNavActions();
    const { read } = useConsoleHome();

    const canOpen = (p: ConsolePageId) => canOpenConsolePage(p, ctx);
    const allowed = canOpen(page);
    const shown: ConsolePageId = allowed ? page : 'home';

    // A page the viewer can no longer open (a permission withdrawn mid-session): Home is drawn in its place, and the
    // address follows what is drawn — replaced, never pushed, so Back does not return to the page.
    useEffect(() => {
        if (!allowed) open('home', null, { replace: true });
    }, [allowed, open]);

    const appeals = read.status === 'ok' && read.data.areas.people?.state === 'ok' ? read.data.areas.people.data.appealsWaiting : undefined;
    const setName = useMemo(() => roles.find((r) => r.id === currentUser?.roleId)?.name ?? null, [roles, currentUser?.roleId]);
    const Page = CONSOLE_REGISTRY[shown];

    return (
        <ConsoleFrame
            page={shown}
            canOpen={canOpen}
            onOpen={(p) => open(p)}
            onExit={() => setActiveView('dashboard')}
            orgName={brandingConfig?.name ?? ''}
            identity={currentUser ? { name: currentUser.name, setName, permissions: currentUser.permissions?.length ?? 0, fromOffices: currentUser.officePermissions?.length ?? 0 } : null}
            badges={appeals !== undefined ? { people: appeals } : undefined}
        >
            <ErrorBoundary key={shown}>
                <Page page={shown} item={allowed ? item : null} />
            </ErrorBoundary>
        </ConsoleFrame>
    );
}

/**
 * What a viewer with no console page sees if anything brings them here: one sentence and the way out. A viewer who
 * lost every page while on one sees this at the console's own door: the page and item leave the address — replaced,
 * never pushed, so the bar never names a page that is not drawn.
 */
function ConsoleRefused() {
    const { setActiveView, consolePage, consoleItem, replaceConsole } = useNavigation();
    const named = consolePage !== 'home' || consoleItem !== null;
    useEffect(() => {
        if (named) replaceConsole('home', null);
    }, [named, replaceConsole]);
    return (
        <div className="h-full flex items-center justify-center p-6 bg-ground" data-testid="admin-console-refused">
            <Panel padding="lg" className="max-w-md text-center">
                <p className="text-[15px] font-semibold text-ink">The admin console isn&apos;t open to you.</p>
                <p className="mt-2 text-[13px] leading-[1.55] text-mute">It opens for anyone who holds one of its pages&apos; permissions.</p>
                <ActionButton className="mt-5" onClick={() => setActiveView('dashboard')}>Back to the dashboard</ActionButton>
            </Panel>
        </div>
    );
}

export default function AdminPanelView() {
    const ctx = useViewGateContext();
    const { orgMeta, governmentsFeatureConfig } = useData();
    const { roles } = useMembers();
    const { brandingConfig, discordConfig, radioConfig, aiConfig, publicPageConfig, themeConfig } = useConfig();
    // The home re-reads when the bundle slices its figures come from move (the realtime events already refresh
    // them): the module switches, permission sets and the settings blobs. No new realtime path is opened for it.
    const features = orgMeta?.features;
    const memberCount = orgMeta?.memberCount;
    const refreshKey = useMemo(
        () => [features, memberCount, governmentsFeatureConfig, roles, brandingConfig, discordConfig, radioConfig, aiConfig, publicPageConfig, themeConfig],
        [features, memberCount, governmentsFeatureConfig, roles, brandingConfig, discordConfig, radioConfig, aiConfig, publicPageConfig, themeConfig],
    );
    if (!canOpenConsolePage('home', ctx)) return <ConsoleRefused />;
    return (
        <ConsoleHomeProvider refreshKey={refreshKey}>
            <ConsoleBody />
        </ConsoleHomeProvider>
    );
}
