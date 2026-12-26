import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ServiceRequestStatus, type HydratedServiceRequest } from '../../../types';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useRequests } from '../../../contexts/RequestsContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { useNow } from '../../../hooks/useNow';
import { CLIENT_CANCELLABLE, STOOD_DOWN_STATUSES, isActiveStatus } from '../../../lib/requestStates';
import {
    clientHeadline,
    clientStop,
    onTheWaySince,
    threadEntries,
    type ThreadEntry,
    type ThreadTone,
} from '../../../lib/clientThread';
import { ActionButton, INPUT_CLASS, MemberAvatar, MonoLabel, PageBar, Panel } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { usePendingAct } from '../../shared/ui/surface/usePendingAct';
import { noteIsServed, notePress, type NotePress } from '../../../lib/notePress';
import { formatUserTime } from '../../../lib/time';
import { formatDateFull, timeAgo } from '../operations/requests/requestStyles';
import PageBody from '../../shared/ui/surface/PageBody';
import ClientStops, { type StopsTone } from './ClientStops';
import { STAND_DOT, shortRef, standTone } from './clientTone';
import ClientHelpCard from './ClientHelpCard';

/**
 * The request page, direction A: a conversation between the client and the org, over canvas 4b's rules. The org's face runs
 * across the top as a strip; under the page's bar, the request's own block (the headline, who is coming, the four stops with
 * when each was reached), then the conversation, oldest first: movements as quiet centred lines, the words said in bubbles
 * (the crew's in the reading face, the client's own in the app's), and the reply box at the foot. The rail holds what they
 * asked for, the stand-down and Help.
 *
 * Everything rendered comes from the substrate: the headline and the stops from `lib/clientThread.ts`, the entries from
 * `threadEntries` over the history the SERVER let through (projectRequestForViewer: an internal note never reached this
 * browser, so there is nothing here to blur or count). Never a ship, never an ETA, never a duty state: nothing on this
 * page promises a time the org did not type.
 */

interface ClientThreadViewProps {
    request: HydratedServiceRequest;
    onBack: () => void;
    openRateRequestModal: (req: HydratedServiceRequest) => void;
}

/** The relative times re-read the clock once per half-minute — the detail's cadence. */
const TICK_MS = 30_000;
/** The server's CLIENT_NOTE_MAX (lib/db/requests.ts); the composer stops where the server would cut. */
const NOTE_MAX = 1000;

/** The answer Help gives a Client about an open request. */
const THREAD_HELP = ['why-no-another-request'] as const;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

const STAND_BLOCK: Record<StopsTone, string> = {
    info: 'border-info/30 bg-linear-150 from-info/10 to-panel to-60%',
    ok: 'border-ok/30 bg-linear-150 from-ok/10 to-panel to-60%',
    warn: 'border-warn/30 bg-linear-150 from-warn/10 to-panel to-60%',
    mute: 'border-line bg-panel',
};
const RING: Record<StopsTone, string> = { info: 'border-info', ok: 'border-ok', warn: 'border-warn', mute: 'border-line-strong' };

/* ── Small pieces ─────────────────────────────────────────────────────────── */

/** A card's header row: a glyph and the mono title in the accent, with an optional trailing reading. */
const Heading: React.FC<{ icon: string; children: React.ReactNode; trailing?: React.ReactNode }> = ({ icon, children, trailing }) => (
    <div className="flex items-center gap-[11px]">
        <i className={cx('fa-solid text-[11px] text-accent', icon)} aria-hidden="true" />
        <MonoLabel as="h2" size="sm" tone="accent" className="flex-1 min-w-0">{children}</MonoLabel>
        {trailing}
    </div>
);

/** Five glyphs as one picture with one name ("4 of 5") — `role="img"`, so the name is read where a bare span's would be dropped. */
const Stars: React.FC<{ rating: number }> = ({ rating }) => (
    <span role="img" className="inline-flex items-center gap-0.5" aria-label={`${rating} of 5`}>
        {[1, 2, 3, 4, 5].map((star) => (
            <i key={star} className={cx('fa-solid fa-star text-[11px]', rating >= star ? 'text-warn' : 'text-line-strong')} aria-hidden />
        ))}
    </span>
);

const MOVE_DOT: Readonly<Record<ThreadTone, string>> = { ok: 'bg-ok', info: 'bg-info', warn: 'bg-warn', mute: 'bg-dim' };

