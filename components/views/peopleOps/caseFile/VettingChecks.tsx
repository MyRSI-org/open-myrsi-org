import React, { useState } from 'react';
import { ActionButton, Chip, Field, Segmented, SkeletonRows, TextArea, type ChipTone } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { cx } from '../../../shared/ui/surface/cx';
import { ReadFailed } from '../ReadFailed';
import { CHECK_WORDS, VETTING_CHECKS, VETTING_COMMENT_MAX, checksDone, type CheckState, type VettingCheckKey } from './vettingChecksModel';
import { VETTING_UNREAD_WORDS, type VettingChecksState } from './useVettingChecks';

/**
 * A vetting case's checks (v15's four, a comment each), drawn as a checklist inside the step the case is on (the checks are
 * part of the procedure, never a panel over it; on a decided case, in its outcome). The read and the form live in
 * `useVettingChecks`, held by the file, so a stage move that redraws the steps keeps what was typed and reads nothing again.
 * Mounted for an hr:recruiter viewer the file in full is shown to (the read's own gate, caseAccess full). Seeded from
 * hr:get_application_data: until it answers nothing is drawn but its state, and a failed read says so with Try again (never
 * defaults). Save progress, only once the read answered, on an open case the viewer may write: only what changed, with `base`,
 * through hr:update_application_data (its refusal's words shown). A decided case shows the stored checks read-only: read again
 * when the case is decided, never the form's unsaved edits. A check's note folds behind its row while it is written.
 * Classified for the report's picture.
 */

const STATE_TONE: Readonly<Record<CheckState, ChipTone>> = Object.freeze({ pending: 'neutral', clear: 'ok', flagged: 'warn' });
const STATE_OPTIONS = [
    { value: 'pending', label: CHECK_WORDS.pending }, { value: 'clear', label: CHECK_WORDS.clear }, { value: 'flagged', label: CHECK_WORDS.flagged },
] as const;

/** The checks as a checklist: one row each with its state, the note under it; the count done and Save progress on its head. */
export default function VettingChecks({ checks }: { checks: VettingChecksState }) {
    const { answer, view, editable, changes, saving, refusal } = checks;
    // A check's note opens under its row to be written; a stored note is read on the row itself.
    const [writing, setWriting] = useState<ReadonlySet<VettingCheckKey>>(() => new Set());
    const flip = (key: VettingCheckKey) => setWriting((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
    const done = view ? checksDone(view) : null;

    return (
        <section aria-labelledby="case-vetting-checks" className="flex min-w-0 flex-col rounded-lg border border-line bg-well" data-testid="case-vetting-checks" data-capture="classified">
            <header className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-line px-3.5 py-2.5">
                <i className="fa-solid fa-shield-halved text-[13px] text-accent" aria-hidden="true" />
                <h4 id="case-vetting-checks" className="text-[13.5px] font-semibold text-ink">The checks</h4>
                {done !== null && <span className="text-[12.5px] text-mute" data-testid="case-vetting-done">{`${done} of ${VETTING_CHECKS.length} done`}</span>}
                {editable && (
                    <ActionButton variant="ghost" size="sm" className="ml-auto max-md:min-h-11" loading={saving} disabled={!changes} onClick={checks.save} data-testid="case-vetting-save">
                        Save progress
                    </ActionButton>
                )}
            </header>
            {answer.state === 'reading' && <div className="p-3"><SkeletonRows rows={4} bar="h-8 rounded-md" label="Reading the vetting record" delay={SKELETON_DELAY_MS} /></div>}
            {answer.state === 'failed' && <div className="p-3"><ReadFailed words={VETTING_UNREAD_WORDS} onRetry={checks.retry} data-testid="case-vetting-unread" /></div>}
            {view && (
                <ul className="flex flex-col">
                    {VETTING_CHECKS.map(({ key, label }) => {
                        const note = view.comments[key];
                        const open = editable && writing.has(key);
                        return (
                            <li key={key} className="flex flex-col gap-1.5 border-b border-line px-3.5 py-2.5 last:border-b-0" data-check={key} data-check-state={view.checks[key]}>
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                                    <span className="min-w-0 flex-1 text-[13px] text-ink" data-check-label="">{label}</span>
                                    {editable && (
                                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" aria-expanded={open} onClick={() => flip(key)} data-testid={`case-vetting-note-${key}`}>
                                            {note ? 'Edit note' : 'Add a note'}
                                        </ActionButton>
                                    )}
                                    {editable
                                        ? <Segmented label={label} size="sm" options={STATE_OPTIONS} value={view.checks[key]} onChange={(v) => checks.setCheck(key, v as CheckState)} />
                                        : <Chip tone={STATE_TONE[view.checks[key]]}>{CHECK_WORDS[view.checks[key]]}</Chip>}
                                </div>
                                {open ? (
                                    <Field label={`Notes on ${label}`} aside={`${note.length.toLocaleString('en-GB')} / ${VETTING_COMMENT_MAX.toLocaleString('en-GB')}`}>
                                        <TextArea rows={2} value={note} maxLength={VETTING_COMMENT_MAX} onChange={(e) => checks.setComment(key, e.target.value)} />
                                    </Field>
                                ) : note ? (
                                    <p className={cx('whitespace-pre-wrap text-[12.5px] leading-[1.5]', view.checks[key] === 'flagged' ? 'text-ink-2' : 'text-mute')} data-check-note="">{note}</p>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            )}
            {refusal && <p role="alert" className="border-t border-line px-3.5 py-2 text-[12.5px] text-risk" data-testid="case-vetting-refusal">{refusal}</p>}
        </section>
    );
}
