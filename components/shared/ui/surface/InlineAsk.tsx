import React, { useEffect, useRef } from 'react';
import ActionButton from './ActionButton';
import { cx } from './cx';

export interface InlineAskProps {
    /** The question, e.g. "Delete it?". */
    question?: string;
    /** One line under it: what answering yes does. */
    consequence?: React.ReactNode;
    /** The yes, e.g. "Yes" or "Delete it". */
    confirmLabel?: string;
    /** The no. */
    keepLabel?: string;
    onConfirm: () => void;
    /** Keep it, or Esc. */
    onKeep: () => void;
    /** The act runs: Yes spins, nothing else answers. */
    busy?: boolean;
    /** Why the last yes did not go through, in the server's words. */
    refusal?: React.ReactNode;
    tone?: 'danger' | 'warn';
    className?: string;
}

/**
 * The question asked in the row, never a dialog over a dialog: "Delete it? Yes / Keep it", with its consequence line (lifted
 * from the Intelligence review queue's in-place reject). Keep it has the focus, so Enter never answers yes blind; Esc keeps,
 * and its default is prevented, so it is never also a close request for a dialog the row sits in. A refusal is said here, in
 * the row.
 */
export default function InlineAsk({
    question = 'Delete it?',
    consequence,
    confirmLabel = 'Yes',
    keepLabel = 'Keep it',
    onConfirm,
    onKeep,
    busy = false,
    refusal,
    tone = 'danger',
    className = '',
}: InlineAskProps) {
    const keepRef = useRef<HTMLButtonElement>(null);
    useEffect(() => { keepRef.current?.focus(); }, []);
    return (
        <div
            role="group"
            aria-label={question}
            data-testid="inline-ask"
            className={cx('flex flex-col gap-2 rounded-lg border bg-well px-3 py-2.5', tone === 'danger' ? 'border-risk/40' : 'border-warn/40', className)}
            onKeyDown={(e) => { if (e.key === 'Escape' && !busy) { e.preventDefault(); e.stopPropagation(); onKeep(); } }}
        >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="text-[13px] font-semibold text-ink">{question}</span>
                <span className="flex gap-2">
                    <ActionButton variant={tone === 'danger' ? 'danger' : 'primary'} size="sm" className="max-md:min-h-11" loading={busy} onClick={onConfirm}>{confirmLabel}</ActionButton>
                    <ActionButton ref={keepRef} variant="ghost" size="sm" className="max-md:min-h-11" disabled={busy} onClick={onKeep}>{keepLabel}</ActionButton>
                </span>
            </div>
            {consequence != null && <p className="text-[12.5px] text-mute">{consequence}</p>}
            {refusal != null && refusal !== '' && (
                <p role="alert" className="flex items-start gap-1.5 text-[12.5px] text-risk">
                    <i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />
                    <span className="min-w-0 wrap-break-word">{refusal}</span>
                </p>
            )}
        </div>
    );
}
