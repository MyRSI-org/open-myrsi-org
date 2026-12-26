import React, { useCallback, useEffect, useState } from 'react';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import apiService from '../../../../services/apiService';
import { ActionButton, AgeStain, Field, Modal, TextArea } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { cx } from '../../../shared/ui/surface/cx';
import { ACADEMY_WORDS } from '../../../../lib/academy';
import type { AcademyInstruction } from '../../../../lib/academyReads';
import { academyCourseLink, academyRunLink } from '../../../../lib/academyLinks';
import { AcademyCard, AcademySkeleton, AcademyUnavailable, PersonChip } from '../learning/learningParts';
import { placeClick, useRecordAct } from '../record/useRecordAct';
import { mayRunSession, nudgedLately } from '../runs/runModel';
import {
    BAND_WORDS, DECLINE_REASON_MAX, blockWords, landInstruction, lineAge, owedQueue, seatsLeftWords, unreadBands, waitingWords, type OwedLine,
} from './instructionModel';

/** A read that landed carries the moment it did: the ages are measured from it. */
type Read = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: AcademyInstruction; at: number };

/**
 * Instruction: the owed work on the runs and courses the viewer holds (`academy_instruction`, the reader's reach), as one
 * queue, oldest first, each line naming what it is holding up and its verbs: an ask to join (Give a place, unless the run
 * is full; Decline with a reason), a finished run's verdicts (Open the grid), a run starting within the day with people
 * silent (Nudge them, Open the run), a draft sent back (Open the draft). It emits and badges nothing. Each band fails on
 * its own to Unavailable in words; "nothing waiting" only when every band was read.
 */
export default function InstructionPage() {
    const [read, setRead] = useState<Read>({ status: 'loading' });
    const [nonce, setNonce] = useState(0);
    useEffect(() => {
        let live = true;
        apiService.getStateSubset('academy_instruction').then(
            (raw: unknown) => {
                if (!live) return;
                const data = landInstruction(raw);
                const at = Date.now();
                setRead((r) => (data ? { status: 'ready', data, at } : r.status === 'ready' ? r : { status: 'error' }));
            },
            () => { if (live) setRead((r) => (r.status === 'ready' ? r : { status: 'error' })); },
        );
        return () => { live = false; };
    }, [nonce]);
    const reload = useCallback(() => setNonce((n) => n + 1), []);
    if (read.status === 'loading') return <AcademyCard title="Waiting on you" icon="fa-bell"><AcademySkeleton rows={4} label="Loading what waits on you" /></AcademyCard>;
    if (read.status === 'error') return <AcademyCard title="Waiting on you" icon="fa-bell"><AcademyUnavailable what="what waits on you" onRetry={reload} data-testid="instruction-unavailable" /></AcademyCard>;

    const lines = owedQueue(read.data);
    const unread = unreadBands(read.data);
    const head = waitingWords(lines.length, unread.length === 0);
    return (
        <div className="flex flex-col gap-4" data-testid="instruction-page">
            {head && (
                <div>
                    <h2 className="text-[19px] font-bold leading-tight text-ink md:text-[21px]" data-testid="instruction-head">{head}</h2>
                    {lines.length > 1 && <p className="mt-1 text-[12.5px] text-mute">Oldest first.</p>}
                </div>
            )}
            <AcademyCard title="Waiting on you" icon="fa-bell" aside={unread.length === 0 ? lines.length.toLocaleString('en-GB') : undefined} data-testid="instruction-queue">
                {lines.length > 0 && (
                    <ul className="divide-y divide-line-2 sf-stagger" data-testid="owed-list">
                        {lines.map((l) => <OwedItem key={l.key} line={l} now={read.at} reload={reload} />)}
                    </ul>
                )}
                {unread.map((k) => <AcademyUnavailable key={k} what={BAND_WORDS[k]} onRetry={reload} className="border-t border-line-2 first:border-t-0" data-testid="instruction-band-unavailable" />)}
                {lines.length === 0 && unread.length === 0 && <p className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="instruction-none">Nothing is waiting on you.</p>}
            </AcademyCard>
        </div>
    );
}

