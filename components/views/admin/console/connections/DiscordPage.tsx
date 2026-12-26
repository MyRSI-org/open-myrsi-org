import React, { useCallback, useId, useRef, useState } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { eamClock } from '../../../../../lib/eam';
import { refusalText } from '../../../../../lib/voiceDock';
import type { TenantWritableDiscordKey } from '../../../../../lib/discordConfigKeys';
import type { GuildChannelSummary } from '../../../../../types';
import { ActionButton, Banner, MonoLabel, Select } from '../../../../shared/ui';
import { customerPortalUrl } from '../../../personnel/settings/settingsModel';
import ConsolePage from '../shell/ConsolePage';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import ConsoleSkeleton, { SkeletonBar } from '../shell/ConsoleSkeleton';
import { grouped } from '../shell/consoleNav';
import type { ConsolePageRenderProps } from '../registry/types';
import ConnectionKeys from '../../../../open/ConnectionKeys';
import BotSection from './BotSection';
import RoleMapping from './RoleMapping';
import RouteRows from './RouteRows';
import { botConnected, botNotSetUp, lostChannelWords, missingRoutes, postableChannels, routeViews, type RouteView } from './connectionsModel';
import { NOTIFICATION_CATEGORY_LABELS } from '../../../../../lib/notificationSpine';
import { useConnectionChecks } from './useConnectionChecks';

/**
 * Connections › Discord (no "syncs hourly", no unit mapping). The identity line says which server the bot answered from — the only truthful "connected" — and a
 * channel the bot lost is raised at the top with the way to fix it in place (re-route, no credential). Then WHERE THINGS GET POSTED (each kind of alert, its ping
 * where it has one), then NOTICES BY KIND (the org's channel for each kind of notice, the notice group of ALERT_ROUTES), then DISCORD ROLES → THIS ORG, then COMMANDS
 * AND VOICE (the bot's switch, BotSection). The test message and the missed-post counts wait for the health ledger (deferred).
 *
 * Every write here is admin:config:discord, the page's own permission, except a set mapping (admin:user:update_role,
 * drawn only for its holders). The client Discord invite moved to Branding › Clients, so the page opens on
 * admin:config:discord alone.
 */
