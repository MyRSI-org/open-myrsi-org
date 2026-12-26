import React, { useCallback, useEffect, useRef, useState } from 'react';
import { academyErrWords } from '../academyRefusal';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, Field, TextArea } from '../../../shared/ui';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import { usePressedAgain } from '../../../shared/ui/surface/usePressedAgain';
import { cx } from '../../../shared/ui/surface/cx';
import type { AcademyEnrollmentRequest } from '../../../../types';
import { AcademyCard, AcademySkeleton, AcademyUnavailable, PersonChip } from '../learning/learningParts';

/**
 * Sign-off's "Every ask to join": members asking for a place on a run they cannot join themselves, read through
 * `academy:list_enrollment_requests` (the one v15 read a mounted screen still needs; the instruction reader sends an
 * instructor only their own runs' asks). Moved off the retired v15 Sign-off tab onto the shared tokens, its card header in
 * the accent. Give a place and Decline (with an optional reason the learner sees) send `academy:decide_enrollment_request`;
 * the server re-checks the run (assertCanRunSession). The decision stands in the row's place of its two acts from the press
 * (the row stays, so nothing moves up under the finger) until a read that began after the answer lands, or comes back with
 * the refusal's words. The count is the read's. A failed read says so with Try again, never "Nobody is waiting".
 */

/** The refusal's own words, never its support reference. */
const errWords = academyErrWords;

/** How long an ask has waited, warn-toned once it is over a week. */
function waitedFor(iso: string | null | undefined, now: number = Date.now()): { text: string; stale: boolean } {
    if (!iso) return { text: '', stale: false };
    const days = Math.floor((now - new Date(iso).getTime()) / 86_400_000);
    if (!Number.isFinite(days)) return { text: '', stale: false };
    if (days < 1) return { text: 'asked today', stale: false };
    if (days === 1) return { text: 'asked 1 day ago', stale: false };
    return { text: `asked ${days} days ago`, stale: days > 7 };
}

