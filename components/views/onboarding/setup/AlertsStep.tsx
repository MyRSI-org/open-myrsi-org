import React, { useEffect, useId, useMemo, useState } from 'react';
import { useConfig } from '../../../../contexts/ConfigContext';
import { useDataCore } from '../../../../contexts/DataCoreContext';
import { useSession } from '../../../../contexts/SessionContext';
import { ActionButton, Banner, Chip, MonoLabel, Panel, Select, SkeletonRows, TextInput } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { cx } from '../../../shared/ui/surface/cx';
import { MODULE_ALERT_ROUTES, ALERT_ROUTE_CONFIG_KEYS, resolveDestination, type AlertRoute } from '../../../../lib/alertRoutes';
import { DISCORD_BOT_NOT_CONFIGURED_MESSAGE, type TenantWritableDiscordKey } from '../../../../lib/discordConfigKeys';
import type { DiscordConfig, GuildChannelSummary, ListGuildChannelsResult } from '../../../../types';
import { stepEyebrow, type SetupStepProps } from './setupTypes';
import { ALERTS_COPY, botInLine, channelControlName, inheritsLine, unknownOption } from './alertsCopy';

/**
 * First-time setup, step 4 — where alerts land.
 *
 * The keys were already handed over in the server settings, so this step never asks for them.
 * It confirms the bot is in the server — the ONLY truthful signal is the channel list answering
 * with `error === null` (`discordConfig.clientId` is the OAuth app id and lies for an org whose
 * owner set it without a bot token) — and gets on with the one Discord decision that belongs to
 * the org: which channel each kind of alert posts to. Channels are read live from the guild
 * (`forceRefresh: true`, so a token the owner pasted a minute ago is not hidden behind the 60 s
 * cache) and every route can stay empty.
 *
 * The rows are `ALERT_ROUTES`' module group — the one vocabulary; the notice channels are the console's, never this step's. Each shows its CURRENT destination including an
 * inherited fallback (the craft row reads "→ inherits #dispatch" while it is empty and the request channel is set) and, while empty, the registry's honest sentence about
 * what still happens in the app. The appeal row is locked: in-app only, never a channel.
 *
 * One card, one save (Baseline §E): SAVE AND CONTINUE posts exactly the five channel keys the
 * step edits — the picked values, and the server's current value echoed for an untouched one,
 * because `updateDiscordSettings` reads `''` as "clear", never as "leave alone". A step nobody
 * touched writes nothing and simply continues. BACK never writes. The two ping-role keys and the
 * per-service-type override are not on this step; the foot says where they live.
 */

type ChannelsState =
    | { phase: 'loading' }
    | { phase: 'ready'; result: ListGuildChannelsResult }
    | { phase: 'failed'; message: string };

type ControlMode = 'select' | 'input' | 'word';

type RouteDraft = Partial<Record<TenantWritableDiscordKey, string>>;

/** Text (0) and announcement (5) — the two channel types a bot can post an embed to. */
const POSTABLE_TYPES: ReadonlySet<number> = new Set([0, 5]);

const isChannel = (value: unknown): value is GuildChannelSummary => {
    if (value === null || typeof value !== 'object') return false;
    const c = value as Record<string, unknown>;
    return typeof c.id === 'string' && typeof c.name === 'string' && typeof c.type === 'number';
};

/** The RPC reply, read defensively: a malformed answer reads as an empty, errored list, never a crash. */
const readChannelsResult = (raw: unknown): ListGuildChannelsResult => {
    const r = (raw !== null && typeof raw === 'object') ? raw as Record<string, unknown> : {};
    const channels = Array.isArray(r.channels) ? r.channels.filter(isChannel) : [];
    return {
        channels,
        error: typeof r.error === 'string' ? r.error : (Array.isArray(r.channels) ? null : ALERTS_COPY.unavailableTitle),
        guildId: typeof r.guildId === 'string' ? r.guildId : null,
        guildName: typeof r.guildName === 'string' && r.guildName.trim() ? r.guildName : null,
    };
};

