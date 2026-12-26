import React, { useId, useState } from 'react';
import { ActionButton, Chip, Select, StatusChip, TextInput } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import { refusalText } from '../../../../../lib/voiceDock';
import type { TenantWritableDiscordKey } from '../../../../../lib/discordConfigKeys';
import type { DiscordConfig, DiscordRole, GuildChannelSummary } from '../../../../../types';
import { channelControlName, inheritsLine } from '../../../onboarding/setup/alertsCopy';
import type { RouteView } from './connectionsModel';

/**
 * Where each kind of alert is posted. One row per kind from the one vocabulary (lib/alertRoutes.ts ALERT_ROUTES),
 * each saying where it posts NOW — its own channel, the channel it inherits, or nowhere and what still happens in
 * the app — and a saved channel the bot cannot see is "Channel missing", re-routable in place without touching a
 * credential.
 *
 * A change saves on its own: one key, one write (`admin:update_discord_config` writes only the keys a payload carries,
 * so nothing else moves). A refusal is said under the row in the server's words and the row keeps what is saved.
 *
 * `select` while the bot answers with its channel list; `input` when the list did not come back (a channel id can
 * still be typed, as in setup); the page draws neither while the list is being read or the bot is not in the server.
 */
export type RouteMode = 'select' | 'input';

const PING_KEYS: Partial<Record<string, TenantWritableDiscordKey>> = { eam: 'eamPingRoleId', op: 'operationAnnouncePingRoleId' };

interface RouteRowsProps {
    views: readonly RouteView[];
    channels: readonly GuildChannelSummary[];
    mode: RouteMode;
    cfg: Partial<DiscordConfig>;
    /** Saves one setting; rejects with the server's refusal. */
    onSave: (key: TenantWritableDiscordKey, value: string) => Promise<void>;
    /** The server's synced roles, to name a ping; null when they are not known. */
    roles: readonly DiscordRole[] | null;
    /** The Discord page draws the two ping settings under their routes; the index only names them. */
    editPings?: boolean;
    /** Lets the page move focus to a broken route's control ("Re-route"). */
    controlRef?: (routeId: string, el: HTMLElement | null) => void;
    /** The list's accessible name. */
    label: string;
}

const roleName = (roles: readonly DiscordRole[] | null, id: string): string | null => roles?.find((r) => r.id === id)?.name ?? null;

/**
 * "Pings @here + @Medical": an emergency message is posted with an @here mention and the org's ping role beside it;
 * an operation announcement pings its role on the first post only. Null when the route pings nobody.
 */
function pingWords(routeId: string, cfg: Partial<DiscordConfig>, roles: readonly DiscordRole[] | null): string | null {
    const key = PING_KEYS[routeId];
    if (!key) return null;
    const id = typeof cfg[key] === 'string' ? (cfg[key] as string).trim() : '';
    const named = id ? (roleName(roles, id) ?? 'a role') : null;
    const role = named ? (named === 'a role' ? named : `@${named}`) : null;
    if (routeId === 'eam') return role ? `Pings @here + ${role}` : 'Pings @here';
    return role ? `Pings ${role}` : null;
}

export default function RouteRows({ views, channels, mode, cfg, onSave, roles, editPings = false, controlRef, label }: RouteRowsProps) {
    return (
        <ul className="divide-y divide-line-2" aria-label={label}>
            {views.map((v) => (
                <RouteRow key={v.route.id} view={v} channels={channels} mode={mode} cfg={cfg} onSave={onSave} roles={roles} editPings={editPings} controlRef={controlRef} />
            ))}
        </ul>
    );
}

