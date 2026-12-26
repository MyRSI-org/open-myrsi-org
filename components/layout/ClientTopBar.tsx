import React, { useMemo, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useDataField } from '../../contexts/useDataField';
import { useNotification } from '../../contexts/NotificationContext';
import { useSoundVolume } from '../../contexts/soundVolume';
import { useNavActions } from '../../contexts/useNavActions';
import { useShellFlags } from '../../contexts/useShellFlags';
import { useMembers } from '../../contexts/MembersContext';
import { useRadio } from '../../contexts/RadioContext';
import { crewChipLabel } from '../../lib/clientThread';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { APP_VERSION, APP_VERSION_LABEL, isBuildDrift } from '../../lib/version';
import { itemMatchesView, visibleNav, type NavItem, type ViewGateContext } from '../../lib/navManifest';
import { viewIntent } from '../../lib/screenPreload';
import { CHROME_WORDS_MARK, SHAPES_MARK } from '../../lib/capture/marks';
import { ActionButton, MemberAvatar, MonoLabel, Popover } from '../shared/ui';
import { cx } from '../shared/ui/surface/cx';
import { pageBodyClass } from '../shared/ui/surface/pageFrame';
import HeaderHelpButton from '../help/report/HeaderHelpButton';
import { useHelpPanel } from '../help/panel/helpPanelContext';
import HeaderNotificationsBell from './HeaderNotificationsBell';
import IosInstallSteps from './IosInstallSteps';
import { OrgMark } from './orgChrome';
import { useOrgChrome } from './orgChromeModel';
import { PILL, PILL_AVATAR, PILL_ICON, PILL_LABEL } from './shellPill';
import { SHELL_AVATAR_MARK } from './shellIds';
import { usePhoneBar } from './usePhoneBar';

/**
 * The client's top bar. A Client is served in the org's own bar in place of the member sidebar and header: the org's mark and
 * name (Home), the client's places across the bar with My requests' count, then the org's crew count, the radio, Help (a tap
 * opens Help here, a long-press the report sheet), the bell and the client's menu. On a phone the places fold into a menu
 * beside the mark. Members never see it: DashboardApp draws it for a Client alone.
 *
 * The crew count is the header's one on-duty reading, said on a desk on every page but Home, whose hero says it. The radio
 * is the header's door to the dock, on the same gate: a Client joins their own request's net there. On a phone it is a row
 * in the menu.
 *
 * What the sidebar's foot and the header's menu gave a Client lives in the menu: who is signed in (the name, "Client", their
 * reputation here), My account, Install app, What's new (the build), News and Roadmap, the audio volume and its test, and
 * Sign out everywhere. A newer build on the server is said on the bar itself, with its reload, as the sidebar said it.
 */

/** A row of the client's menu: the header menu's row. */
const MENU_ROW = 'w-full text-left flex items-center gap-3 px-3 min-h-11 rounded-lg text-body text-ink-2 hover:bg-ghost hover:text-ink transition-[color,background-color] duration-(--dur-fast) ease-standard';

const TAB = 'relative flex items-center gap-2 h-16 px-3 border-b-2 border-t-2 border-t-transparent text-body transition-[color,border-color] duration-(--dur-fast) ease-standard focus-visible:outline-2 focus-visible:outline-accent-line focus-visible:-outline-offset-2';

interface ClientTopBarProps {
    activeView: string;
    setActiveView: (view: string) => void;
    /** The viewer as the manifest's gates read them (DashboardApp's own): which places the bar offers. */
    gate: ViewGateContext;
}

/** My requests' count: the client's own rows (their slice is only theirs), hidden at zero. */
function CountBadge({ count }: { count: number }) {
    if (count <= 0) return null;
    return (
        <span
            className="min-w-5 h-5 px-1.5 rounded-full border border-line bg-panel-2 inline-flex items-center justify-center font-mono text-[11px] font-semibold text-ink-2 tabular-nums"
            data-testid="nav-count-requests"
            {...SHAPES_MARK}
        >
            {count}
        </span>
    );
}

