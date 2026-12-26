import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CommsPlanEntry, CommsProvider, HydratedOperation } from '../../../../types';
import { ActionButton, Field, MonoLabel, Select, TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import SaveLine from '../../../shared/ui/surface/SaveLine';
import { useFieldSave } from '../../../shared/ui/surface/useFieldSave';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { buildJoinLink } from '../../../../lib/commsPlanLinks';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { announceDetailChanged } from '../debrief/debriefClient';
import { FOCUS } from './planParts';
import { useOrderWrite } from './orderWrite';
import { inServerWords } from './inPlaceWrite';
import { OpChannelLine } from '../OpDiscordChannel';

/**
 * The comms plan: where members talk, in-app and elsewhere. A kind is told apart by its glyph and its word, never a hue
 * (Foundation 00; the 1g chips "OP RADIO · OPS-LANTERN"). The staff write it before go-live; everyone reads it, with Open
 * / Connect / Copy where the carrier has an address. A v1 line (no provider) reads as written until someone edits it. The
 * staff edit it in its section, each line saving itself (the plan is one field, written whole).
 */

interface ProviderMeta { word: string; icon: string; fields: { label?: boolean; discord?: boolean; address?: boolean; port?: boolean; url?: boolean; frequency?: boolean; callsign?: boolean } }

const PROVIDER_META: Readonly<Record<CommsProvider, ProviderMeta>> = Object.freeze({
    op_radio: { word: 'Op radio', icon: 'fa-solid fa-tower-broadcast', fields: {} },
    discord_voice: { word: 'Discord voice', icon: 'fa-brands fa-discord', fields: { discord: true } },
    discord_text: { word: 'Discord text', icon: 'fa-solid fa-hashtag', fields: { discord: true } },
    teamspeak: { word: 'TeamSpeak', icon: 'fa-solid fa-headset', fields: { label: true, address: true, port: true } },
    mumble: { word: 'Mumble', icon: 'fa-solid fa-microphone', fields: { label: true, address: true, port: true } },
    simple_radio: { word: 'SimpleRadio', icon: 'fa-solid fa-walkie-talkie', fields: { address: true, port: true, frequency: true, callsign: true } },
    dcs_srs: { word: 'DCS-SRS', icon: 'fa-solid fa-walkie-talkie', fields: { address: true, port: true, frequency: true, callsign: true } },
    external: { word: 'Link', icon: 'fa-solid fa-link', fields: { url: true } },
    other: { word: 'Other', icon: 'fa-solid fa-circle-info', fields: { label: true } },
});

const PROVIDER_OPTIONS: ReadonlyArray<{ value: CommsProvider; label: string }> = [
    { value: 'op_radio', label: 'In-app op radio' },
    { value: 'discord_voice', label: 'Discord: voice channel' },
    { value: 'discord_text', label: 'Discord: text channel' },
    { value: 'teamspeak', label: 'TeamSpeak' },
    { value: 'mumble', label: 'Mumble' },
    { value: 'simple_radio', label: 'SimpleRadio (in-game)' },
    { value: 'dcs_srs', label: 'DCS-SRS (in-game)' },
    { value: 'external', label: 'A link' },
    { value: 'other', label: 'Other / notes' },
];

interface GuildChannel { id: string; name: string; type: number; parentId: string | null }

const newId = (): string => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `cp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

/** A stable key for a line: its id, else (a v1 row) its distinguishing fields. Lines are never reordered. */
const lineKey = (e: CommsPlanEntry): string => e.id
    || `v1:${e.provider || ''}:${e.purpose || ''}:${e.channel || ''}:${e.discordChannelId || ''}:${e.address || ''}:${e.url || ''}:${e.frequency || ''}:${e.callsign || ''}`;

/** What a line points at, in words: "#sar-ops", "ts.example.org:9987", "128.6". */
function referenceOf(e: CommsPlanEntry, channels: ReadonlyMap<string, GuildChannel>): string | null {
    switch (e.provider) {
        case 'discord_voice':
        case 'discord_text': {
            const ch = e.discordChannelId ? channels.get(e.discordChannelId) : undefined;
            return ch ? `#${ch.name}` : e.label ? `#${e.label}` : e.discordChannelId ? 'A Discord channel' : null;
        }
        case 'teamspeak':
        case 'mumble':
        case 'simple_radio':
        case 'dcs_srs':
            return [e.address ? `${e.address}${e.port ? `:${e.port}` : ''}` : null, e.frequency ? `${e.frequency}` : null].filter(Boolean).join(' · ') || null;
        case 'external':
            return e.url ?? null;
        case 'op_radio':
            return 'In the app';
        default:
            return e.label ?? e.channel ?? null;
    }
}