function OwedItem({ line, now, reload }: { line: OwedLine; now: number; reload: () => void }) {
    const { openAcademy } = useNavActions();
    const { hasPermission } = useAuth();
    const fmt = useFormatDate();
    const { busy, run } = useRecordAct(reload);
    const [declining, setDeclining] = useState(false);
    // The reader sends only what the viewer holds, so each run's writers take them (assertCanRunSession), read once here.
    const mayRun = mayRunSession({ canInstruct: hasPermission('academy:instruct'), canManage: hasPermission('academy:manage') }, true);
    const age = lineAge(line, now);
    const openRun = (id: string, grid: boolean) => openAcademy(null, { record: { kind: 'run', id, ...(grid ? { tab: 'grid' as const } : {}) } });
    const openDraft = (id: string) => openAcademy(null, { record: { kind: 'course', id, phase: 'build' } });

    let title: React.ReactNode;
    let detail: string;
    let verbs: React.ReactNode = null;
    switch (line.kind) {
        case 'ask': {
            const a = line.ask;
            title = <><PersonChip person={a.learner} className="mr-1.5 align-middle" />{`asked to join ${a.courseTitle} · ${a.runTitle}`}</>;
            detail = [seatsLeftWords(a.seatsLeft), a.meets ? `Meets ${a.meets.met.toLocaleString('en-GB')} of ${a.meets.of.toLocaleString('en-GB')} of what it asks` : null].filter(Boolean).join(' · ');
            verbs = mayRun && (
                <>
                    {a.seatsLeft !== 0 && (
                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy === 'give'} data-testid="owed-give"
                            onClick={() => void run('give', 'academy:decide_enrollment_request', { requestId: a.requestId, approve: true }, 'Place given')}>
                            Give a place
                        </ActionButton>
                    )}
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" data-testid="owed-decline" onClick={() => setDeclining(true)}>Decline with a reason</ActionButton>
                </>
            );
            break;
        }
        case 'verdicts': {
            const v = line.owed;
            title = `Verdicts to give: ${v.courseTitle} · ${v.runTitle}`;
            detail = v.endedAt ? `Finished ${fmt.date(v.endedAt)}` : 'Finished';
            verbs = (
                <ActionButton variant="primary" size="sm" className="max-md:min-h-11" href={academyRunLink(v.sessionId, 'grid')} onClick={placeClick(() => openRun(v.sessionId, true))} data-testid="owed-open-grid">
                    Open the grid
                </ActionButton>
            );
            break;
        }
        case 'confirm': {
            const c = line.owed;
            title = `${c.courseTitle} · ${c.runTitle} starts ${fmt(c.startsAt)}`;
            detail = `${(c.of - c.silent).toLocaleString('en-GB')} of ${c.of.toLocaleString('en-GB')} confirmed`;
            verbs = (
                <>
                    {mayRun && !nudgedLately(c.nudgedAt, now) && (
                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy === 'nudge'} data-testid="owed-nudge"
                            onClick={() => void run('nudge', 'academy:nudge_unconfirmed', { sessionId: c.sessionId }, 'Asked the ones who have not answered')}>
                            {`Nudge the ${c.silent.toLocaleString('en-GB')}`}
                        </ActionButton>
                    )}
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" href={academyRunLink(c.sessionId)} onClick={placeClick(() => openRun(c.sessionId, false))} data-testid="owed-open-run">
                        Open the run
                    </ActionButton>
                </>
            );
            break;
        }
        case 'returned': {
            const d = line.draft;
            title = `${d.title} came back from review`;
            detail = `Returned ${fmt.date(d.returnedAt)}`;
            verbs = (
                <ActionButton variant="primary" size="sm" className="max-md:min-h-11" href={academyCourseLink(d.courseId, 'build')} onClick={placeClick(() => openDraft(d.courseId))} data-testid="owed-open-draft">
                    Open the draft
                </ActionButton>
            );
            break;
        }
    }

    return (
        <li className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-start" data-testid="owed-line" data-kind={line.kind}>
            <div className={cx('flex w-[76px] shrink-0 flex-col items-center rounded-lg border px-1.5 py-1.5 text-center', line.kind === 'confirm' ? 'border-info/45 text-info' : 'border-warn/45 text-warn')} data-testid="owed-age">
                <span className="font-mono text-[15px] font-bold tabular-nums leading-tight">{age.figure}</span>
                <span className="whitespace-nowrap font-mono text-[9.5px] uppercase tracking-[0.08em]">{age.word}</span>
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
                <p className="text-[13.5px] font-semibold leading-snug text-ink wrap-break-word">{title}</p>
                <p className="text-[12.5px] text-ink-2">{detail}</p>
                {line.kind === 'ask' && line.ask.message && (
                    <q data-capture="classified" className="text-[12.5px] italic text-mute wrap-break-word" data-testid="owed-message">{line.ask.message}</q>
                )}
                <p className="text-[12.5px] font-semibold text-warn" data-testid="owed-block">{blockWords(line)}</p>
                {line.kind === 'verdicts' && line.owed.blocked.length > 0 && (
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        {line.owed.blocked.slice(0, 3).map((p) => <PersonChip key={p.id} person={p} />)}
                        {line.owed.blocked.length > 3 && <span className="text-[12px] text-mute">{`and ${(line.owed.blocked.length - 3).toLocaleString('en-GB')} more`}</span>}
                    </p>
                )}
                {age.days !== null && <AgeStain days={age.days} className="mt-1 max-w-[180px]" />}
            </div>
            {verbs && <div className="flex flex-wrap gap-2 sm:max-w-[45%] sm:justify-end">{verbs}</div>}
            {line.kind === 'ask' && declining && (
                <DeclineDialog
                    who={line.ask.learner.name}
                    busy={busy === 'decline'}
                    onCancel={() => setDeclining(false)}
                    onDecline={async (reason) => {
                        const done = await run('decline', 'academy:decide_enrollment_request', { requestId: line.ask.requestId, approve: false, reason }, 'Declined');
                        if (done) setDeclining(false);
                    }}
                />
            )}
        </li>
    );
}