const trimmed = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export default function AlertsStep({ onBack, onContinue, stepIndex, stepCount }: SetupStepProps) {
    const { discordConfig, updateDiscordConfig } = useConfig();
    const { rpcAction } = useDataCore();
    const { hasPermission } = useSession();
    const titleId = useId();

    // The wizard mounts for `admin:config:branding`; routing alerts is `admin:config:discord`. A
    // viewer without it gets the step's words and CONTINUE, never a picker that would 403 on
    // save, and no channel read (which would 403 too).
    const canRoute = hasPermission('admin:config:discord');

    // Only the keys the person touched. The effective config is the server's with the draft on
    // top, so a `settings_update` mid-edit refreshes an untouched row and never overwrites a pick.
    const [draft, setDraft] = useState<RouteDraft>({});
    const effective = useMemo<Partial<DiscordConfig>>(() => ({ ...discordConfig, ...draft }), [discordConfig, draft]);

    const [channels, setChannels] = useState<ChannelsState>({ phase: 'loading' });
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (!canRoute) return;
        let cancelled = false;
        // IIFE so the setStates land after the read, never synchronously in the effect body.
        void (async () => {
            try {
                const raw: unknown = await rpcAction('discord:list_channels_admin', { forceRefresh: true });
                if (cancelled) return;
                setChannels({ phase: 'ready', result: readChannelsResult(raw) });
            } catch (err) {
                if (cancelled) return;
                setChannels({ phase: 'failed', message: err instanceof Error ? err.message : ALERTS_COPY.unavailableTitle });
            }
        })();
        return () => { cancelled = true; };
    }, [rpcAction, canRoute, attempt]);

    const result = channels.phase === 'ready' ? channels.result : null;
    const connected = result !== null && result.error === null;
    // The server's own sentence, shared through lib/discordConfigKeys — NOT `error && guildId ===
    // null`, which is also the shape of "Organization not resolved." (a list that did not come back).
    const notConfigured = result !== null && result.error === DISCORD_BOT_NOT_CONFIGURED_MESSAGE;
    const unavailable = channels.phase === 'failed' || (result !== null && result.error !== null && !notConfigured);
    const unavailableMessage = channels.phase === 'failed' ? channels.message : (result?.error ?? null);
    const postable = useMemo(
        () => (connected && result ? result.channels.filter((c) => POSTABLE_TYPES.has(c.type)) : []),
        [connected, result],
    );
    const mode: ControlMode = !canRoute ? 'word' : connected ? 'select' : unavailable ? 'input' : 'word';

    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);

    const retry = () => {
        setChannels({ phase: 'loading' });
        setAttempt((n) => n + 1);
    };

    const setRoute = (key: TenantWritableDiscordKey, value: string) => {
        setDraft((d) => ({ ...d, [key]: value }));
    };

    const save = async () => {
        if (!canRoute || Object.keys(draft).length === 0) {
            onContinue();
            return;
        }
        setSaving(true);
        setSaveError(null);
        try {
            // Exactly the five keys the step shows; the server's value echoed for an untouched one.
            const payload: RouteDraft = {};
            for (const key of ALERT_ROUTE_CONFIG_KEYS) {
                payload[key] = draft[key] ?? (discordConfig[key] ?? '');
            }
            await updateDiscordConfig(payload);
            onContinue();
        } catch (err) {
            setSaving(false);
            setSaveError(err instanceof Error ? err.message : ALERTS_COPY.saveFailed);
        }
    };

    const channelName = (id: string | null): string | null => {
        if (!id) return null;
        return postable.find((c) => c.id === id)?.name ?? null;
    };

    return (
        <div className="flex flex-col gap-5" data-testid="alerts-step" data-channels={channels.phase} data-mode={mode}>
            <Panel
                clip={false}
                as="section"
                padding="lg"
                aria-labelledby={titleId}
            >
                {/* The bot strip — connected, reading, not configured, or the list did not come back. */}
                {!canRoute ? (
                    <Banner
                        tone="info"
                        variant="boxed"
                        icon={<i className="fa-brands fa-discord text-[16px]" aria-hidden="true" />}
                        title={ALERTS_COPY.noPermissionTitle}
                        data-testid="alerts-bot-panel"
                        data-state="no-permission"
                    >
                        {ALERTS_COPY.noPermissionBody}
                    </Banner>
                ) : connected && result ? (
                    <Panel tone="ok" padding="sm" data-testid="alerts-bot-panel" data-state="connected">
                        <div className="flex items-center gap-[13px] flex-wrap">
                            {/* `text-on-discord`, never `text-ink`: blurple is fixed while ink follows the ground, and
                                   the pair clears 4.5:1 on neither ground (the canvases paint #fff on it). */}
                            <span className="size-[34px] flex-none rounded-[9px] bg-discord text-on-discord flex items-center justify-center" aria-hidden="true" data-testid="alerts-bot-glyph">
                                <i className="fa-brands fa-discord text-base" />
                            </span>
                            <div className="flex-1 min-w-[180px]">
                                <div className="flex items-center gap-[9px] flex-wrap">
                                    <span className="text-[13px] font-semibold leading-none text-ink" data-testid="alerts-guild-name">
                                        {result.guildName ?? ALERTS_COPY.unnamedGuild}
                                    </span>
                                    <Chip tone="ok" size="sm" dot boxed className="[&>span:first-child]:animate-pulse-live">{ALERTS_COPY.connected}</Chip>
                                </div>
                                <MonoLabel as="div" size="md" tone="dim" weight="normal" className="mt-[9px]" data-testid="alerts-bot-line">
                                    {botInLine(result.guildName, postable.length)}
                                </MonoLabel>
                            </div>
                        </div>
                    </Panel>
                ) : notConfigured ? (
                    <Banner
                        tone="warn"
                        variant="boxed"
                        icon={<i className="fa-brands fa-discord text-[16px]" aria-hidden="true" />}
                        title={ALERTS_COPY.notConfiguredTitle}
                        data-testid="alerts-bot-panel"
                        data-state="not-configured"
                    >
                        {ALERTS_COPY.notConfiguredBody}
                    </Banner>
                ) : unavailable ? (
                    <Banner
                        tone="warn"
                        variant="boxed"
                        icon={<i className="fa-solid fa-triangle-exclamation text-[15px]" aria-hidden="true" />}
                        title={ALERTS_COPY.unavailableTitle}
                        action={<ActionButton variant="link" onClick={retry}>{ALERTS_COPY.retry}</ActionButton>}
                        data-testid="alerts-bot-panel"
                        data-state="unavailable"
                    >
                        {unavailableMessage && <span className="block break-words" data-testid="alerts-unavailable-reason">{unavailableMessage}</span>}
                        {ALERTS_COPY.unavailableBody}
                    </Banner>
                ) : (
                    <Panel tone="ghost" padding="sm" data-testid="alerts-bot-panel" data-state="loading">
                        {/* The strip holds its bars' height (two 12px rows) from its first frame: a quick answer never grows an empty card. */}
                        <div className="min-h-9">
                            <SkeletonRows rows={2} ragged label={ALERTS_COPY.reading} delay={SKELETON_DELAY_MS} />
                        </div>
                    </Panel>
                )}

                <MonoLabel as="div" size="xs" tone="accent" className="mt-6">{stepEyebrow(stepIndex, stepCount)}</MonoLabel>
                {/* <h1>: one heading register per shell — the wizard shell draws no heading of its own, and the
                       pre-session cards (VerifyBits.CardTitle) title with h1 too. */}
                <h1 id={titleId} className="font-sans font-bold text-[23px] leading-[1.2] tracking-[-0.015em] text-ink mt-[13px]">
                    {ALERTS_COPY.title}
                </h1>
                <p className="text-[14px] leading-[1.65] text-mute mt-[10px] text-pretty">{ALERTS_COPY.lede}</p>

                <ul role="list" className="flex flex-col gap-2 mt-5" aria-label="Alert routes">
                    {MODULE_ALERT_ROUTES.map((route) => (
                        <RouteRow
                            key={route.id}
                            route={route}
                            mode={mode}
                            effective={effective}
                            postable={postable}
                            channelName={channelName}
                            disabled={saving}
                            onChange={setRoute}
                        />
                    ))}
                </ul>

                <div className="flex gap-[10px] items-start mt-4 border-t border-line-2 pt-4">
                    <i className="fa-solid fa-circle-info text-[11px] text-faint mt-[3px] flex-none" aria-hidden="true" />
                    <div className="text-[12px] leading-[1.6] text-dim text-pretty">
                        <p>{ALERTS_COPY.foot}</p>
                        <p className="mt-1.5 text-faint">{ALERTS_COPY.later}</p>
                    </div>
                </div>

<div className="sticky bottom-0 z-10 mt-[26px] flex flex-col gap-3 border-t border-line-2 bg-panel pt-3 pb-[max(0.75rem,var(--bar-inset-bottom))]">
                {saveError && (
                    <Banner tone="risk" title={ALERTS_COPY.saveFailed} className="mt-4" data-testid="alerts-save-error">
                        {saveError}
                    </Banner>
                )}

                {/* The footer row sits inside the card with no divider — the
                       same shape as the identity and features steps, never the Panel's hairlined footer slot.  */}
                <div className="flex items-center gap-3">
                    {onBack && (
                        <ActionButton variant="ghost" onClick={onBack} disabled={saving} className="uppercase tracking-[0.1em]">{ALERTS_COPY.back}</ActionButton>
                    )}
                    <ActionButton
                        variant="primary"
                        className="flex-1 uppercase tracking-[0.1em]"
                        onClick={() => { void save(); }}
                        loading={saving}
                        trailing={<i className="fa-solid fa-arrow-right text-[11px]" aria-hidden="true" />}
                    >
                        {canRoute ? ALERTS_COPY.save : ALERTS_COPY.continueWord}
                    </ActionButton>
                </div>
</div>
            </Panel>
        </div>
    );
}

