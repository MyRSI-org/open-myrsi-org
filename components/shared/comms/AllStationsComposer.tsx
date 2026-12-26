import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useDiscardQuestion } from '../useDiscardQuestion';
import { ActionButton, Banner, Field, Modal, Reach, SkeletonRows, TextArea } from '../ui';
import { SKELETON_DELAY_MS } from '../ui/surface/useShownAfter';
import { useAuth } from '../../../contexts/AuthContext';
import { useCommsNets } from '../../../contexts/DataContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { EAM_BODY_MAX, EAM_BODY_REFUSALS, eamBodyLength } from '../../../lib/eam';
import { normaliseCallBody } from '../../../lib/commsVoice';
import { capEdit, people } from '../../views/broadcasts/eamModel';
import { ANSWER_UNREADABLE_CODE, refusalOf } from '../../views/tools/commsNetsModel';

/**
 * The all-stations call (the one-net reach). Text, because voice traffic is not a record: pinned on the net in
 * the dock for two hours, a bell row to everyone on it. The composer is the EAM's rules on a smaller reach.
 *
 *   - the reach is stated before sending, with the kit Reach: how many of this org's members are on the net now
 *     (comms:call_reach, the sender left out), "On {Net} now", and how long it stays. The count IS the
 *     confirmation: no confirm step. Nobody on it reads "Nobody" and there is no send button.
 *   - no send without a count (REACH IS STATED BEFORE SENDING): a count that failed says so and offers to count again;
 *   - 140 characters counted as the database counts them, an edit past it refused whole (never cut), a hidden
 *     character refused (lib/eam.ts, the server's own check);
 *   - while it is open the count is asked again every 15 s (people join and leave nets), never while the tab is
 *     hidden, and afresh before any send once it is shown again; the call's own answer says how many it reached.
 *
 * Opened only by a viewer the board offers it to (comms:manage, or the lead of the unit whose net it is); the server
 * re-checks both. The kit Modal is a bottom sheet under 640 px.
 */
export interface AllStationsNet {
    room: string;
    name: string;
}

export interface AllStationsComposerProps {
    /** The net to call; null renders nothing. */
    net: AllStationsNet | null;
    onClose: () => void;
}

/** How often the reach is asked again while the composer is open (comms:call_reach is bounded at 20 a minute). */
export const REACH_RECOUNT_MS = 15_000;
/** The counter turns warn here (the EAM composer's threshold). */
const COUNTER_WARN_AT = 130;

type ReachState = { status: 'loading' } | { status: 'ready'; onNet: number } | { status: 'failed' };

/** 1j: a net bound to a Discord channel also gets the call there; the line names the channel when the server could. */
function postedIn(channelName: string | null | undefined): string {
    return channelName ? ` and posted in #${channelName}` : '';
}

export default function AllStationsComposer({ net, onClose }: AllStationsComposerProps) {
    if (net === null) return null;
    return <ComposerDialog key={net.room} net={net} onClose={onClose} />;
}