/**
 * A movement: a quiet line in the middle of the conversation, between two hairlines, with the movement's hue as a dot (the
 * word carries it; the dot only reinforces). The org receiving the request wears the org's mark (`orgIcon`) where it has
 * one, else the accent. Words on a movement row follow it as a bubble.
 */
const Movement: React.FC<{ entry: ThreadEntry; at: string; orgIcon: string | null }> = ({ entry, at, orgIcon }) => (
    <div className="flex items-center gap-3" data-testid="thread-movement">
        <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-line-2" />
        <p className="flex min-w-0 items-center gap-2 text-center text-note text-dim">
            {orgIcon
                ? <img src={orgIcon} alt="" aria-hidden="true" className="size-3.5 shrink-0 rounded-[3px] object-contain" />
                : <span aria-hidden="true" data-tone={orgIcon === null ? entry.tone : 'org'} className={cx('size-[7px] shrink-0 rounded-full', orgIcon === null ? MOVE_DOT[entry.tone] : 'bg-accent')} />}
            <span className="min-w-0"><span className="font-semibold text-mute">{entry.who}</span> {entry.verb} · {at}</span>
        </p>
        <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-line-2" />
    </div>
);

/**
 * Words said: a bubble with the speaker's face. The crew's on the left in the reading face; the client's own on the right
 * in the app's. `sending`: the client's own words just sent, shown at once while the write is out.
 */
const Bubble: React.FC<{ entry: ThreadEntry; stamp: string; avatarUrl?: string; avatarName: string; sending: boolean }> = ({ entry, stamp, avatarUrl, avatarName, sending }) => (
    <div className={cx('flex items-end gap-2.5', entry.mine && 'flex-row-reverse')}>
        <MemberAvatar person={{ name: avatarName, avatarUrl }} size={32} className="shrink-0" />
        <div className={cx('flex min-w-0 max-w-[min(34rem,85%)] flex-col gap-1', entry.mine ? 'items-end' : 'items-start')}>
            <p className="flex flex-wrap items-baseline gap-x-2 text-note">
                <span className="font-semibold text-ink-2">{entry.mine ? 'You' : entry.who}</span>
                {sending
                    ? <MonoLabel size="xs" tone="faint" role="status" data-testid="thread-sending">Sending</MonoLabel>
                    : <span className="font-mono text-[11px] text-dim tabular-nums">{stamp}</span>}
            </p>
            <blockquote
                className={cx(
                    'rounded-2xl border px-4 py-2.5 whitespace-pre-wrap text-pretty',
                    entry.mine
                        ? 'rounded-br-md border-accent-line bg-accent-soft text-body text-ink'
                        : 'rounded-bl-md border-line bg-panel-2 font-serif text-[17px] leading-[1.5] text-ink',
                )}
            >
                {entry.note}
            </blockquote>
        </div>
    </div>
);

/**
 * "Tell the crew something…": the card's footer row — the client's own face, one line to
 * type in, SEND. Their words on their own thread, always visible to them (the server writes
 * it `client_visible`), bounded where the server bounds it, and only while the request is
 * active — a closed thread takes no more, so the composer is not shown. The label is read,
 * not seen: the canvas shows the placeholder alone, and a placeholder is never the label.
 * The words show on the thread at once: `send` paints them as Sending and the box clears; a
 * refusal takes them off the thread, back into the box, and the server's words are said
 * under it. One refused after the client has left the thread has no box to come back to:
 * `onRefusedAfterClose` says it (a toast).
 */
