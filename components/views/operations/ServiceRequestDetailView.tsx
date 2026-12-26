import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNow } from '../../shared/ui/surface/useNow';
import {
    ServiceRequestStatus,
    OperationStatus,
    HydratedServiceRequest,
    HydratedOperation,
    ThreatLevel,
    type ClientHistory,
    type RequestRiskVerdict,
    type User,
} from '../../../types';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useRequests } from '../../../contexts/RequestsContext';
import { useOperations } from '../../../contexts/OperationsContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useNotification } from '../../../contexts/NotificationContext';
import { usePersistentNotifications } from '../../../contexts/PersistentNotificationsContext';
import apiService from '../../../services/apiService';
import { holdsRequestBoardPerm } from '../../../lib/db/requestScope';
import {
    ACTIVE_REQUEST_STATUSES,
    CLIENT_CANCELLABLE,
    COMPLETED_STATUSES,
    STAND_DOWN_REASON_MAX,
    STOOD_DOWN_STATUSES,
    allowedTransitions,
    isOverPickup,
    isTerminalStatus,
    ladderStop,
    lastMovementEntry,
    litStops,
    needsReason,
    pickupLabel,
    queuedReasonLabel,
    requestDoorLabel,
    requestWord,
    isActiveStatus,
    type LadderStop,
} from '../../../lib/requestStates';
import { reputationBand, bandTone, hasReputation, REPUTATION_MAX, type BandTone } from '../../../lib/reputation';
import { resolveStatus } from '../../../lib/statusVocabulary';
import {
    ActionButton,
    Chip,
    Field,
    MemberAvatar,
    MemberPeek,
    Modal,
    MonoLabel,
    PageBar,
    Panel,
    Select,
    StatusChip,
    Switch,
    TextArea,
    Fact,
    type FactTone,
} from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { usePendingAct } from '../../shared/ui/surface/usePendingAct';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';
import MissionLogTimeline, { MissionLogEntry } from './requests/MissionLogTimeline';
import { noteIsServed, notePress, type NotePress } from '../../../lib/notePress';
import RequestCautionRail from './requests/RequestCautionRail';
import RespondersByCallsign from './requests/RespondersByCallsign';
import CrewInPlace from './requests/CrewInPlace';
import { viewerIsRequester } from './requests/requestCautionModel';
import { takeHandedRequest } from './addressRead';
import { useMinWidth } from '../fleet/useMinWidth';
import { clientShownLabel, formatDateFull, timeAgo, threatTone, urgencyTone, type ReadingTone } from './requests/requestStyles';
import { commandKeyWords } from '../../../lib/readerKeys';
import { dialogIntent, type DialogKey } from '../../../lib/screenPreload';
import PageBody from '../../shared/ui/surface/PageBody';
import { REQUEST_FEE_DESK_WORDS } from './requestFeeWords';

/**
 * Canvas 3b — one request, two columns and a rail that follows you down. CONTENT AREA ONLY: the shell header names the
 * view, so the top line here is the canvas's crumb — "Service requests › Medical evac · Daymar · REF · the pickup chip" —
 * never a second header row. Everything rendered reads the substrate: the words come from `requestWord`, the rail from
 * `ladderStop` / `litStops`, the stand-down menu from `allowedTransitions`, the band from `lib/reputation`. What the
 * client wrote is printed verbatim and never trimmed; the client's history with the org is the SERVER's count for board
 * viewers, and the caution check the server's verdict for an intel:view holder, both off one detail read per open (their
 * counts are the rows this board holds); the rail is drawn only when the server sent a verdict, and a check that did not
 * run is said in one line rather than passed off as a clean answer; the mission log is whatever the server let this
 * viewer have. Hosted by the dashboard route; the dispatch console navigates to it (the record is addressable), and its
 * first crumb and Esc go back to the page it was opened from (`backLabel`, dispatch-3), else to the list.
 */

interface ServiceRequestDetailViewProps {
    request: HydratedServiceRequest;
    onBack: () => void;
    /** The first crumb's words when the record was opened from a page other than the list ("Dispatch", "Home"); else the list's. */
    backLabel?: string | null;
    /** The member `backLabel` names (a client), marked as a name in a report's picture. */
    backMemberId?: number | null;
    openCompleteModal: (req: HydratedServiceRequest) => void;
    openRateRequestModal: (req: HydratedServiceRequest) => void;
    openAddResponderModal: (req: HydratedServiceRequest) => void;
    openUpdateStatusModal: (req: HydratedServiceRequest) => void;
    openTriageModal: (req: HydratedServiceRequest) => void;
    openDispatchModal: (req: HydratedServiceRequest) => void;
    /** A request dialog has been asked for (its flag is up), drawn yet or not: one asked for cold draws nothing until its code lands. */
    dialogAsked?: boolean;
    /** Lowers every request dialog's flag, so leaving the record leaves nothing to open over the list. */
    closeDialogs?: () => void;
}

/** The pickup clock and the relative times tick together, once per half-minute (react-hooks/purity: no Date.now() in render). */
const TICK_MS = 30_000;

/** Anything modal that is up: a native <dialog> (every kit Modal: StandDownModal, the confirm, Responders) or a modal role=dialog layer (the EAM takeover, a bottom sheet). */
const OPEN_DIALOG = 'dialog[open], [role="dialog"][aria-modal="true"]';

/**
 * The rail's status dot pulses while a crew is moving — the same pulse the client's thread
 * puts on COMING, on the kit's own dot hook. The kit reserves `live` for the word Live, so
 * the class is set here for the one request word that is live-right-now.
 */
const EN_ROUTE_PULSE = '[&>span:first-child]:animate-pulse-live';

/** So it is a text tone mapped from the reputation module's, the same map the client's own card uses. */
// The band's hue (lib/reputation.ts bandTone): POOR risk · NEUTRAL info · GOOD/TRUSTED ok · NEW neutral — never the org accent.
const BAND_TEXT: Record<BandTone, string> = { risk: 'text-risk', neutral: 'text-mute', ok: 'text-ok', info: 'text-info' };
const BAND_RING: Record<BandTone, string> = { risk: 'border-risk/40', neutral: 'border-line-strong', ok: 'border-ok/40', info: 'border-info/40' };

const STAND_DOWN_GLOSS: Partial<Record<ServiceRequestStatus, string>> = {
    [ServiceRequestStatus.Cancelled]: 'Cancelled · stood down before a crew moved',
    [ServiceRequestStatus.Refused]: 'Refused · the org declines this one',
    [ServiceRequestStatus.Aborted]: 'Aborted · the crew turns around',
};

const LADDER: readonly { stop: LadderStop; label: string }[] = [
    { stop: 'filed', label: 'FILED' },
    { stop: 'triaged', label: 'TRIAGED' },
    { stop: 'en_route', label: 'EN ROUTE' },
    { stop: 'closed', label: 'CLOSED' },
];

const shortRef = (id: string): string => id.split('-')[1]?.toUpperCase() ?? id.slice(0, 8).toUpperCase();

/** "CLIENT SINCE March 2026" — a month is the same month in every zone worth a label. */
const monthYear = (iso: string | undefined): string | null => {
    if (!iso) return null;
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return null;
    return new Date(t).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
};

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** One of the rail’s ghost-row actions; `danger` is the destructive outline (Cancel, Delete). */
interface RailAction {
    key: string;
    label: string;
    onClick: () => void;
    danger?: boolean;
    loading?: boolean;
    /** The dialog it opens, whose code starts when it is about to be pressed. */
    dialog?: DialogKey;
}


/**
 * The status card wears its word’s hue as a wash (the canvas’s EN ROUTE card in blue). The
 * tone is the registry’s for the word; an over-pickup outranks it and paints the card risk.
 */
const RAIL_SKIN: Record<ReadingTone, string> = {
    ok: 'border-ok/30 bg-linear-150 from-ok/10 to-panel to-60%',
    warn: 'border-warn/30 bg-linear-150 from-warn/10 to-panel to-60%',
    risk: 'border-risk/30 bg-linear-150 from-risk/10 to-panel to-60%',
    alert: 'border-alert/30 bg-linear-150 from-alert/10 to-panel to-60%',
    info: 'border-info/30 bg-linear-150 from-info/10 to-panel to-60%',
    neutral: 'border-line bg-panel',
};
const railTone = (word: string, over: boolean): ReadingTone => {
    if (over) return 'risk';
    const tone = resolveStatus(word).tone;
    return tone === 'accent' ? 'neutral' : tone;
};

/* ── Small pieces ─────────────────────────────────────────────────────────── */