function RouteRow({ view, channels, mode, cfg, onSave, roles, editPings, controlRef }: {
    view: RouteView;
    channels: readonly GuildChannelSummary[];
    mode: RouteMode;
    cfg: Partial<DiscordConfig>;
    onSave: (key: TenantWritableDiscordKey, value: string) => Promise<void>;
    roles: readonly DiscordRole[] | null;
    editPings: boolean;
    controlRef?: (routeId: string, el: HTMLElement | null) => void;
}) {
    const { route, key, own, missing, inherits } = view;
    const [busy, setBusy] = useState<TenantWritableDiscordKey | null>(null);
    const [shown, setShown] = useState<Partial<Record<TenantWritableDiscordKey, string>>>({});
    const [error, setError] = useState<string | null>(null);
    const [typed, setTyped] = useState<string | null>(null);
    const pingKey = PING_KEYS[route.id];
    const savedPing = pingKey && typeof cfg[pingKey] === 'string' ? (cfg[pingKey] as string).trim() : '';
    const pingId = useId();
    const errorId = useId();

    const save = async (k: TenantWritableDiscordKey, value: string) => {
        setBusy(k);
        setError(null);
        setShown((s) => ({ ...s, [k]: value }));
        try {
            await onSave(k, value);
            setTyped(null);
        } catch (e) {
            setError(refusalText(e, 'That was not changed. Try again.'));
        } finally {
            setBusy(null);
            setShown((s) => {
                const next = { ...s };
                delete next[k];
                return next;
            });
        }
    };

    const nameOf = (id: string): string | null => channels.find((c) => c.id === id)?.name ?? null;
    const ping = pingWords(route.id, cfg, roles);
    const posts = own !== '' || inherits !== null;
    const value = key ? (shown[key] ?? own) : '';

    let control: React.ReactNode;
    if (key === null) {
        control = <Chip tone="neutral" size="sm" data-testid="route-locked">In-app only</Chip>;
    } else if (mode === 'select') {
        control = (
            <Select
                ref={(el) => controlRef?.(route.id, el)}
                aria-label={channelControlName(route.name)}
                aria-invalid={missing && value === own ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                value={value}
                onChange={(e) => { void save(key, e.target.value); }}
                disabled={busy !== null}
                className="font-mono"
            >
                {/* An empty crafting route posts to the request channel (its fallback): never "Not posted" while it does. */}
                <option value="">{route.fallbackKey ? 'Same as requests' : 'Not posted'}</option>
                {missing && <option value={own}>Not in the bot’s list</option>}
                {channels.map((c) => <option key={c.id} value={c.id}>{`#${c.name}`}</option>)}
            </Select>
        );
    } else {
        const text = typed ?? own;
        control = (
            <div className="flex items-center gap-2">
                <TextInput
                    ref={(el) => controlRef?.(route.id, el)}
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    aria-label={channelControlName(route.name)}
                    aria-describedby={error ? errorId : undefined}
                    value={text}
                    placeholder="Channel ID"
                    onChange={(e) => setTyped(e.target.value)}
                    disabled={busy !== null}
                    className="font-mono"
                />
                {text.trim() !== own && (
                    <ActionButton size="sm" variant="ghost" loading={busy === key} onClick={() => { void save(key, text.trim()); }} className="max-md:min-h-11">Save</ActionButton>
                )}
            </div>
        );
    }

    return (
        // RISE as the rows land after the bot's list (@starting-style; folded under reduced motion by index.css).
        <li className="flex flex-wrap items-start gap-x-6 gap-y-2.5 py-3.5 transition-[opacity,translate] duration-300 starting:opacity-0 starting:translate-y-1" data-testid={`route-${route.id}`} data-destination={own || inherits || ''}>
            <div className="min-w-0 flex-1 basis-[240px]">
                <div className="flex flex-wrap items-center gap-2">
                    {/* 2f draws a route that posts nowhere quiet: a settled fact, never a fault. */}
                    <span className={cx('text-[13.5px] font-semibold leading-[1.3]', posts || key === null ? 'text-ink' : 'text-mute')}>{route.name}</span>
                    {ping !== null && <Chip tone="warn" size="sm" data-testid="route-ping">{ping}</Chip>}
                </div>
                <p className="mt-1 text-[12px] leading-[1.45] text-mute text-pretty" data-testid="route-desc">{route.desc}.</p>
                {route.note && <p className="mt-1 text-[12px] leading-[1.45] text-warn-soft text-pretty" data-testid="route-note">{route.note}</p>}
                {!posts && <p className="mt-1 text-[12px] leading-[1.45] text-faint text-pretty" data-testid="route-in-app">{route.inApp}</p>}
            </div>
            <div className={cx('flex w-full flex-col gap-1.5 sm:w-[228px]', key === null && 'items-start sm:items-end')}>
                {control}
                {missing && value === own && <StatusChip word="Channel missing" size="sm" dot className="self-start" />}
                {inherits !== null && (
                    // Lowercase mono, a sentence fragment (the setup wizard's word): never the kit's uppercase label. A
                    // fallback the bot cannot see silences this route too, so it is said here, in the fault's hue.
                    <span className={cx('font-mono text-[11.5px] leading-[1.35]', view.inheritsMissing ? 'text-risk' : 'text-dim')} data-testid="route-inherits">
                        {view.inheritsMissing ? `${inheritsLine(null)}, which the bot can’t see` : inheritsLine(nameOf(inherits))}
                    </span>
                )}
                {editPings && pingKey !== undefined && (
                    <div className="flex items-center gap-2.5">
                        <label htmlFor={pingId} className="w-[72px] flex-none whitespace-nowrap font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-faint">
                            {route.id === 'eam' ? 'Also ping' : 'Ping'}
                        </label>
                        {roles && roles.length > 0 ? (
                            <Select
                                id={pingId}
                                value={shown[pingKey] ?? savedPing}
                                onChange={(e) => { void save(pingKey, e.target.value); }}
                                disabled={busy !== null}
                            >
                                <option value="">No role</option>
                                {/* A saved role the fetched list no longer has is still what is saved: said, never shown as "No role". */}
                                {savedPing !== '' && !roles.some((r) => r.id === savedPing) && <option value={savedPing}>A role not in the fetched list</option>}
                                {roles.map((r) => <option key={r.id} value={r.id}>{`@${r.name}`}</option>)}
                            </Select>
                        ) : (
                            <p className="text-[12px] leading-[1.45] text-dim">Fetch the server’s roles below to pick one.</p>
                        )}
                    </div>
                )}
                {error && <p id={errorId} role="alert" className="text-[12px] leading-[1.45] text-risk">{error}</p>}
            </div>
        </li>
    );
}