const Composer: React.FC<{
    avatarUrl?: string;
    name: string;
    send: (note: string) => Promise<string | null>;
    onRefusedAfterClose: (words: string) => void;
}> = ({ avatarUrl, name, send: sendNote, onRefusedAfterClose }) => {
    const id = useId();
    const boxRef = useRef<HTMLTextAreaElement>(null);
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const trimmed = text.trim();
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const send = async () => {
        if (!trimmed || busy) return;
        setBusy(true);
        setRefusal(null);
        setText('');
        const words = await sendNote(trimmed);
        if (words !== null && !mountedRef.current) {
            onRefusedAfterClose(words);
            return;
        }
        if (words !== null) {
            setText(trimmed);
            setRefusal(words);
        }
        setBusy(false);
        // The box is read-only while the send is out (never disabled — a disabled control
        // drops focus to the document), and the Send button's spinner does disable it, so
        // the caret comes back here either way: the next words start where the last ended.
        boxRef.current?.focus();
    };

    return (
        <form
            className="border-t border-line-2 bg-chrome px-4 py-3 md:px-5 flex flex-wrap items-center gap-3"
            onSubmit={(e) => { e.preventDefault(); void send(); }}
            aria-label="Tell the crew something"
        >
            <MemberAvatar person={{ name, avatarUrl }} size={28} />
            <label htmlFor={id} className="sr-only">Tell the crew something…</label>
            <textarea
                ref={boxRef}
                id={id}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Tell the crew something…"
                maxLength={NOTE_MAX}
                rows={1}
                readOnly={busy}
                aria-busy={busy || undefined}
                className={cx(INPUT_CLASS, 'flex-1 min-w-0 [field-sizing:content] max-h-40 resize-none')}
            />
            <ActionButton type="submit" variant="ghost" className="font-mono uppercase tracking-[0.12em] shrink-0" disabled={!trimmed} loading={busy}>
                Send
            </ActionButton>
            {refusal && <p role="alert" className="basis-full text-[12px] text-risk" data-testid="note-refusal">{refusal}</p>}
        </form>
    );
};

/* ──────────────────────────────────────────────────────────────────────────── */

