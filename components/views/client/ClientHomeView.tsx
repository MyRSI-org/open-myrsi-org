import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import parse from 'html-react-parser';
import { ServiceRequestStatus, ThreatLevel, UrgencyLevel, type DutyMode, type HydratedServiceRequest, type ServiceTypeConfig } from '../../../types';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useMembers } from '../../../contexts/MembersContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useRequests } from '../../../contexts/RequestsContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useNotification } from '../../../contexts/NotificationContext';
import { useNow } from '../../../hooks/useNow';
import { isActiveStatus, isTerminalStatus, requestWord, STOOD_DOWN_STATUSES } from '../../../lib/requestStates';
import {
    clearArrivalDoor, crewChipLabel, homeLede, homeNotice, medianPickupFromStats, medianPickupSentence, orgAnswering,
    peekArrivalDoor, pickupLine, referralLine, referralOf, sendHelp, sendLabel, trackRecordFromStats, type TrackRecord,
} from '../../../lib/clientThread';
import { detectSubdomain } from '../../../lib/subdomain';
import { ActionButton, Banner, Field, MemberAvatar, Modal, MonoLabel, OrgNoticeGroup, Panel, Segmented, StatusChip, TextArea } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import PageBody from '../../shared/ui/surface/PageBody';
import { pageBodyClass } from '../../shared/ui/surface/pageFrame';
import { usePhoneBar } from '../../layout/usePhoneBar';
import LocationInput from '../../ui/LocationInput';
import { noticesForReader } from '../../../lib/orgNotices';
import type { FormatPrefs } from '../../../lib/time';
import { timeAgo } from '../operations/requests/requestStyles';
import { formatUserDate } from '../../../lib/time';
import { prefersReducedMotion } from '../../../lib/motion';
import ServicePicker from './ServicePicker';
import ReputationCard, { CardHeading } from './ReputationCard';
import { OrgHero } from './OrgFace';
import { useOrgFace } from './orgFaceModel';
import LiveRequestCard from './LiveRequestCard';
import ClientHelpCard from './ClientHelpCard';
import MembershipCard from './MembershipCard';
import { REQUEST_LOCK_FLOOR, REQUEST_LOCK_WORDS } from '../../../lib/reputation';
import { dialogIntent } from '../../../lib/screenPreload';

/**
 * The client home, direction A: the org's front desk, over canvas 4a's rules.
 *
 * The page is the org's: its banner across the top behind the client's welcome, and whether it is answering, the client's open
 * request as a live card on the hero's bottom edge, the org's notices, then two columns. The main column is what the org does (the
 * service cards and, when the client may send, the form); the rail is the client's own place: the rating ask, their reputation here,
 * their past requests and Help. The About is the public page's alone, and the foot is the shell's bar; the app's words stay sans.
 *
 * The whole page turns on ONE reading; `useMembers().dutyMode` / `onDutyCount` (`dutyUnknown`; it could not be taken), read
 * once here and handed to `orgAnswering()`.
 *
 * The published numbers come from ONE public read, the same the org's front door shows: the median pickup (the answering
 * card's sentence and the cards' line) and the track record (jobs completed, average rating). The read answers only where
 * the org switched its page and its stats on; anything else, a failure, or a zero (the server's word for "could not read")
 * draws nothing, never a 0.
 *
 * What it never shows is canvas 4d's list: no plan, seat or billing word (money is My account's alone), no duty state by
 * name (the count is a count), no ETA the org did not publish, and the client's number is "reputation"; "standing" is the
 * org's. The referral line and the arrival door are as before.
 */

interface ClientHomeViewProps {
    openRateRequestModal: (req: HydratedServiceRequest) => void;
}

interface SendPayload {
    serviceType: string;
    location: string;
    description: string;
    urgency: UrgencyLevel;
    threatLevel: ThreatLevel;
}

const SHOOTING_OPTIONS = [{ value: 'no', label: 'No' }, { value: 'yes', label: 'Yes' }] as const;
const DESCRIPTION_HINT = 'Whatever you write here is what the responders will see.';

/**
 * The Banner wants a bold first line. Both of `homeNotice`'s sentences continue with "You can
 * still send", so the split is on that seam and never on a full stop the org's own name might
 * carry. Falls back to the whole text as the title if the copy ever changes shape — nothing is
 * dropped either way.
 */