export function CommsPlan({ operation, canEdit }: { operation: HydratedOperation; canEdit: boolean }) {
    const { rpcAction } = useData();
    const { hasPermission } = useAuth();
    // The server's channel list is operations:create's (api/services.ts). Asked by anyone else it is a
    // refusal (and an audit line) on every look at the order: a member reads a Discord line by its saved
    // name instead ("#sar-ops", written when the line was picked).
    const mayReadGuild = canEdit || hasPermission('operations:create');
    // Closed after an edit, the plan shows as saved until the read brings it.
    const [painted, setPainted] = useState<{ lines: CommsPlanEntry[]; over: HydratedOperation['commsPlan'] } | null>(null);
    const lines = useMemo(() => (painted && painted.over === operation.commsPlan ? painted.lines : operation.commsPlan ?? []), [painted, operation.commsPlan]);
    const [channels, setChannels] = useState<GuildChannel[]>([]);
    const [guildId, setGuildId] = useState<string | null>(null);
    const [guildError, setGuildError] = useState<string | null>(null);
    const [guildLoading, setGuildLoading] = useState(false);
    const [editing, setEditing] = useState(false);

    const hasDiscord = lines.some((e) => e.provider === 'discord_voice' || e.provider === 'discord_text');
    const loadGuild = useCallback(async (forceRefresh = false) => {
        setGuildLoading(true);
        try {
            const result = await rpcAction('discord:list_guild_channels', { forceRefresh }) as { channels?: GuildChannel[]; guildId?: string; error?: string } | null;
            setChannels(result?.channels ?? []);
            setGuildId(result?.guildId ?? null);
            setGuildError(result?.error ?? null);
        } catch (e) {
            setChannels([]);
            setGuildError(opRefusalOf(e).message);
        } finally {
            setGuildLoading(false);
        }
    }, [rpcAction]);
    // A Discord line needs the guild's channel names to read as words: read ONCE, only then (a guild with
    // no channels answers an empty list, and asking again would loop).
    const triedRef = useRef(false);
    useEffect(() => {
        if (!hasDiscord || !mayReadGuild || triedRef.current) return;
        triedRef.current = true;
        void (async () => { await loadGuild(); })();
    }, [hasDiscord, mayReadGuild, loadGuild]);
    const byId = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels]);
    // An ally reads the host's mirror, whose comms plan is the operation net alone (the one channel a guest has), or
    // nothing when the host runs no in-app net. Never "Not set": the plan is the host's, not missing.
    const mirror = operation.mirror === true;

    return (
        <section id="comms" data-op-home="comms" aria-labelledby="comms-heading" className="scroll-mt-28" data-mirror={mirror ? '' : undefined}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <h3 id="comms-heading" className="text-[14px] font-semibold text-accent">Comms plan</h3>
                <MonoLabel size="sm" tone={lines.length === 0 && !mirror ? 'risk' : 'faint'} className="tracking-[0.08em]">
                    {mirror ? (lines.length === 0 ? 'The host’s' : 'The operation net') : lines.length === 0 ? 'Not set' : `${lines.length} net${lines.length === 1 ? '' : 's'}`}
                </MonoLabel>
                <span className="flex-1" aria-hidden="true" />
                {canEdit && !editing && (
                    <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-pen-to-square" />} onClick={() => { setEditing(true); void loadGuild(); }}>
                        {lines.length === 0 ? 'Write the comms plan' : 'Edit'}
                    </ActionButton>
                )}
            </div>
            {editing && canEdit ? (
                <CommsPlanEditor operation={operation} channels={channels} guildError={guildError} guildLoading={guildLoading} onRefreshGuild={() => { void loadGuild(true); }}
                    onDone={(saved) => { setPainted(saved ? { lines: saved, over: operation.commsPlan } : null); setEditing(false); }} />
            ) : lines.length === 0 && mirror ? (
                <p className="mt-3 rounded-[11px] border border-line bg-ground px-4 py-3 text-[12.5px] leading-relaxed text-dim">The host keeps the comms plan.</p>
            ) : lines.length === 0 ? (
                <p className={cx('mt-3 rounded-[11px] border px-4 py-3 text-[12.5px] leading-relaxed', canEdit ? 'border-risk/30 bg-risk/5 text-ink-2' : 'border-line bg-ground text-dim')}>
                    {canEdit ? 'No comms plan yet: members won’t know where to talk, and the operation can’t publish without one.' : 'No comms plan yet.'}
                </p>
            ) : (
                <ul className="mt-3 flex flex-wrap gap-2.5" data-testid="comms-lines">
                    {lines.map((e) => <CommsLine key={lineKey(e)} entry={e} reference={referenceOf(e, byId)} guildId={guildId} />)}
                </ul>
            )}
            {!mirror && <OpChannelLine operation={operation} />}
        </section>
    );
}

