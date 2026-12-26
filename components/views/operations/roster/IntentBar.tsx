import React, { useRef, useState } from 'react';
import { OperationStatus, type HydratedOperation } from '../../../../types';
import { ActionButton, MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { OPERATION_INTENTS, OPERATION_INTENT_WORDS, ROLE_REQUEST_MAX, type OperationIntent } from '../../../../lib/operations/intent';
import type { OpTab } from '../../../../lib/addressable';
import { announceDetailChanged } from '../debrief/debriefClient';
import { seatOf } from '../run/runModel';
import { seatNameOf, useStandDown } from './useStandDown';
import type { OpAbilities } from '../shell/shellModel';
import SaveLine from '../../../shared/ui/surface/SaveLine';
import { useFieldSave } from '../../../shared/ui/surface/useFieldSave';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import { inServerWords, useClosedTextPaint } from '../plan/inPlaceWrite';

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

const ICONS: Readonly<Record<OperationIntent, string>> = Object.freeze({ in: 'fa-check', maybe: 'fa-question', cant: 'fa-xmark' });
const ON: Readonly<Record<OperationIntent, string>> = Object.freeze({
    in: 'border-ok/50 bg-ok/12 text-ok',
    maybe: 'border-warn/50 bg-warn/10 text-warn',
    cant: 'border-line-strong bg-well text-ink-2',
});

/**
 * The intent bar: I'm in, Maybe, Can't. "I'm in" puts you on the roster with no seat needed, also while the operation
 * is live (a seatless join); Maybe and Can't are an answer, never a roster row. On the roster with an operation live,
 * the answer is said ("You're in"), and Can't make it becomes Stand down: off your seat, still on the operation. Every
 * answer goes through the server's `operation:set_intent`; its refusals (no room left, a leave the record will not
 * allow) are shown here, in words.
 */
export default function IntentBar({ operation, abilities, onGoTo }: {
    operation: HydratedOperation;
    abilities: OpAbilities;
    /** Open a tab (Take a seat: the seat board on Admin & Logistics). */
    onGoTo: (tab: OpTab) => void;
}) {
    const { rpcAction } = useData() as { rpcAction: (a: string, p: Record<string, unknown>) => Promise<unknown> };
    const { readOperationNow } = useOperations();
    const { confirm } = useNotification();
    const { currentUser } = useAuth();
    const [roleOpen, setRoleOpen] = useState(false);
    const roleRef = useRef<HTMLInputElement>(null);

    const live = operation.status === OperationStatus.Active;
    const onRoster = abilities.onRoster;
    const readMine: OperationIntent | null = onRoster ? 'in' : operation.myIntent ?? null;
    // An answer the server could not read is absent (never null): said, not shown as "no answer yet".
    const mineUnread = !onRoster && operation.myIntent === undefined;
    const seat = seatOf(operation, abilities.meId);
    const seatName = seatNameOf(seat);
    const { standDown, standing, refusal, setRefusal } = useStandDown(operation.id, seatName);
    const me = (operation.participants ?? []).find((p) => p.userId === (abilities.meId ?? currentUser?.id) && !p.timeLeft);
    // The role saves as it is typed, through the same set_intent; once closed it shows as saved until the read brings it.
    const closedRole = useClosedTextPaint<'role'>();
    // Every set_intent goes in the order it was made: the role's (sent as 'in') lands before a Maybe or Out pressed after it,
    // so the member ends on the answer they pressed, never back on 'in'.
    const intentQueueRef = useRef<Promise<unknown>>(Promise.resolve());
    const inOrder = <T,>(write: () => Promise<T>): Promise<T> => {
        const next = intentQueueRef.current.catch(() => undefined).then(write);
        intentQueueRef.current = next;
        return next;
    };
    const role = (closedRole.shown('role', me?.roleRequested?.trim() || '').text ?? '').trim();
    const [roleText, setRoleText] = useState(role);
    const [roleClosing, setRoleClosing] = useState(false);
    const roleSave = useFieldSave<string>((words) => inServerWords(async () => {
        await inOrder(() => rpcAction('operation:set_intent', { operationId: operation.id, intent: 'in', role: words }));
        announceDetailChanged(operation.id);
        void readOperationNow(operation.id);
    })(), { record: `${operation.id}:role` });
    // The answer shows pressed at once and stands until the read after the write. Its slice is the DETAIL's own (the viewer's
    // flags, a new object with every read): the roster flag and the answer are one read there (mergeOperationDetail), where the
    // list row may land first.
    const answerPaint = usePendingAct<OperationIntent>({
        slice: operation.viewer,
        send: (action, payload) => inServerWords(async () => {
            // Everything the role box held when the answer was pressed goes first, then this answer behind it: one queued behind
            // a role write still out goes once that write lands. Only then does the answer join the queue, so no role typed
            // before the press sets 'in' after it.
            await roleSave.settled();
            return inOrder(() => rpcAction(action, payload));
        })(),
    });
    const mine = answerPaint.shown(operation.id, readMine);
    const roleLost = roleSave.state.status === 'failed' || roleSave.state.status === 'stale';
    // Done waits for what was typed to land; a refusal keeps the box open with its words.
    if (roleClosing && !roleSave.held && !roleLost) {
        setRoleClosing(false);
        setRoleOpen(false);
        closedRole.close('role', roleText.trim(), me?.roleRequested?.trim() || '');
    }
    const closeRole = () => {
        roleSave.flush();
        setRoleClosing(true);
    };

    const answer = async (intent: OperationIntent) => {
        if (intent === mine) return;
        // Leaving the roster before go-live gives up a held seat: said before it is sent.
        if (intent !== 'in' && mine === 'in' && onRoster && seat) {
            const ok = await confirm({ title: 'Give up your seat?', message: `${seatName} opens for someone else.`, confirmText: OPERATION_INTENT_WORDS[intent], variant: 'warning' });
            if (!ok) return;
        }
        setRefusal(null);
        // A role waiting for its pause goes now, ahead of the answer (the send above waits for it).
        roleSave.flush();
        const res = await answerPaint.act({
            key: operation.id, paint: intent, action: 'operation:set_intent', payload: { operationId: operation.id, intent },
            reconcile: () => {
                announceDetailChanged(operation.id);
                return readOperationNow(operation.id);
            },
        });
        if (!res.ok) setRefusal(res.words);
    };

    // Live and on the roster: the answer is given. Say it, with the one move left.
    if (live && onRoster) {
        return (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2" data-testid="intent-bar" data-op-home="intent" data-intent="in">
                <span className={cx('inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[12.5px] font-semibold', ON.in)}>
                    <i className="fa-solid fa-check text-[11px]" aria-hidden="true" />You&apos;re in
                </span>
                <span className="min-w-0 truncate text-[12.5px] text-ink-2" data-testid="intent-seat">{seat ? seatName : 'No seat'}</span>
                <span className="flex-1" aria-hidden="true" />
                {seat ? (
                    <ActionButton size="sm" variant="ghost" loading={standing} onClick={() => { void standDown(); }}>Stand down</ActionButton>
                ) : (
                    <ActionButton size="sm" variant="link" trailing={<i className="fa-solid fa-arrow-right" />} onClick={() => onGoTo('admin')}>Take a seat</ActionButton>
                )}
                {refusal && <p role="alert" className="basis-full text-[12px] text-risk">{refusal}</p>}
            </div>
        );
    }

    return (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2" data-testid="intent-bar" data-op-home="intent" data-intent={mine ?? undefined}>
            <MonoLabel size="xs" weight="bold" tone={live ? 'ok' : 'faint'} className="tracking-[0.14em] @max-[40rem]:hidden" id={`intent-label-${operation.id}`}>
                {live ? 'Live now' : 'Coming?'}
            </MonoLabel>
            <div role="group" aria-labelledby={`intent-label-${operation.id}`} className="flex min-w-0 flex-1 gap-1.5 @min-[40rem]:flex-none">
                {OPERATION_INTENTS.map((intent) => {
                    const on = mine === intent;
                    return (
                        <button
                            key={intent}
                            type="button"
                            aria-pressed={on}
                            onClick={() => { void answer(intent); }}
                            data-testid={`intent-${intent}`}
                            className={cx(
                                'inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg border px-3 text-[12.5px] font-semibold whitespace-nowrap @min-[40rem]:min-h-9 @min-[40rem]:flex-none',
                                'motion-safe:transition-[background-color,border-color,color,scale] duration-150 active:scale-[0.97]',
                                on ? ON[intent] : 'border-line bg-panel text-mute hover:border-line-strong hover:text-ink',
                                FOCUS,
                            )}
                        >
                            <i className={cx('fa-solid text-[11px]', ICONS[intent])} aria-hidden="true" />
                            {OPERATION_INTENT_WORDS[intent]}
                        </button>
                    );
                })}
            </div>
            {/* "Role I'd like" (v15's role request returns): only once you're in, before go-live. */}
            {mine === 'in' && !live && (
                roleOpen ? (
                    <div className="flex min-w-0 basis-full flex-wrap items-center gap-x-2 gap-y-1 @min-[40rem]:basis-auto" data-testid="intent-role-form">
                        <label className="sr-only" htmlFor={`intent-role-${operation.id}`}>Role I&apos;d like</label>
                        <input
                            ref={roleRef}
                            id={`intent-role-${operation.id}`}
                            value={roleText}
                            onChange={(e) => { setRoleText(e.target.value); setRoleClosing(false); roleSave.change(e.target.value.trim()); }}
                            onBlur={() => roleSave.flush()}
                            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); closeRole(); } }}
                            maxLength={ROLE_REQUEST_MAX}
                            placeholder="Role I'd like"
                            autoComplete="off"
                            autoFocus
                            className={cx('min-h-9 min-w-0 flex-1 rounded-lg border border-line bg-well px-3 text-[12.5px] text-ink placeholder:text-mute @min-[40rem]:w-44', FOCUS)}
                        />
                        <ActionButton size="sm" variant="link" onClick={closeRole}>Done</ActionButton>
                        <SaveLine state={roleSave.state} onRetry={roleSave.retry} className="basis-full" />
                    </div>
                ) : (
                    <button type="button" onClick={() => { setRoleText(role); setRoleOpen(true); }} data-testid="intent-role"
                        className={cx('inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-[12px] text-dim hover:text-ink', FOCUS)}>
                        <i className={cx('fa-solid text-[10px]', role ? 'fa-pen' : 'fa-plus')} aria-hidden="true" />
                        <span className="truncate">{role ? `Role: ${role}` : "Role I'd like"}</span>
                    </button>
                )
            )}
            {mineUnread && mine === null && !refusal && (
                <p className="basis-full text-[12px] text-dim @min-[40rem]:basis-auto" data-testid="intent-unread">
                    <i className="fa-solid fa-triangle-exclamation mr-1.5 text-warn" aria-hidden="true" />Couldn&apos;t read your answer.
                </p>
            )}
            {refusal && <p role="alert" className="basis-full text-[12px] text-risk" data-testid="intent-refusal">{refusal}</p>}
        </div>
    );
}