const NOTICE_SEAM = '. You can still send';
const splitNotice = (text: string): { title: string; body: string | null } => {
    const i = text.indexOf(NOTICE_SEAM);
    if (i === -1) return { title: text, body: null };
    return { title: text.slice(0, i + 1), body: text.slice(i + 2) };
};

const stars = (rating: number): string => '★'.repeat(rating) + '☆'.repeat(Math.max(0, 5 - rating));

/* ── The form ─────────────────────────────────────────────────────── */

interface SendFormProps {
    services: ReadonlyArray<ServiceTypeConfig>;
    answering: boolean;
    dutyMode: DutyMode | undefined;
    /** The duty reading could not be taken: the form says that, never that nobody is on duty. */
    dutyUnread: boolean;
    orgName: string;
    termsOfService: string | undefined;
    /** The org's published median pickup in minutes, or null when the server has none. */
    medianPickup: number | null;
    /** `publicPageConfig.referral` under a purpose that answers work. */
    referral: boolean;
    onSend: (payload: SendPayload) => Promise<unknown>;
    onSent: () => void;
}

const SendForm: React.FC<SendFormProps> = ({ services, answering, dutyMode, dutyUnread, orgName, termsOfService, medianPickup, referral, onSend, onSent }) => {
    const { addToast } = useNotification();
    const tosId = useId();
    // Step 1 alone until the client picks; nothing is chosen for them (one offered service is the choice).
    const [service, setService] = useState<string | null>(services.length === 1 ? services[0].name : null);
    const [location, setLocation] = useState('');
    const [shooting, setShooting] = useState<'no' | 'yes'>('no');
    const [description, setDescription] = useState('');
    const [tosAgreed, setTosAgreed] = useState(false);
    const [tosOpen, setTosOpen] = useState(false);
    const [sending, setSending] = useState(false);

    // A service retired while the form is open: the choice is cleared and the client picks again (or the one left is the
    // choice); the during-render previous-value sync, not an effect.
    const [prevServices, setPrevServices] = useState(services);
    if (services !== prevServices) {
        setPrevServices(services);
        if (!services.some((s) => s.name === service)) setService(services.length === 1 ? services[0].name : null);
    }
    // Step 2 arrives once, then stays while the choice changes: on the first pick it rises into place and the page brings it
    // into view (no glide under Reduce motion); focus stays on the cards, so arrowing through them is never interrupted.
    const formRef = useRef<HTMLFormElement | null>(null);
    const [arrived, setArrived] = useState(service !== null);
    const pick = useCallback((name: string) => {
        setService(name);
        if (arrived) return;
        setArrived(true);
        requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[data-step="two"]')
            ?.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' }));
    }, [arrived]);
    const picked = services.find((s) => s.name === service) ?? null;

    const handleSubmit = useCallback(async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (!service || !tosAgreed || sending) return;
        // The native `required` marks pass whitespace; a blank field is told, never swallowed.
        // The description itself is sent exactly as written.
        if (location.trim() === '' || description.trim() === '') {
            addToast('Say where you are and what happened', null, '', { variant: 'error', description: 'Both fields need words.' });
            return;
        }
        setSending(true);
        try {
            // "Is anyone shooting at you?" is the one question that changes who is sent: Yes is a
            // High threat AND a High urgency at filing. Urgency is triage's to change from there.
            await onSend({
                serviceType: service,
                location,
                description,
                urgency: shooting === 'yes' ? UrgencyLevel.High : UrgencyLevel.Medium,
                threatLevel: shooting === 'yes' ? ThreatLevel.High : ThreatLevel.None,
            });
            onSent();
        } catch (err) {
            addToast('The request was not sent', null, '', { variant: 'error', description: err instanceof Error ? err.message : 'Try again.' });
        } finally {
            setSending(false);
        }
    }, [service, tosAgreed, location, description, sending, shooting, onSend, onSent, addToast]);

    const notice = answering ? null : splitNotice(homeNotice(dutyMode, orgName, dutyUnread));
    // The one line the notice may gain, and only on the org's say-so; never for a reading that could not be taken.
    const referTo = referralLine(referral && !dutyUnread, answering);

    return (
        <form ref={formRef} onSubmit={handleSubmit} className="flex flex-col gap-4" aria-label="Send a request" data-testid="send-form">
            <ServicePicker services={services} value={service} onChange={pick} label="What do you need?" pickup={pickupLine(medianPickup)} />

            {service && (
                // The canvas frames the card in the accent and leaves the body plain (border accentBorder,
                // background panel) — only the header band is tinted. The band is drawn here rather than
                // through the Panel's header slot, whose 22px band is taller than the canvas's 14px.
                <Panel as="section" tone="outline" padding="none" aria-label="Your request" className="scroll-mt-20 motion-safe:animate-rise" data-step="two" data-testid="request-step-two">
                    <div className="flex items-center gap-[11px] px-5 py-[14px] bg-accent-soft border-b border-line-2" data-testid="request-form-head">
                        {/* The step mark: the cards above are the first question, this panel the second.
                            A drawing, not a word — the picked name beside it is what the step is. */}
                        <span
                            className="flex-none size-[22px] rounded-md border border-accent-line bg-accent-soft flex items-center justify-center font-mono text-[9.5px] font-bold leading-none text-accent"
                            aria-hidden="true"
                        >
                            2
                        </span>
                        <MonoLabel as="h2" size="sm" tone="ink" className="flex-1 min-w-0 truncate" data-testid="picked-service">{service}</MonoLabel>
                        <MonoLabel size="xs" tone="dim">Change above</MonoLabel>
                    </div>
                    <div className="p-5 flex flex-col gap-4">
                        {/* The cards cut every description at three lines; the one chosen is read here in full. */}
                        {picked?.description && <p className="-mb-1 text-[12.5px] leading-[1.6] text-mute text-pretty" data-testid="picked-description">{picked.description}</p>}
                        {notice && (
                            <Banner tone="warn" variant="boxed" icon={<i className="fa-solid fa-triangle-exclamation" />} title={notice.title} data-testid="duty-notice">
                                {notice.body}
                                {referTo && (
                                    // The canvas draws it in the notice's own warn, underlined, on its own line
                                    // under the body. A plain link: it leaves the org for the platform's front
                                    // door, so it is a navigation, not an action. The arrow is drawn, not read.
                                    <a
                                        href={referTo.href}
                                        className="mt-2 block w-fit font-semibold text-warn underline underline-offset-2 hover:text-warn-soft"
                                        data-testid="referral-line"
                                    >
                                        {referTo.text} <span aria-hidden="true">→</span>
                                    </a>
                                )}
                            </Banner>
                        )}

                        <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] gap-[14px]">
                            {/* LocationInput adopts the Field's id, so the label names the input itself. */}
                            <Field label="Where are you?">
                                <LocationInput value={location} onChange={setLocation} disabled={sending} />
                            </Field>
                            {/* Not a Field: the Segmented is its own named group (the radiogroup carries the
                                question), and a Field around it would name a second group with the same words
                                — the question read twice. The eyebrow is the visible word alone. */}
                            <div className="flex flex-col gap-1.5">
                                <MonoLabel as="span" size="md" tone="faint" className="block">Is anyone shooting at you?</MonoLabel>
                                <Segmented
                                    label="Is anyone shooting at you?"
                                    options={SHOOTING_OPTIONS}
                                    value={shooting}
                                    onChange={(v) => setShooting(v === 'yes' ? 'yes' : 'no')}
                                    className="w-full [&>button]:flex-1"
                                />
                            </div>
                        </div>

                        <Field label="What happened?" hint={DESCRIPTION_HINT}>
                            <TextArea value={description} onChange={(e) => setDescription(e.target.value)} required disabled={sending} />
                        </Field>

                        {/* Not on the canvas; kept by decision: the org's Terms of
                               Service are a legal requirement on the request, and this is the one disabled
                               state the surface allows — the form's own validity.  */}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line-2 pt-4">
                            <input
                                id={tosId}
                                type="checkbox"
                                checked={tosAgreed}
                                onChange={(e) => setTosAgreed(e.target.checked)}
                                disabled={sending}
                                className="size-4 rounded-sm accent-accent"
                            />
                            <label htmlFor={tosId} className="text-[12.5px] text-mute">I agree to the Terms of Service</label>
                            <ActionButton variant="link" onClick={() => setTosOpen(true)}>Read them</ActionButton>
                        </div>

                        <div className="flex flex-wrap items-center gap-4 border-t border-line-2 pt-4">
                            {answering
                                ? <p className="flex-1 min-w-[240px] text-[12.5px] leading-[1.6] text-dim text-pretty" data-testid="send-help">{sendHelp(answering, dutyUnread)}</p>
                                : <span className="flex-1" aria-hidden="true" />}
                            <ActionButton type="submit" disabled={!tosAgreed} loading={sending} trailing={<i className="fa-solid fa-paper-plane text-[11px]" />}>
                                {sendLabel(answering, dutyUnread)}
                            </ActionButton>
                        </div>
                    </div>
                </Panel>
            )}

            <Modal
                open={tosOpen}
                onClose={() => setTosOpen(false)}
                title="Terms of Service"
                size="wide"
                footer={<ActionButton variant="ghost" onClick={() => setTosOpen(false)}>Close</ActionButton>}
            >
                <div className="wiki-editor-content tos-content max-w-none">
                    {parse(DOMPurify.sanitize(termsOfService || '<p>Terms of Service not configured.</p>'))}
                </div>
            </Modal>
        </form>
    );
};