function CommsLine({ entry, reference, guildId }: { entry: CommsPlanEntry; reference: string | null; guildId: string | null }) {
    const [copied, setCopied] = useState(false);
    if (!entry.provider) {
        // A v1 line: its old words, as written.
        const title = entry.purpose || entry.channel || 'A net';
        const sub = [entry.frequency ? `Freq ${entry.frequency}` : null, entry.callsign ? `Callsign ${entry.callsign}` : null].filter(Boolean).join(' · ');
        return (
            <li className="flex items-start gap-2.5 rounded-[10px] border border-line bg-ground px-3.5 py-2.5 min-w-0 max-w-full">
                <i className="fa-solid fa-circle-info mt-[3px] text-[11px] text-dim" aria-hidden="true" />
                <span className="min-w-0">
                    <span className="block text-[12.5px] font-semibold text-ink break-words">{title}</span>
                    {sub && <span className="block font-mono text-[10.5px] text-dim">{sub}</span>}
                    {entry.notes && <span className="block mt-0.5 text-[11.5px] text-mute break-words">{entry.notes}</span>}
                </span>
            </li>
        );
    }
    const meta = PROVIDER_META[entry.provider] ?? PROVIDER_META.other;
    const link = buildJoinLink(entry, guildId);
    const discord = entry.provider === 'discord_voice' || entry.provider === 'discord_text';
    const open = () => {
        if (!link.primary) return;
        try { window.location.href = link.primary; } catch { /* a handler-less protocol is ignored */ }
        if (discord && link.fallback) {
            const fallback = link.fallback;
            setTimeout(() => { try { window.open(fallback, '_blank', 'noopener,noreferrer'); } catch { /* blocked */ } }, 800);
        }
    };
    const copy = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch { /* the clipboard was refused: nothing to say */ }
    };
    return (
        <li className="flex items-center gap-2.5 rounded-[10px] border border-line bg-ground pl-3.5 pr-2 py-2 min-w-0 max-w-full" data-provider={entry.provider}>
            <i className={cx(meta.icon, 'text-[12px] text-mute shrink-0')} aria-hidden="true" />
            <span className="min-w-0">
                <span className="flex flex-wrap items-baseline gap-x-2 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-ink">
                    <span>{entry.purpose || meta.word}</span>
                    {reference && <span className="text-mute break-all">· {reference}</span>}
                </span>
                {entry.purpose && <span className="block font-mono text-[9.5px] uppercase tracking-[0.1em] text-faint">{meta.word}{entry.callsign ? ` · ${entry.callsign}` : ''}</span>}
                {entry.notes && <span className="block mt-0.5 text-[11.5px] text-mute break-words">{entry.notes}</span>}
            </span>
            {link.primary && (
                <button type="button" onClick={open} className={cx('ml-1 shrink-0 rounded-md px-2 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-accent hover:bg-ghost', FOCUS)}>
                    {discord ? 'Open' : 'Connect'}
                </button>
            )}
            {link.copyText && (
                <button type="button" onClick={() => { void copy(link.copyText as string); }} aria-label={`Copy the address of ${entry.purpose || meta.word}`}
                    className={cx('shrink-0 size-7 grid place-items-center rounded-md text-dim hover:text-ink hover:bg-ghost', FOCUS)}>
                    <i className={cx('fa-solid text-[11px]', copied ? 'fa-check text-ok' : 'fa-copy')} aria-hidden="true" />
                </button>
            )}
        </li>
    );
}

