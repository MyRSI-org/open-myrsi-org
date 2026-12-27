import React, { type ReactNode } from 'react';
import ActionButton from './ActionButton';
import MonoLabel from './MonoLabel';
import { cx } from './cx';
import { overdueWords } from './loanCardMeasure';

/**
 * One hull loan: the hull and its model on the card's head, then Lent by, Held by, Out since, Due back and Went out, the
 * handover note in quotes, and "N days overdue" in warn while it is late. The acts sit beside it on a wide card and under
 * it on a narrow one, each only where the screen passes it (the read's `can`, hidden, never greyed); none passed, no
 * column. Presentational: the screen owns the read and the writes. A fact the record does not hold says "Not recorded",
 * never a blank. The note is free text a member wrote, so it carries the capture marking.
 */
export interface LoanCardAct {
    key: string;
    label: string;
    onClick: () => void;
    primary?: boolean;
    loading?: boolean;
}

export type LoanWentOutTone = 'ok' | 'warn' | 'risk' | 'mute';

export interface LoanCardProps {
    /** The hull as its reader may name it (MERCY). */
    hull: string;
    /** Its model ("Drake Cutlass Red"); absent: none drawn. */
    model?: string | null;
    /** Opens the hull's record from its name; absent, the name is text. */
    onOpen?: () => void;
    /** Who lent it (the screen's MemberChip), or null: Not recorded. */
    lentBy: ReactNode | null;
    /** Who holds it (a MemberChip, or a partner's mark), or null: Not recorded. */
    heldBy: ReactNode | null;
    /** The day it went out, in the reader's words; null: Not recorded. */
    outSince: string | null;
    /** The day it is due back; null: Not recorded. */
    dueBack: string | null;
    /** The condition it went out in; null: Not recorded. */
    wentOut: { word: string; tone: LoanWentOutTone } | null;
    /** The handover note, and whether its writer was the hull's owner ("Handover note from the owner"). */
    note?: { text: string; fromOwner: boolean } | null;
    /** Whole days past due (0: due today and not back); absent or null: not overdue. */
    overdueDays?: number | null;
    acts?: readonly LoanCardAct[];
    className?: string;
    'data-testid'?: string;
}

const NOT_RECORDED = 'Not recorded';
const WENT_TONE: Readonly<Record<LoanWentOutTone, string>> = { ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', mute: 'text-mute' };

export default function LoanCard({ hull, model, onOpen, lentBy, heldBy, outSince, dueBack, wentOut, note, overdueDays, acts = [], className = '', 'data-testid': testId }: LoanCardProps) {
    const overdue = typeof overdueDays === 'number';
    const facts: Array<{ key: string; label: string; value: ReactNode; tone?: string }> = [
        { key: 'lent', label: 'Lent by', value: lentBy ?? NOT_RECORDED, tone: lentBy ? undefined : 'text-mute' },
        { key: 'held', label: 'Held by', value: heldBy ?? NOT_RECORDED, tone: heldBy ? undefined : 'text-mute' },
        { key: 'since', label: 'On loan since', value: outSince ?? NOT_RECORDED, tone: outSince ? undefined : 'text-mute' },
        { key: 'due', label: 'Due back', value: dueBack ?? NOT_RECORDED, tone: dueBack ? (overdue ? 'text-warn' : undefined) : 'text-mute' },
        { key: 'went', label: 'Condition at loan', value: wentOut?.word ?? NOT_RECORDED, tone: wentOut ? WENT_TONE[wentOut.tone] : 'text-mute' },
    ];
    return (
        <article
            data-testid={testId}
            data-loan-card=""
            data-overdue={overdue ? 'true' : undefined}
            aria-label={`${hull}${overdue ? `, ${overdueWords(overdueDays)}` : ''}`}
            className={cx('@container relative overflow-hidden rounded-xl border bg-panel', overdue ? 'border-warn/40' : 'border-line', className)}
        >
            {overdue && <div aria-hidden="true" className="h-1 bg-warn" />}
            <div className="flex flex-col gap-4 px-4 py-4 @[640px]:flex-row @[640px]:items-start">
                <div className="flex min-w-0 flex-1 flex-col gap-3">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                        <h3 className="min-w-0 text-[16px] font-bold leading-[1.2] text-accent wrap-break-word">
                            {onOpen ? (
                                <button type="button" onClick={onOpen} className="rounded-sm text-left hover:underline underline-offset-2 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">{hull}</button>
                            ) : hull}
                        </h3>
                        {model && <span className="text-[12.5px] text-ink-2">{model}</span>}
                        {overdue && (
                            <MonoLabel as="span" size="xs" tone="warn" weight="bold" className="rounded-[5px] border border-warn/40 bg-warn/10 px-2 py-1 tracking-[0.1em]" data-loan-overdue="">
                                {overdueWords(overdueDays)}
                            </MonoLabel>
                        )}
                    </div>
                    <dl className="flex flex-wrap gap-x-6 gap-y-3">
                        {facts.map((f) => (
                            <div key={f.key} className="min-w-0" data-loan-fact={f.key}>
                                <MonoLabel as="dt" size="xs" tone="dim" className="tracking-[0.14em]">{f.label}</MonoLabel>
                                <dd className={cx('mt-1.5 text-[13px] font-medium text-ink', f.tone)}>{f.value}</dd>
                            </div>
                        ))}
                    </dl>
                    {note && (
                        <p className="border-l-2 border-line-strong pl-3 text-[12.5px] leading-[1.55] text-ink-2" data-capture="classified" data-loan-note="">
                            {note.fromOwner ? "Owner's handover note: " : 'Handover note: '}
                            <q className="italic">{note.text}</q>
                        </p>
                    )}
                </div>
                {acts.length > 0 && (
                    <div className="flex flex-col gap-2 @[640px]:w-[210px] @[640px]:flex-none" data-loan-acts="">
                        {acts.map((a, i) => (
                            <ActionButton key={a.key} variant={a.primary || (i === 0 && !acts.some((x) => x.primary)) ? 'primary' : 'ghost'} size="sm"
                                className="w-full justify-center max-md:min-h-11" loading={a.loading} onClick={a.onClick} data-loan-act={a.key}>
                                {a.label}
                            </ActionButton>
                        ))}
                    </div>
                )}
            </div>
        </article>
    );
}