const ClientThreadView: React.FC<ClientThreadViewProps> = ({ request: initialRequest, onBack, openRateRequestModal }) => {
    const { currentUser, hasPermission } = useAuth();
    const { hydratedServiceRequests, cancelRequest, dismissRatingAsk, addClientNote, settleRequest } = useRequests();
    const { brandingConfig } = useConfig();
    const { confirm, addToast } = useNotification();
    const fmt = useFormatDate();
    const [busy, setBusy] = useState<'cancel' | 'dismiss' | null>(null);

    // Always read the live row when the slice has it, so a refresh after realtime flows in.
    const request = useMemo(() => {
        const live = hydratedServiceRequests.find((r) => r.id === initialRequest.id);
        return live ?? initialRequest;
    }, [hydratedServiceRequests, initialRequest]);

    const orgName = brandingConfig.name || 'The org';
    // The client's own words show at once as Sending, painted over the requests slice until the request's own read after the
    // write has landed: a list another act asked for, begun before these words were written, never takes them off. They are not
    // drawn while a read that landed first (their own signal's) already shows them: the words never stand twice.
    const notePaint = usePendingAct<ThreadEntry & { press: NotePress }>({
        slice: hydratedServiceRequests,
        send: (_action, p) => addClientNote(String(p.requestId), String(p.note)),
        fallback: 'Your note was not sent. Try again.',
        settlesOn: 'read',
    });
    const { act: noteAct } = notePaint;
    const noteKey = `note:${request.id}`;
    const pendingNote = notePaint.pending.get(noteKey);
    // The conversation reads oldest first, as people talk; `threadEntries` hands the newest first.
    const served = useMemo(() => threadEntries(request, orgName, currentUser?.id).reverse(), [request, orgName, currentUser?.id]);
    const own = useMemo(() => served.filter((e) => e.mine).map((e) => e.note), [served]);
    const drawnNote = pendingNote && !noteIsServed(pendingNote.press, own) ? pendingNote : null;
    // The words on their way stand last, under everything said before them.
    const entries = useMemo(() => (drawnNote ? [...served, drawnNote] : served), [drawnNote, served]);
    const sendNote = useCallback(async (note: string): Promise<string | null> => {
        const res = await noteAct({
            key: noteKey,
            paint: { key: `sending:${noteKey}`, who: 'You', verb: 'said', at: new Date().toISOString(), note, tone: 'mute', mine: true, press: notePress(note, own, drawnNote?.press) },
            action: 'request:client_note',
            payload: { requestId: request.id, note },
            reconcile: () => settleRequest(request.id),
        });
        return res.ok ? null : res.words;
    }, [noteAct, noteKey, request.id, settleRequest, own, drawnNote]);

    // "8m ago" has to move while the client waits: the labels are re-read against the tick —
    // the one clock this frame reads, never Date.now() in render.
    const now = useNow(TICK_MS);
    const when = useMemo(
        () => new Map(entries.map((e) => [e.key, timeAgo(e.at, now.getTime())])),
        [entries, now],
    );
    const clock = formatUserTime;

    // The entries carry a name, not a picture: the actor's avatar is looked back up on the
    // history row it came from (the projection reduced them to { id, name, avatarUrl }).
    const avatars = useMemo(() => {
        const map = new Map<string, string>();
        for (const h of request.statusHistory ?? []) {
            if (h.updatedBy?.name && h.updatedBy.avatarUrl) map.set(`${h.updatedAt}|${h.updatedBy.name}`, h.updatedBy.avatarUrl);
        }
        return map;
    }, [request.statusHistory]);
    const avatarFor = (e: ThreadEntry): { url?: string; name: string } => {
        // The filing is named as the org receiving it even when the client pressed send: the picture follows the name.
        if (e.who === orgName) return { name: orgName };
        if (e.mine) return { url: currentUser?.avatarUrl || undefined, name: currentUser?.name || e.who };
        return { url: avatars.get(`${e.at}|${e.who}`), name: e.who };
    };

    // Owner-only, the way the server reads it (readOwnedRequest): every write control below
    // is rendered out for anyone else, and for a client who lacks the perm behind it.
    const mine = currentUser?.id === request.clientId;
    const active = isActiveStatus(request.status);
    const stoodDown = STOOD_DOWN_STATUSES.includes(request.status);
    const canSay = mine && active && hasPermission('request:create');
    const canStandDown = mine && CLIENT_CANCELLABLE.includes(request.status) && hasPermission('request:cancel');
    const completed = request.status === ServiceRequestStatus.Success;
    const canRate = mine && completed && hasPermission('request:rate') && !request.rated && !request.ratingDismissedAt;

    const lead = request.leadResponder ?? request.assignedMembers.find((m) => m.id === request.leadResponderId);
    const crewCount = request.assignedMembers.length;
    const ref = shortRef(request.id);
    const tone = standTone(request.status);
    // PULSE is for live-right-now: a crew is coming. A request waiting, done or stood down holds still.
    const coming = clientStop(request.status) === 'coming';
    const since = onTheWaySince(request);

    const fail = useCallback((title: string, e: unknown) => {
        addToast(title, null, '', { variant: 'error', description: e instanceof Error ? e.message : 'Try again.' });
    }, [addToast]);

    const standDown = async () => {
        const ok = await confirm({
            title: 'Stand this request down?',
            message: 'The crew turns around. This will cancel and close your request.',
            confirmText: 'I no longer need this',
            cancelText: 'Keep it',
            variant: 'danger',
        });
        if (!ok) return;
        setBusy('cancel');
        try {
            await cancelRequest(request.id);
        } catch (e) {
            fail('The request was not stood down', e);
        } finally {
            setBusy(null);
        }
    };

    const dismiss = async () => {
        setBusy('dismiss');
        try {
            await dismissRatingAsk(request.id);
        } catch (e) {
            fail('The rating ask was not dismissed', e);
        } finally {
            setBusy(null);
        }
    };

    if (!currentUser) return null;

    return (
        <div className="flex flex-col h-full bg-ground overflow-hidden">
            <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
                {/* A record page's bar, its one h1: My requests (the way back) › the request, with the ref the
                       client quotes to the org on its right (the detail's breadcrumb shape, 3b).  */}
                <PageBar
                    icon="fa-list-ul"
                    crumbs={[{ label: 'My requests', onClick: onBack }, { label: request.serviceType || 'Request' }]}
                    meta={<span data-testid="thread-ref">REF-{ref}</span>}
                    pageGutter
                />
                <PageBody className="flex-1 py-4 md:py-6 lg:py-8">
                    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-6 items-start">
                        <div className="min-w-0 flex flex-col gap-4">
                            {/* Where it stands: the service and the place, the headline, who is coming, and the four stops. */}
                            <section aria-label="Where it stands" data-tone={tone} className={cx('rounded-[13px] border px-5 py-5 md:px-6 flex flex-col gap-4', STAND_BLOCK[tone])}>
                                {/* The headline, with who is coming beside it on a desk (ClientARequest) and under it on a phone. */}
                                <div className="flex flex-col gap-4 md:flex-row md:items-start md:gap-6">
                                    <div className="min-w-0 flex-1">
                                        <p className="flex items-center gap-1.5 text-note text-mute">
                                            <i className="fa-solid fa-location-dot text-[11px] text-dim" aria-hidden="true" />
                                            <span className="min-w-0 truncate">{request.serviceType} · {request.location}</span>
                                        </p>
                                        <div className="mt-2 flex items-center gap-3">
                                            <span aria-hidden className={cx('size-2.5 rounded-full shrink-0', STAND_DOT[tone], coming && 'animate-pulse-live')} />
                                            <h2 className="text-[clamp(19px,2.6vw,24px)] font-bold leading-[1.2] tracking-[-0.01em] text-ink" data-testid="headline">
                                                {clientHeadline(request)}
                                            </h2>
                                        </div>
                                    </div>
                                    {/* Who is coming, and how many: never their ship, never a time the org did not type. */}
                                    {(lead || crewCount > 0) && (
                                        <div className="flex min-w-0 items-center gap-3 self-start rounded-xl border border-line-2 bg-panel-2 py-3 pr-4 pl-3 md:max-w-[50%]" data-testid="crew-line">
                                            {lead && <MemberAvatar person={{ name: lead.name, avatarUrl: lead.avatarUrl }} size={44} className={cx('shrink-0 border-2', RING[tone])} />}
                                            <div className="flex min-w-0 flex-col">
                                                <span className="truncate text-dialog text-ink">
                                                    {lead ? lead.name : `${crewCount} crew`}
                                                    {lead && crewCount > 1 && <span className="font-normal text-mute"> · {crewCount} crew</span>}
                                                </span>
                                                {since && (
                                                    <span className="font-mono text-[12px] text-dim">
                                                        On the way since <time dateTime={since}>{clock(since, fmt.prefs)}</time>
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>
                                {stoodDown && (
                                    <p className="text-[12.5px] leading-[1.6] text-mute whitespace-pre-wrap" data-testid="stood-down">
                                        Stood down{request.stoodDownReason ? ` · ${request.stoodDownReason}` : '.'}
                                    </p>
                                )}
                                {completed && request.rated && typeof request.clientRating === 'number' && request.clientRating > 0 && (
                                    <div className="flex flex-col gap-1.5" data-testid="you-rated">
                                        <p className="text-[12.5px] text-mute inline-flex items-center gap-2">
                                            You rated this <Stars rating={request.clientRating} />
                                        </p>
                                        {/* Their own words with their rating: the server hands them to the
                                               request's own client alone.  */}
                                        {request.clientFeedback && (
                                            <blockquote className="font-serif text-[15px] leading-[1.5] text-ink-2 whitespace-pre-wrap" data-testid="your-feedback">
                                                &ldquo;{request.clientFeedback}&rdquo;
                                            </blockquote>
                                        )}
                                    </div>
                                )}
                                <ClientStops request={request} tone={tone} prefs={fmt.prefs} />
                            </section>

                            {/* The rating ask: the home's card, on the job it is about. */}
                            {canRate && (
                                <Panel as="section" padding="sm" aria-label="Rate this job">
                                    <div className="flex items-center gap-[11px]">
                                        <i className="fa-solid fa-star text-[13px] text-accent" aria-hidden="true" />
                                        <MonoLabel as="h2" size="sm" tone="accent" className="flex-1 min-w-0">RATE THIS JOB</MonoLabel>
                                        <button
                                            type="button"
                                            onClick={() => { void dismiss(); }}
                                            disabled={busy !== null}
                                            aria-label="Dismiss"
                                            title="Dismiss"
                                            className="flex-none size-7 rounded-md text-dim hover:text-ink hover:bg-ghost transition-colors disabled:opacity-50"
                                        >
                                            <i className="fa-solid fa-xmark text-[12px]" aria-hidden="true" />
                                        </button>
                                    </div>
                                    {/* "standing" here is the org's, by name. */}
                                    <p className="mt-3 text-[12.5px] leading-[1.6] text-mute text-pretty">
                                        Ratings decide an org’s standing in the public directory.
                                    </p>
                                    <ActionButton className="mt-3 w-full" onClick={() => openRateRequestModal(request)} disabled={busy !== null}>
                                        Leave a rating
                                    </ActionButton>
                                    <p className="mt-3 text-[12px] leading-[1.5] text-dim text-pretty">Asked once. Dismiss it and it will not come back for this job.</p>
                                </Panel>
                            )}

                            {/* The conversation: oldest first, movements as quiet lines, words in bubbles, the reply box at the foot. */}
                            <Panel as="section" padding="none" aria-label={`Between you and ${orgName}`} data-testid="conversation">
                                <div className="px-5 py-[14px] border-b border-line-2">
                                    <Heading
                                        icon="fa-comments"
                                        trailing={<MonoLabel size="xs" tone="dim" className="tabular-nums" data-testid="update-count">{plural(entries.length, 'update', 'updates')}</MonoLabel>}
                                    >
                                        Between you and {orgName}
                                    </Heading>
                                </div>
                                <div className="px-4 py-5 md:px-6">
                                    {entries.length === 0 ? (
                                        <p className="text-center text-note text-dim">Nothing has moved yet.</p>
                                    ) : (
                                        <ol className="flex flex-col gap-4" aria-label="Updates">
                                            {entries.map((e) => {
                                                const a = avatarFor(e);
                                                const sending = e === pendingNote;
                                                const isWords = e.verb === 'said' || e.verb === 'said to you';
                                                return (
                                                    <li key={e.key} className="flex flex-col gap-3" data-testid="thread-entry" data-kind={isWords ? 'words' : 'movement'}>
                                                        {!isWords && <Movement entry={e} at={clock(e.at, fmt.prefs)} orgIcon={e.who === orgName ? (brandingConfig.iconUrl?.trim() ?? '') : null} />}
                                                        {e.note && (
                                                            <Bubble
                                                                entry={e}
                                                                stamp={`${clock(e.at, fmt.prefs)} · ${when.get(e.key) ?? ''}`}
                                                                avatarUrl={a.url}
                                                                avatarName={a.name}
                                                                sending={sending}
                                                            />
                                                        )}
                                                    </li>
                                                );
                                            })}
                                        </ol>
                                    )}
                                </div>
                                {canSay && (
                                    <Composer
                                        key={request.id}
                                        avatarUrl={currentUser.avatarUrl || undefined}
                                        name={currentUser.name}
                                        send={sendNote}
                                        onRefusedAfterClose={(words) => addToast('The note was not sent', null, '', { variant: 'error', description: words })}
                                    />
                                )}
                            </Panel>

                            <section aria-label="What is not here" className="flex items-center justify-center gap-2 px-2 text-center">
                                <i className="fa-solid fa-lock text-[11px] text-dim shrink-0" aria-hidden="true" />
                                <p className="text-note text-mute text-pretty">You see what moves your job along and anything said to you.</p>
                            </section>
                        </div>

                        {/* The rail follows you down. */}
                        <div className="flex flex-col gap-4 lg:sticky lg:top-8">
                            <Panel as="section" padding="none" aria-label="What you asked for">
                                <div className="px-[17px] py-[13px] border-b border-line-2">
                                    <Heading icon="fa-truck-ramp-box">WHAT YOU ASKED FOR</Heading>
                                </div>
                                <div className="px-[17px] py-4 flex flex-col gap-3">
                                    <p className="whitespace-pre-wrap text-[13.5px] leading-[1.7] text-ink text-pretty" data-testid="verbatim">{request.description}</p>
                                    <p className="text-[12px] leading-[1.5] text-dim" data-testid="sent-line">
                                        Sent {formatDateFull(request.createdAt, fmt.prefs)} · {request.serviceType} · {request.location}
                                    </p>
                                </div>
                            </Panel>

                            {canStandDown && (
                                <Panel as="section" padding="none" aria-label="If this is no longer needed">
                                    <div className="px-[17px] py-[15px] flex flex-col gap-2.5">
                                        <MonoLabel as="h2" size="sm" tone="accent">IF THIS IS NO LONGER NEEDED</MonoLabel>
                                        <p className="text-[12.5px] leading-[1.6] text-mute text-pretty">
                                            Stand it down and the crew turns around. This will cancel and close your request.
                                        </p>
                                        <ActionButton
                                            variant="ghost"
                                            className="w-full font-mono uppercase tracking-[0.1em]"
                                            onClick={() => { void standDown(); }}
                                            loading={busy === 'cancel'}
                                            disabled={busy === 'dismiss'}
                                        >
                                            I no longer need this
                                        </ActionButton>
                                    </div>
                                </Panel>
                            )}

                            <ClientHelpCard answers={THREAD_HELP} />
                        </div>
                    </div>
                </PageBody>
            </div>
        </div>
    );
};

export default ClientThreadView;