interface RouteRowProps {
    route: AlertRoute;
    mode: ControlMode;
    effective: Partial<DiscordConfig>;
    postable: readonly GuildChannelSummary[];
    channelName: (id: string | null) => string | null;
    disabled: boolean;
    onChange: (key: TenantWritableDiscordKey, value: string) => void;
}

/** One kind of alert: glyph, name, description, its current destination and the picker. */
function RouteRow({ route, mode, effective, postable, channelName, disabled, onChange }: RouteRowProps) {
    const dest = resolveDestination(route, effective);
    const own = route.configKey ? trimmed(effective[route.configKey]) : '';
    // A stored id the bot cannot see: kept selectable so a save never blanks it by accident.
    const unknown = mode === 'select' && own !== '' && !postable.some((c) => c.id === own);
    const inherits = !dest.locked && own === '' && dest.inheritedFrom !== null;
    const controlName = channelControlName(route.name);
    const key = route.configKey;

    let control: React.ReactNode;
    if (dest.locked || key === null) {
        control = <Chip tone="neutral" size="sm" data-testid="alert-route-locked">{ALERTS_COPY.inAppOnly}</Chip>;
    } else if (mode === 'select') {
        control = (
            <Select
                aria-label={controlName}
                value={own}
                onChange={(e) => onChange(key, e.target.value)}
                disabled={disabled}
                className="font-mono text-[12px]"
            >
                <option value="">{ALERTS_COPY.notSet}</option>
                {unknown && <option value={own}>{unknownOption(own)}</option>}
                {postable.map((c) => (
                    <option key={c.id} value={c.id}>#{c.name}</option>
                ))}
            </Select>
        );
    } else if (mode === 'input') {
        control = (
            <TextInput
                type="text"
                inputMode="numeric"
                autoComplete="off"
                aria-label={controlName}
                value={own}
                onChange={(e) => onChange(key, e.target.value)}
                disabled={disabled}
                placeholder={ALERTS_COPY.channelIdPlaceholder}
                className="font-mono text-[12px]"
            />
        );
    } else {
        control = (
            <MonoLabel size="sm" tone={own ? 'ink' : 'dim'} className="text-right" data-testid="alert-route-word">
                {own ? `#${channelName(own) ?? own}` : ALERTS_COPY.notSetWord}
            </MonoLabel>
        );
    }

    return (
        <li
            data-testid={`alert-route-${route.id}`}
            data-destination={dest.channelId ?? ''}
            className="flex items-center gap-[14px] flex-wrap border border-line-2 bg-panel-2 rounded-[11px] px-[14px] py-[13px]"
        >
            <i className={cx('fa-solid', route.icon, 'text-[13px] w-4 text-center flex-none text-dim')} aria-hidden="true" />
            <div className="flex-1 min-w-[150px]">
                <div className="text-[13px] font-semibold leading-[1.3] text-ink">{route.name}</div>
                {/* 12px, not the canvas's 11.5: the law's prose floor — these three lines are sentences
                       (the same call FeaturesStep and DoneStep made). */}
                <div className="text-[12px] leading-[1.4] text-dim mt-[7px] text-pretty" data-testid="alert-route-desc">{route.desc}</div>
                {route.note && (
                    <div className="text-[12px] leading-[1.4] text-warn-soft mt-1.5 text-pretty" data-testid="alert-route-note">
                        <i className="fa-solid fa-triangle-exclamation text-[10px] mr-1.5" aria-hidden="true" />
                        {route.note}
                    </div>
                )}
                {dest.channelId === null && (
                    <div className="text-[12px] leading-[1.4] text-faint mt-1.5 text-pretty" data-testid="alert-route-in-app">{route.inApp}</div>
                )}
            </div>
            <div className={cx('flex-none flex flex-col gap-1.5', dest.locked ? 'items-end' : 'items-stretch min-w-[186px]')}>
                {control}
                {unknown && (
                    <MonoLabel as="div" size="xs" tone="warn" data-testid="alert-route-unknown">{ALERTS_COPY.unknownChannel}</MonoLabel>
                )}
                {/* A sentence fragment in mono, LOWERCASE — a plain element.
                       not a MonoLabel: the kit's `uppercase` beats a `normal-case` override in sheet order, so
                       the label would have read "→ INHERITS #DISPATCH". Mono, so 11.5 stands. */}
                {inherits && (
                    <div className="font-mono text-[11.5px] leading-none text-dim" data-testid="alert-route-inherits">
                        {inheritsLine(channelName(dest.channelId))}
                    </div>
                )}
            </div>
        </li>
    );
}
