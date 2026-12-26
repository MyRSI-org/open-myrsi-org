import React, { type ReactNode } from 'react';
import ActionButton from './ActionButton';
import AgeStain from './AgeStain';
import MonoLabel from './MonoLabel';
import { cx } from './cx';

/**
 * One repair job on a hull: the hull and its model on the card's head with the job's mark beside it ("Raised 11 days
 * ago" while nobody has it, "<name> has it" once someone does), then what was reported in quotes (after the operation it
 * followed, where the screen names one) over the ageing stain, or the job's facts (What is wrong, Parts, Cost, Paid
 * from, Ready by), and the acts under them, each only where the screen passes it (the read's `can`, hidden, never
 * greyed). Presentational: the screen owns the read and the writes. The report is free text a member wrote, so it
 * carries the capture marking.
 */
export interface RepairCardAct {
    key: string;
    label: string;
    onClick: () => void;
    /** Filled. Unset, the first act is filled when none says it is; false keeps an act outlined. */
    primary?: boolean;
    loading?: boolean;
}

export type RepairMarkTone = 'warn' | 'neutral' | 'ok' | 'risk' | 'info';

export interface RepairCardFact {
    key: string;
    label: string;
    value: ReactNode;
    tone?: string;
}

export interface RepairCardProps {
    /** The hull as its reader may name it (SECOND WIND). */
    hull: string;
    /** Its model and whose it is ("Aegis Vulture · M. Sovik"); absent: none drawn. */
    model?: string | null;
    /** Opens the hull's record from its name; absent, the name is text. */
    onOpen?: () => void;
    /** The job's mark on the head ("Raised 11 days ago", "D. Okonkwo has it"). */
    mark?: { text: string; tone: RepairMarkTone } | null;
    /** What was reported: the words before it ("Reported after Op BLACK SAND:"), the report, the words after it. */
    report?: { lead: string; text: string; tail?: string | null } | null;
    /** Days it has waited: the ageing stain under the report (absent: none). */
    waitedDays?: number | null;
    facts?: readonly RepairCardFact[];
    /** A line under the facts (the charge's sentence on a closed job). */
    foot?: ReactNode;
    acts?: readonly RepairCardAct[];
    className?: string;
    'data-testid'?: string;
}

const MARK: Readonly<Record<RepairMarkTone, string>> = {
    warn: 'border-warn/40 bg-warn/10',
    neutral: 'border-line-strong bg-panel-2',
    ok: 'border-ok/40 bg-ok/10',
    risk: 'border-risk/40 bg-risk/10',
    info: 'border-info/40 bg-info/10',
};
const MARK_TONE: Readonly<Record<RepairMarkTone, 'warn' | 'ink' | 'ok' | 'risk' | 'info'>> = { warn: 'warn', neutral: 'ink', ok: 'ok', risk: 'risk', info: 'info' };

export default function RepairCard({ hull, model, onOpen, mark, report, waitedDays, facts = [], foot, acts = [], className = '', 'data-testid': testId }: RepairCardProps) {
    return (
        <article data-testid={testId} data-repair-card="" aria-label={mark ? `${hull}, ${mark.text}` : hull}
            className={cx('@container rounded-xl border border-line bg-panel px-4 py-4', className)}>
            <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-1">
                    <h3 className="min-w-0 text-[16px] font-bold leading-[1.2] text-accent wrap-break-word">
                        {onOpen ? (
                            <button type="button" onClick={onOpen} className="rounded-sm text-left hover:underline underline-offset-2 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">{hull}</button>
                        ) : hull}
                    </h3>
                    {model && <span className="text-[12.5px] text-dim">{model}</span>}
                </div>
                {mark && (
                    <MonoLabel as="span" size="xs" tone={MARK_TONE[mark.tone]} weight="bold" className={cx('rounded-[5px] border px-2 py-1 tracking-[0.1em]', MARK[mark.tone])} data-repair-mark="">
                        {mark.text}
                    </MonoLabel>
                )}
            </div>
            {report && (
                <p className="mt-3 text-[13px] leading-[1.55] text-ink-2" data-capture="classified" data-repair-report="">
                    {report.lead}{' '}<q className="italic text-ink">{report.text}</q>{report.tail ? ` ${report.tail}` : ''}
                </p>
            )}
            {typeof waitedDays === 'number' && <AgeStain days={waitedDays} className="mt-3 h-1.5 rounded-full" data-repair-stain={waitedDays} />}
            {facts.length > 0 && (
                <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-3">
                    {facts.map((f) => (
                        <div key={f.key} className="min-w-0" data-repair-fact={f.key}>
                            <MonoLabel as="dt" size="xs" tone="dim" className="tracking-[0.14em]">{f.label}</MonoLabel>
                            <dd className={cx('mt-1.5 text-[13px] font-medium text-ink', f.tone)}>{f.value}</dd>
                        </div>
                    ))}
                </dl>
            )}
            {foot != null && <div className="mt-3 border-t border-line-2 pt-3 text-[12.5px] leading-[1.55] text-mute">{foot}</div>}
            {acts.length > 0 && (
                <div className="mt-3.5 flex flex-wrap gap-2" data-repair-acts="">
                    {acts.map((a, i) => (
                        <ActionButton key={a.key} variant={(a.primary ?? (i === 0 && !acts.some((x) => x.primary))) ? 'primary' : 'ghost'} size="sm"
                            className="max-md:min-h-11" loading={a.loading} onClick={a.onClick} data-repair-act={a.key}>
                            {a.label}
                        </ActionButton>
                    ))}
                </div>
            )}
        </article>
    );
}