/* ── The main column's other two states (neither is drawn on the canvas) ─── */

/** What the org does, when the form is not on the page: the same cards, to read, with the published line under each. */
const ServiceCards: React.FC<{ services: ReadonlyArray<ServiceTypeConfig>; pickup: string | null }> = ({ services, pickup }) => {
    if (services.length === 0) return <p className="text-body text-mute" data-testid="service-picker-empty">This org has not listed a service yet.</p>;
    return (
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Services" data-testid="service-cards">
            {services.map((s) => (
                <li key={s.id}>
                    <Panel padding="lg" className="flex h-full flex-col gap-2.5">
                        <span aria-hidden="true" className="inline-flex size-10 items-center justify-center rounded-lg bg-panel-2 text-ink-2">
                            <i className={cx('fa-solid', s.icon || 'fa-circle-question')} />
                        </span>
                        <h3 className="mt-1 text-dialog text-ink">{s.name}</h3>
                        {s.description && <p className="text-body text-ink-2 text-pretty">{s.description}</p>}
                        {pickup && <MonoLabel size="sm" tone="dim" className="mt-1 block font-normal tracking-[0.1em]" data-testid="pickup-line">{pickup}</MonoLabel>}
                    </Panel>
                </li>
            ))}
        </ul>
    );
};