/** Keep only lines that say something: a purpose or a note, or the carrier's own reference. */
function keptLines(lines: readonly CommsPlanEntry[]): CommsPlanEntry[] {
    const t = (v: string | undefined) => (v ?? '').trim() || undefined;
    return lines
        .map((e) => ({
            ...e,
            id: e.id || newId(),
            purpose: t(e.purpose), label: t(e.label), address: t(e.address), url: t(e.url),
            frequency: t(e.frequency), callsign: t(e.callsign), notes: t(e.notes),
            // A typed line drops the v1 free-text channel.
            channel: e.provider ? undefined : e.channel,
        }))
        .filter((e) => {
            if (e.purpose || e.label || e.notes) return true;
            if (e.provider === 'op_radio') return true;
            if (e.provider === 'discord_voice' || e.provider === 'discord_text') return !!e.discordChannelId;
            if (e.provider === 'teamspeak' || e.provider === 'mumble') return !!e.address;
            if (e.provider === 'simple_radio' || e.provider === 'dcs_srs') return !!(e.address || e.frequency);
            if (e.provider === 'external') return !!e.url;
            return !!e.channel;
        });
}

/**
 * The comms plan open in its section: each line's words save on a pause, a carrier or a channel as picked, a removed line at
 * once; the plan is written whole each time (an ORDER field), through the order's one write. Add a net puts a new line in place;
 * a line that says nothing is not sent until it does. Done closes it once the plan is saved; a refusal keeps it open with the
 * server's words and Try again.
 */
