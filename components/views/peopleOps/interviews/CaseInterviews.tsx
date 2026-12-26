import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActionButton, Field, MonoLabel, Select, SkeletonRows } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { cx } from '../../../shared/ui/surface/cx';
import type { PeopleInterviewRow } from '../../../../lib/peopleOpsReads';
import type { InterviewSheetView } from '../peopleOpsClient';
import { ReadFailed } from '../ReadFailed';
import { slotWords } from '../recruitment/recruitmentModel';
import { isSeated, panelLine, seatOffWords, sittingIds } from './interviewsModel';
import InterviewProtocol from './InterviewProtocol';
import { SittingNames } from './SittingNames';

/**
 * An application's case file › Interviews, on `people_interviews?case=` (the case's interviews through caseAccess at full on
 * it: a recused caseworker, a party and the candidate read none) and the kept writers. Each verb on its own permission,
 * hidden without it: Reschedule (hr:recruiter, opened on the sheet), Reassign the lead, Reopen a complete one and Delete
 * (hr:manager, the last two confirmed), each of those only on a row the viewer may write (`mayWrite`: full with write on the
 * case). Conduct is the seat's (the protocol inline, its own answers until the verdict), View a caseworker's (the combined
 * sheet).
 */

type Act = (action: string, payload: Record<string, unknown>) => Promise<unknown>;

export interface CaseInterviewsProps {
    caseId: string;
    load: (caseId: string) => Promise<PeopleInterviewRow[]>;
    loadSheet: (id: string) => Promise<InterviewSheetView>;
    act: Act;
    viewerId: number;
    can: (permission: string) => boolean;
    now: number;
    timeZone?: string;
    protocolOf: (templateId: number | null) => { name: string; questions: number } | null;
    nameOf: (userId: number) => string;
    /** Who may lead an interview (Reassign's list); read when Reassign opens. */
    loadInterviewers: () => Promise<Array<{ id: number; name: string }>>;
    confirm: (o: { title: string; message: string; confirmText: string; variant: 'danger' }) => Promise<boolean>;
    onSchedule?: () => void;
    onReschedule: (row: PeopleInterviewRow) => void;
    /** After a write lands (the case file re-reads its log). */
    onChanged?: () => void;
    onRefused: (err: unknown, fallback: string) => void;
    refreshSignal?: number;
    /** The application is decided: nothing is rescheduled or reassigned on it (v15 hid Edit on a decided case). */
    decided?: boolean;
}

const RECRUITER = 'hr:recruiter';
const MANAGER = 'hr:manager';

type ReadState = { status: 'loading' } | { status: 'error'; words?: string } | { status: 'ready'; rows: PeopleInterviewRow[] };

const wordsOf = (err: unknown): string | undefined => (err instanceof Error && err.message && !/^Failed to fetch|unreadable$/.test(err.message) ? err.message : undefined);