/** The server's own gate and sentence (lib/reputation.ts: refused at filing at the floor or under), said before the client types. */
const LockedPanel: React.FC<{ orgName: string }> = ({ orgName }) => (
    <Panel as="section" padding="lg" tone="danger" aria-label="Requests locked" data-testid="reputation-lock">
        <div className="flex items-start gap-4">
            <span className="flex-none size-10 rounded-full bg-risk/10 border border-risk/30 flex items-center justify-center" aria-hidden="true">
                <i className="fa-solid fa-user-lock text-risk" />
            </span>
            <p className="text-[14px] leading-[1.6] text-ink text-pretty">
                {REQUEST_LOCK_WORDS} Contact {orgName} to review it.
            </p>
        </div>
    </Panel>
);

/* ── YOUR PAST REQUESTS — under the form, in the main column ─────────────── */

/**
 * The canvas's meta line is two segments: when, then what the row knows about how it ended.
 * The row knows one such thing — the stand-down reason, which the thread already shows the
 * client. Time on scene and an outcome note ("hull returned") are not carried by the row, so a
 * completed row reads the time alone rather than a number nobody recorded.
 */
const pastRequestMeta = (r: HydratedServiceRequest): { word: string; at: string; reason: string | null } => {
    if (!isTerminalStatus(r.status)) return { word: 'Sent', at: r.createdAt, reason: null };
    return {
        word: 'Closed',
        at: r.closedAt ?? r.updatedAt,
        reason: STOOD_DOWN_STATUSES.includes(r.status) && r.stoodDownReason ? r.stoodDownReason : null,
    };
};

/**
 * The meta line: "CLOSED 2D AGO · <the absolute time>", then the reason. The time segment is
 * the canvas's mono uppercase; the reason is a member-typed sentence and keeps its own case (a
 * capitalised run is shouted, and some screen readers spell it out). The absolute time is on
 * the line, not behind a title only a pointer can reach.
 */
const PastRequestMeta: React.FC<{ request: HydratedServiceRequest; now: number; prefs: FormatPrefs }> = ({ request, now, prefs }) => {
    const { word, at, reason } = pastRequestMeta(request);
    return (
        <span className="block mt-2 font-mono text-[10.5px] leading-[1.5] text-dim" data-testid="past-meta">
            <span className="uppercase tracking-[0.08em]">
                <span className="whitespace-nowrap">{word} <time dateTime={at}>{timeAgo(at, now)}</time></span> · <span className="whitespace-nowrap">{formatUserDate(at, prefs)}</span>
            </span>
            {reason && <> · <span>{reason}</span></>}
        </span>
    );
};