/** A card's header row: a glyph, the eyebrow, and a right-hand mono note — the one shape every 3b card opens with. */
const CardHead: React.FC<{ icon: string; iconClass?: string; title: string; trailing?: React.ReactNode; dividerClass?: string }> = ({ icon, iconClass = 'text-accent', title, trailing, dividerClass = 'border-line-2' }) => (
    <div className={cx('flex flex-wrap items-center gap-x-[11px] gap-y-1 border-b px-5 py-[13px]', dividerClass)}>
        <i className={cx('fa-solid text-[11px]', icon, iconClass)} aria-hidden />
        <h3 className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-accent">{title}</h3>
        <div className="flex-1" />
        {trailing}
    </div>
);

/** A reading's hue on the FACTS strip's kit Fact (a neutral reading is the figure's ink). */
const READING_FACT: Record<ReadingTone, FactTone> = { ok: 'ok', warn: 'warn', risk: 'risk', alert: 'alert', info: 'info', neutral: 'ink' };

/** The "stated at filing" mono tag under the client's words. */
const Tag: React.FC<{ icon: string; children: React.ReactNode; className?: string }> = ({ icon, children, className }) => (
    <span className={cx('inline-flex items-center gap-[7px] rounded-md border border-line px-[9px] py-[7px] font-mono text-[10.5px] uppercase tracking-[0.08em] text-dim', className)}>
        <i className={cx('fa-solid text-[9px]', icon)} aria-hidden />
        {children}
    </span>
);

/** The kit's face (the picture, or the kit's initials on the well), ringed. */
const Avatar: React.FC<{ name: string; url?: string; ring: string; size: 'sm' | 'md' }> = ({ name, url, ring, size }) => (
    <MemberAvatar
        person={{ name: name.replace(/^@/, '').replace(/[_.-]+/g, ' '), avatarUrl: url }}
        size={size === 'md' ? 44 : 28}
        className={cx('border-2', ring)}
    />
);

/**
 * The four stops. The current one is `ladderStop(status)`; the lit ones are the stops the row
 * actually passed (`litStops`) — a request stood down from FILED lights FILED and CLOSED,
 * never EN ROUTE. QUEUED sits under FILED while the row carries a reason. The bars: passed in
 * ok, the current one in the org's accent (the canvas paints it in the status word's hue —
 * the accent is the recorded deviation, so the rail's one accent is the stop you are at), and
 * the rest unlit on the same token the client's thread strip uses.
 */
const Ladder: React.FC<{ request: HydratedServiceRequest; queued: boolean }> = ({ request, queued }) => {
    const current = ladderStop(request.status);
    const passed = useMemo(() => new Set(litStops(request)), [request]);
    return (
        <ol className="mt-[15px] grid grid-cols-4 gap-1" aria-label="Ladder">
            {LADDER.map((s) => {
                const lit = passed.has(s.stop);
                const here = s.stop === current;
                return (
                    <li
                        key={s.stop}
                        aria-current={here ? 'step' : undefined}
                        data-lit={lit ? '' : undefined}
                        className="flex min-w-0 flex-col items-center gap-2.5 text-center"
                    >
                        <span aria-hidden className={cx('h-1 w-full rounded-full', here ? 'bg-accent' : lit ? 'bg-ok' : 'bg-line')} data-testid="ladder-bar" />
                        <MonoLabel size="xs" tone={here ? 'ink' : lit ? 'mute' : 'faint'}>{s.label}</MonoLabel>
                        {s.stop === 'filed' && queued && <MonoLabel size="xs" tone="warn">QUEUED</MonoLabel>}
                    </li>
                );
            })}
        </ol>
    );
};

/** RATED YOU: the mean to one decimal, or the canvas's dash when the client has rated nothing. */
const ratedYouLabel = (mean: number | null): string => (mean === null ? '·' : mean.toFixed(1));

/**
 * The client, as the ORG sees them (canvas 3b's CLIENT card). The band is the org's read of
 * the client — the queue hides it for the owner and so does this card; a client opening
 * their own request gets their handle and their own counts, never a reading about
 * themselves. The score, the track and its three words are the same readout the client's own
 * card draws (ReputationCard), on the same scale. The three counts are `ClientHistory`
 * (types.ts): the server's tally over every request the org holds for this client, or the
 * board's interim while that read is on its way. NO-SHOWS and OWED are the canvas's two
 * other cells; nothing records either yet, so they are absent, not zero.
 */
const ClientCard: React.FC<{ request: HydratedServiceRequest; history: ClientHistory; isOwner: boolean }> = ({ request, history, isOwner }) => {
    const client = request.client;
    // The linked account speaks for itself: a deleted one reads "Former member N", never the handle typed at filing.
    const shownHandle = clientShownLabel(request);
    const since = monthYear(client?.createdAt);
    // The server sends the score only for a filer on the Client role: a member who filed has
    // none, and gets no band, ring or "your history with them".
    const showBand = !!client && !isOwner && hasReputation(client.reputation);
    const band = reputationBand(client?.reputation, history.hasHistory);
    const tone = bandTone(band);
    const score = typeof client?.reputation === 'number' && Number.isFinite(client.reputation)
        ? Math.min(Math.max(Math.round(client.reputation), 0), REPUTATION_MAX)
        : 0;
    // No score until there is history: the words say so where the figure would be.
    const shown = band === 'NEW' ? null : String(score);
    const cells: { label: string; value: string | number; tone?: string }[] = [
        { label: 'REQUESTS', value: history.requests },
        { label: 'COMPLETED', value: history.completed, tone: history.completed > 0 ? 'text-ok' : undefined },
        { label: 'RATED YOU', value: ratedYouLabel(history.ratedYou) },
    ];
    return (
        <Panel as="section" padding="none" aria-label="Client" data-testid="client-card">
            <CardHead
                icon="fa-user"
                title="Client"
                trailing={showBand ? <MonoLabel size="xs" tone="dim">YOUR HISTORY WITH THEM</MonoLabel> : undefined}
            />
            <div className="flex flex-wrap items-center gap-x-[26px] gap-y-4 px-5 py-[18px]">
                <div className="flex min-w-0 items-center gap-[13px]">
                    {/* A member who filed peeks as the roster's chip does; a Client, or an account since deleted, is the face alone. */}
                    <MemberPeek userId={request.clientId}>
                        <Avatar name={shownHandle} url={client?.avatarUrl || undefined} ring={showBand ? BAND_RING[tone] : 'border-line'} size="md" />
                    </MemberPeek>
                    <div className="min-w-0">
                        <p className="truncate font-mono text-[15px] font-semibold text-ink">{shownHandle}</p>
                        {since && <MonoLabel as="p" size="sm" tone="dim" className="mt-2">CLIENT SINCE {since}</MonoLabel>}
                    </div>
                </div>
                {showBand && (
                    <>
                        <div className="hidden h-[46px] w-px bg-line sm:block" aria-hidden />
                        <div className="flex min-w-[210px] flex-col gap-2.5" data-testid="reputation-band">
                            <MonoLabel size="xs" tone="dim">REPUTATION · WITH THIS ORG</MonoLabel>
                            <p className="flex items-end gap-2.5">
                                {shown === null ? (
                                    <span className={cx('font-mono text-[15px] font-bold leading-[26px]', BAND_TEXT[tone])}>No score yet</span>
                                ) : (
                                    <span className={cx('font-mono text-[26px] font-bold leading-none tabular-nums', BAND_TEXT[tone])}>{shown}</span>
                                )}
                                {/* A real space between the two spans: the flex row ignores it, a screen reader and a text copy keep it. */}
                                {' '}
                                <span className="pb-1 font-mono text-[11px] leading-none text-dim">{shown === null ? `· ${band}` : `/ ${REPUTATION_MAX} · ${band}`}</span>
                            </p>
                            <div
                                role="meter"
                                aria-label="Reputation"
                                aria-valuemin={0}
                                aria-valuemax={REPUTATION_MAX}
                                aria-valuenow={band === 'NEW' ? 0 : score}
                                aria-valuetext={shown === null ? `No score yet · ${band}` : `${shown} / ${REPUTATION_MAX} · ${band}`}
                                className="relative h-[7px] rounded-full bg-linear-to-r from-alert via-trace to-ok"
                            >
                                {/* The marker sits at the score; a NEW client has no position yet, so no marker. */}
                                {band !== 'NEW' && (
                                    <span aria-hidden className="absolute -top-1 h-[15px] w-1 -translate-x-1/2 rounded-[2px] bg-ink" style={{ left: `${score}%` }} data-testid="reputation-marker" />
                                )}
                            </div>
                            <div className="flex justify-between">
                                <MonoLabel size="xs" tone="dim">POOR</MonoLabel>
                                <MonoLabel size="xs" tone="dim">NEUTRAL</MonoLabel>
                                <MonoLabel size="xs" tone="dim">TRUSTED</MonoLabel>
                            </div>
                        </div>
                    </>
                )}
                <div className="hidden h-[46px] w-px bg-line sm:block" aria-hidden />
                <div className="flex min-w-0 flex-1 flex-wrap items-start gap-6">
                    {cells.map((c) => (
                        <div key={c.label}>
                            <div className={cx('font-mono text-[17px] font-bold leading-none tabular-nums', c.tone ?? 'text-ink')}>{c.value}</div>
                            <MonoLabel as="div" size="xs" tone="dim" className="mt-2">{c.label}</MonoLabel>
                        </div>
                    ))}
                </div>
            </div>
            {showBand && (
                <p className="border-t border-line-2 bg-ground px-5 py-[13px] text-[12px] leading-[1.6] text-dim text-pretty">
                    Displays this client’s history with this organisation alone.
                </p>
            )}
        </Panel>
    );
};