export default function DiscordPage({ page }: ConsolePageRenderProps) {
    const { currentUser, hasPermission } = useAuth();
    const { discordConfig, updateDiscordConfig } = useConfig();
    const { syncedDiscordRoles } = useMembers();
    const canDiscord = hasPermission('admin:config:discord');
    const { channels, checkedAt, checking, recheck } = useConnectionChecks({ discord: canDiscord, radio: false });
    const portal = typeof window === 'undefined' ? undefined : customerPortalUrl(window.location);
    const result = channels.status === 'ok' ? channels.data : null;
    const cfg = discordConfig ?? {};
    const views = routeViews(cfg, result);
    const noticeViews = routeViews(cfg, result, 'notice');
    const lost = missingRoutes(views);
    const postable = postableChannels(result);

    const controlsRef = useRef(new Map<string, HTMLElement>());
    const setControl = useCallback((routeId: string, el: HTMLElement | null) => {
        if (el) controlsRef.current.set(routeId, el);
        else controlsRef.current.delete(routeId);
    }, []);
    const goTo = (routeId: string) => {
        const el = controlsRef.current.get(routeId);
        el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        el?.focus();
    };
    const reroute = () => {
        if (lost[0]) goTo(lost[0].route.id);
    };
    const save = (key: TenantWritableDiscordKey, value: string) => updateDiscordConfig({ [key]: value });

    const identity = (() => {
        if (!canDiscord) return 'The Discord invite your clients are sent to.';
        if (channels.status === 'error') return <ConsoleUnavailable compact onRetry={recheck} />;
        if (result === null) return <SkeletonBar className="mt-1 h-4 w-72" />;
        const lead = 'Posts org activity into your server and keeps Discord roles in step with ranks.';
        if (botNotSetUp(result)) return `${lead} No bot is in your server yet. Someone with the Admin role adds its keys below.`;
        if (!botConnected(result)) return `${lead} The bot didn’t answer: ${result.error}`;
        const reach = ` · the bot can post to ${grouped(postable.length)} ${postable.length === 1 ? 'channel' : 'channels'}.`;
        // 1j: the server's name carries the line's weight.
        return result.guildName
            ? <>{`${lead} Connected to `}<strong className="font-semibold text-ink">{result.guildName}</strong>{reach}</>
            : `${lead} Connected${reach}`;
    })();

    return (
        <ConsolePage
            page={page}
            width="narrow"
            title={(
                <span className="flex items-center gap-3">
                    <span aria-hidden="true" className="size-9 flex-none rounded-[10px] bg-discord text-on-discord flex items-center justify-center">
                        <i className="fa-brands fa-discord text-[17px]" />
                    </span>
                    Discord
                </span>
            )}
            explainer={identity}
            meta={canDiscord && checkedAt !== null ? `checked ${eamClock(new Date(checkedAt).toISOString(), currentUser?.timezone)}` : null}
            actions={canDiscord ? (
                <>
                    {result !== null && botNotSetUp(result) && portal !== undefined && (
                        <ActionButton variant="ghost" size="sm" href={portal} target="_blank" rel="noopener noreferrer" className="max-md:min-h-11" trailing={<i className="fa-solid fa-arrow-up-right-from-square text-[10px]" aria-hidden="true" />}>
                            Set up on the server
                        </ActionButton>
                    )}
                    <ActionButton variant="ghost" size="sm" onClick={recheck} loading={checking} className="max-md:min-h-11" icon={<i className="fa-solid fa-rotate text-[11px]" aria-hidden="true" />}>
                        Check again
                    </ActionButton>
                </>
            ) : undefined}
        >
            <div className="flex flex-col gap-7">
                {canDiscord && lost.length > 0 && (
                    <Banner
                        tone="risk"
                        variant="boxed"
                        title={lostChannelWords(views).title}
                        action={lost.length > 1 ? <ActionButton variant="danger" size="sm" onClick={reroute} className="max-md:min-h-11">Re-route</ActionButton> : undefined}
                        data-testid="discord-repair"
                    >
                        <span className="block">{lostChannelWords(views).body}</span>
                        {lost.length === 1 && lost[0].key !== null && (
                            <RepairRow routeKey={lost[0].key} routeName={lost[0].route.name} channels={postable} onSave={save} />
                        )}
                    </Banner>
                )}

                {canDiscord && <section aria-label="Where things get posted" className="flex flex-col gap-1" data-testid="routing">
                    <MonoLabel as="h2" size="xs" tone="accent" className="flex items-center gap-3 after:h-px after:flex-1 after:bg-line-2">Where things get posted</MonoLabel>
                    {channels.status === 'error' ? (
                        <ConsoleUnavailable onRetry={recheck} />
                    ) : result === null ? (
                        <ConsoleSkeleton rows={5} className="py-3" />
                    ) : botNotSetUp(result) ? (
                        <p className="py-3 text-[13px] leading-[1.55] text-mute">Alerts can be routed once the bot is in your server.</p>
                    ) : (
                        <RouteRows
                            label="Where each alert is posted"
                            views={views}
                            channels={postable}
                            mode={botConnected(result) ? 'select' : 'input'}
                            cfg={cfg}
                            roles={syncedDiscordRoles ?? null}
                            editPings
                            onSave={save}
                            controlRef={setControl}
                        />
                    )}
                </section>}

                {/* The org's channel for each kind of notice (the notice group of ALERT_ROUTES). Drawn once the routing
                       above draws its rows; the emergency message keeps its own route above, and its row here goes there.  */}
                {canDiscord && channels.status === 'ok' && result !== null && !botNotSetUp(result) && (
                    <section aria-label="Notices by kind" className="flex flex-col gap-1" data-testid="notice-routing">
                        <MonoLabel as="h2" size="xs" tone="accent" className="flex items-center gap-3 after:h-px after:flex-1 after:bg-line-2">Notices by kind</MonoLabel>
                        <p className="pt-1.5 text-[12.5px] leading-[1.55] text-mute text-pretty">
                            A notice sent to a group posts its title and a link, nobody mentioned, at most once an hour from the same place. Members choose for themselves what reaches them.
                        </p>
                        <EmergencyNoticeRow views={views} channels={postable} listed={botConnected(result)} onGo={() => goTo('eam')} />
                        <RouteRows
                            label="Where each kind of notice is posted"
                            views={noticeViews}
                            channels={postable}
                            mode={botConnected(result) ? 'select' : 'input'}
                            cfg={cfg}
                            roles={null}
                            onSave={save}
                            controlRef={setControl}
                        />
                    </section>
                )}

                {canDiscord && <RoleMapping />}

                {canDiscord && <BotSection channels={postable} categories={result?.categories ?? []} cfg={cfg} onSave={save} />}

                <ConnectionKeys services={['discord']} onChanged={recheck} />

            </div>
        </ConsolePage>
    );
}