export default function AsksToJoin() {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [rows, setRows] = useState<AcademyEnrollmentRequest[] | null>(null);
    const [failed, setFailed] = useState(false);
    // Each open decline form, by its ask, with the reason written in it: a decision on one ask never closes another's form or
    // drops its reason, and a reason never outlives its ask.
    const [declining, setDeclining] = useState<ReadonlyMap<string, string>>(() => new Map());
    const setReason = useCallback((id: string, reason: string | null) => setDeclining((open) => {
        if (reason === null && !open.has(id)) return open;
        const next = new Map(open);
        if (reason === null) next.delete(id);
        else next.set(id, reason);
        return next;
    }), []);

    // The reads are ordered: one that began before a later one never lands after it.
    const seqRef = useRef(0);
    const load = useCallback(async () => {
        const mine = ++seqRef.current;
        const got = await (rpcAction('academy:list_enrollment_requests', {}) as Promise<AcademyEnrollmentRequest[]>).catch(() => null);
        if (mine !== seqRef.current) return;
        setRows(got ?? []);
        setFailed(got === null);
    }, [rpcAction]);

    useEffect(() => { void (async () => { await load(); })(); }, [load]);

    const decisions = usePendingAct<'given' | 'declined'>({ slice: rows, send: rpcAction });
    const { act } = decisions;
    // A decline folds its form, so the next row's acts come up under the finger: a double click there is one decline.
    const folded = usePressedAgain();
    const decide = useCallback(async (r: AcademyEnrollmentRequest, approve: boolean, declineReason?: string) => {
        if (folded('form', !approve)) return;
        // The row's form folds under the decision painted from the press; it closes only when its own decision is answered.
        const res = await act({
            key: r.id, paint: approve ? 'given' : 'declined', action: 'academy:decide_enrollment_request',
            payload: { requestId: r.id, approve, reason: declineReason?.trim() || null }, reconcile: load,
        });
        if (res.ok) {
            setReason(r.id, null);
            addToast(approve ? 'Place given' : 'Ask declined', null, '', { variant: 'success' });
            return;
        }
        // Refused: the row's own form (a decline's, with the reason that was written) comes back as it was.
        addToast(errWords(new Error(res.words)) ?? res.words, null, '', { variant: 'error' });
    }, [act, addToast, load, folded, setReason]);

    const count = rows && !failed ? rows.length.toLocaleString('en-GB') : undefined;
    return (
        <AcademyCard title="Every ask to join" icon="fa-door-open" aside={count} data-testid="signoff-asks">
            {!rows
                ? <AcademySkeleton rows={2} label="Loading the asks to join" />
                : failed
                    ? <AcademyUnavailable what="the asks to join" onRetry={() => void load()} data-testid="asks-unavailable" />
                    : rows.length === 0
                        ? <p className="px-4 py-3.5 text-[12.5px] text-mute">Nobody is waiting for a place.</p>
                        : (
                            <ul className="divide-y divide-line-2">
                                {rows.map((r) => {
                                    const waited = waitedFor(r.createdAt);
                                    const decided = decisions.pending.get(r.id) ?? null;
                                    const reason = declining.get(r.id);
                                    return (
                                        <li key={r.id} className="flex flex-col gap-2.5 px-4 py-3.5" data-testid="ask-row">
                                            <div className="flex flex-col gap-2.5 md:flex-row md:items-start">
                                                <div className="flex min-w-0 flex-1 flex-col gap-1">
                                                    {r.student
                                                        ? <PersonChip person={{ id: r.student.id, name: r.student.name, avatarUrl: r.student.avatarUrl || null }} className="self-start" />
                                                        : <p className="text-[13.5px] font-semibold text-ink">A member</p>}
                                                    {/* On a phone each fact takes its own line and the dots go, so no line ends on a dangling "·". */}
                                                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-2 max-md:flex-col max-md:items-start max-md:gap-y-0.5" data-testid="ask-meta">
                                                        <span>{r.courseTitle || 'A course'}</span>
                                                        {r.sessionTitle && <><span aria-hidden="true" className="text-faint max-md:hidden">·</span><span>{r.sessionTitle}</span></>}
                                                        {waited.text && <><span aria-hidden="true" className="text-faint max-md:hidden">·</span><span className={waited.stale ? 'text-warn' : 'text-mute'}>{waited.text}</span></>}
                                                    </p>
                                                    {r.message && <p data-capture="classified" className="text-[12.5px] italic text-mute wrap-break-word">{`“${r.message}”`}</p>}
                                                </div>
                                                {decided
                                                    ? (
                                                        <p className={cx('inline-flex items-center gap-1.5 text-[12.5px] max-md:min-h-11 md:justify-end', decided === 'given' ? 'text-ok' : 'text-mute')} data-testid="ask-decided">
                                                            <i className={cx('fa-solid text-[11px]', decided === 'given' ? 'fa-circle-check' : 'fa-circle-xmark')} aria-hidden="true" />
                                                            {decided === 'given' ? 'Place given' : 'Declined'}
                                                        </p>
                                                    )
                                                    : (
                                                        <div className="flex flex-wrap gap-2 md:justify-end">
                                                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setReason(r.id, reason ?? '')}>
                                                                Decline
                                                            </ActionButton>
                                                            <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={() => void decide(r, true)}>
                                                                Give a place
                                                            </ActionButton>
                                                        </div>
                                                    )}
                                            </div>
                                            {reason !== undefined && !decided && (
                                                <div className="flex flex-col gap-2 border-t border-line-2 pt-2.5">
                                                    <Field label="Why (optional)" hint={`${r.student?.name || 'They'} will see it.`}>
                                                        <TextArea value={reason} rows={2} onChange={(e) => setReason(r.id, e.target.value.slice(0, 500))}
                                                            placeholder="This intake is full. I'll add you to the next one." />
                                                    </Field>
                                                    <div className="flex flex-wrap items-center justify-end gap-2">
                                                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setReason(r.id, null)}>Cancel</ActionButton>
                                                        <ActionButton variant="danger" size="sm" className="max-md:min-h-11"
                                                            onClick={() => void decide(r, false, reason)}>
                                                            Decline the ask
                                                        </ActionButton>
                                                    </div>
                                                </div>
                                            )}
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
        </AcademyCard>
    );
}