/**
 * The client's own words, exactly as they arrived: whitespace kept, nothing trimmed, nothing
 * paraphrased (3d: "never edit what the client wrote"). The party line is theirs too. The
 * canvas's typed tags (oxygen, beacon) are facts the row does not carry; the party's handles
 * and the standing "stated at filing, not now" caveat are what it does.
 */
const VerbatimCard: React.FC<{ request: HydratedServiceRequest }> = ({ request }) => (
    <Panel as="section" padding="none" aria-label="What the client said">
        <CardHead icon="fa-quote-left" title="What the client said" trailing={<MonoLabel size="xs" tone="dim">VERBATIM</MonoLabel>} />
        <div className="px-5 py-[18px]">
            <p className="whitespace-pre-wrap text-[15px] leading-[1.75] text-ink text-pretty" data-testid="verbatim">{request.description}</p>
            {request.partyInfo && (
                <p className="mt-3 whitespace-pre-wrap text-[13px] leading-relaxed text-mute">{request.partyInfo}</p>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
                {(request.secondaryClientHandles ?? []).map((h) => (
                    <Tag key={h} icon="fa-user" className="normal-case">@{h}</Tag>
                ))}
            </div>
        </div>
    </Panel>
);

/** Who the viewer writes to the log as: a request:update holder, a responder or the lead, or the member who asked for it. */
type NoteDoor = 'staff' | 'crew' | 'requester';
const NOTE_ACTION: Record<NoteDoor, string> = { staff: 'request:add_note', crew: 'request:crew_note', requester: 'request:client_note' };
/** The server's own bound on a requester's note (lib/db/requests.ts CLIENT_NOTE_MAX). */
const OWN_NOTE_MAX = 1000;

/**
 * The composer, the log's footer: one entry, ⌘↵ to send (a plain Enter is a newline — the
 * placeholder promises the chord and a log entry is allowed more than one line), and a switch
 * that decides whether the client's thread gets it. Posting is the act, and the entry shows at
 * once: `send` paints it into the log as Sending and the box clears. A refused entry leaves the
 * log, comes back to the box with the server's words under it, and nothing escapes as an
 * unhandled rejection. One refused after the viewer has left the record has no box to come back
 * to: `onRefusedAfterClose` says it (a toast). The box is never disabled while sending — a
 * disabled control drops keyboard focus to the document — it is read-only and busy, and keeps
 * focus so the next entry can be typed without a Tab.
 */
const Composer: React.FC<{
    viewer: User;
    send: (note: string, toClient: boolean) => Promise<string | null>;
    onRefusedAfterClose: (words: string) => void;
    /**
     * Who is writing. 'staff' and 'crew' choose whether the client gets the entry; 'requester' is a member writing on their own
     * request (`request:client_note`): the crew reads it and it is theirs to read too, so there is nothing to choose.
     */
    door: NoteDoor;
    /** A crew member who does not work the board is never sent an internal note back, so the switch says so. */
    internalUnseen?: boolean;
}> = ({ viewer, send, onRefusedAfterClose, door, internalUnseen = false }) => {
    const mine = door === 'requester';
    const boxRef = useRef<HTMLTextAreaElement>(null);
    const [note, setNote] = useState('');
    const [toClient, setToClient] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const handleSubmit = async () => {
        const trimmed = note.trim();
        if (!trimmed || submitting) return;
        setSubmitting(true);
        setRefusal(null);
        const wasToClient = toClient;
        // Painted in the log on the press, so the words leave the box at once.
        setNote('');
        setToClient(false);
        boxRef.current?.focus();
        const words = await send(trimmed, wasToClient);
        if (words !== null && !mountedRef.current) {
            onRefusedAfterClose(words);
            return;
        }
        if (words !== null) {
            setNote(trimmed);
            setToClient(wasToClient);
            setRefusal(words);
        }
        setSubmitting(false);
    };

    const handleKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        // The Enter that confirms an IME composition is the composer's, not ours.
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void handleSubmit();
        }
    };

    return (
        <div className="flex flex-col gap-3 border-t border-line-2 bg-chrome px-5 py-3.5">
            <div className="flex items-start gap-3">
                <Avatar name={viewer.name} url={viewer.avatarUrl || undefined} ring="border-transparent" size="sm" />
                <TextArea
                    ref={boxRef}
                    aria-label={mine ? 'Tell the crew' : 'Mission log entry'}
                    maxLength={mine ? OWN_NOTE_MAX : undefined}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    onKeyDown={handleKey}
                    rows={1}
                    placeholder={`${mine ? 'Tell the crew something…' : 'Add a mission log entry…'} ${commandKeyWords('Enter')} to send`}
                    readOnly={submitting}
                    aria-busy={submitting || undefined}
                    className="flex-1"
                    style={{ minHeight: 44 }}
                />
                <ActionButton variant="ghost" size="md" className="shrink-0 font-mono uppercase tracking-[0.12em]" onClick={() => { void handleSubmit(); }} disabled={!note.trim()} loading={submitting}>
                    {mine ? 'Send' : 'Log entry'}
                </ActionButton>
            </div>
            {mine ? (
                <p className="text-[12px] text-mute" data-testid="own-note-hint">The crew reads this.</p>
            ) : (
                <Switch
                    label="Visible to the client"
                    hint={internalUnseen ? 'Off: an internal note for dispatch. It will not show in this log for you.' : 'Off: an internal note the client never receives.'}
                    consequence={toClient ? 'The client reads this entry in their thread.' : undefined}
                    checked={toClient}
                    onChange={setToClient}
                    disabled={submitting}
                />
            )}
            {refusal && <p role="alert" className="text-[12px] text-risk" data-testid="entry-refusal">{refusal}</p>}
        </div>
    );
};

/**
 * A stand-down needs a reason the client reads, so there is no path that submits without
 * one — the Field is required, the platform blocks an empty submit, and the handler refuses
 * again for a whitespace reason. The outcomes offered are exactly the stand-down moves
 * `allowedTransitions` permits from here.
 */
