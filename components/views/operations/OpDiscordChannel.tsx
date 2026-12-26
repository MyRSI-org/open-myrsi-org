import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { HydratedOperation } from '../../../types';
import { useAuth } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useMembers } from '../../../contexts/MembersContext';
import { ActionButton, MemberChip, MonoLabel, Panel, Popover } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { toChipData } from '../../../lib/memberChip';
import type { OpDiscordChannelRead, OpDiscordChannelRemoved } from '../../../lib/commsBot/shapes';
import { refusalWords } from './debrief/debriefClient';
import { notLinkedWords } from './dispatch/commsBoardModel';
import { parseOpChannelRead, removeOfferWords, removeOutcome, showsMake, showsRemoveOffer } from './opDiscordChannelModel';

/**
 * The operation's own Discord voice channel on the op page, read through operation:get_discord_channel (the operation's projection; an
 * ally reads nothing). Three places: the Run tab's occupancy beside the ORBAT, the Comms tab's line with Retry, and the debrief's
 * Remove offer with its count. A control the viewer may not use is not drawn.
 */

type ReadState = { status: 'loading' } | { status: 'ok'; read: OpDiscordChannelRead } | { status: 'failed' };

const READ_FAILED = 'MyRSI couldn\'t read the Discord channel just now.';
const TAP = 'min-h-[44px] inline-flex items-center';

/**
 * The read, again on `reload`, and every `pollMs` while mounted and the last read says the bot is on (the Run tab: who turned up changes
 * as you look). No channel, a failed read or the bot off: no poll, so an org with no bot asks once. Each poll is timed from the last read
 * (`pollMs` after it); one that falls while the tab is hidden reads nothing and sets no next. Shown again, the tab reads at once when
 * `pollMs` or more has passed since the last read, and the next poll is timed from that read, so a hidden tab reads nothing and a tab
 * never reads sooner than `pollMs` after its last read (a reload is read at once, and times the next).
 */
function useOpDiscordChannel(operationId: string, pollMs: number | null = null) {
    const { rpcAction } = useData();
    // The read follows the operation and a reload, never the identity of the dispatcher (a new function must not read again).
    const rpcRef = useRef(rpcAction);
    useEffect(() => { rpcRef.current = rpcAction; });
    const [state, setState] = useState<ReadState>({ status: 'loading' });
    const [tick, setTick] = useState(0);
    const lastReadAtRef = useRef(0);
    useEffect(() => {
        let live = true;
        lastReadAtRef.current = Date.now();
        rpcRef.current('operation:get_discord_channel', { operationId }).then(
            (v) => {
                if (!live) return;
                const read = parseOpChannelRead(v);
                setState(read === null ? { status: 'failed' } : { status: 'ok', read });
            },
            () => { if (live) setState({ status: 'failed' }); },
        );
        return () => { live = false; };
    }, [operationId, tick]);
    const watched = state.status === 'ok' && state.read.channel !== null && state.read.channel.watched;
    useEffect(() => {
        if (pollMs === null || !watched) return undefined;
        const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
        // Timed from the read this effect follows (a new read, a new `tick` or operation, times the next afresh).
        const wait = Math.max(0, pollMs - (Date.now() - lastReadAtRef.current));
        const id = setTimeout(() => { if (!hidden()) setTick((n) => n + 1); }, wait);
        const onShown = () => { if (!hidden() && Date.now() - lastReadAtRef.current >= pollMs) setTick((n) => n + 1); };
        document.addEventListener('visibilitychange', onShown);
        return () => {
            clearTimeout(id);
            document.removeEventListener('visibilitychange', onShown);
        };
    }, [pollMs, watched, tick, operationId]);
    const reload = useCallback(() => setTick((n) => n + 1), []);
    return { state, reload };
}

/** The host's staff holding operations:manage: the only viewer who may Make or Remove (the act's own gates). */
function useMayManage(operation: HydratedOperation): boolean {
    const { currentUser, hasPermission } = useAuth();
    return operation.viewer?.staff === true && !!currentUser?.organizationId
        && currentUser.organizationId === operation.organizationId && hasPermission('operations:manage');
}