/**
 * The emergency row of "Notices by kind": emergency messages are never a notice kind's post. They keep the
 * emergency message's own channel and ping, so this row says where that is and goes to its route above.
 */
function EmergencyNoticeRow({ views, channels, listed, onGo }: {
    views: readonly RouteView[];
    channels: readonly GuildChannelSummary[];
    listed: boolean;
    onGo: () => void;
}) {
    const own = views.find((v) => v.route.id === 'eam')?.own ?? '';
    const name = own === '' ? null : (channels.find((c) => c.id === own)?.name ?? null);
    const where = own === '' ? 'Not posted' : name !== null ? `#${name}` : listed ? 'Not in the bot’s list' : own;
    return (
        <div className="flex flex-wrap items-start gap-x-6 gap-y-2.5 border-b border-line-2 py-3.5" data-testid="notice-route-emergency">
            <div className="min-w-0 flex-1 basis-[240px]">
                <span className="text-[13.5px] font-semibold leading-[1.3] text-ink">{NOTIFICATION_CATEGORY_LABELS.emergency}</span>
                <p className="mt-1 text-[12px] leading-[1.45] text-mute text-pretty" data-testid="notice-emergency-words">
                    {own === '' ? 'Posted in full to the emergency message’s own channel once it has one.' : 'Always posted in full to the emergency message’s own channel.'}
                </p>
            </div>
            {/* 1j's set value that is not edited here (its "Not posted" box): the emergency route's channel, going up to it. */}
            <button
                type="button"
                onClick={onGo}
                aria-label="Change the emergency message’s channel"
                className="flex w-full items-center justify-between gap-3 rounded-lg border border-dashed border-line px-3 py-[11px] text-left transition-[border-color,box-shadow] duration-150 outline-hidden hover:border-accent-line focus-visible:border-accent-line focus-visible:ring-3 focus-visible:ring-accent-soft sm:w-[228px]"
            >
                <span className={own === '' ? 'text-[13px] leading-[1.5] text-faint' : 'truncate font-mono text-[13px] leading-[1.5] text-ink'} data-testid="notice-emergency-channel">{where}</span>
                <i className="fa-solid fa-arrow-up text-[10px] text-faint" aria-hidden="true" />
            </button>
        </div>
    );
}

/**
 * 1j's repair in place: point the lost route at a channel the bot can see, from the panel that says it is lost. The
 * same one-key write as the route's own row; the test message the drawing adds waits for the health ledger.
 */
function RepairRow({ routeKey, routeName, channels, onSave }: {
    routeKey: TenantWritableDiscordKey;
    routeName: string;
    channels: readonly GuildChannelSummary[];
    onSave: (key: TenantWritableDiscordKey, value: string) => Promise<void>;
}) {
    const [to, setTo] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const id = useId();
    const repair = async () => {
        if (!to) return;
        setBusy(true);
        setError(null);
        try {
            await onSave(routeKey, to);
        } catch (e) {
            setError(refusalText(e, 'It was not changed. Try again.'));
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-2" data-testid="discord-repair-row">
            <label htmlFor={id} className="text-[12.5px] font-medium text-ink-2">Send them to</label>
            <span className="w-[200px] max-w-full">
                <Select id={id} aria-label={`New channel for ${routeName}`} value={to} onChange={(e) => setTo(e.target.value)} disabled={busy} className="font-mono">
                    <option value="">Pick a channel</option>
                    {channels.map((c) => <option key={c.id} value={c.id}>{`#${c.name}`}</option>)}
                </Select>
            </span>
            <ActionButton variant="danger" size="sm" onClick={() => { void repair(); }} disabled={!to} loading={busy} className="max-md:min-h-11">Repair</ActionButton>
            <span className="text-[12px] text-dim">Posts missed meanwhile aren’t sent again.</span>
            {error && <span role="alert" className="basis-full text-[12px] text-risk">{error}</span>}
        </div>
    );
}