const PastRequestsCard: React.FC<{
    rows: ReadonlyArray<HydratedServiceRequest>;
    total: number;
    now: number;
    prefs: FormatPrefs;
    iconFor: (serviceType: string) => string;
    onOpen: (r: HydratedServiceRequest) => void;
    onAll: () => void;
}> = ({ rows, total, now, prefs, iconFor, onOpen, onAll }) => (
    <Panel as="section" padding="none" aria-label="Your past requests" data-testid="past-requests">
        <div className="px-[18px] py-[13px] border-b border-line-2">
            <CardHeading
                icon="fa-clock-rotate-left"
                trailing={total > 0 ? (
                    <button type="button" onClick={onAll} className="rounded-md px-1 -mx-1 hover:bg-ghost transition-colors">
                        <MonoLabel size="xs" tone="dim">All {total} →</MonoLabel>
                    </button>
                ) : null}
            >
                YOUR PAST REQUESTS
            </CardHeading>
        </div>
        {rows.length === 0 ? (
            <p className="px-[18px] py-4 text-[12.5px] text-mute">Nothing yet.</p>
        ) : (
            <ul className="divide-y divide-line-2">
                {rows.map((r) => {
                    const rating = r.rated && typeof r.clientRating === 'number' && r.clientRating > 0 ? r.clientRating : null;
                    return (
                        <li key={r.id}>
                            <button
                                type="button"
                                onClick={() => onOpen(r)}
                                className="w-full text-left flex items-start gap-[14px] px-[18px] py-[13px] hover:bg-panel-2 transition-colors"
                            >
                                <i className={cx('fa-solid text-[13px] text-dim w-4 text-center flex-none', iconFor(r.serviceType))} aria-hidden="true" />
                                <span className="flex-1 min-w-0">
                                    <span className="block text-[13px] font-semibold leading-[1.3] text-ink truncate">{r.serviceType} · {r.location}</span>
                                    <PastRequestMeta request={r} now={now} prefs={prefs} />
                                    {/* Their own words with their rating: the server hands them to the request's
                                           own client alone, so here they are only ever the reader's.  */}
                                    {rating !== null && r.clientFeedback && (
                                        <span className="mt-1.5 block font-serif text-[15px] leading-[1.45] text-ink-2 line-clamp-2" data-testid="past-feedback">
                                            &ldquo;{r.clientFeedback}&rdquo;
                                        </span>
                                    )}
                                </span>
                                {rating !== null && (
                                    // role="img": the glyphs are one picture with one name, read as "Rated 4 of 5".
                                    <span role="img" className="text-[11px] tracking-[1px] text-accent flex-none" aria-label={`Rated ${rating} of 5`}>{stars(rating)}</span>
                                )}
                                <StatusChip word={requestWord(r)} size="sm" />
                            </button>
                        </li>
                    );
                })}
            </ul>
        )}
    </Panel>
);

/* ── The rail ────────────────────────────────────────────────────────────── */

const RateCard: React.FC<{ request: HydratedServiceRequest; now: number; onRate: () => void; onDismiss: () => void }> = ({ request, now, onRate, onDismiss }) => (
    // The one card the canvas tints whole — accent border AND body (the form above wears the
    // accent on its frame only).
    <Panel as="section" tone="accent" padding="sm" aria-label="Rate your last job" data-testid="rate-card">
        <div className="flex flex-col gap-[11px]">
            <CardHeading
                icon="fa-star"
                tone="accent"
                trailing={(
                    <button
                        type="button"
                        onClick={onDismiss}
                        aria-label="Dismiss"
                        title="Dismiss"
                        className="flex-none size-7 rounded-md text-dim hover:text-ink hover:bg-ghost transition-colors"
                    >
                        <i className="fa-solid fa-xmark text-[12px]" aria-hidden="true" />
                    </button>
                )}
            >
                RATE YOUR LAST JOB
            </CardHeading>
            {/* "standing" here is the org's, by name. */}
            <p className="text-[12.5px] leading-[1.6] text-mute text-pretty">
                {request.serviceType} at {request.location}, closed {timeAgo(request.closedAt ?? request.updatedAt, now)}. Ratings decide an org's standing in the public directory.
            </p>
            <ActionButton className="w-full" onClick={onRate} {...dialogIntent('rate')}>Leave a rating</ActionButton>
            <p className="text-[12px] leading-[1.5] text-dim text-pretty">Asked once. Dismiss it and it will not come back for this job.</p>
        </div>
    </Panel>
);