export default function ClientTopBar({ activeView, setActiveView, gate }: ClientTopBarProps) {
    const { currentUser, logout } = useAuth();
    const { serverBuildVersion, brandingConfig, radioConfig, starCommsConfig } = useConfig();
    const hydratedServiceRequests = useDataField('hydratedServiceRequests');
    const { setVolume, addToast, playSound } = useNotification();
    const volume = useSoundVolume();
    const { isRadioOpen } = useShellFlags();
    const { setIsRadioOpen } = useNavActions();
    const { isConnected, isTransmitting, activeSpeakers, nets, talkRoom } = useRadio();
    const { dutyMode, onDutyCount, dutyUnknown } = useMembers();
    const { canInstall, isInstalled, promptInstall, iosSteps } = usePWAInstall();
    const helpPanel = useHelpPanel();
    const org = useOrgChrome('Home');
    const phone = usePhoneBar();
    const [menuOpen, setMenuOpen] = useState(false);
    const [placesOpen, setPlacesOpen] = useState(false);
    const [iosStepsOpen, setIosStepsOpen] = useState(false);

    const places = useMemo(() => visibleNav(gate).pinned, [gate]);
    const requestCount = useMemo(() => {
        if (!currentUser) return 0;
        return (hydratedServiceRequests ?? []).filter((r) => r.clientId === currentUser.id).length;
    }, [currentUser, hydratedServiceRequests]);

    if (!currentUser) return null;

    const drifted = isBuildDrift(serverBuildVersion, APP_VERSION);
    const go = (view: string) => {
        setActiveView(view);
        setMenuOpen(false);
        setPlacesOpen(false);
    };
    // Help here's door, as the member header opens it: the panel beside the page, or the Help page where there is no panel.
    const onHelp = () => {
        if (helpPanel && activeView !== 'help') { helpPanel.toggle(); setMenuOpen(false); return; }
        go('help');
    };
    const handleTestSound = () => {
        if (brandingConfig.newRequestSoundUrl) {
            playSound(brandingConfig.newRequestSoundUrl);
        } else {
            addToast('No sound configured', null, '', { variant: 'warning', description: 'No test sound has been configured by the administrator.' });
        }
    };
    const countFor = (item: NavItem): number => (item.view === 'requests' ? requestCount : 0);

    // The org's one on-duty reading, in its words: nothing with duty off or unread. Home's hero says it there.
    const crews = activeView === 'dashboard' ? null : crewChipLabel(dutyMode, onDutyCount, dutyUnknown && dutyMode !== 'off');
    // The radio, as the member header draws it: the dot reinforces, the WORD carries the state; while connected it names the
    // net a key press reaches.
    const voiceServer = radioConfig?.configured === true || starCommsConfig?.configured === true;
    const radioTone = isTransmitting ? 'bg-risk' : activeSpeakers.length > 0 ? 'bg-ok' : 'bg-info';
    const radioState = !isConnected ? '' : isTransmitting ? ' · transmitting' : activeSpeakers.length > 0 ? ' · live' : ' · connected';
    const hotNet = isConnected ? (nets.find((n) => n.room === talkRoom)?.name ?? null) : null;

    const placeButton = (item: NavItem, inMenu: boolean) => {
        const active = itemMatchesView(item, activeView);
        const intent = viewIntent(item.view);
        return (
            <button
                key={item.view}
                type="button"
                {...intent}
                onClick={() => go(item.view)}
                aria-current={active ? 'page' : undefined}
                data-client-place={item.view}
                className={inMenu
                    ? cx(MENU_ROW, active && 'bg-ghost text-ink font-semibold')
                    : cx(TAB, active ? 'border-b-accent text-ink font-semibold' : 'border-b-transparent text-mute font-medium hover:text-ink')}
            >
                {inMenu && <i className={cx('fa-solid fa-fw w-5 text-center text-faint', item.icon)} aria-hidden="true" />}
                <span className={inMenu ? 'flex-1 min-w-0 truncate' : undefined} {...CHROME_WORDS_MARK}>{item.label}</span>
                <CountBadge count={countFor(item)} />
            </button>
        );
    };

    return (
        <header className="shell-bar relative z-50 shrink-0 border-b border-line bg-chrome" data-testid="client-top-bar">
            <div className={cx(pageBodyClass(), 'flex h-16 items-center gap-3 md:gap-6')}>
                {phone && (
                    <Popover
                        placement="bottom-start"
                        label="Your places"
                        open={placesOpen}
                        onOpenChange={setPlacesOpen}
                        className="w-64"
                        trigger={(p) => (
                            <button type="button" {...p} aria-label="Open menu" className={PILL} data-testid="client-places-menu">
                                <i className={`fa-solid fa-bars ${PILL_ICON}`} aria-hidden="true" />
                            </button>
                        )}
                    >
                        <nav aria-label="Your places" className="flex flex-col p-1">
                            {places.map((item) => placeButton(item, true))}
                        </nav>
                    </Popover>
                )}

                <button
                    type="button"
                    onClick={() => go('dashboard')}
                    {...viewIntent('dashboard')}
                    className="flex min-w-0 items-center gap-2.5 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-accent-line"
                    data-testid="client-top-bar-org"
                    {...CHROME_WORDS_MARK}
                >
                    <OrgMark org={org} className="size-8 rounded-md" />
                    <span className="min-w-0 truncate text-dialog font-bold tracking-[-0.01em] text-ink">{org.name}</span>
                </button>

                {!phone && (
                    <nav aria-label="Your places" className="ml-2 flex h-16 items-stretch gap-1">
                        {places.map((item) => placeButton(item, false))}
                    </nav>
                )}

                <div className="ml-auto flex items-center gap-2">
                    {/* The build row's prompt, on the bar now: it stays until reloaded, never a toast. */}
                    {drifted && (
                        <>
                            <span role="status" className="sr-only">A newer build is running on the server</span>
                            <ActionButton
                                variant="primary"
                                size="sm"
                                icon={<i className="fa-solid fa-rotate-right fa-fw" aria-hidden="true" />}
                                aria-label="New build · reload"
                                onClick={() => window.location.reload()}
                                data-testid="client-new-build"
                            >
                                {phone ? undefined : 'New build · reload'}
                            </ActionButton>
                        </>
                    )}
                    {!phone && crews && (
                        // A reading, not a control: the pill's shape, no button.
                        <span className={PILL} data-tone={onDutyCount > 0 ? 'ok' : 'warn'} data-testid="duty-crews-chip">
                            <span className={PILL_LABEL}>{crews}</span>
                        </span>
                    )}
                    {!phone && voiceServer && (
                        <button
                            type="button"
                            onClick={() => setIsRadioOpen(!isRadioOpen)}
                            aria-pressed={isRadioOpen}
                            aria-label={`Radio${hotNet !== null ? ` · ${hotNet}` : ''}${radioState}`}
                            data-testid="radio-chip"
                            className={PILL}
                            data-tone={isTransmitting ? 'risk' : isConnected ? 'ok' : undefined}
                        >
                            <span className="relative inline-flex">
                                <i className={`fa-solid fa-walkie-talkie ${PILL_ICON}`} aria-hidden="true" />
                                {isConnected && (
                                    <span
                                        aria-hidden="true"
                                        data-testid="radio-live-dot"
                                        className={`absolute -top-1 -right-1.5 size-2 rounded-full ${radioTone} ${isTransmitting ? 'animate-pulse-live' : ''}`}
                                    />
                                )}
                            </span>
                            <span className={PILL_LABEL} data-testid="radio-chip-label">{hotNet ?? 'Radio'}</span>
                        </button>
                    )}
                    {!phone && <HeaderHelpButton onHelp={onHelp} />}
                    <HeaderNotificationsBell />
                    <Popover
                        placement="bottom-end"
                        label="Account"
                        open={menuOpen}
                        onOpenChange={setMenuOpen}
                        className="w-64 max-md:max-h-[calc(100dvh-5rem)] max-md:overflow-y-auto"
                        trigger={(p) => (
                            <button type="button" {...p} aria-label="Your account" className={PILL_AVATAR} data-testid="avatar-menu-trigger" {...SHELL_AVATAR_MARK}>
                                <MemberAvatar person={currentUser} size={30} />
                            </button>
                        )}
                    >
                        <div className="flex flex-col divide-y divide-line-2">
                            <div className="p-3" data-testid="avatar-menu-head">
                                <p className="truncate text-row text-ink">{currentUser.name}</p>
                                <MonoLabel size="xs" tone="dim" className="truncate">Client</MonoLabel>
                                {/* Reputation is a client object: their own number here. */}
                                {typeof currentUser.reputation === 'number' && (
                                    <p className="mt-1 font-mono text-[12px] text-warn" data-testid="avatar-menu-reputation">
                                        <i className="fa-solid fa-star mr-1" aria-hidden="true" />
                                        {currentUser.reputation}
                                    </p>
                                )}
                            </div>

                            <div className="p-1">
                                {phone && voiceServer && (
                                    <button type="button" onClick={() => { setMenuOpen(false); setIsRadioOpen(true); }} className={MENU_ROW}>
                                        <i className="fa-solid fa-walkie-talkie w-5 text-center text-faint" aria-hidden="true" />
                                        <span className="min-w-0 flex-1 truncate">Radio</span>
                                        {hotNet !== null && <MonoLabel size="xs" tone="dim" className="truncate">{hotNet}</MonoLabel>}
                                    </button>
                                )}
                                {phone && (
                                    <button type="button" onClick={onHelp} className={MENU_ROW}>
                                        <i className="fa-solid fa-circle-question w-5 text-center text-faint" aria-hidden="true" />
                                        Help
                                    </button>
                                )}
                                <button type="button" onClick={() => go('account')} className={MENU_ROW}>
                                    <i className="fa-solid fa-id-card w-5 text-center text-faint" aria-hidden="true" />
                                    My account
                                </button>
                                {canInstall && !isInstalled && (
                                    <button
                                        type="button"
                                        onClick={() => { setMenuOpen(false); if (iosSteps) setIosStepsOpen(true); else void promptInstall(); }}
                                        className={MENU_ROW}
                                    >
                                        <i className="fa-solid fa-download w-5 text-center text-faint" aria-hidden="true" />
                                        Install app
                                    </button>
                                )}
                                <button type="button" onClick={() => go('changelog')} className={MENU_ROW} title="What changed in this build">
                                    <i className="fa-solid fa-code-branch w-5 text-center text-faint" aria-hidden="true" />
                                    <span className="flex-1">What&apos;s new</span>
                                    <MonoLabel size="xs" tone="faint">{APP_VERSION_LABEL}</MonoLabel>
                                </button>
                            </div>

                            <div className="space-y-2 p-3">
                                <div className="flex items-center justify-between">
                                    <MonoLabel size="xs" tone="faint" id="client-volume-label">Audio volume</MonoLabel>
                                    <span className="font-mono text-[12px] text-accent tabular-nums">{volume}%</span>
                                </div>
                                <input
                                    aria-labelledby="client-volume-label"
                                    type="range"
                                    min="0"
                                    max="100"
                                    value={volume}
                                    onChange={(e) => setVolume(parseInt(e.target.value, 10))}
                                    className="h-1 w-full cursor-pointer appearance-none rounded-lg bg-well accent-accent"
                                />
                                <ActionButton variant="ghost" size="sm" onClick={handleTestSound} className="w-full" icon={<i className="fa-solid fa-play" aria-hidden="true" />}>
                                    Test audio
                                </ActionButton>
                            </div>

                            <div className="p-1">
                                <button
                                    type="button"
                                    onClick={() => { setMenuOpen(false); logout(); }}
                                    className={`${MENU_ROW} font-semibold text-risk hover:bg-risk/10 hover:text-risk`}
                                >
                                    <i className="fa-solid fa-power-off w-5 text-center" aria-hidden="true" />
                                    {/* True words: `user:logout` stamps the session watermark, so every device signs out. */}
                                    Sign out everywhere
                                </button>
                            </div>
                        </div>
                    </Popover>
                </div>
            </div>
            {iosStepsOpen && <IosInstallSteps open onClose={() => setIosStepsOpen(false)} />}
        </header>
    );
}