export default function CaseInterviews(p: CaseInterviewsProps) {
    const { caseId, load, viewerId, can, now, timeZone, protocolOf, nameOf, refreshSignal = 0, decided = false } = p;
    const recruiter = can(RECRUITER);
    const manager = can(MANAGER);
    const [state, setState] = useState<ReadState>({ status: 'loading' });
    const [openId, setOpenId] = useState<string | null>(null);
    const [reassigning, setReassigning] = useState<{ id: string; choice: string; people: Array<{ id: number; name: string }> | null } | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const seqRef = useRef(0);

    const read = useCallback(() => {
        const mine = ++seqRef.current;
        load(caseId).then(
            (rows) => { if (mine === seqRef.current) setState({ status: 'ready', rows }); },
            (err: unknown) => { if (mine === seqRef.current) setState({ status: 'error', words: wordsOf(err) }); },
        );
    }, [caseId, load]);
    useEffect(() => { read(); }, [read, refreshSignal]);

    const run = async (id: string, action: string, payload: Record<string, unknown>, fallback: string): Promise<boolean> => {
        setBusy(id);
        try {
            await p.act(action, payload);
            p.onChanged?.();
            read();
            return true;
        } catch (err) {
            p.onRefused(err, fallback);
            return false;
        } finally {
            setBusy(null);
        }
    };

    const openReassign = (row: PeopleInterviewRow) => {
        setReassigning({ id: row.id, choice: '', people: null });
        p.loadInterviewers().then(
            (people) => setReassigning((r) => (r && r.id === row.id ? { ...r, people: people.filter((x) => x.id !== row.interviewerId) } : r)),
            (err: unknown) => { setReassigning(null); p.onRefused(err, "The interviewers couldn't be read. Try again."); },
        );
    };
    const reassign = async (row: PeopleInterviewRow, newInterviewerId: number) => {
        if (await run(row.id, 'hr:update_interview_interviewer', { interviewId: row.id, newInterviewerId }, "That interview wasn't reassigned. Try again.")) setReassigning(null);
    };
    const reopen = async (row: PeopleInterviewRow) => {
        const ok = await p.confirm({ title: 'Reopen this interview?', message: 'It goes back to scheduled and the panel can answer again.', confirmText: 'Reopen', variant: 'danger' });
        if (ok) await run(row.id, 'hr:reopen_interview', { interviewId: row.id }, "That interview wasn't reopened. Try again.");
    };
    const remove = async (row: PeopleInterviewRow) => {
        const ok = await p.confirm({ title: 'Delete this interview?', message: 'Its answers and verdict go with it. This cannot be undone.', confirmText: 'Delete', variant: 'danger' });
        if (ok) await run(row.id, 'hr:delete_interview', { interviewId: row.id }, "That interview wasn't deleted. Try again.");
    };

    const rowOf = (row: PeopleInterviewRow) => {
        const seated = isSeated(row, viewerId);
        const done = row.completedAt !== null;
        const open = openId === row.id;
        const protocol = protocolOf(row.templateId);
        const words = protocol ? `${protocol.name} · ${protocol.questions} ${protocol.questions === 1 ? 'question' : 'questions'}` : '';
        const sits = sittingIds(row, viewerId).length > 0;
        const when = row.completedAt ?? row.scheduledAt;
        const verb = seated && !done ? 'Conduct' : (seated || recruiter) ? 'View' : null;
        const pending = busy === row.id;
        const choosing = reassigning?.id === row.id ? reassigning : null;
        return (
            <li key={row.id} className={cx('min-w-0 border-b border-line-2 last:border-b-0', open && 'bg-panel-2')} data-case-interview={row.id}>
                <div className="flex min-w-0 flex-col gap-2 px-4 py-3 md:flex-row md:items-center md:justify-between">
                    <span className="flex min-w-0 flex-col">
                        <span className="font-mono text-[12px] font-bold tabular-nums text-ink">{when ? slotWords(when, now, timeZone) : 'No slot yet'}</span>
                        {(words || sits) && (
                            <span className="truncate text-[11.5px] text-mute" data-interview-line="">
                                {words}{words && sits && ' · '}{sits && <SittingNames row={row} viewerId={viewerId} nameOf={nameOf} now={now} />}
                            </span>
                        )}
                        {!done && row.recusedSeats && row.recusedSeats.length > 0 && (
                            <span className="text-[11.5px] text-warn" data-interview-seat-off="">
                                {seatOffWords(row.recusedSeats.map(nameOf), recruiter && !decided && row.mayWrite)}
                            </span>
                        )}
                    </span>
                    <span className="flex flex-wrap items-center gap-2 md:justify-end">
                        {done && <MonoLabel size="xs" tone="ok">Complete</MonoLabel>}
                        {recruiter && !done && !decided && row.mayWrite && (
                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={pending} onClick={() => p.onReschedule(row)} data-verb="reschedule">Reschedule</ActionButton>
                        )}
                        {manager && !done && !decided && !choosing && row.mayWrite && (
                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={pending} onClick={() => openReassign(row)} data-verb="reassign">Reassign</ActionButton>
                        )}
                        {manager && done && row.mayWrite && (
                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={pending} onClick={() => { void reopen(row); }} data-verb="reopen">Reopen</ActionButton>
                        )}
                        {manager && row.mayWrite && (
                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={pending} onClick={() => { void remove(row); }} data-verb="delete">Delete</ActionButton>
                        )}
                        {verb && (
                            <ActionButton
                                variant={verb === 'Conduct' ? 'primary' : 'ghost'}
                                size="sm"
                                className="max-md:min-h-11"
                                aria-expanded={open}
                                onClick={() => setOpenId(open ? null : row.id)}
                                data-verb={verb.toLowerCase()}
                            >
                                {open ? 'Close' : verb}
                            </ActionButton>
                        )}
                    </span>
                </div>
                {choosing && (
                    <div className="flex flex-wrap items-end gap-2 border-t border-line-2 px-4 py-3" data-reassign={row.id}>
                        {choosing.people === null ? (
                            <SkeletonRows rows={1} bar="h-9 rounded-[8px]" label="Reading who can lead" delay={SKELETON_DELAY_MS} className="w-56 max-w-full" />
                        ) : choosing.people.length === 0 ? (
                            <p className="text-[12px] text-mute">Nobody else can lead this interview.</p>
                        ) : (
                            <Field label="New lead">
                                <Select value={choosing.choice} onChange={(e) => setReassigning({ ...choosing, choice: e.target.value })} disabled={pending}>
                                    <option value="">Choose the lead</option>
                                    {choosing.people.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                                </Select>
                            </Field>
                        )}
                        {choosing.people !== null && choosing.people.length > 0 && (
                            <ActionButton
                                variant="primary"
                                size="sm"
                                className="max-md:min-h-11"
                                loading={pending}
                                disabled={pending || !choosing.choice}
                                onClick={() => { void reassign(row, Number(choosing.choice)); }}
                                data-verb="reassign-save"
                            >
                                Reassign
                            </ActionButton>
                        )}
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={pending} onClick={() => setReassigning(null)}>Cancel</ActionButton>
                    </div>
                )}
                {open && verb && (
                    <InterviewProtocol
                        interviewId={row.id}
                        viewerId={viewerId}
                        load={p.loadSheet}
                        act={p.act}
                        nameOf={nameOf}
                        panel={seated ? panelLine(row, viewerId, nameOf) : null}
                        onCompleted={() => { setOpenId(null); p.onChanged?.(); read(); }}
                    />
                )}
            </li>
        );
    };

    return (
        <section aria-labelledby="case-interviews-head" className="flex min-w-0 flex-col gap-3" data-capture-view="classified" data-case-interviews="">
            <div className="flex min-w-0 items-center gap-3">
                <h3 id="case-interviews-head" className="text-[14px] font-semibold text-accent">Interviews</h3>
                {p.onSchedule && (
                    <ActionButton variant="ghost" size="sm" className="ml-auto max-md:min-h-11" onClick={p.onSchedule} data-verb="schedule">Schedule</ActionButton>
                )}
            </div>
            {state.status === 'error' ? (
                <ReadFailed what="the interviews" words={state.words} onRetry={read} />
            ) : state.status === 'loading' ? (
                <SkeletonRows rows={3} bar="h-14 rounded-lg" label="Reading the interviews" delay={SKELETON_DELAY_MS} className="py-6" />
            ) : state.rows.length === 0 ? (
                <p className="py-6 text-[13px] text-mute">No interviews yet.</p>
            ) : (
                <ul className="flex min-w-0 flex-col overflow-hidden rounded-[12px] border border-line bg-panel">{state.rows.map(rowOf)}</ul>
            )}
        </section>
    );
}