export function CommsPlanEditor({ operation, channels, guildError, guildLoading, onRefreshGuild, onDone }: {
    operation: HydratedOperation;
    channels: GuildChannel[];
    guildError: string | null;
    guildLoading: boolean;
    onRefreshGuild: () => void;
    /** Closes it, with the plan as saved (null: nothing was changed). */
    onDone: (saved: CommsPlanEntry[] | null) => void;
}) {
    const { write, note } = useOrderWrite(operation.id);
    const [rows, setRows] = useState<CommsPlanEntry[]>(() => (operation.commsPlan?.length
        ? operation.commsPlan.map((e) => ({ ...e, id: e.id || newId() }))
        : [{ id: newId(), purpose: '', provider: 'op_radio' }]));
    const [changed, setChanged] = useState(false);
    const [closing, setClosing] = useState(false);
    const save = useFieldSave<CommsPlanEntry[]>((next) => inServerWords(async () => {
        const out = await write({ commsPlan: keptLines(next) });
        announceDetailChanged(operation.id);
        return out;
    })(), { record: operation.id });
    const lost = save.state.status === 'failed' || save.state.status === 'stale';
    useEffect(() => {
        if (closing && !save.held && !lost) onDone(changed ? keptLines(rows) : null);
    }, [closing, save.held, lost, changed, rows, onDone]);
    // A typed word waits for the pause; a pick or a removal goes at once.
    const put = (next: CommsPlanEntry[], now: boolean) => {
        setRows(next);
        setChanged(true);
        setClosing(false);
        if (now) save.commit(next); else save.change(next);
    };
    const update = (i: number, patch: Partial<CommsPlanEntry>, now = false) => put(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)), now);
    // Add a net: the new line with the cursor in its Purpose.
    const editorRef = useRef<HTMLDivElement>(null);
    const addedRef = useRef<string | null>(null);
    useEffect(() => {
        const added = addedRef.current;
        if (added === null) return;
        addedRef.current = null;
        editorRef.current?.querySelector<HTMLInputElement>(`[data-net-id="${added}"] input`)?.focus();
    }, [rows]);
    const addNet = () => {
        const id = newId();
        addedRef.current = id;
        setRows((prev) => [...prev, { id, purpose: '', provider: 'discord_voice' }]);
        setClosing(false);
    };
    return (
        <div ref={editorRef} className="mt-3 flex flex-col gap-3" data-testid="comms-plan-editor" onBlur={save.flush}>
                {rows.map((row, i) => {
                    const provider: CommsProvider = row.provider || 'other';
                    const meta = PROVIDER_META[provider];
                    const discordType = provider === 'discord_voice' ? [2, 13] : [0, 5];
                    const pickable = channels.filter((c) => discordType.includes(c.type));
                    return (
                        <fieldset key={row.id} data-net-id={row.id} className="rounded-[11px] border border-line bg-ground px-4 py-3.5 flex flex-col gap-3 min-w-0">
                            <legend className="sr-only">Net {i + 1}</legend>
                            <div className="grid gap-3 grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_200px_auto] items-end">
                                <Field label="Purpose" className="col-span-2 sm:col-span-1">
                                    <TextInput value={row.purpose ?? ''} onChange={(e) => update(i, { purpose: e.target.value })} placeholder="Command net, Alpha squad…" maxLength={80} autoComplete="off" />
                                </Field>
                                <Field label="Carrier">
                                    <Select value={provider} onChange={(e) => update(i, { provider: e.target.value as CommsProvider }, true)}>
                                        {PROVIDER_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                                    </Select>
                                </Field>
                                <button type="button" onClick={() => put(rows.filter((_, j) => j !== i), true)} aria-label={`Remove net ${i + 1}`}
                                    className={cx('mb-1 size-9 grid place-items-center rounded-md text-dim hover:text-risk hover:bg-ghost', FOCUS)}>
                                    <i className="fa-solid fa-xmark" aria-hidden="true" />
                                </button>
                            </div>
                            {meta.fields.discord && (
                                guildError ? (
                                    <p className="text-[12px] text-warn">{guildError} <button type="button" onClick={onRefreshGuild} className={cx('underline rounded-sm', FOCUS)}>Try again</button></p>
                                ) : (
                                    <Field label="Discord channel" hint={guildLoading ? 'Reading the server’s channels…' : pickable.length === 0 ? 'No matching channels in the server.' : undefined}>
                                        <Select value={row.discordChannelId ?? ''} onChange={(e) => update(i, { discordChannelId: e.target.value || undefined, label: pickable.find((c) => c.id === e.target.value)?.name }, true)}>
                                            <option value="">Pick a channel</option>
                                            {pickable.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
                                        </Select>
                                    </Field>
                                )
                            )}
                            {meta.fields.address && (
                                <div className="grid gap-3 grid-cols-[minmax(0,1fr)_110px]">
                                    <Field label="Server address"><TextInput value={row.address ?? ''} onChange={(e) => update(i, { address: e.target.value })} autoComplete="off" /></Field>
                                    {meta.fields.port && <Field label="Port"><TextInput type="number" value={row.port ?? ''} onChange={(e) => update(i, { port: e.target.value ? Number(e.target.value) : undefined })} /></Field>}
                                </div>
                            )}
                            {meta.fields.label && (
                                <Field label={provider === 'teamspeak' || provider === 'mumble' ? 'Channel (optional)' : 'Label (optional)'}>
                                    <TextInput value={row.label ?? ''} onChange={(e) => update(i, { label: e.target.value })} autoComplete="off" />
                                </Field>
                            )}
                            {meta.fields.url && <Field label="Link"><TextInput value={row.url ?? ''} onChange={(e) => update(i, { url: e.target.value })} placeholder="https://…" autoComplete="off" /></Field>}
                            {(meta.fields.frequency || meta.fields.callsign) && (
                                <div className="grid gap-3 grid-cols-2">
                                    {meta.fields.frequency && <Field label="Frequency"><TextInput value={row.frequency ?? ''} onChange={(e) => update(i, { frequency: e.target.value })} autoComplete="off" /></Field>}
                                    {meta.fields.callsign && <Field label="Callsign"><TextInput value={row.callsign ?? ''} onChange={(e) => update(i, { callsign: e.target.value })} autoComplete="off" /></Field>}
                                </div>
                            )}
                            <Field label="Notes (optional)"><TextInput value={row.notes ?? ''} onChange={(e) => update(i, { notes: e.target.value })} maxLength={300} autoComplete="off" /></Field>
                        </fieldset>
                    );
                })}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <ActionButton variant="link" size="sm" icon={<i className="fa-solid fa-plus" />} onClick={addNet}>
                    Add a net
                </ActionButton>
                <SaveLine state={save.state} onRetry={save.retry} />
                <span className="flex-1" aria-hidden="true" />
                <ActionButton variant="ghost" size="sm" onClick={() => { save.flush(); setClosing(true); }}>Done</ActionButton>
            </div>
            <p className="text-[12px] text-dim">{note ?? 'Where members talk during the operation. The first net is the one their HUD shows.'}</p>
        </div>
    );
}
