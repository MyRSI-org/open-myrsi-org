import React, { useCallback, useRef } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { canOpenConsolePage, consoleModuleOn } from '../../../../../lib/navManifest';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { eamClock } from '../../../../../lib/eam';
import type { TenantWritableDiscordKey } from '../../../../../lib/discordConfigKeys';
import type { ConsolePageId } from '../../../../../lib/adminConsole/pages';
import { ActionButton, MonoLabel } from '../../../../shared/ui';
import { customerPortalUrl } from '../../../personnel/settings/settingsModel';
import ConsolePage from '../shell/ConsolePage';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { PAGE_DRESS, pageLabel } from '../shell/consoleNav';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import { useConsoleHome } from '../shell/ConsoleHomeContext';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import type { ConsolePageRenderProps } from '../registry/types';
import HealthCard from './HealthCard';
import PortalRail, { type PortalRow } from './PortalRail';
import RouteRows from './RouteRows';
import {
    aiHealth, aiPortalLine, botConnected, botNotSetUp, discordHealth, discordPortalLine, intelHealth, missingRoutes, postableChannels,
    radioHealth, radioPortalLine, routeViews,
} from './connectionsModel';
import { useConnectionChecks } from './useConnectionChecks';

/**
 * Connections. The only area whose index is a status board: each service the viewer opens says whether it is
 * working, in words, beside the time THIS tab checked; the routing rows are below for whoever may change them
 * (admin:config:discord, the write's own permission); the credentials are named in the portal rail and never
 * rendered.
 *
 * What the health is made of: Discord and Radio are checked live as the page opens (the bot's channel list; LiveKit's answer and, with its module on, the Star
 * Comms shard's), AI and Intel feeds are the org's config (the home read). Nothing counts failures over time — no dropped counts, no quiet alert, no "degraded 4d"
 * (the health ledger is deferred). A service the viewer cannot open is not on the page at all.
 */
