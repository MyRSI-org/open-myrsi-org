import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNow } from '../shared/ui/surface/useNow';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';
import { ActionButton, Banner, Field, Modal, MonoLabel, Reach, Select, SkeletonRows, TextArea } from '../shared/ui';
import { SKELETON_DELAY_MS } from '../shared/ui/surface/useShownAfter';
import { useAuth, useFormatDate } from '../../contexts/AuthContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useMembers } from '../../contexts/MembersContext';
import { useData } from '../../contexts/DataContext';
import { useEam } from '../../contexts/EamContext';
import {
    EAM_ACTIONS, EAM_BODY_MAX, EAM_BODY_REFUSALS, EAM_MERGE_MS, EAM_SEND_PERMISSION, EAM_TEMPLATES, eamBodyLength, eamClock, normaliseEamBody,
    templateKeyOf, type EamTemplateKey,
} from '../../lib/eam';
import type { EamSendPayload, EamStandDownPayload } from '../../types';
import { placeOf } from '../../lib/adminConsole/pages';
import EamDeliveryPanel from '../views/broadcasts/EamDeliveryPanel';
import {
    REACH_AUDIENCE, WING_GONE, WING_NOT_POSTED, applyTemplateTo, backToEveryoneLabel, capEdit, justMyWingLabel, mergeLine, mergeTarget, newRequestId, notReachedLine, people,
    pickSendAnswer, pickStandDownAnswer, reachChannels, refusalWords, guestReachLine, sendFigureOf, sendNotes, standDownCandidates, standDownLine, wingAudience, wingTagWord, wingView,
    type EamSentAnswer, type MergeTarget, type ReachSide, type ReachView, type StandDownCandidate,
} from '../views/broadcasts/eamModel';
import { useEamReach } from './useEamReach';

export interface EamComposerProps {
    open: boolean;
    onClose: () => void;
    /** Open with a template already written in. `stand_down` opens on the stand-down of a live message. */
    template?: EamTemplateKey;
    /**
     * The live message a stand-down names, when the opener knows it (that message's band). Absent,
     * the newest live one; with two or more live, the sender picks.
     */
    eamId?: string;
    /**
     * Sent from this live operation (the commander wall). A NEW message is linked to it and copied into
     * its ops log by the server, which checks the operation is the sender's own org's, visible to them
     * and live before anything is sent. An update or a stand-down carries none.
     */
    operationId?: string;
}

/** The pass's six chips, each with its glyph (designs/Broadcasts.dc.html 1b). */
const TEMPLATE_ICON: Readonly<Record<EamTemplateKey, string>> = {
    rtb: 'fa-rotate-left', abort: 'fa-ban', regroup: 'fa-users-rays', medical: 'fa-kit-medical', hostile: 'fa-crosshairs', stand_down: 'fa-hand',
};

/** The counter turns warn here. */
const COUNTER_WARN_AT = 130;
/** The merge window and the live windows are re-checked against this tab's clock this often while open. */
const CLOCK_STEP_MS = 15_000;

const CHIP = 'flex items-center gap-2.5 min-h-11 sm:min-h-10 px-3 rounded-[9px] border text-left text-[12.5px] font-semibold leading-tight transition-[color,background-color,border-color] duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const CHIP_OFF = 'border-line bg-well text-ink-2 hover:border-line-strong hover:text-ink';
const CHIP_ON = 'border-alert/60 bg-alert/15 text-ink';

/**
 * The emergency action message composer.
 *
 * Free text first and focused on open; six templates beside it, each writing editable words; 140
 * characters counted as the database counts them, an edit past it refused whole (never cut); the kit
 * Reach stating who it reaches before sending — counts only, nobody named, "Every member who gets
 * emergency messages". The count is the confirmation: no confirm step, no arming. No date, time or
 * later control anywhere: an EAM is never scheduled.
 *
 * What a send does is stated before it happens: a new message, an update of one still inside its
 * ten minutes (no new push), or — only when the sender picks the Stand down chip, never read from
 * the words — the stand-down of a live message, through its own action. A failed count never blocks
 * the send. A retry of the same words reuses its request id, so a send that reached the server
 * before its answer was lost is never sent twice. After sending, the composer becomes "Who didn't
 * get it" for that message.
 *
 * Mounted for the one sender permission only (a Client never holds it); a bottom sheet on a phone.
 */