function OpenInDiscord({ href }: { href: string | null }) {
    if (href === null) return null;
    return (
        <a href={href} target="_blank" rel="noopener noreferrer" className={cx(TAP, 'gap-1.5 text-[12.5px] font-semibold text-accent hover:underline')} data-testid="op-channel-open">
            <i className="fa-brands fa-discord text-[12px]" aria-hidden="true" />
            Open in Discord
        </a>
    );
}

// ── The Run tab: who is in the channel, beside the ORBAT ─────────────────────────────────────────

export function OpChannelPeople({ operation, look = 'panel' }: {
    operation: HydratedOperation;
    /** 'panel' (a card of its own) or 'chip': "Discord · 4 in it" in Live's bars, the people one press away. */
    look?: 'panel' | 'chip';
}) {
    const { state } = useOpDiscordChannel(operation.id, 15_000);
    const { memberById } = useMembers();
    if (state.status !== 'ok' || state.read.channel === null) return null;
    const channel = state.read.channel;
    const people = channel.people;
    const members = people === null ? [] : people.userIds.flatMap((id) => { const u = memberById.get(id); return u ? [u] : []; });
    const unseen = people === null ? 0 : people.userIds.length - members.length;
    const body = people === null || channel.inChannel === null ? (
        <p className="mt-2 text-[12.5px] text-mute" data-testid="op-channel-unseen">Discord isn&apos;t reporting right now.</p>
    ) : channel.inChannel === 0 ? (
        <p className="mt-2 text-[12.5px] text-mute" data-testid="op-channel-empty">Nobody in it</p>
    ) : (
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5" data-testid="op-channel-members">
            {members.map((u) => (
                <span key={u.id} data-testid="op-channel-member" className="inline-flex min-w-0 max-w-full items-center rounded-[5px] border border-line bg-panel-2 py-[3px] pl-[3px] pr-2">
                    <MemberChip userId={u.id} person={toChipData(u)} density="inline" link="record" peek className="min-w-0" />
                </span>
            ))}
            {unseen > 0 && <MonoLabel size="xs" tone="faint" className="py-1">{`${unseen} more`}</MonoLabel>}
            {people.notLinked > 0 && <MonoLabel size="xs" tone="faint" className="py-1" data-testid="op-channel-not-linked">{notLinkedWords(people.notLinked)}</MonoLabel>}
        </div>
    );
    if (look === 'chip') {
        return (
            <Popover
                label="On the Discord channel"
                placement="top-end"
                className="w-[min(320px,calc(100vw-32px))]"
                trigger={(p) => (
                    <button {...p} type="button" data-testid="op-channel-chip"
                        className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-line bg-ground px-3 text-[12px] font-semibold text-ink-2 hover:border-line-strong hover:text-ink max-md:min-h-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">
                        <i className="fa-brands fa-discord text-[12px] text-dim" aria-hidden="true" />
                        Discord
                        <span className="tabular-nums text-dim" data-testid="op-channel-count">· {channel.inChannel === null ? 'not reporting' : `${channel.inChannel} in it`}</span>
                    </button>
                )}
            >
                <div className="flex flex-col p-1" data-testid="op-channel-people">
                    <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="tracking-[0.14em]">On the Discord channel</MonoLabel>
                    {body}
                    <OpenInDiscord href={channel.joinHref} />
                </div>
            </Popover>
        );
    }
    return (
        <Panel padding="md" data-testid="op-channel-people">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <MonoLabel as="h3" size="sm" tone="accent">On the Discord channel</MonoLabel>
                <MonoLabel size="xs" tone="faint" className="tabular-nums" data-testid="op-channel-count">
                    {channel.inChannel === null ? '-' : channel.inChannel}
                </MonoLabel>
                <span className="flex-1" aria-hidden="true" />
                <OpenInDiscord href={channel.joinHref} />
            </div>
            {body}
        </Panel>
    );
}

// ── The Comms tab: the channel line, and Retry ────────────────────────────────────────────────────