export default function ConnectionsIndexPage({ page }: ConsolePageRenderProps) {
    const ctx = useViewGateContext();
    const { currentUser, hasPermission } = useAuth();
    const { open } = useConsoleAddress();
    const { discordConfig, aiConfig, starCommsConfig, updateDiscordConfig } = useConfig();
    const { syncedDiscordRoles } = useMembers();
    const { read: home, retry: retryHome } = useConsoleHome();
    const canOpen = (p: ConsolePageId) => canOpenConsolePage(p, ctx);
    // The Discord page also opens for the client invite's holders; its health is the bot's, for whoever may change it.
    const showDiscord = canOpen('connections.discord') && hasPermission('admin:config:discord');
    const showRadio = canOpen('connections.radio');
    const showAi = canOpen('connections.ai');
    // Feeds and keys also opens on admin:config:api (the keys half); the feeds' health is intel:manage's figure, sent only to
    // its holders (lib/db/console.ts), so the card is drawn only for them (a keys-only viewer would wait for ever). Never
    // with Intelligence off: the page opens then for its keys alone (admin:config:api), and its feeds are switched off.
    const showIntel = canOpen('connections.intel') && hasPermission('intel:manage') && consoleModuleOn(ctx)('intel');
    // Radio reads both voice carriers; the Star Comms shard only while its module is on (its actions 403 off).
    const starCommsOn = consoleModuleOn(ctx)('starcomms');
    const checks = useConnectionChecks({ discord: showDiscord, radio: showRadio, starComms: showRadio && starCommsOn });
    const { channels, checkedAt, checking, recheck } = checks;
    const radio = checks.radio.status === 'ok'
        ? { status: 'ok' as const, data: { ...checks.radio.data, starCommsOff: !starCommsOn && starCommsConfig?.configured === true } }
        : checks.radio;
    const portal = typeof window === 'undefined' ? undefined : customerPortalUrl(window.location);

    // The broken routes' controls, so "Re-route" lands the keyboard on the first one (re-routed in place).
    const controlsRef = useRef(new Map<string, HTMLElement>());
    const setControl = useCallback((routeId: string, el: HTMLElement | null) => {
        if (el) controlsRef.current.set(routeId, el);
        else controlsRef.current.delete(routeId);
    }, []);

    const facts = home.status === 'ok' ? home.data.areas.connections : undefined;
    const factsFailed = home.status === 'error' || facts?.state === 'unavailable';
    const known = facts?.state === 'ok' ? facts.data : null;

    const result = channels.status === 'ok' ? channels.data : null;
    const views = routeViews(discordConfig ?? {}, result);
    const reroute = () => {
        const first = missingRoutes(views)[0];
        const el = first ? controlsRef.current.get(first.route.id) : undefined;
        el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        el?.focus();
    };
    const saveRoute = (key: TenantWritableDiscordKey, value: string) => updateDiscordConfig({ [key]: value });

    const portalRows: PortalRow[] = [];
    if (showDiscord) portalRows.push({ key: 'discord', icon: 'fa-discord', name: 'Discord bot & server link', line: discordPortalLine(channels) });
    if (showRadio) portalRows.push({ key: 'radio', icon: 'fa-server', name: 'Voice server', line: radioPortalLine(radio) });
    if (showAi) portalRows.push({ key: 'ai', icon: 'fa-microchip', name: 'AI provider key', line: known?.ai !== undefined ? aiPortalLine(known.ai) : (factsFailed ? 'Couldn’t check the key.' : null) });

    const checked = checkedAt !== null ? `status checked ${eamClock(new Date(checkedAt).toISOString(), currentUser?.timezone)}` : null;

    return (
        <ConsolePage
            page={page}
            explainer="The services this org talks to: whether each one is working, and where its messages go."
            meta={checked}
            actions={(showDiscord || showRadio) ? (
                <ActionButton variant="ghost" size="sm" onClick={recheck} loading={checking} className="max-md:min-h-11" icon={<i className="fa-solid fa-rotate text-[11px]" aria-hidden="true" />}>
                    Check again
                </ActionButton>
            ) : undefined}
        >
            <div className="@container">
                <div className="grid grid-cols-1 items-start gap-6 @min-[60rem]:grid-cols-[minmax(0,1fr)_320px]">
                    <div className="flex min-w-0 flex-col gap-7">
                        <section aria-label="Health" className="flex flex-col gap-3">
                            <MonoLabel as="h2" size="xs" tone="accent" className="flex items-center gap-3 after:h-px after:flex-1 after:bg-line-2">Health</MonoLabel>
                            <div className="flex flex-col gap-2.5">
                                {showDiscord && (
                                    <HealthCard
                                        service="Discord"
                                        icon="fa-discord"
                                        brand
                                        health={result ? discordHealth(result, discordConfig ?? {}) : null}
                                        failed={channels.status === 'error'}
                                        onRetry={recheck}
                                        onOpen={() => open('connections.discord')}
                                        onReroute={reroute}
                                        portalUrl={portal}
                                    />
                                )}
                                {showRadio && (
                                    <HealthCard
                                        service="Radio"
                                        icon="fa-walkie-talkie"
                                        health={radio.status === 'ok' ? radioHealth(radio.data) : null}
                                        failed={radio.status === 'error'}
                                        onRetry={recheck}
                                        onOpen={() => open('connections.radio')}
                                        portalUrl={portal}
                                    />
                                )}
                                {showAi && (
                                    <HealthCard
                                        service="AI"
                                        icon="fa-microchip"
                                        health={known?.ai !== undefined ? aiHealth(known.ai, aiConfig?.enabled === true) : null}
                                        failed={factsFailed}
                                        onRetry={retryHome}
                                        onOpen={() => open('connections.ai')}
                                        portalUrl={portal}
                                    />
                                )}
                                {showIntel && (
                                    <HealthCard
                                        service={pageLabel('connections.intel')}
                                        icon={PAGE_DRESS['connections.intel'].icon}
                                        health={known?.intelFeeds !== undefined ? intelHealth(known.intelFeeds) : null}
                                        failed={factsFailed}
                                        onRetry={retryHome}
                                        onOpen={() => open('connections.intel')}
                                    />
                                )}
                            </div>
                        </section>

                        {showDiscord && (
                            <section aria-label="Routing" className="flex flex-col gap-1" data-testid="routing">
                                <MonoLabel as="h2" size="xs" tone="accent" className="flex items-center gap-3 after:h-px after:flex-1 after:bg-line-2">Routing · yours to change</MonoLabel>
                                {channels.status === 'error' ? (
                                    <ConsoleUnavailable onRetry={recheck} />
                                ) : result === null ? (
                                    <ConsoleSkeleton rows={4} className="py-3" />
                                ) : botNotSetUp(result) ? (
                                    <p className="py-3 text-[13px] leading-[1.55] text-mute">Alerts can be routed once the bot is in your server.</p>
                                ) : (
                                    <RouteRows
                                        label="Where each alert is posted"
                                        views={views}
                                        channels={postableChannels(result)}
                                        mode={botConnected(result) ? 'select' : 'input'}
                                        cfg={discordConfig ?? {}}
                                        roles={syncedDiscordRoles ?? null}
                                        onSave={saveRoute}
                                        controlRef={setControl}
                                    />
                                )}
                            </section>
                        )}
                    </div>
                    <PortalRail rows={portalRows} canRoute={showDiscord} />
                </div>
            </div>
        </ConsolePage>
    );
}