export default function EamComposer({ open, onClose, template, eamId, operationId }: EamComposerProps) {
    const { hasPermission } = useAuth();
    if (!open || !hasPermission(EAM_SEND_PERMISSION)) return null;
    return <ComposerDialog onClose={onClose} template={template} eamId={eamId} operationId={operationId} />;
}

/**
 * This tab's clock, re-read every `stepMs` while mounted (never read during render), and whenever
 * `bump` is called: a caller that knows the exact instant a line stops being true wakes it then.
 */
function useClock(stepMs: number): [now: number, bump: () => void] {
    const tick = useNow(stepMs);
    const [bumpedAt, setBumpedAt] = useState(0);
    const bump = useCallback(() => setBumpedAt(Date.now()), []);
    return [Math.max(tick, bumpedAt), bump];
}

type Plan =
    | { kind: 'send'; figure: number | null }
    | { kind: 'merge'; figure: number | null; target: MergeTarget }
    | { kind: 'stand_down'; figure: number | null; target: StandDownCandidate }
    | { kind: 'stand_down_gone' };

interface Sent extends EamSentAnswer { kind: 'send' | 'merge' | 'stand_down' }

function sentTitle(sent: Sent): string {
    const n = sent.recipients;
    if (sent.kind === 'stand_down') return n === null ? 'Stood down' : `Stood down for ${people(n)}`;
    if (sent.kind === 'merge') return n === null ? 'Updated' : `Updated for ${people(n)}`;
    return n === null ? 'Sent' : `Sent to ${people(n)}`;
}

