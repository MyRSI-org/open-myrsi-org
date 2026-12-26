import React, { useState } from 'react';
import { Chip, MonoLabel, Panel } from '../../../shared/ui';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import { cx } from '../../../shared/ui/surface/cx';
import { requestInboxRefresh } from '../../../../lib/inboxRefresh';
import { wordsOf } from '../peopleOpsClient';
import TransferAnswerForm from '../needsYou/TransferAnswerForm';
import { ActCard } from './ApplicationSteps';
import { NowBox } from './CaseSteps';
import { TRANSFER_LEAD_ACTION, caseRef, transferLeadAnswer, type Decision, type LeadCaseRead } from './caseFileModel';
import { declinedHere, leadActsOf, leadNowOf, leadStepsOf, type LeadStep } from './transferLeadModel';
import type { TransferLeadStage } from '../../../../lib/peopleOpsReads';

/**
 * A unit lead's view of a transfer's case file: `people_case`'s `lead` answer, for the live lead of the unit the member
 * leaves or joins. Direction C: the folder header (the kind, the reference, the member through MemberChip with the move, the
 * Now box), the transfer's three steps as a checklist (Losing unit, Joining unit, People Ops), each saying where it stands,
 * and on the viewer's own open step the acts: Endorse transfer (Comments required at the losing stage, the Needs you row's
 * form) and Decline (a reason required), sending hr:answer_transfer_stage with the stage shown, then the case read again; a
 * refusal is said in the step in the server's words. A Decline decides the transfer, and no lead reads a decided one (the ONE
 * 404), so the file is not read again after it: it stays, the step saying "You declined it." with no act. A re-read that
 * finds the case no longer theirs (decided elsewhere, or they no longer lead either unit) says so in place of the file
 * (`ended`), never "That case wasn't found." Beside it the member's own reason and, for the joining unit's lead, the losing
 * unit's comments, both marked classified. Nothing else: no log, owner, tier, access list or Override.
 */

const CAPTURE = { 'data-capture': 'classified' } as const;
const ACT_ICON: Readonly<Record<string, string>> = { transfer_lead_endorse: 'fa-check', transfer_lead_decline: 'fa-xmark' };
const actIcon = (d: Decision): string => ACT_ICON[d.key] ?? 'fa-circle-dot';
/** A lead view whose re-read no longer answers them: the transfer was decided, or it no longer waits on a unit they lead. */
export const LEAD_ENDED_WORDS = 'This transfer is no longer open to you.';

export interface TransferLeadFileProps {
    read: LeadCaseRead;
    now: number;
    act: (action: string, payload: Record<string, unknown>) => Promise<unknown>;
    reread: () => void;
    onToast?: (words: string, tone: 'success' | 'error') => void;
    /** A re-read answered the ONE 404 over this view: it is no longer open to this lead. */
    ended?: boolean;
}