function ComposerDialog({ net, onClose }: { net: AllStationsNet; onClose: () => void }) {
    const { currentUser } = useAuth();
    const { callReach, callNet } = useCommsNets();
    const { addToast } = useNotification();
    const fieldRef = useRef<HTMLTextAreaElement>(null);
    const caretRef = useRef<number | null>(null);
    const counterId = useId();

    const [body, setBody] = useState('');
    const [fieldNote, setFieldNote] = useState<{ text: string } | null>(null);
    const [reach, setReach] = useState<ReachState>({ status: 'loading' });
    const [busy, setBusy] = useState(false);
    const [sendError, setSendError] = useState<string | null>(null);
    const busyRef = useRef(false);
    // MyRSI answered the call and this page could not read the answer: the call went, so nothing is left to send here
    // (a second press would pin it twice and ring everybody again). The composer says so and offers no send.
    const [wentUnread, setWentUnread] = useState<string | null>(null);
    const discardQuestion = useDiscardQuestion();
    const wentRef = useRef(false);

    // The count: on open, again every 15 s, and on "Count again". The latest answer wins; a failed recount after a
    // good one says so rather than keep a figure nobody can vouch for any more. Nothing is asked while the tab is
    // hidden; back on screen the old figure is not "now" any more, so it is counted again before a send.
    const seqRef = useRef(0);
    const count = useCallback(() => {
        if (wentRef.current) return;
        const seq = ++seqRef.current;
        callReach(net.room).then(
            (onNet) => { if (seq === seqRef.current) setReach({ status: 'ready', onNet }); },
            () => { if (seq === seqRef.current) setReach({ status: 'failed' }); },
        );
    }, [callReach, net.room]);
    useEffect(() => {
        let timer: number | null = null;
        const start = () => {
            if (timer === null) timer = window.setInterval(count, REACH_RECOUNT_MS);
        };
        const stop = () => {
            if (timer !== null) window.clearInterval(timer);
            timer = null;
        };
        const onVisibility = () => {
            if (document.visibilityState === 'hidden') {
                stop();
                seqRef.current += 1;
                return;
            }
            setReach({ status: 'loading' });
            count();
            start();
        };
        count();
        if (document.visibilityState !== 'hidden') start();
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            stop();
            document.removeEventListener('visibilitychange', onVisibility);
            seqRef.current += 1;
        };
    }, [count]);

    // A caret put back after a refused edit lands on the text the reader sees.
    useLayoutEffect(() => {
        const caret = caretRef.current;
        const el = fieldRef.current;
        if (caret === null || !el) return;
        caretRef.current = null;
        el.setSelectionRange(caret, caret);
    });

    const length = eamBodyLength(body);
    const norm = normaliseCallBody(body);
    const fieldError = fieldNote?.text ?? (!norm.ok && norm.refusal === 'control' ? EAM_BODY_REFUSALS.control : undefined);

    const onBodyChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const next = e.target.value;
        const edit = capEdit(body, next);
        setSendError(null);
        if (edit.refused) {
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

    const send = async () => {
        if (busyRef.current || wentRef.current) return;
        const text = normaliseCallBody(body);
        if (!text.ok) {
            setFieldNote({ text: EAM_BODY_REFUSALS[text.refusal] });
            fieldRef.current?.focus();
            return;
        }
        busyRef.current = true;
        setBusy(true);
        setSendError(null);
        try {
            const result = await callNet(net.room, text.body);
            addToast(
                `${result.reached > 0 ? `Sent to ${people(result.reached)} on ${net.name}` : `Pinned on ${net.name}`}${postedIn(result.discordChannelName)}`,
                null,
                '',
                {
                    variant: 'success',
                    description: result.reached > 0
                        ? 'It stays pinned on the net for 2 hours.'
                        : 'Nobody was on it when it went. It stays pinned on the net for 2 hours.',
                },
            );
            onClose();
        } catch (e) {
            const r = refusalOf(e);
            if (r.code === ANSWER_UNREADABLE_CODE) {
                wentRef.current = true;
                setWentUnread(r.message);
            } else {
                setSendError(r.message);
            }
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            size="standard"
            title={(
                <span className="inline-flex items-center gap-2">
                    <i className="fa-solid fa-bullhorn text-[13px] text-accent" aria-hidden="true" />
                    {`All stations · ${net.name}`}
                </span>
            )}
            consequence={currentUser ? `Sent as ${currentUser.name}` : undefined}
            initialFocusRef={fieldRef}
            dirty={body.trim() !== '' && !busy}
            confirmDiscard={discardQuestion}
            data-testid="all-stations-composer"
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
                        data-testid="all-stations-counter"
                        className={`absolute right-0 top-0 font-mono text-[10.5px] leading-none tabular-nums ${length >= COUNTER_WARN_AT ? 'text-warn' : 'text-faint'}`}
                    >
                        {`${length} / ${EAM_BODY_MAX}`}
                    </span>
                </div>

                {wentUnread !== null ? (
                    <p role="status" data-testid="all-stations-went" className="flex items-start gap-1.5 text-[12.5px] text-warn">
                        <i className="fa-solid fa-triangle-exclamation mt-[2px] text-[11px]" aria-hidden="true" />
                        <span>{wentUnread}</span>
                    </p>
                ) : reach.status === 'ready' ? (
                    <Reach
                        total={reach.onNet}
                        audience={`On ${net.name} now`}
                        channels={[]}
                        unreachable={{ count: 0 }}
                        // What a send does — said only when there is a send (nobody on it: no button, nothing to explain).
                        note={reach.onNet > 0 ? `It stays pinned on ${net.name} for 2 hours.` : undefined}
                        send={{ onSend: () => { void send(); }, disabled: !norm.ok }}
                        busy={busy}
                        data-testid="all-stations-reach"
                    />
                ) : reach.status === 'failed' ? (
                    <Banner
                        tone="warn"
                        title={`Couldn't count who's on ${net.name}.`}
                        action={<ActionButton variant="link" size="sm" onClick={() => { setReach({ status: 'loading' }); count(); }}>Count again</ActionButton>}
                    >
                        It sends once the count is in.
                    </Banner>
                ) : (
                    <SkeletonRows rows={2} ragged bar="h-5" label={`Counting who's on ${net.name}`} delay={SKELETON_DELAY_MS} />
                )}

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