/* ── The published numbers ─────────────────────── */

interface PublicNumbers {
    medianPickup: number | null;
    track: TrackRecord;
}

const NO_NUMBERS: PublicNumbers = { medianPickup: null, track: { completed: null, rating: null } };

/**
 * The org's public stats: the SAME resource the front door's AT A GLANCE card reads, so the client home can never show a
 * number the door would not. Org-public data, no session needed. A 404 is the org keeping its page or its stats off, and
 * reads as "no number" like every other failure.
 */
async function fetchPublicNumbers(slug: string, signal: AbortSignal): Promise<PublicNumbers> {
    try {
        const res = await fetch(`/api/public?resource=stats&slug=${encodeURIComponent(slug)}`, { credentials: 'same-origin', signal });
        if (!res.ok) return NO_NUMBERS;
        const stats: unknown = await res.json();
        return { medianPickup: medianPickupFromStats(stats), track: trackRecordFromStats(stats) };
    } catch {
        return NO_NUMBERS;
    }
}

/**
 * Whether the org is answering, on the hero: the crew count, the published median while it answers, and its track record.
 * Each part is drawn only when it is known; with none of them there is no card.
 */
const AnsweringCard: React.FC<{ chip: string | null; answering: boolean; medianPickup: number | null; track: TrackRecord }> = ({ chip, answering, medianPickup, track }) => {
    const sentence = answering && medianPickup !== null ? medianPickupSentence(medianPickup) : null;
    const hasTrack = track.completed !== null || track.rating !== null;
    if (!chip && !sentence && !hasTrack) return null;
    return (
        <div className="flex w-full shrink-0 flex-col gap-2.5 rounded-xl border border-line bg-ground/80 px-5 py-4 backdrop-blur-sm md:w-80" data-testid="org-answering">
            {chip && (
                <p className="flex items-center gap-2.5">
                    <span aria-hidden="true" className={cx('size-2.5 shrink-0 rounded-full', answering ? 'bg-ok' : 'bg-warn')} />
                    <span className="text-dialog text-ink" data-testid="crew-chip">{chip}</span>
                </p>
            )}
            {sentence && <p className="text-body text-ink-2" data-testid="median-sentence">{sentence}</p>}
            {hasTrack && (
                <div className={cx('flex gap-6', (chip || sentence) && 'border-t border-line pt-2.5')} data-testid="track-record">
                    {track.completed !== null && (
                        <p className="flex flex-col gap-0.5">
                            <span className="font-mono text-[17px] font-semibold leading-tight text-ink tabular-nums" data-testid="track-completed">{track.completed}</span>
                            <span className="text-note text-mute">jobs completed</span>
                        </p>
                    )}
                    {track.rating !== null && (
                        <p className="flex flex-col gap-0.5">
                            <span className="font-mono text-[17px] font-semibold leading-tight text-ink tabular-nums" data-testid="track-rating">{track.rating}</span>
                            <span className="text-note text-mute">average rating</span>
                        </p>
                    )}
                </div>
            )}
        </div>
    );
};

/** The two answers Help gives a Client about this page. */
const HOME_HELP = ['raise-a-request', 'why-no-another-request'] as const;

/* ── The view ────────────────────────────────────────────────────────────── */