export default function TransferLeadFile({ read, now, act, reread, onToast, ended = false }: TransferLeadFileProps) {
    // The stage this lead declined here: drawn as it now stands, with no re-read (the case is decided).
    const [declined, setDeclined] = useState<{ caseId: string; stage: TransferLeadStage } | null>(null);
    const byYou = declined !== null && declined.caseId === read.lead.caseId ? declined.stage : null;
    const v = byYou ? declinedHere(read.lead, byYou) : read.lead;
    const steps = leadStepsOf(v, now, byYou);
    const nowView = leadNowOf(v, steps, byYou);
    const stage = ended ? null : v.answers;
    const [form, setForm] = useState<'endorse' | 'decline' | null>(null);
    const [busy, setBusy] = useState(false);
    const [comments, setComments] = useState('');
    const [reason, setReason] = useState('');
    const [refusal, setRefusal] = useState<string | null>(null);
    // Endorsed: said on the step until the read after it lands (keyed to the read it was pressed on), so no second answer.
    const [done, setDone] = useState<LeadCaseRead | null>(null);
    const answered = done !== null && done === read;

    const send = (answer: 'approved' | 'declined') => {
        if (!stage || busy) return;
        const words = answer === 'declined' ? reason : stage === 'losing' ? comments : '';
        setBusy(true);
        setRefusal(null);
        act(TRANSFER_LEAD_ACTION, transferLeadAnswer(v.caseId, stage, answer, words)).then(
            () => {
                setForm(null);
                setComments('');
                setReason('');
                onToast?.(answer === 'approved' ? 'Endorsed.' : 'Declined.', 'success');
                // The stage's owed row is resolved quietly (no signal): this tab's inbox reads again.
                requestInboxRefresh();
                if (answer === 'declined') {
                    setDeclined({ caseId: v.caseId, stage });
                    return;
                }
                setDone(read);
                reread();
            },
            (err: unknown) => setRefusal(wordsOf(err, "That answer wasn't sent. Try again.")),
        ).finally(() => setBusy(false));
    };
    const run = (d: Decision) => {
        setRefusal(null);
        if (d.key === 'transfer_lead_decline') setForm('decline');
        else if (stage === 'losing') setForm('endorse');
        else send('approved');
    };

    if (ended && !byYou) {
        return <p className="py-8 text-[15px] font-semibold text-ink" role="status" data-testid="case-lead-ended">{LEAD_ENDED_WORDS}</p>;
    }

    const member = v.member.name || v.member.handle || 'A member';
    const move = `${v.fromUnit ?? 'No unit'} → ${v.toUnit ?? 'A unit'}`;
    const last = steps.length - 1;
    const dossier = v.why !== null || v.losingComments !== null;

    const stepActs = (s: LeadStep) => {
        if (!s.yours || !stage) return null;
        if (answered) return <p role="status" className="text-[13px] font-semibold text-ink-2" data-testid="case-lead-done">Endorsed.</p>;
        return (
            <div className="flex flex-col gap-2" data-testid="case-lead-acts">
                {form === null && (
                    <div className="flex flex-col gap-2" role="group" aria-labelledby="case-lead-acts-title">
                        <MonoLabel as="h4" id="case-lead-acts-title" size="sm" tone="dim" weight="semibold">What you can do</MonoLabel>
                        <div className="grid gap-2 sm:grid-cols-2">
                            {leadActsOf(stage).map((d) => <ActCard key={d.key} d={d} onRun={busy ? () => undefined : run} icon={actIcon} />)}
                        </div>
                    </div>
                )}
                {form !== null && (
                    <TransferAnswerForm
                        which={form} value={form === 'endorse' ? comments : reason} onChange={form === 'endorse' ? setComments : setReason}
                        busy={busy} onSend={() => send(form === 'endorse' ? 'approved' : 'declined')} onCancel={() => setForm(null)}
                    />
                )}
                {refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid="case-lead-refusal">{refusal}</p>}
            </div>
        );
    };

    return (
        <article className="flex min-w-0 flex-col gap-4" data-testid="case-lead-view" data-case-kind="transfer">
            <header data-testid="case-lead-header">
                <Panel padding="sm" clip={false}>
                    <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                        <div className="flex min-w-0 flex-col gap-3">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                                <Chip tone="neutral" data-case-kind-tag="">Transfer</Chip>
                                <MonoLabel size="lg" tone="mute" weight="normal" tracking="narrow" data-testid="case-lead-facts">{caseRef(v.caseId)}</MonoLabel>
                            </div>
                            <div className="min-w-0" data-testid="case-lead-member" {...CAPTURE}>
                                <MemberChip userId={v.member.userId} person={{ id: v.member.userId, name: member }} density="row" meta={move} shift={null} />
                            </div>
                        </div>
                        <NowBox now={nowView} />
                    </div>
                </Panel>
            </header>

            <div className={cx('grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4', dossier && 'lg:grid-cols-[minmax(0,1fr)_320px]')}>
                <section aria-labelledby="case-lead-steps-title" className="flex min-w-0 flex-col gap-3" data-testid="case-procedure" data-layout="checklist">
                    <MonoLabel as="h2" id="case-lead-steps-title" size="md" tone="mute" weight="semibold" tracking="narrow">The steps</MonoLabel>
                    <ol className="flex flex-col" aria-label="The steps">
                        {steps.map((s, i) => {
                            const isNow = s.state === 'now';
                            const dim = s.state === 'ahead' || s.state === 'skipped';
                            return (
                                <li key={s.key} id={`case-lead-step-${s.key}`} data-step={s.key} data-step-state={s.state} aria-current={isNow ? 'step' : undefined} className="flex gap-3">
                                    <div className="flex w-7 shrink-0 flex-col items-center" aria-hidden="true">
                                        <span className={cx('flex size-7 items-center justify-center rounded-full border font-mono text-[11.5px] font-semibold',
                                            isNow ? 'border-accent bg-accent text-on-accent' : s.state === 'done' ? 'border-ok/50 bg-ok/10 text-ok'
                                                : s.state === 'declined' ? 'border-risk/50 bg-risk/10 text-risk' : 'border-line-strong text-dim')}>
                                            {s.state === 'done' ? <i className="fa-solid fa-check text-[10px]" /> : s.state === 'declined' ? <i className="fa-solid fa-xmark text-[10px]" /> : i + 1}
                                        </span>
                                        {i < last && <span className="my-1 w-px flex-1 bg-line-strong" />}
                                    </div>
                                    <article
                                        aria-labelledby={`case-lead-step-title-${s.key}`}
                                        className={cx('mb-3 flex min-w-0 flex-1 flex-col gap-2 rounded-xl border',
                                            isNow ? 'border-accent-line bg-panel-2 p-4' : s.state === 'declined' ? 'border-risk/40 bg-panel-2 px-4 py-3'
                                                : s.state === 'done' ? 'border-line bg-well px-4 py-3' : 'border-dashed border-line px-4 py-3 opacity-80')}
                                    >
                                        <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                            <h3 id={`case-lead-step-title-${s.key}`} className={cx('text-[15px] font-semibold', dim ? 'text-ink-2' : 'text-ink')}>{s.label}</h3>
                                            <MonoLabel size="md" weight="semibold" tracking="narrow"
                                                tone={isNow ? 'accent' : s.state === 'done' ? 'ok' : s.state === 'declined' ? 'risk' : 'mute'}
                                                className={cx('rounded-md border px-1.5 py-0.5', isNow ? 'border-accent-line' : s.state === 'done' ? 'border-ok/40' : s.state === 'declined' ? 'border-risk/40' : 'border-line')}
                                                data-testid={`case-lead-step-tag-${s.key}`}>
                                                {s.tag}
                                            </MonoLabel>
                                            {s.due && <span className={cx('text-[12px]', s.due.overdue ? 'font-semibold text-risk' : 'text-mute')} data-testid="case-lead-due">{s.due.text}</span>}
                                        </header>
                                        <p className={cx('text-[12.5px]', isNow ? 'text-ink-2' : 'text-mute')} data-testid={`case-lead-step-line-${s.key}`}>{s.line}</p>
                                        {stepActs(s)}
                                    </article>
                                </li>
                            );
                        })}
                    </ol>
                </section>

                {dossier && (
                    <aside aria-label="What they have said" className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-0 lg:self-start" data-testid="case-dossier">
                        {v.why !== null && (
                            <Panel as="section" padding="sm" aria-labelledby="case-lead-why-title" data-testid="case-lead-why" {...CAPTURE}>
                                <MonoLabel as="h2" id="case-lead-why-title" size="md" tone="mute" weight="semibold" tracking="narrow" className="mb-2">Their reason</MonoLabel>
                                <p className="whitespace-pre-wrap break-words text-[13.5px] leading-[1.55] text-ink">{v.why}</p>
                            </Panel>
                        )}
                        {v.losingComments !== null && (
                            <Panel as="section" padding="sm" aria-labelledby="case-lead-comments-title" data-testid="case-lead-comments" {...CAPTURE}>
                                <MonoLabel as="h2" id="case-lead-comments-title" size="md" tone="mute" weight="semibold" tracking="narrow" className="mb-2">{"Losing unit's comments"}</MonoLabel>
                                <p className="whitespace-pre-wrap break-words text-[13.5px] leading-[1.55] text-ink">{v.losingComments}</p>
                            </Panel>
                        )}
                    </aside>
                )}
            </div>
        </article>
    );
}