export function DeclineDialog({ who, busy, onCancel, onDecline }: { who: string; busy: boolean; onCancel: () => void; onDecline: (reason: string) => Promise<void> }) {
    const discardQuestion = useDiscardQuestion();
    const [reason, setReason] = useState('');
    const [tried, setTried] = useState(false);
    const blank = reason.trim() === '';
    return (
        <Modal open onClose={onCancel} size="standard" title={`Decline ${who}`} dirty={reason !== ''} confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); setTried(true); if (!blank) void onDecline(reason.trim()); }}
            footer={(
                <>
                    <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={onCancel}>Keep the ask</ActionButton>
                    <ActionButton variant="primary" size="md" type="submit" className="max-md:min-h-11" loading={busy} data-testid="decline-confirm">Decline</ActionButton>
                </>
            )}>
            <Field label="Why" required error={tried && blank ? ACADEMY_WORDS.DECLINE_NEEDS_REASON.words : null} aside={`${reason.length.toLocaleString('en-GB')} / ${DECLINE_REASON_MAX.toLocaleString('en-GB')}`}>
                <TextArea value={reason} rows={3} maxLength={DECLINE_REASON_MAX} data-capture="classified" data-testid="decline-reason"
                    onChange={(ev: React.ChangeEvent<HTMLTextAreaElement>) => setReason(ev.target.value)} />
            </Field>
        </Modal>
    );
}