function ComposerDialog({ onClose, template, eamId, operationId }: Omit<EamComposerProps, 'open'>) {
    const { currentUser } = useAuth();
    const fmt = useFormatDate();
    const { discordConfig } = useConfig();
    const { syncedDiscordRoles } = useMembers();
    const { rpcAction } = useData();
    const { live, refresh } = useEam();
    const [sent, setSent] = useState<Sent | null>(null);
    // Once sent, the count is gone from the screen: no more reads for it.
    const reach = useEamReach(sent === null, operationId);
    const [now, bumpClock] = useClock(CLOCK_STEP_MS);

    const fieldRef = useRef<HTMLTextAreaElement>(null);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const reachAreaRef = useRef<HTMLDivElement>(null);
    const counterId = useId();
    const pingId = useId();
    const targetSelectId = useId();

    const [body, setBody] = useState(() => (template ? applyTemplateTo('', template) : ''));
    const [mode, setMode] = useState<'send' | 'stand_down'>(template === 'stand_down' ? 'stand_down' : 'send');
    const [targetId, setTargetId] = useState<string | null>(eamId ?? null);
    const configuredPing = discordConfig?.eamPingRoleId ?? '';
    const [ping, setPing] = useState<string>(() => configuredPing || 'here');
    // The line under the field after a refused edit. A fresh object each time, so the field re-renders
    // (and the caret is put back) even when the same refusal repeats.
    const [fieldNote, setFieldNote] = useState<{ text: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const [sendError, setSendError] = useState<string | null>(null);
    // The side the sender chose. Only ever `wing` while the wing is offered (below).
    const [side, setSide] = useState<ReachSide>('org');
    // What the composer opened with (a template's words, the EAM it targets): a change to any of it is held.
    const [opened] = useState(() => ({ body, mode, targetId, ping }));
    const discardQuestion = useDiscardQuestion();

    // The request id of the last attempt and the exact payload it was for: a retry of the same
    // payload reuses it (a replay on the server); any change mints a new one.
    const requestRef = useRef<{ key: string; id: string } | null>(null);
    const busyRef = useRef(false);
    const caretRef = useRef<number | null>(null);

    // A caret move asked for by an edit (a template written in, a refused edit put back): applied
    // after the render that shows the text, so it lands on the text the reader sees.
    useLayoutEffect(() => {
        const caret = caretRef.current;
        const el = fieldRef.current;
        if (caret === null || !el) return;
        caretRef.current = null;
        el.setSelectionRange(caret, caret);
    });

    // After sending, the reader is taken to who didn't get it.
    useEffect(() => {
        if (sent) headingRef.current?.focus();
    }, [sent]);

    // {HH:MM} as every EAM sentence says it (lib/eam.ts eamClock): the band above says the same.
    const hhmm = (iso: string) => eamClock(iso, fmt.prefs.timezone);
    const reachReady = reach.status === 'ready' && reach.reach !== null ? reach.reach : null;

    const candidates = useMemo(() => standDownCandidates(live, reachReady, now), [live, reachReady, now]);
    const target = mode !== 'stand_down'
        ? null
        : targetId !== null ? candidates.find((c) => c.eamId === targetId) ?? null : candidates[0] ?? null;
    // "Just my wing": offered to a sender who sits in a unit with someone else in it who gets emergency
    // messages, on a new message only: never from an operation, never on a stand-down. A wing that could not
    // be counted is still offered, plainly.
    const wing = reachReady?.wing ?? null;
    const wingOffered = mode === 'send' && !operationId && wing !== null && (wing.state === 'unavailable' || wing.recipients > 0);
    // The side holds as the sender chose it: a re-read that stops offering the wing never turns the send to
    // everyone. The composer says why and the sender widens it with Back to everyone.
    const onWing = side === 'wing' && mode === 'send' && !operationId;
    // A live wing thread inside its ten minutes still takes the chosen wing's update (the server merges before it asks who is left),
    // so "nobody else in your wing" never hides a send its frozen recipients would read.
    const wingGone = onWing && reachReady !== null && !wingOffered && mergeTarget(reachReady, live, now, 'wing') === null
        ? (wing === null ? WING_GONE.noUnit : WING_GONE.nobody)
        : null;
    const wingReady = onWing && !wingGone && wing?.state === 'ready' ? wing : null;
    const merge = mode === 'send' && !wingGone ? mergeTarget(reachReady, live, now, onWing ? 'wing' : 'org') : null;
    // "Updates the {HH:MM} message. No new push." must not outlive its ten minutes by a tick: a send
    // after them starts a new message that rings everyone. The clock wakes exactly then.
    const mergeEndsAt = merge ? Date.parse(merge.sentAt) + EAM_MERGE_MS : null;
    useEffect(() => {
        if (mergeEndsAt === null || !Number.isFinite(mergeEndsAt)) return undefined;
        const timer = window.setTimeout(bumpClock, Math.max(0, mergeEndsAt - Date.now()));
        return () => window.clearTimeout(timer);
    }, [mergeEndsAt, bumpClock]);

    // From a live operation the figure holds its allied guests too, said in a line under it.
    const sendFigure = onWing ? (wingReady ? wingReady.recipients : null) : reachReady ? sendFigureOf(reachReady) : null;
    const guestLine = !onWing && reachReady ? guestReachLine(reachReady.guests) : null;
    const plan: Plan = mode === 'stand_down'
        ? (target ? { kind: 'stand_down', figure: target.recipients, target } : { kind: 'stand_down_gone' })
        : merge ? { kind: 'merge', figure: merge.recipients, target: merge } : { kind: 'send', figure: sendFigure };
    // The lines under a new message, from the side it goes to.
    const view: ReachView | null = onWing ? (reachReady && !wingGone ? wingView(reachReady) : null) : reachReady;

    // A wing posts nothing to Discord, so it has no ping.
    const discordSet = !onWing && (reachReady ? reachReady.discord.state === 'set' : Boolean(discordConfig?.eamChannelId));
    const showPing = plan.kind === 'send' && discordSet;
    const pingKnown = configuredPing === '' || syncedDiscordRoles.some((r) => r.id === configuredPing);

    const length = eamBodyLength(body);
    const norm = normaliseEamBody(body);
    const canSend = norm.ok;
    const fieldError = fieldNote?.text ?? (!norm.ok && norm.reason === 'control' ? EAM_BODY_REFUSALS.control : undefined);
    const showStandDownChip = candidates.length > 0 || mode === 'stand_down';

    const onBodyChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const next = e.target.value;
        const edit = capEdit(body, next);
        setSendError(null);
        if (edit.refused) {
            // The field keeps what it had; put the caret back where the refused text would have started.
            const grew = next.length - body.length;
            caretRef.current = Math.max(0, (e.target.selectionStart ?? body.length) - Math.max(grew, 0));
            setFieldNote({ text: EAM_BODY_REFUSALS.too_long });
            return;
        }
        setFieldNote(null);
        setBody(edit.value);
    };

    // One line: Enter writes nothing and sends nothing (the send is the button, and the count on it).
    const onBodyKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault();
    };

    const onTemplate = (key: EamTemplateKey) => {
        setSendError(null);
        if (key === 'stand_down') {
            if (mode === 'stand_down') {
                // Pressed again: back to a new message; the words stay for the sender to edit.
                setMode('send');
                fieldRef.current?.focus();
                return;
            }
            // Pressed by the sender: the newest live message, whatever the composer was opened on.
            setMode('stand_down');
            setTargetId(null);
        } else if (mode === 'stand_down') {
            setMode('send');
        }
        const next = applyTemplateTo(body, key);
        const edit = capEdit(body, next);
        if (edit.refused) {
            setFieldNote({ text: EAM_BODY_REFUSALS.too_long });
        } else {
            setFieldNote(null);
            setBody(next);
            caretRef.current = next.length;
        }
        fieldRef.current?.focus();
    };

    // "Count again" goes as the count is asked for: focus moves to the count's box first, where the
    // count that lands (or the next warning) is read next.
    const countAgain = () => {
        reachAreaRef.current?.focus();
        reach.retry();
    };

    const doSend = async () => {
        if (busyRef.current || plan.kind === 'stand_down_gone' || wingGone) return;
        const message = normaliseEamBody(body);
        if (!message.ok) {
            setFieldNote({ text: EAM_BODY_REFUSALS[message.reason] });
            fieldRef.current?.focus();
            return;
        }
        const templateKey = templateKeyOf(message.body);
        // A merge sends the ping too: if the server starts a new message after all, it pings as chosen.
        const pingTarget = plan.kind !== 'stand_down' && discordSet ? ping : null;
        const sendReach: ReachSide = plan.kind !== 'stand_down' && onWing ? 'wing' : 'org';
        // The reach is in the key: narrowing (or widening) after a lost answer is a new request, never a replay of the other side's.
        const key = JSON.stringify([plan.kind === 'stand_down' ? plan.target.eamId : 'send', message.body, templateKey, pingTarget, sendReach]);
        const requestId = requestRef.current?.key === key ? requestRef.current.id : newRequestId();
        requestRef.current = { key, id: requestId };
        busyRef.current = true;
        setBusy(true);
        setSendError(null);
        try {
            if (plan.kind === 'stand_down') {
                const payload: EamStandDownPayload = { eamId: plan.target.eamId, body: message.body, requestId };
                const raw: unknown = await rpcAction(EAM_ACTIONS.standDown, payload);
                setSent({ kind: 'stand_down', ...pickStandDownAnswer(raw, plan.target.eamId) });
            } else {
                const payload: EamSendPayload = {
                    body: message.body,
                    requestId,
                    ...(templateKey ? { templateKey } : {}),
                    ...(pingTarget ? { pingTarget } : {}),
                    // A merge into a live head adds nothing to the operation (the server links NEW heads only).
                    ...(operationId ? { operationId } : {}),
                    ...(sendReach === 'wing' ? { reach: 'wing' as const } : {}),
                };
                const answer = pickSendAnswer(await rpcAction(EAM_ACTIONS.send, payload));
                setSent({ kind: answer.merged ? 'merge' : 'send', ...answer });
            }
            requestRef.current = null;
            // The sender's own band: the provider reads the live messages again (failures are its own to say).
            void Promise.resolve().then(() => refresh()).catch(() => undefined);
        } catch (e) {
            setSendError(refusalWords(e));
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };

    if (sent) {
        return (
            <Modal
                open
                onClose={onClose}
                size="wide"
                title={sentTitle(sent)}
                footer={<ActionButton variant="ghost" onClick={onClose}>Done</ActionButton>}
            >
                {/* People are named, not linked, inside the dialog: a link would change the view behind it. */}
                {sent.eamId
                    ? <EamDeliveryPanel eamId={sent.eamId} headingRef={headingRef} personLink="none" />
                    : <p className="text-[13px] text-ink-2">Find it in Org › Broadcasts.</p>}
            </Modal>
        );
    }

    const notes: string[] = plan.kind === 'send'
        ? [...(guestLine ? [guestLine] : []), ...(view ? sendNotes(view) : onWing && !wingGone ? [WING_NOT_POSTED] : [])]
        : plan.kind === 'merge'
            ? [mergeLine(hhmm(plan.target.sentAt))]
            : plan.kind === 'stand_down' ? [standDownLine(hhmm(plan.target.sentAt), plan.figure)] : [];
    // 28b: "Just my wing (9)" on the everyone side, "Back to everyone (41)" on the wing's; plain words when that
    // side could not be counted (a count never blocks an emergency). Out of the render when the wing is not offered.
    const narrow = !(onWing || (wingOffered && wing)) || plan.kind === 'stand_down' || plan.kind === 'stand_down_gone' ? null : {
        label: onWing
            ? backToEveryoneLabel(reachReady ? reachReady.recipients : null)
            : justMyWingLabel(wing?.state === 'ready' ? wing.recipients : null),
        onNarrow: () => {
            setSendError(null);
            setSide(onWing ? 'org' : 'wing');
        },
    };
    const noteBlock = notes.length > 0 && (
        <ul className="flex flex-col gap-0.5" data-testid="eam-reach-notes">
            {notes.map((line) => <li key={line}>{line}</li>)}
        </ul>
    );

    return (
        <Modal
            open
            onClose={onClose}
            size="standard"
            title={(
                <span className="inline-flex items-center gap-2">
                    <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-alert" />
                    Emergency action message
                </span>
            )}
            consequence={`Sent as ${currentUser?.name ?? ''}`}
            initialFocusRef={fieldRef}
            dirty={!busy && (body !== opened.body || mode !== opened.mode || targetId !== opened.targetId || ping !== opened.ping || side !== 'org')}
            confirmDiscard={discardQuestion}
        >
            <div className="flex flex-col gap-5">
                <div className="relative">
                    <Field label="Message" error={fieldError}>
                        <TextArea
                            ref={fieldRef}
                            value={body}
                            onChange={onBodyChange}
                            onKeyDown={onBodyKeyDown}
                            aria-describedby={counterId}
                            autoComplete="off"
                            className="max-sm:text-base"
                        />
                    </Field>
                    <span
                        id={counterId}
                        data-testid="eam-counter"
                        className={`absolute right-0 top-0 font-mono text-[10.5px] leading-none tabular-nums ${length >= COUNTER_WARN_AT ? 'text-warn' : 'text-faint'}`}
                    >
                        {`${length} / ${EAM_BODY_MAX}`}
                    </span>
                </div>

                <fieldset className="flex min-w-0 flex-col">
                    <MonoLabel as="legend" size="xs" className="mb-2">Fill it in for me</MonoLabel>
                    <div className="grid grid-cols-2 gap-2">
                        {EAM_TEMPLATES.filter((t) => t.key !== 'stand_down' || showStandDownChip).map((t) => {
                            const pressed = t.key === 'stand_down' ? mode === 'stand_down' : mode === 'send' && templateKeyOf(body) === t.key;
                            return (
                                <button
                                    key={t.key}
                                    type="button"
                                    aria-pressed={pressed}
                                    onClick={() => onTemplate(t.key)}
                                    className={`${CHIP} ${pressed ? CHIP_ON : CHIP_OFF}`}
                                >
                                    <i className={`fa-solid ${TEMPLATE_ICON[t.key]} text-[12px] ${pressed ? 'text-alert' : 'text-dim'}`} aria-hidden="true" />
                                    <span className="min-w-0">{t.chip}</span>
                                </button>
                            );
                        })}
                    </div>
                </fieldset>

                {/* The sender picks when there is a choice to make: two or more live messages, or the
                    one the composer was opened on has ended and another is live (never swapped silently). */}
                {mode === 'stand_down' && (candidates.length > 1 || (target === null && candidates.length > 0)) && (
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor={targetSelectId} className="font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint">Message to stand down</label>
                        <Select id={targetSelectId} value={target?.eamId ?? ''} onChange={(e) => setTargetId(e.target.value)}>
                            {target === null && <option value="" disabled>Pick a live message</option>}
                            {candidates.map((c) => {
                                const tag = wingTagWord(c.reach);
                                return <option key={c.eamId} value={c.eamId}>{`${hhmm(c.sentAt)} · ${c.headline}${tag ? ` · ${tag}` : ''}`}</option>;
                            })}
                        </Select>
                    </div>
                )}

                {showPing && (
                    <div className="flex flex-wrap items-center gap-2">
                        <label htmlFor={pingId} className="font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint">Ping</label>
                        <Select id={pingId} value={ping} onChange={(e) => setPing(e.target.value)} className="w-auto max-w-[16rem] py-[7px] text-[12px]">
                            <option value="here">@here</option>
                            <option value="everyone">@everyone</option>
                            {syncedDiscordRoles.map((r) => <option key={r.id} value={r.id}>{`@${r.name}`}</option>)}
                            {!pingKnown && <option value={configuredPing}>{`Default from ${placeOf('connections.discord')}`}</option>}
                            <option value="none">No ping</option>
                        </Select>
                    </div>
                )}

                {/* One box for the count in every state, so "Count again" (which goes as the count is
                    asked for) hands focus to it rather than dropping it out of the dialog. */}
                <div ref={reachAreaRef} tabIndex={-1} className="outline-hidden" data-testid="eam-reach-area">
                {plan.kind === 'stand_down_gone' ? (
                    <p role="status" className="text-[12.5px] text-warn">That message is no longer live.</p>
                ) : plan.figure !== null ? (
                    <Reach
                        total={plan.figure}
                        audience={plan.kind === 'send' ? (wingReady ? wingAudience(wingReady.unitName) : REACH_AUDIENCE) : undefined}
                        channels={plan.kind === 'send' && view ? reachChannels(view) : []}
                        unreachable={plan.kind === 'send' && view
                            ? { count: view.noPushNoNet, line: notReachedLine(view) ?? undefined }
                            : { count: 0 }}
                        note={noteBlock || undefined}
                        send={{ onSend: () => { void doSend(); }, disabled: !canSend }}
                        narrow={narrow ?? undefined}
                        busy={busy}
                    />
                ) : (
                    <div className="flex flex-col gap-3">
                        {wingGone && <Banner tone="warn" title={wingGone} />}
                        {plan.kind === 'send' && !wingGone && (reach.status === 'failed' || onWing) && (
                            <Banner
                                tone="warn"
                                title="Couldn't count who this reaches."
                                action={<ActionButton variant="link" size="sm" onClick={countAgain}>Count again</ActionButton>}
                            >
                                {onWing ? 'It still goes to everyone in your wing who gets emergency messages.' : 'It still goes to everyone who gets emergency messages.'}
                            </Banner>
                        )}
                        {plan.kind === 'send' && reach.status === 'loading' && (
                            <SkeletonRows rows={2} ragged bar="h-5" label="Counting who this reaches" delay={SKELETON_DELAY_MS} />
                        )}
                        {noteBlock && <div className="text-[12px] text-mute">{noteBlock}</div>}
                        <div className="flex flex-wrap items-center gap-2">
                            {!wingGone && (
                                <ActionButton variant="primary" onClick={() => { void doSend(); }} disabled={!canSend} loading={busy}>
                                    {busy ? 'Sending…' : 'Send'}
                                </ActionButton>
                            )}
                            {narrow && (
                                <ActionButton variant="ghost" onClick={narrow.onNarrow} disabled={busy}>{narrow.label}</ActionButton>
                            )}
                        </div>
                    </div>
                )}
                </div>

                {sendError && (
                    <p role="alert" className="flex items-start gap-1.5 text-[12.5px] text-risk">
                        <i className="fa-solid fa-circle-exclamation mt-[2px] text-[11px]" aria-hidden="true" />
                        <span>{sendError}</span>
                    </p>
                )}
            </div>
        </Modal>
    );
}