const ClientHomeView: React.FC<ClientHomeViewProps> = ({ openRateRequestModal }) => {
    const { currentUser, hasPermission, slug } = useAuth();
    const { hydratedServiceRequests, announcements } = useData();
    const { dutyMode, onDutyCount, dutyUnknown } = useMembers();
    const { brandingConfig, serviceTypes, publicPageConfig } = useConfig();
    const { createRequest, dismissRatingAsk, settleRequest } = useRequests();
    const { setActiveView, viewRequestDetails } = useNavActions();
    const { addToast } = useNotification();
    const fmt = useFormatDate();
    const face = useOrgFace();
    const phone = usePhoneBar();
    const whatId = useId();
    // The minute tick: announcement expiry and the 'closed 2d ago' metas are read against it —
    // one clock for the frame, never Date.now() in render.
    const now = useNow();
    const nowMs = now.getTime();

    const orgName = brandingConfig.name || 'this org';
    // The one reading.
    const dutyUnread = dutyUnknown && dutyMode !== 'off';
    const answering = !dutyUnread && orgAnswering(dutyMode, onDutyCount);
    const chip = crewChipLabel(dutyMode, onDutyCount, dutyUnread);
    // The org's switch — read off the boot config as it arrives (the server allowlists it),
    // beside the purpose: recruiting / presence ⇒ off, whatever the stored switch.
    const referral = referralOf(publicPageConfig);

    const services = useMemo(() => serviceTypes.filter((t) => t.isActive), [serviceTypes]);
    const iconFor = useCallback((serviceType: string) => serviceTypes.find((t) => t.name === serviceType)?.icon ?? 'fa-circle-question', [serviceTypes]);

    // The client's slice is their own rows already (the server projects it); the filter is the
    // same defence the old home kept, newest first.
    const mine = useMemo(() => {
        const id = currentUser?.id;
        if (id == null) return [];
        return hydratedServiceRequests
            .filter((r) => r.clientId === id)
            .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    }, [hydratedServiceRequests, currentUser?.id]);

    const activeRequest = useMemo(() => mine.find((r) => isActiveStatus(r.status)) ?? null, [mine]);
    // Asked once — a dismissed ask never returns on this request.
    const pendingRating = useMemo(
        () => mine.find((r) => r.status === ServiceRequestStatus.Success && !r.rated && !r.ratingDismissedAt) ?? null,
        [mine],
    );
    const newest = useMemo(() => mine.slice(0, 3), [mine]);

    const locked = typeof currentUser?.reputation === 'number' && currentUser.reputation <= REQUEST_LOCK_FLOOR;
    // The same permissions the thread reads (fullPermissionMap: request:create sends,
    // request:rate rates and dismisses): a control the viewer may not use is rendered out.
    const canSend = hasPermission('request:create');
    const canRate = hasPermission('request:rate');
    // The lede belongs to the form — an open request or the lock is not "pick what went wrong".
    const showForm = Boolean(currentUser) && !activeRequest && !locked && canSend;

    // The published numbers, read once for the page (the hero and the cards show them whatever the client may do). The
    // slug is the session's; the host is the fallback the public page itself uses. Nothing until they arrive, and nothing
    // when there is nothing: the same word.
    const [numbers, setNumbers] = useState<PublicNumbers>(NO_NUMBERS);
    const signedIn = Boolean(currentUser);
    useEffect(() => {
        if (!signedIn) return;
        const orgSlug = slug || detectSubdomain(window.location.hostname).slug;
        if (!orgSlug) return;
        const ctrl = new AbortController();
        void fetchPublicNumbers(orgSlug, ctrl.signal).then((n) => {
            if (!ctrl.signal.aborted) setNumbers(n);
        });
        return () => ctrl.abort();
    }, [slug, signedIn]);
    const { medianPickup, track } = numbers;

    // The door the public page stashed rides this send, once. Cleared only when the
    // request is actually filed — a refused send has come through no door yet.
    const handleSend = useCallback((payload: SendPayload) => {
        const door = peekArrivalDoor();
        const sent = door ? createRequest(payload, door) : createRequest(payload);
        return sent.then(async (id: unknown) => {
            clearArrivalDoor();
            // The page it opens on next is their requests: the one just sent is in the list before they get there.
            if (typeof id === 'string' && id !== '') await settleRequest(id);
            return id;
        });
    }, [createRequest, settleRequest]);
    const handleSent = useCallback(() => setActiveView('requests'), [setActiveView]);
    const handleDismiss = useCallback((id: string) => {
        dismissRatingAsk(id).catch((err: unknown) => {
            addToast('The ask was not dismissed', null, '', { variant: 'error', description: err instanceof Error ? err.message : 'Try again.' });
        });
    }, [dismissRatingAsk, addToast]);

    if (!currentUser) return null;

    // The member home's audience rule (lib/orgNotices noticesForReader, on what the reader holds): a reader with no
    // member permission gets the Client audience and nothing else. Signed by the org: the client home speaks as the
    // org, never as a member.
    const visibleAnnouncements = noticesForReader(announcements, currentUser, nowMs);

    const live = activeRequest && (
        <LiveRequestCard
            request={activeRequest}
            orgName={orgName}
            viewerId={currentUser.id}
            prefs={fmt.prefs}
            nowMs={nowMs}
            onOpen={() => viewRequestDetails(activeRequest)}
        />
    );

    return (
        // The page is the org's from edge to edge: it gives back <main>'s padding on every side (the dock's room stays).
        <div className="-mx-4 -mt-4 -mb-4 flex min-h-full flex-col md:-mx-6 md:-mt-6 md:-mb-6 lg:-mx-8 lg:-mt-8 lg:-mb-8" data-testid="client-home">
            {/* On a phone, while a request is open, it is the first thing on the page. */}
            {phone && live && <div className={cx(pageBodyClass(), 'pt-4 pb-4')}>{live}</div>}
            <OrgHero
                face={face}
                roomForCard={Boolean(live) && !phone}
                welcome={currentUser ? { name: currentUser.name, avatar: <MemberAvatar person={currentUser} size={phone ? 76 : 116} className="border border-line-strong" /> } : undefined}
                aside={<AnsweringCard chip={chip} answering={answering} medianPickup={medianPickup} track={track} />}
            />
            {!phone && live && <div className={cx(pageBodyClass(), 'relative z-10 -mt-16')}>{live}</div>}

            <PageBody className="flex flex-col gap-6 py-6 md:gap-8 md:py-8">
                <OrgNoticeGroup
                    notices={visibleAnnouncements}
                    signedBy="org"
                    orgName={orgName}
                    orgIconUrl={brandingConfig.iconUrl || undefined}
                    prefs={fmt.prefs}
                    now={nowMs}
                    data-testid="client-notices"
                />

                {/* Two columns: what the org does; the client's own place in the rail. Below xl they stack in reading
                       order: the services (and the form), then the rail. The About is the public page's alone. */}
                <div className="grid grid-cols-1 items-start gap-8 xl:grid-cols-[minmax(0,1fr)_360px]">
                    <div className="flex min-w-0 flex-col gap-8">
                        <section aria-labelledby={whatId} className="flex flex-col gap-4" data-testid="what-we-do">
                            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                                <h2 id={whatId} className="flex items-center gap-[11px] text-[21px] font-semibold leading-[1.25] tracking-[-0.01em] text-ink">
                                    {/* The first step when the form is offered (the request panel below is the second, its mark 2). */}
                                    {showForm && (
                                        <span className="flex-none size-[22px] rounded-md border border-accent-line bg-accent-soft flex items-center justify-center font-mono text-[9.5px] font-bold leading-none text-accent" aria-hidden="true">1</span>
                                    )}
                                    {showForm ? 'Choose a service' : 'What we do'}
                                </h2>
                                {/* The server refuses a second open request, so the form is not offered while one is out. */}
                                {activeRequest && canSend && <p className="text-body text-mute">You can send the next request once this one closes.</p>}
                            </div>
                            {showForm && answering && (
                                // The median is the hero's to say: the lede here is the ask alone. Nobody on shift (or a reading
                                // not taken) is the hero's card and step 2's warning to say, once each.
                                <p className="-mt-2 text-[15px] leading-[1.6] text-mute text-pretty" data-testid="home-lede">{homeLede(answering, orgName, dutyUnread)}</p>
                            )}
                            {showForm ? (
                                <SendForm
                                    services={services}
                                    answering={answering}
                                    dutyMode={dutyMode}
                                    dutyUnread={dutyUnread}
                                    orgName={orgName}
                                    termsOfService={brandingConfig.termsOfService}
                                    medianPickup={medianPickup}
                                    referral={referral}
                                    onSend={handleSend}
                                    onSent={handleSent}
                                />
                            ) : (
                                <>
                                    {!activeRequest && locked && <LockedPanel orgName={orgName} />}
                                    <ServiceCards services={services} pickup={pickupLine(medianPickup)} />
                                </>
                            )}
                        </section>
                    </div>

                    <div className="flex min-w-0 flex-col gap-4" data-testid="client-rail">
                        {pendingRating && canRate && (
                            <RateCard request={pendingRating} now={nowMs} onRate={() => openRateRequestModal(pendingRating)} onDismiss={() => handleDismiss(pendingRating.id)} />
                        )}
                        {/* WHAT THIS ACCOUNT COSTS is My account's alone: the home says nothing about money. */}
                        <ReputationCard reputation={currentUser.reputation} rows={mine} />
                        {/* Joining is offered where a client already is, not only under My account. */}
                        <MembershipCard />
                        <PastRequestsCard rows={newest} total={mine.length} now={nowMs} prefs={fmt.prefs} iconFor={iconFor} onOpen={viewRequestDetails} onAll={() => setActiveView('requests')} />
                        <ClientHelpCard answers={HOME_HELP} />
                    </div>
                </div>
            </PageBody>
        </div>
    );
};

export default ClientHomeView;