export function OpChannelLine({ operation }: { operation: HydratedOperation }) {
    const { rpcAction } = useData();
    const mayManage = useMayManage(operation);
    const { state, reload } = useOpDiscordChannel(operation.id);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    const make = async () => {
        setBusy(true);
        setRefusal(null);
        try {
            await rpcAction('operation:discord_channel', { operationId: operation.id, act: 'make' });
            reload();
        } catch (e) {
            setRefusal(refusalWords(e));
        } finally {
            setBusy(false);
        }
    };

    if (state.status === 'loading') return null;
    if (state.status === 'failed') {
        return (
            <div className="mt-3 flex flex-wrap items-center gap-x-3 text-[12.5px] text-warn" data-testid="op-channel-unread">
                <span>{READ_FAILED}</span>
                <ActionButton variant="link" size="sm" className={TAP} onClick={reload}>Try again</ActionButton>
            </div>
        );
    }
    const { channel } = state.read;
    if (channel !== null) {
        return (
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] border border-line bg-ground px-3.5 py-1.5" data-testid="op-channel-line">
                <i className="fa-brands fa-discord text-[12px] text-dim" aria-hidden="true" />
                <span className="text-[12.5px] text-ink-2">The operation&apos;s Discord channel</span>
                {channel.inChannel !== null && (
                    <MonoLabel size="xs" tone="faint" className="tabular-nums">{`${channel.inChannel} in it`}</MonoLabel>
                )}
                <span className="flex-1" aria-hidden="true" />
                <OpenInDiscord href={channel.joinHref} />
            </div>
        );
    }
    if (!showsMake(state.read, mayManage)) return null;
    return (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] border border-line bg-ground px-3.5 py-1.5" data-testid="op-channel-make">
            <span className="text-[12.5px] text-ink-2">No Discord channel was made for this operation.</span>
            <span className="flex-1" aria-hidden="true" />
            <ActionButton variant="ghost" size="sm" className={TAP} loading={busy} onClick={() => { void make(); }}>Retry</ActionButton>
            {refusal && <p role="alert" className="basis-full pb-1 text-[12px] text-risk" data-testid="op-channel-refusal">{refusal}</p>}
        </div>
    );
}

// ── The debrief: Remove the channel, with its count ──────────────────────────────────────────────

export function OpChannelRemoveOffer({ operation }: { operation: HydratedOperation }) {
    const { rpcAction } = useData();
    const mayManage = useMayManage(operation);
    const { state, reload } = useOpDiscordChannel(operation.id);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    // A refusal because the count moved carries the new count: the offer is drawn again with it.
    const [count, setCount] = useState<number | null>(null);

    if (state.status !== 'ok') return null;
    const channel = state.read.channel;
    if (!showsRemoveOffer(channel, mayManage)) return null;
    const shown = count ?? channel.inChannel;

    const remove = async () => {
        setBusy(true);
        setRefusal(null);
        try {
            const answer = await rpcAction('operation:discord_channel', { operationId: operation.id, act: 'remove', expectedCount: shown }) as OpDiscordChannelRemoved;
            const outcome = removeOutcome(answer);
            if (outcome.kind === 'gone') {
                setCount(null);
                reload();
                return;
            }
            setRefusal(outcome.words);
            if (outcome.inChannel !== null) setCount(outcome.inChannel);
        } catch (e) {
            setRefusal(refusalWords(e));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Panel padding="md" data-testid="op-channel-remove">
            <MonoLabel as="h3" size="sm" tone="accent">Discord channel</MonoLabel>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
                <p className="min-w-0 flex-1 text-[13px] text-ink-2" data-testid="op-channel-remove-words">{removeOfferWords(shown)}</p>
                <ActionButton variant="danger" size="sm" className={TAP} loading={busy} onClick={() => { void remove(); }}>Remove</ActionButton>
            </div>
            <p className="mt-1 text-[12px] text-mute">Removing it deletes the channel in Discord. It can&apos;t be undone.</p>
            {refusal && <p role="alert" className="mt-1 text-[12px] text-risk" data-testid="op-channel-remove-refusal">{refusal}</p>}
        </Panel>
    );
}