export const StandDownModal: React.FC<{
    request: HydratedServiceRequest;
    onClose: () => void;
    onSubmit: (next: ServiceRequestStatus, reason: string) => Promise<void>;
    /** Limit the outcomes to these (the caution rail's Refuse offers Refused alone). */
    only?: readonly ServiceRequestStatus[];
}> = ({ request, onClose, onSubmit, only }) => {
    const options = useMemo(
        () => allowedTransitions(request.status).filter((s) => needsReason(s) && (!only || only.includes(s))),
        [request.status, only],
    );
    const discardQuestion = useDiscardQuestion();
    const [openedNext] = useState<ServiceRequestStatus>(options[0] ?? ServiceRequestStatus.Cancelled);
    const [next, setNext] = useState<ServiceRequestStatus>(openedNext);
    const [reason, setReason] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const submit = async () => {
        const trimmed = reason.trim();
        if (!trimmed) {
            setError('A stand-down needs a reason. The client reads it.');
            return;
        }
        setBusy(true);
        try {
            await onSubmit(next, trimmed);
            onClose();
        } catch (e) {
            setError(e instanceof Error ? e.message : 'The request was not stood down. Try again.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            tone="warn"
            eyebrow="The client reads the reason"
            title="Stand this request down"
            dirty={next !== openedNext || reason !== ''}
            confirmDiscard={discardQuestion}
            consequence="The client can see the reason."
            onSubmit={() => { void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Keep it open</ActionButton>
                    <ActionButton variant="danger" type="submit" loading={busy}>Stand down</ActionButton>
                </>
            )}
        >
            <div className="space-y-4">
                <Field label="Outcome">
                    <Select value={next} onChange={(e) => setNext(e.target.value as ServiceRequestStatus)}>
                        {options.map((o) => <option key={o} value={o}>{STAND_DOWN_GLOSS[o] ?? o}</option>)}
                    </Select>
                </Field>
                <Field
                    label="Reason"
                    required
                    error={error}
                    hint={`${reason.length} / ${STAND_DOWN_REASON_MAX}. Shown to the client.`}
                >
                    <TextArea
                        value={reason}
                        maxLength={STAND_DOWN_REASON_MAX}
                        onChange={(e) => { setReason(e.target.value); if (error) setError(null); }}
                        placeholder="Why the org is standing this down"
                    />
                </Field>
            </div>
        </Modal>
    );
};

/**
 * An operation this org hosts. The operations slice is the org's own PLUS every joint op it
 * was invited to (lib/db/ops.ts getOperations); an invited org appears in the op's allied
 * list and is never its host. No host id rides the hydrated op, so this is the honest test.
 */
function isHostedOperation(op: Pick<HydratedOperation, 'isJoint' | 'alliedOrgs'>, viewerOrgId: string | undefined): boolean {
    if (!op.isJoint) return true;
    if (!viewerOrgId) return false;
    return !(op.alliedOrgs ?? []).some((a) => a.organizationId === viewerOrgId);
}

/**
 * The ask card. The viewer holds an OPEN `crew_ask` on THIS request: one action row on their
 * own spine (source request/<id>, kind action, unresolved — the inbox is self-scoped, so a row
 * here is theirs by construction), and the rail leads with the answer. Join goes through
 * `joinRequest` (the server finds the open ask; a self-join with no ask is refused there), "Not
 * this time" through `declineAsk`. Either way the row resolves server-side, the inbox is
 * re-read, and the card is gone at once — `answeredId` hides THAT ask before the refetch lands,
 * and a later ask (a new row id) shows again. A refusal is the view's toast and the card stays,
 * so the answer can be tried again. Nothing else in the detail changes.
 */
const AskCard: React.FC<{ requestId: string; active: boolean; onFail: (title: string, e: unknown) => void }> = ({ requestId, active, onFail }) => {
    const { notifications, refresh } = usePersistentNotifications();
    const { joinRequest, declineAsk } = useRequests();
    const [busy, setBusy] = useState<'join' | 'decline' | null>(null);
    const [answeredId, setAnsweredId] = useState<number | null>(null);

    const ask = notifications.find((n) => n.kind === 'action' && !n.resolvedAt && n.source === 'request' && n.sourceId === requestId && n.type === 'crew_ask');
    // A closed request owes nobody a crew: the server withdraws every open ask on the close, and
    // a Join it still met would only refuse — so the card never draws on a closed row.
    if (!ask || ask.id === answeredId || !active) return null;

    const answer = async (which: 'join' | 'decline') => {
        if (busy) return;
        setBusy(which);
        try {
            await (which === 'join' ? joinRequest(requestId) : declineAsk(requestId));
            setAnsweredId(ask.id);
            await refresh();
        } catch (e) {
            onFail(which === 'join' ? 'You did not join the crew' : 'The ask was not declined', e);
        } finally {
            setBusy(null);
        }
    };

    const sending = busy !== null;
    return (
        <Panel as="section" tone="accent" padding="sm" aria-label="Asked to crew" data-testid="ask-card">
            <MonoLabel as="div" size="xs" tone="accent">ASKED TO CREW</MonoLabel>
            <p className="mt-1.5 text-[12.5px] leading-[1.5] text-ink-2 text-pretty">A dispatcher asked you to join this crew.</p>
            <div className="mt-3 flex flex-wrap gap-2" aria-busy={sending || undefined}>
                <ActionButton size="sm" loading={busy === 'join'} disabled={busy === 'decline'} aria-busy={sending || undefined} onClick={() => { void answer('join'); }}>Join</ActionButton>
                <ActionButton size="sm" variant="ghost" loading={busy === 'decline'} disabled={busy === 'join'} aria-busy={sending || undefined} onClick={() => { void answer('decline'); }}>Not this time</ActionButton>
            </div>
        </Panel>
    );
};

/**
 * A request attaches to an operation — a link, never a copy (the canvas's LINKED card: the
 * explainer, the operation row, ATTACH TO OPERATION). Only what the viewer's own operations
 * slice holds is ever named here.
 */
const LinkedOperation: React.FC<{
    request: HydratedServiceRequest;
    operations: HydratedOperation[];
    viewerOrgId: string | undefined;
    canUpdate: boolean;
    busy: boolean;
    onAttach: (operationId: string | null) => void;
    onOpen: (op: HydratedOperation) => void;
}> = ({ request, operations, viewerOrgId, canUpdate, busy, onAttach, onOpen }) => {
    const [pick, setPick] = useState('');
    const linked = request.operationId ? operations.find((o) => o.id === request.operationId) : undefined;
    // Only operations THIS org hosts: the slice also carries joint operations another org
    // invited us to, and the server refuses those as cross-org (attachOperation is a strict
    // host-org assert) — an option the picker offered would end in a security denial.
    const attachable = useMemo(
        () => operations.filter((o) => o.status !== OperationStatus.Concluded && isHostedOperation(o, viewerOrgId)),
        [operations, viewerOrgId],
    );

    // The op is outside what this viewer can see (or the slice is not loaded): nothing, not a placeholder.
    if (request.operationId && !linked) return null;
    if (!request.operationId && (!canUpdate || attachable.length === 0)) return null;

    return (
        <Panel as="section" padding="none" aria-label={linked ? 'Linked operation' : 'Link an operation'}>
            <div className="flex flex-col gap-[11px] px-[17px] py-[15px]">
                <div className="flex items-center gap-2.5">
                    <i className="fa-solid fa-link text-[11px] text-accent" aria-hidden />
                    <h3 className="flex-1 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-accent">Linked</h3>
                </div>
                {linked ? (
                    <>
                        <div className="flex items-center gap-2.5 rounded-lg border border-line bg-ground px-3 py-2.5">
                            <i className="fa-solid fa-crosshairs text-[11px] text-accent" aria-hidden />
                            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ink-2">{linked.name}</span>
                            <MonoLabel size="xs" tone="dim">{linked.status}</MonoLabel>
                        </div>
                        <div className="flex items-center gap-2">
                            <ActionButton variant="ghost" size="sm" className="flex-1 font-mono uppercase tracking-[0.1em]" onClick={() => onOpen(linked)}>Open operation</ActionButton>
                            {canUpdate && (
                                <ActionButton variant="ghost" size="sm" className="font-mono uppercase tracking-[0.1em]" onClick={() => onAttach(null)} disabled={busy}>Detach</ActionButton>
                            )}
                        </div>
                    </>
                ) : (
                    <>
                        <div className="relative">
                            <i className="fa-solid fa-crosshairs pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[11px] text-accent" aria-hidden />
                            <Select aria-label="Attach to operation" value={pick} onChange={(e) => setPick(e.target.value)} className="pl-8">
                                <option value="">Choose an operation…</option>
                                {attachable.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                            </Select>
                        </div>
                        <ActionButton variant="ghost" size="sm" className="w-full font-mono uppercase tracking-[0.1em]" disabled={!pick || busy} onClick={() => { onAttach(pick); setPick(''); }}>
                            Attach to operation
                        </ActionButton>
                    </>
                )}
            </div>
        </Panel>
    );
};

const Stars: React.FC<{ rating: number }> = ({ rating }) => (
    <span className="inline-flex items-center gap-0.5" aria-label={`${rating} of 5`}>
        {[1, 2, 3, 4, 5].map((star) => (
            <i key={star} className={cx('fa-solid fa-star text-[11px]', rating >= star ? 'text-warn' : 'text-line-strong')} aria-hidden />
        ))}
    </span>
);

/* ──────────────────────────────────────────────────────────────────────────── */

const ServiceRequestDetailView: React.FC<ServiceRequestDetailViewProps> = ({
    request: initialRequest,
    onBack: goBack,
    backLabel = null,
    backMemberId = null,
    openCompleteModal,
    openRateRequestModal,
    openAddResponderModal,
    openUpdateStatusModal,
    openTriageModal,
    openDispatchModal,
    dialogAsked = false,
    closeDialogs,
}) => {
    // Leaving the record (Back, Escape, a delete) lowers every request dialog's flag first: a dialog asked for while its
    // code was loading would otherwise open over the list when the code lands.
    const onBack = useCallback(() => {
        closeDialogs?.();
        goBack();
    }, [closeDialogs, goBack]);
    const { currentUser, hasPermission } = useAuth();
    const {
        hydratedServiceRequests,
        acceptRequest, refuseRequest, cancelRequest, startMission, deleteRequest,
        updateRequestStatus, attachOperation, addRequestNote, addCrewNote, addClientNote, settleRequest,
    } = useRequests();
    const fmt = useFormatDate();
    const { operations } = useOperations();
    const { viewOperationDetails } = useNavActions();
    const { confirm, addToast } = useNotification();
    const [loadingAction, setLoadingAction] = useState<string | null>(null);
    const [standDownOpen, setStandDownOpen] = useState(false);
    /** The caution rail's Refuse: the stand-down asks the client's words next, with the rail's reason held for the decision. */
    const [refuseReason, setRefuseReason] = useState<string | null>(null);
    const [showCheatsheet, setShowCheatsheet] = useState(false);

    // Always read the live row when the slice has it, so background refreshes flow in.
    const request = useMemo(() => {
        const live = hydratedServiceRequests.find((r) => r.id === initialRequest.id);
        return live ?? initialRequest;
    }, [hydratedServiceRequests, initialRequest]);

    const now = useNow(TICK_MS);

    const isBoardViewer = holdsRequestBoardPerm(currentUser ? { id: currentUser.id, permissions: currentUser.permissions } : null);
    const isClientOwner = currentUser?.id === request.clientId;

    // The client's history for board viewers, the rail's verdict (`riskVerdict`) for an
    // intel:view holder. The list row carries neither, so the detail fetches its own row ONCE per
    // open — one gated read of the record on screen serves both; once this request's answer is
    // held it is not asked again, whatever the row does (a realtime patch carries the keys, the
    // next list refresh drops them), and a row that arrives with everything this viewer wants
    // already on it is never asked for. An owner never asks and is never shown either: they are
    // readings about themselves (the server withholds them too; this is the mirror). A read that
    // REJECTED is recorded as such (`failed`) and told apart from an answer below, never folded
    // into it.
    const readsIntel = hasPermission('intel:view');
    // The verdict is withheld from the requester as the server reads them (`isRequester`): by id, or by their own handle on
    // a walk-in or member request, so a rejected read is never "did not run" to someone who was never to be told.
    const wantsVerdict = readsIntel && !isClientOwner && !viewerIsRequester(currentUser, request);
    const wantsHistory = isBoardViewer && !isClientOwner;
    const rowHasVerdict = request.riskVerdict !== undefined;
    const rowHasHistory = request.clientHistory !== undefined;
    const [fetched, setFetched] = useState<{ id: string; verdict: RequestRiskVerdict | null; history: ClientHistory | null; failed: boolean } | null>(null);
    useEffect(() => {
        const needed = (wantsVerdict && !rowHasVerdict) || (wantsHistory && !rowHasHistory);
        if (!needed || fetched?.id === request.id) return;
        let mounted = true;
        const id = request.id;
        // The address that opened this record (a push tap, a reload, Back) may have read it a moment ago (addressRead.ts): that is the answer.
        const handed = takeHandedRequest(id);
        (handed !== null ? Promise.resolve(handed) : apiService.getServiceRequest(id))
            .then((row: unknown) => {
                if (!mounted) return;
                const served = row && typeof row === 'object' ? (row as HydratedServiceRequest) : null;
                setFetched({ id, verdict: served?.riskVerdict ?? null, history: served?.clientHistory ?? null, failed: false });
            })
            .catch(() => { if (mounted) setFetched({ id, verdict: null, history: null, failed: true }); });
        return () => { mounted = false; };
    }, [request.id, rowHasVerdict, rowHasHistory, wantsVerdict, wantsHistory, fetched?.id]);
    const held = fetched?.id === request.id ? fetched : null;
    // The verdict the server sent this viewer, off the row or the read; none at all is "nothing to show" (the server's call).
    const verdict: RequestRiskVerdict | null = wantsVerdict ? (request.riskVerdict ?? held?.verdict ?? null) : null;
    // The check that did not run is not a clean answer: the server said so (`not_checked`), or the read itself rejected
    // with no verdict on the row. Said in one line; nothing at all is said for nothing to show.
    const cautionUnchecked = wantsVerdict && (verdict?.state === 'not_checked' || (!verdict && held?.failed === true));
    const checkedVerdict = verdict?.state === 'checked' ? verdict : null;

    const isLead = currentUser?.id === request.leadResponderId;
    const isActiveMission = request.status === ServiceRequestStatus.Accepted || request.status === ServiceRequestStatus.InProgress;
    const canViewFeedback = hasPermission('request:view:feedback');
    const word = requestWord(request);
    const queued = word === 'Queued';
    const stoodDown = STOOD_DOWN_STATUSES.includes(request.status);
    const terminal = isTerminalStatus(request.status);
    const reqShortId = shortRef(request.id);
    const clientHandle = (request.client?.rsiHandle || request.unregisteredClientRsiHandle || '').trim();

    // The band's history and the three counts are the SERVER's — every request the org holds
    // for this client, counted by getRequestDetail (`clientHistory`, board viewers only) —
    // off the row when a realtime patch carries it, else off the detail read above. Until
    // that lands, and for the owner (whose row never carries it), the rows this board
    // already holds stand in — the same person by id, or by handle for an unregistered one —
    // an interim lower bound the server's answer replaces, never the other way round: the
    // list window is capped, so on a busy board a returning client's older requests are not
    // in it, and the footer's claim to their whole history here is the server's to make.
    const history = useMemo<ClientHistory>(() => {
        const served = request.clientHistory ?? held?.history ?? null;
        if (served) return served;
        const handle = (request.unregisteredClientRsiHandle ?? '').trim().toLowerCase();
        const same = (r: HydratedServiceRequest) => request.clientId != null
            ? r.clientId === request.clientId
            : handle !== '' && (r.unregisteredClientRsiHandle ?? '').trim().toLowerCase() === handle;
        const loaded = hydratedServiceRequests.filter(same);
        const rows = loaded.some((r) => r.id === request.id) ? loaded : [request, ...loaded];
        const ratings = rows.map((r) => r.clientRating).filter((n): n is number => typeof n === 'number' && n > 0);
        return {
            requests: rows.length,
            completed: rows.filter((r) => COMPLETED_STATUSES.includes(r.status)).length,
            // The same one-decimal rounding the server applies, so the interim and its replacement print alike.
            ratedYou: ratings.length > 0 ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : null,
            hasHistory: rows.some((r) => r.id !== request.id && isTerminalStatus(r.status)),
        };
    }, [hydratedServiceRequests, request, held]);

    // starting, leaving and logging are the crew's (a responder or the lead), as the server holds them (lib/db/requests.ts
    // startRequest, leaveRequestCrew, addCrewNote).
    const onCrew = isLead || (currentUser?.id !== undefined && (request.assignedMemberIds ?? []).includes(currentUser.id));
    const active = isActiveStatus(request.status);
    // The log's box: a request:update holder on any status; on an active request its crew, else the member who asked for it.
    const noteDoor: NoteDoor | null = hasPermission('request:update') ? 'staff'
        : !active ? null
            : onCrew ? 'crew'
                : isClientOwner && hasPermission('request:create') ? 'requester' : null;

    // A log entry shows at once as Sending: painted over the requests slice until the request's own read after the write has
    // landed, so a list another act asked for, begun before the entry was written, never takes it off the log. It is not
    // drawn while a read that landed first (its own signal's) already shows it: the entry never stands twice.
    const notePaint = usePendingAct<MissionLogEntry & { press: NotePress }>({
        slice: hydratedServiceRequests,
        send: (action, p) => {
            const [id, note] = [String(p.requestId), String(p.note)];
            if (action === NOTE_ACTION.requester) return addClientNote(id, note);
            return (action === NOTE_ACTION.crew ? addCrewNote : addRequestNote)(id, note, p.toClient === true);
        },
        fallback: 'The entry was not logged. Try again.',
        settlesOn: 'read',
    });
    const { act: noteAct } = notePaint;
    const noteKey = `note:${request.id}`;
    const pendingNote = notePaint.pending.get(noteKey);
    const ownNotes = useMemo(
        () => (request.statusHistory ?? []).filter((e) => e.updatedBy?.id === currentUser?.id).map((e) => e.note),
        [request.statusHistory, currentUser?.id],
    );
    const drawnNote = pendingNote && !noteIsServed(pendingNote.press, ownNotes) ? pendingNote : null;
    const sendNote = useCallback(async (note: string, toClient: boolean): Promise<string | null> => {
        if (!currentUser || !noteDoor) return null;
        const own = noteDoor === 'requester';
        const res = await noteAct({
            key: noteKey,
            paint: { status: request.status, updatedAt: new Date().toISOString(), updatedBy: currentUser, note, clientVisible: own || toClient, sending: true, press: notePress(note, ownNotes, drawnNote?.press) },
            action: NOTE_ACTION[noteDoor],
            payload: own ? { requestId: request.id, note } : { requestId: request.id, note, toClient },
            reconcile: () => settleRequest(request.id),
        });
        return res.ok ? null : res.words;
    }, [noteAct, noteKey, request.status, request.id, currentUser, settleRequest, ownNotes, drawnNote, noteDoor]);

    const logEntries: MissionLogEntry[] = useMemo(() => {
        const served = request.statusHistory?.length ? [...request.statusHistory].reverse() : [];
        return drawnNote ? [drawnNote, ...served] : served;
    }, [request.statusHistory, drawnNote]);
    // A movement is a row whose status differs from the one before it; a note is filed at the
    // current status and is not one (lib/requestStates movementEntries), so a note written
    // after the acceptance never reads as the last movement.
    const lastMovement = lastMovementEntry(request.statusHistory)?.updatedAt ?? request.updatedAt;

    // The pickup clock — running until a crew accepts, stopped there for good. It is the
    // substrate's word ("+6m over pickup" / "14m left"), on the top line and again as the
    // rail's short form. A request stood down before anyone took it has no pickup to report.
    const pickup = useMemo(() => {
        if (!request.acceptedAt && !ACTIVE_REQUEST_STATUSES.includes(request.status)) return null;
        const label = pickupLabel(request, now);
        if (label === '·') return null;
        return { label, short: label.replace(/ pickup$/, ''), over: isOverPickup(request, now) };
    }, [request, now]);

    const fail = useCallback((title: string, e: unknown) => {
        addToast(title, null, '', { variant: 'error', description: e instanceof Error ? e.message : 'Try again.' });
    }, [addToast]);

    const handleAction = useCallback(async (action: () => Promise<void>, actionName: string, failTitle: string) => {
        setLoadingAction(actionName);
        try { await action(); }
        catch (e) { fail(failTitle, e); }
        finally { setLoadingAction(null); }
    }, [fail]);

    const handleDelete = async () => {
        const confirmed = await confirm({
            title: 'Delete this request?',
            message: 'It is removed for good, for the client too.',
            confirmText: 'Delete',
            variant: 'danger',
        });
        if (!confirmed) return;
        setLoadingAction('delete');
        try {
            await deleteRequest(request.id);
            onBack();
        } catch (e) {
            fail('The request was not deleted', e);
            setLoadingAction(null);
        }
    };

    // The owner's own Cancel is asked first, in the words the client's thread asks it: a closed request never reopens.
    const handleCancel = async () => {
        const hasCrew = request.assignedMembers.length > 0 || !!request.leadResponderId;
        const confirmed = await confirm({
            title: 'Stand this request down?',
            message: `${hasCrew ? 'The crew turns around. ' : ''}This will cancel and close your request.`,
            confirmText: 'I no longer need this',
            cancelText: 'Keep it',
            variant: 'danger',
        });
        if (!confirmed) return;
        await handleAction(() => cancelRequest(request.id), 'cancel', 'The request was not stood down');
    };

    const copyRef = useCallback(() => {
        // jsdom and an insecure origin have no clipboard; the toast still says what was meant.
        void navigator.clipboard?.writeText(request.id);
        addToast('Copied', null, '', { variant: 'success', description: `REF-${reqShortId} is on the clipboard.` });
    }, [request.id, addToast, reqShortId]);

    /* Gates — each control is rendered OUT when the member may not use it (hide, don't disable). */
    const triageable = request.status === ServiceRequestStatus.Submitted || request.status === ServiceRequestStatus.Triaged;
    const canTriage = hasPermission('request:dispatch') && triageable;
    const canAcceptMission = hasPermission('request:accept') && triageable;
    const canDispatchUnit = hasPermission('request:dispatch') && triageable;
    // Both take the permission itself: the dispatcher's lead bypass covers the crew's acts alone, never a start or a completion.
    const canLaunch = hasPermission('request:start') && (onCrew || hasPermission('request:dispatch')) && request.status === ServiceRequestStatus.Accepted;
    const canManageResponders = (hasPermission('request:manage_responders') || hasPermission('request:set_lead') || isLead) && isActiveMission;
    // The crew edited in place on the record, each act on the server's own rule: a removal is the crew permission or the
    // lead's bypass, the lead is `request:set_lead`.
    const canRemoveCrew = (hasPermission('request:manage_responders') || isLead) && isActiveMission;
    const canSetLeadInPlace = hasPermission('request:set_lead') && isActiveMission;
    // Leave the crew is any responder's own, on their seat and not on a permission (the server's rule).
    const leaver = active && currentUser && request.assignedMemberIds?.includes(currentUser.id) ? currentUser.id : null;
    const canUpdate = hasPermission('request:update');
    const canComplete = hasPermission('request:complete') && (onCrew || hasPermission('request:dispatch')) && isActiveMission;
    const canStandDown = canUpdate && allowedTransitions(request.status).some(needsReason);
    const canCancel = isClientOwner && hasPermission('request:cancel') && CLIENT_CANCELLABLE.includes(request.status);
    const canRate = isClientOwner && hasPermission('request:rate') && request.status === ServiceRequestStatus.Success && !request.rated && !request.ratingDismissedAt;
    const canDelete = hasPermission('request:delete');
    const canRefuse = hasPermission('request:triage') && allowedTransitions(request.status).includes(ServiceRequestStatus.Refused);
    // At WATCH or worse the caution rail asks why before the viewer's own Accept or Refuse there (12d), so the status
    // card's Accept steps aside for it; the server never needs the reason, and every other path accepts as before.
    const railAsks = !!checkedVerdict && ['watch', 'caution', 'hostile'].includes(checkedVerdict.word);
    const railOwnsAccept = railAsks && canAcceptMission;
    // The caution check is read before a decision: in the rail beside the record from lg; below it, where the rail
    // falls under the main column, straight under the client card (never below the mission log).
    const railBeside = useMinWidth(1024);

    /* Keys: R complete · E update · C copy ref · ? keys · Esc back. */
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const tgt = e.target as HTMLElement | null;
            if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.tagName === 'SELECT' || tgt.isContentEditable)) return;
            if (e.altKey || e.metaKey || e.ctrlKey) return;
            // A dialog owns the keyboard while it is up: the kit Modal (a native <dialog>, which
            // takes Esc through its own `cancel` and never stops the keydown), the confirm and the
            // request modals among them, or a modal role=dialog layer (aria-modal). Esc there closes
            // the dialog, never the view; R / E / C wait too.
            // A dialog asked for but not drawn yet (its code still loading) counts as up.
            if (dialogAsked || standDownOpen || refuseReason !== null || document.querySelector(OPEN_DIALOG)) return;
            // The cheatsheet is the one thing Esc closes before it means "back".
            if (showCheatsheet) {
                if (e.key === 'Escape' || e.key === '?') setShowCheatsheet(false);
                return;
            }
            switch (e.key) {
                case 'Escape': onBack(); break;
                case '?': setShowCheatsheet((s) => !s); break;
                case 'c': case 'C': copyRef(); break;
                case 'e': case 'E':
                    if (canUpdate) openUpdateStatusModal(request);
                    break;
                case 'r': case 'R':
                    if (canComplete) openCompleteModal(request);
                    break;
                default: return;
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onBack, copyRef, canUpdate, canComplete, openUpdateStatusModal, openCompleteModal, request, dialogAsked, standDownOpen, refuseReason, showCheatsheet]);

    // The cheatsheet takes focus when it opens (a panel that appears under a keypress and
    // leaves focus where it was is invisible to a screen reader) and hands it back on close.
    const cheatsheetRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!showCheatsheet) return;
        const active = document.activeElement;
        const opener = active instanceof HTMLElement ? active : null;
        cheatsheetRef.current?.focus();
        return () => { if (opener?.isConnected) opener.focus(); };
    }, [showCheatsheet]);

    if (!currentUser) return null;

    const busy = !!loadingAction;

    const cautionBlock = (checkedVerdict || cautionUnchecked) ? (
        <>
            {/* The caution check (12d): drawn only from a verdict the server sent; keyed so a different request starts with an empty reason. */}
            {checkedVerdict && (
                <RequestCautionRail
                    key={request.id}
                    verdict={checkedVerdict}
                    busy={busy}
                    accepting={loadingAction === 'accept'}
                    onAccept={railOwnsAccept ? (riskReason) => { void handleAction(() => acceptRequest(request.id, currentUser.id, riskReason), 'accept', 'The request was not accepted'); } : null}
                    onRefuse={railAsks && canRefuse ? (riskReason) => setRefuseReason(riskReason) : null}
                />
            )}
            {/* Not a verdict and not a clean answer: the check did not run, and silence here would read as clean. */}
            {cautionUnchecked && (
                <p role="status" className="text-[12px] text-mute" data-testid="caution-unchecked">Caution check did not run.</p>
            )}
        </>
    ) : null;

    // The rail's one primary is the state's next move; everything else the viewer may do sits
    // in the ghost row under it (the canvas: Complete · Stand down / Responders).
    const primary: 'launch' | 'complete' | 'accept' | 'rate' | null =
        canLaunch ? 'launch' : canComplete ? 'complete' : canAcceptMission && !railOwnsAccept ? 'accept' : canRate ? 'rate' : null;
    const secondaries: RailAction[] = ([
        canComplete && primary !== 'complete' && { key: 'complete', label: 'Complete', onClick: () => openCompleteModal(request) },
        canTriage && { key: 'triage', label: 'Triage', onClick: () => openTriageModal(request), dialog: 'triage' },
        canDispatchUnit && { key: 'dispatch', label: 'Dispatch', onClick: () => openDispatchModal(request), dialog: 'dispatch' },
        canStandDown && { key: 'stand_down', label: 'Stand down', onClick: () => setStandDownOpen(true) },
        canManageResponders && { key: 'responders', label: 'Responders', onClick: () => openAddResponderModal(request) },
        canUpdate && { key: 'update', label: 'Update', onClick: () => openUpdateStatusModal(request) },
        canRate && primary !== 'rate' && { key: 'rate', label: 'Rate the job', onClick: () => openRateRequestModal(request) },
        canCancel && { key: 'cancel', label: 'Cancel', danger: true, loading: loadingAction === 'cancel', onClick: () => { void handleCancel(); } },
        canDelete && { key: 'delete', label: 'Delete', danger: true, loading: loadingAction === 'delete', onClick: () => { void handleDelete(); } },
    ] as (RailAction | false)[]).filter((a): a is RailAction => a !== false);
    const explainer = [
        canStandDown && 'Standing down asks for a reason and shows it to the client.',
        canComplete && 'Completing asks for an outcome.',
    ].filter(Boolean).join(' ');

    const threat = request.threatLevel !== ThreatLevel.None ? request.threatLevel : null;

    // Who is on it: the lead's name and the crew size, in the shape the client's thread line
    // and the queue's disc + count read (the crew AT an earlier moment is not recorded, so the
    // log's acceptance stays "accepted it"). An active row nobody has taken says so in the
    // queue's word; a closed row with no crew says nothing.
    const crewLineOf = (lead: User | undefined, crewCount: number): string | null => (lead
        ? (crewCount > 1 ? `${lead.name} · ${crewCount} crew` : lead.name)
        : crewCount > 0 ? `${crewCount} crew` : !terminal ? 'Unassigned' : null);
    const crewLead = request.leadResponder ?? request.assignedMembers.find((m) => m.id === request.leadResponderId);
    const crewLine = crewLineOf(crewLead, request.assignedMembers.length);

    /* ── Render ────────────────────────────────────────────────────────────── */

    return (
        <div className="flex h-full flex-col overflow-hidden bg-ground">
            {/* The record page's bar, its one h1: the list it came from (the way back) › the request; the ref, the
                   status below the rail's breakpoint and the pickup clock on its right.  */}
            <PageBar pageGutter
                icon="fa-list-ul"
                crumbs={[{ label: backLabel ?? (isBoardViewer ? 'Service requests' : 'My requests'), onClick: onBack, ...(backLabel !== null && backMemberId !== null ? { member: backMemberId } : {}) }, { label: `${request.serviceType} · ${request.location}` }]}
                data-testid="request-bar"
                actions={(
                    <>
                        <button type="button" onClick={copyRef} className="font-mono text-[10px] text-dim transition-colors hover:text-ink max-md:min-h-11" title="Copy the request id" data-testid="ref">
                            REF-{reqShortId}
                        </button>
                        {/* Below the rail's breakpoint the status is a scroll away; the word rides the bar there and nowhere else. */}
                        <StatusChip word={word} size="sm" className="lg:hidden" />
                        {pickup && (
                            <Chip tone={pickup.over ? 'alert' : 'neutral'} size="md" data-testid="pickup-chip">{pickup.label}</Chip>
                        )}
                    </>
                )}
            />

            <div className="min-h-0 flex-1 overflow-y-auto">
                <PageBody className="grid grid-cols-1 items-start gap-4 py-4 sm:py-6 lg:grid-cols-[minmax(0,1.6fr)_372px]">
                    {/* MAIN */}
                    <div className="flex min-w-0 flex-col gap-3.5">
                        <ClientCard request={request} history={history} isOwner={isClientOwner} />
                        {!railBeside && cautionBlock}

                        <Panel as="section" padding="none" aria-label="Facts">
                            <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-5 px-[22px] py-5">
                                <Fact className="font-semibold" label="LOCATION">{request.location}</Fact>
                                <Fact className="font-bold" tone={READING_FACT[urgencyTone(request.urgency)]} label="URGENCY">{request.urgency}</Fact>
                                {threat && <Fact className="font-bold" tone={READING_FACT[threatTone(threat)]} label="THREAT">{threat}</Fact>}
                                <Fact className="font-semibold" label="ARRIVED BY" data-testid="arrived-by">{requestDoorLabel(request.door)}</Fact>
                                <Fact className="font-semibold" label="FILED">
                                    {formatDateFull(request.createdAt, fmt.prefs)} <span className="font-mono text-[12px] font-normal text-dim">· {timeAgo(request.createdAt, now)}</span>
                                </Fact>
                                <Fact className="font-semibold" label="LAST MOVEMENT">
                                    {formatDateFull(lastMovement, fmt.prefs)} <span className="font-mono text-[12px] font-normal text-dim">· {timeAgo(lastMovement, now)}</span>
                                </Fact>
                            </div>
                            {queued && (
                                <div className="border-t border-line-2 px-[22px] py-3">
                                    <MonoLabel as="p" size="xs" tone="warn" data-testid="queued-reason">{queuedReasonLabel(request.queuedReason)}</MonoLabel>
                                </div>
                            )}
                            {stoodDown && (
                                <div className="border-t border-line-2 px-[22px] py-3" data-testid="stood-down-reason">
                                    <MonoLabel as="p" size="xs" tone="faint">STOOD DOWN · THE CLIENT READS THIS</MonoLabel>
                                    <p className="mt-1.5 whitespace-pre-wrap text-[13px] text-ink-2">{request.stoodDownReason || 'No reason was recorded.'}</p>
                                </div>
                            )}
                            {terminal && !stoodDown && (
                                <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-5 border-t border-line-2 px-[22px] py-5">
                                    {isBoardViewer && (
                                        <>
                                            <Fact className="font-semibold" mono label="UEC">{(request.uecEarned || 0).toLocaleString()}</Fact>
                                            <Fact className="font-semibold" mono label="MEDIGEL">{request.medigelConsumed || 0}</Fact>
                                        </>
                                    )}
                                    {request.feeOnDesk && (
                                        <p className="col-span-full -mt-2 text-[12px] text-mute" data-testid="request-fee-desk">{REQUEST_FEE_DESK_WORDS[request.feeOnDesk]}</p>
                                    )}
                                    <Fact label="CLIENT RATING">
                                        {request.clientRating
                                            ? <span className="inline-flex items-center gap-2"><Stars rating={request.clientRating} /><span className="font-mono text-[12px]">{request.clientRating}/5</span></span>
                                            : <span className="text-faint">{request.rated ? 'Not rated' : request.ratingDismissedAt ? 'Declined' : isClientOwner ? 'Not rated yet' : 'Awaiting the client'}</span>}
                                    </Fact>
                                    {request.clientFeedback && canViewFeedback && (
                                        <Fact label="FEEDBACK" className="col-span-full"><span className="whitespace-pre-wrap">{request.clientFeedback}</span></Fact>
                                    )}
                                </div>
                            )}
                        </Panel>

                        <VerbatimCard request={request} />

                        <Panel as="section" padding="none" aria-label="Mission log">
                            <CardHead
                                icon="fa-timeline"
                                title="Mission log"
                                trailing={<MonoLabel size="sm" tone="dim" className="tabular-nums" data-testid="entry-count">{plural(logEntries.length, 'entry', 'entries')}</MonoLabel>}
                            />
                            <div className="px-[22px] py-5">
                                <MissionLogTimeline
                                    entries={logEntries}
                                    emptyMessage="Nothing has moved yet."
                                    queuedReason={request.queuedReason}
                                    door={request.door}
                                    clientHandle={clientHandle || null}
                                    urgency={request.urgency}
                                    now={now}
                                />
                            </div>
                            {noteDoor && (
                                <Composer
                                    key={request.id}
                                    door={noteDoor}
                                    internalUnseen={!isBoardViewer}
                                    viewer={currentUser}
                                    send={sendNote}
                                    onRefusedAfterClose={(words) => addToast('The entry was not logged', null, '', { variant: 'error', description: words })}
                                />
                            )}
                        </Panel>
                    </div>

                    {/* RAIL */}
                    <aside className="flex flex-col gap-3.5 lg:sticky lg:top-6" aria-label="Request rail">
                        {/* The ask leads the rail: it is the one thing on this page that is owed by the viewer. Keyed so a different request starts clean. */}
                        <AskCard key={request.id} requestId={request.id} active={active} onFail={fail} />
                        {railBeside && cautionBlock}
                        {/* Not the kit Panel: the card wears the status hue's wash, and a second border class on a Panel would only win by sheet order. */}
                        <section className={cx('overflow-hidden rounded-[13px] border', RAIL_SKIN[railTone(word, !!pickup?.over)])} aria-label="Status">
                            <div className="px-[18px] py-[17px]">
                                <div className="flex items-center gap-2.5">
                                    <StatusChip word={word} dot size="md" className={word === 'En route' ? EN_ROUTE_PULSE : undefined} />
                                    <div className="flex-1" />
                                    {pickup && <MonoLabel size="sm" tone={pickup.over ? 'alert' : 'dim'} data-testid="pickup-short">{pickup.short}</MonoLabel>}
                                </div>
                                {canRemoveCrew || canSetLeadInPlace || leaver !== null ? (
                                    // The crew in place: the line and each person's row move on the act (keyed: a different request starts clean).
                                    <CrewInPlace key={request.id} request={request} lineOf={crewLineOf} canRemove={canRemoveCrew} canSetLead={canSetLeadInPlace} leaver={leaver}
                                        // Off the crew, a member who does not work the board and did not ask for it reads this request no more.
                                        onLeft={isBoardViewer || isClientOwner ? undefined : onBack} />
                                ) : (
                                    <>
                                        {crewLine && (
                                            // The lead's name carries the chip's peek (the line is mono words, not a chip); the rest of the line follows it.
                                            <p className="mt-[9px] font-mono text-[12px] uppercase leading-none text-dim" data-testid="crew-line">
                                                {crewLead && crewLine.startsWith(crewLead.name)
                                                    ? <><MemberPeek userId={crewLead.id}>{crewLead.name}</MemberPeek>{crewLine.slice(crewLead.name.length)}</>
                                                    : crewLine}
                                            </p>
                                        )}
                                        {/* The responders under their callsign where a crew was tasked (nothing from absent data). */}
                                        <RespondersByCallsign request={request} />
                                    </>
                                )}
                                <Ladder request={request} queued={queued} />
                            </div>
                            <div className="flex flex-col gap-2 border-t border-line-2 px-[18px] py-3.5">
                                {primary === 'launch' && (
                                    <ActionButton className="w-full uppercase tracking-[0.08em]" disabled={busy} loading={loadingAction === 'start'} onClick={() => { void handleAction(() => startMission(request.id), 'start', 'The mission was not started'); }} icon={<i className="fa-solid fa-jet-fighter-up" />}>Launch</ActionButton>
                                )}
                                {primary === 'complete' && (
                                    <ActionButton className="w-full uppercase tracking-[0.08em]" disabled={busy} onClick={() => openCompleteModal(request)} icon={<i className="fa-solid fa-flag-checkered" />}>Complete</ActionButton>
                                )}
                                {primary === 'accept' && (
                                    <ActionButton className="w-full uppercase tracking-[0.08em]" disabled={busy} loading={loadingAction === 'accept'} onClick={() => { void handleAction(() => acceptRequest(request.id, currentUser.id), 'accept', 'The request was not accepted'); }} icon={<i className="fa-solid fa-handshake" />}>Accept</ActionButton>
                                )}
                                {primary === 'rate' && (
                                    <ActionButton className="w-full uppercase tracking-[0.08em]" disabled={busy} onClick={() => openRateRequestModal(request)} icon={<i className="fa-solid fa-star" />}>Rate the job</ActionButton>
                                )}
                                {secondaries.length > 0 && (
                                    <div className="grid grid-cols-2 gap-2" role="group" aria-label="Actions">
                                        {secondaries.map((a) => (
                                            <ActionButton key={a.key} size="sm" variant={a.danger ? 'danger' : 'ghost'} className="w-full" disabled={busy} loading={a.loading} onClick={a.onClick} {...(a.dialog && dialogIntent(a.dialog))}>
                                                {a.label}
                                            </ActionButton>
                                        ))}
                                    </div>
                                )}
                                {explainer && <p className="text-[12px] leading-[1.5] text-dim text-pretty">{explainer}</p>}
                                <div className="hidden items-center gap-[9px] pt-0.5 lg:flex">
                                    {canComplete && <MonoLabel size="xs" tone="faint">R COMPLETE</MonoLabel>}
                                    {canUpdate && <MonoLabel size="xs" tone="faint">E UPDATE</MonoLabel>}
                                    <MonoLabel size="xs" tone="faint">C COPY REF</MonoLabel>
                                    <div className="flex-1" />
                                    <button type="button" onClick={() => setShowCheatsheet((s) => !s)} className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-dim transition-colors hover:text-ink" title="Keyboard shortcuts (?)">
                                        ? Keys
                                    </button>
                                </div>
                            </div>
                        </section>

                        <LinkedOperation
                            request={request}
                            operations={operations}
                            viewerOrgId={currentUser?.organizationId}
                            canUpdate={canUpdate}
                            busy={busy}
                            onAttach={(opId) => { void handleAction(() => attachOperation(request.id, opId), 'attach', opId ? 'The operation was not attached' : 'The operation was not detached'); }}
                            onOpen={viewOperationDetails}
                        />
                    </aside>
                </PageBody>
            </div>

            {standDownOpen && (
                <StandDownModal
                    request={request}
                    onClose={() => setStandDownOpen(false)}
                    onSubmit={(next, reason) => updateRequestStatus(request.id, next, undefined, undefined, reason)}
                />
            )}

            {refuseReason !== null && (
                <StandDownModal
                    request={request}
                    only={[ServiceRequestStatus.Refused]}
                    onClose={() => setRefuseReason(null)}
                    onSubmit={(_next, reason) => refuseRequest(request.id, reason, refuseReason)}
                />
            )}

            {showCheatsheet && (
                // Non-modal: the page stays live behind it (aria-modal false), it takes focus on
                // open, and Esc closes it before Esc means "back".
                <div ref={cheatsheetRef} tabIndex={-1} className="fixed bottom-[max(1.5rem,var(--shell-inset-bottom))] right-6 z-40 w-72 rounded-[13px] border border-line bg-panel p-4 shadow-lift outline-hidden" role="dialog" aria-modal="false" aria-label="Keyboard">
                    <div className="mb-3 flex items-center justify-between">
                        <MonoLabel as="h3" size="xs" tone="accent">KEYBOARD</MonoLabel>
                        <button type="button" onClick={() => setShowCheatsheet(false)} className="text-mute transition-colors hover:text-ink" aria-label="Close">
                            <i className="fa-solid fa-xmark" aria-hidden />
                        </button>
                    </div>
                    <dl className="space-y-1.5 text-[12.5px]">
                        {[
                            ['R', 'Complete'],
                            ['E', 'Update status'],
                            ['C', 'Copy ref'],
                            ['?', 'Toggle this panel'],
                            ['Esc', 'Back to the queue'],
                        ].map(([key, label]) => (
                            <div key={key} className="flex items-center justify-between">
                                <dt className="text-mute">{label}</dt>
                                <dd>
                                    <kbd className="inline-flex h-6 min-w-6 items-center justify-center rounded-sm border border-line bg-well px-1.5 font-mono text-[10px] font-semibold text-ink">{key}</kbd>
                                </dd>
                            </div>
                        ))}
                    </dl>
                </div>
            )}
        </div>
    );
};

export default ServiceRequestDetailView;
