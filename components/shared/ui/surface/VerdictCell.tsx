import React, { useId, useRef, useState } from 'react';
import { cx } from './cx';
import ActionButton from './ActionButton';
import { TextArea } from './Field';
import { verdictNoteOf } from './academyMeasure';
import { ACADEMY_WORDS, VERDICT_NOTE_MAX } from '../../../../lib/academy';
import type { AcademyOutcomeVerdict } from '../../../../types';

/**
 * One cell of the verdict grid: a learner against a competency. Two words, Competent and Not yet. Read back, no verdict is
 * drawn, never left blank: the cell is hatched, "Not assessed", because blank reads as zero and nobody having looked is not
 * the same as not competent. A not yet needs a note before it is sent (the server refuses one without); a competent may
 * carry one. The note is free text that may name people, so it carries the capture marking; a not yet's note is amber, as
 * its word.
 *
 * `onVerdict` given: the cell is the instructor's control, the two words a radio pair (Not yet opens its note first), the
 * chosen one filled solid (green or amber, dark ink). An unjudged control is the plain pair, never hatched: in 1g and 13C
 * the hatch is an absent learner's row (the grid draws it read-only), so pending never looks like absent.
 * Absent `onVerdict`: it reads back only (hidden, never greyed). The grid owns the write and what it re-reads.
 */
export interface VerdictCellProps {
    verdict: AcademyOutcomeVerdict | null;
    note?: string | null;
    /** The competency and the learner, for a screen reader ("Seals a breach solo, Mira Sovik"). */
    label: string;
    onVerdict?: (verdict: AcademyOutcomeVerdict, note: string | null) => void | Promise<unknown>;
    className?: string;
}

const WORD: Readonly<Record<AcademyOutcomeVerdict, string>> = Object.freeze({ competent: 'Competent', not_yet_competent: 'Not yet' });

/** A not yet's note is drawn in the warn colour (1g), as its word; a competent's stays quiet. */
function Note({ note, verdict }: { note: string; verdict: AcademyOutcomeVerdict | null }) {
    return <p data-capture="classified" data-verdict-note="" className={cx('line-clamp-2 break-words text-[11.5px] italic leading-snug', verdict === 'not_yet_competent' ? 'text-warn' : 'text-ink-2')}>{`“${note}”`}</p>;
}

export default function VerdictCell({ verdict, note = null, label, onVerdict, className = '' }: VerdictCellProps) {
    const [writing, setWriting] = useState(false);
    const [draft, setDraft] = useState('');
    const [refused, setRefused] = useState(false);
    const busyRef = useRef(false);
    const noteId = useId();
    const shownNote = verdictNoteOf(note);

    const send = (v: AcademyOutcomeVerdict, n: string | null) => {
        if (!onVerdict || busyRef.current) return;
        busyRef.current = true;
        void Promise.resolve(onVerdict(v, n)).finally(() => { busyRef.current = false; });
    };

    if (!onVerdict) {
        if (verdict === null) {
            return (
                <div data-verdict="none" className={cx('sf-hatch flex min-h-[40px] items-center justify-center rounded-md border border-line px-2', className)} aria-label={`${label}: not assessed`} role="img">
                    <span aria-hidden="true" className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-mute">Not assessed</span>
                </div>
            );
        }
        return (
            <div data-verdict={verdict} className={cx('flex min-w-0 flex-col gap-1', className)}>
                <span className={cx('inline-flex items-center gap-1.5 text-[12.5px] font-semibold', verdict === 'competent' ? 'text-ok' : 'text-warn')}>
                    <i className={cx('fa-solid text-[10px]', verdict === 'competent' ? 'fa-check' : 'fa-rotate-left')} aria-hidden="true" />
                    {WORD[verdict]}
                    <span className="sr-only">{`, ${label}`}</span>
                </span>
                {shownNote && <Note note={shownNote} verdict={verdict} />}
            </div>
        );
    }

    const choose = (v: AcademyOutcomeVerdict) => {
        if (v === 'competent') {
            setWriting(false);
            if (verdict !== 'competent') send('competent', null);
            return;
        }
        setDraft(verdict === 'not_yet_competent' ? shownNote ?? '' : '');
        setRefused(false);
        setWriting(true);
    };
    const save = () => {
        const n = verdictNoteOf(draft);
        if (n === null) {
            setRefused(true);
            return;
        }
        setWriting(false);
        send('not_yet_competent', n);
    };

    return (
        <div data-verdict={verdict ?? 'none'} className={cx('flex min-w-0 flex-col gap-1.5 rounded-md p-1', className)}>
            <div role="radiogroup" aria-label={label} className="flex min-w-0 flex-wrap gap-1">
                {(['competent', 'not_yet_competent'] as const).map((v) => {
                    const on = verdict === v;
                    return (
                        <button
                            key={v}
                            type="button"
                            role="radio"
                            aria-checked={on}
                            data-verdict-choice={v}
                            onClick={() => choose(v)}
                            className={cx(
                                'min-h-8 rounded-md border px-2.5 text-[12px] font-semibold transition-colors max-md:min-h-11',
                                on && v === 'competent' && 'border-ok bg-ok text-ground',
                                on && v === 'not_yet_competent' && 'border-warn bg-warn text-ground',
                                !on && 'border-line bg-panel text-ink-2 hover:text-ink',
                            )}
                        >
                            {WORD[v]}
                        </button>
                    );
                })}
                {verdict === null && <span className="sr-only">Not assessed</span>}
            </div>
            {shownNote && !writing && <Note note={shownNote} verdict={verdict} />}
            {writing && (
                <div className="flex min-w-0 flex-col gap-1.5" data-verdict-writing="">
                    <label htmlFor={noteId} className="text-[11.5px] font-semibold text-ink-2">What it was based on</label>
                    <TextArea
                        id={noteId}
                        required
                        data-capture="classified"
                        maxLength={VERDICT_NOTE_MAX}
                        value={draft}
                        onChange={(e) => { setDraft(e.target.value); if (refused) setRefused(false); }}
                        aria-invalid={refused || undefined}
                        aria-describedby={refused ? `${noteId}-refused` : undefined}
                        className="min-h-[64px] text-[12.5px]"
                    />
                    {refused && <p id={`${noteId}-refused`} role="alert" className="text-[11.5px] font-semibold text-warn">{ACADEMY_WORDS.NOT_YET_NEEDS_NOTE.words}</p>}
                    <div className="flex flex-wrap gap-1.5">
                        <ActionButton size="sm" variant="primary" onClick={save} data-verdict-save="">Save not yet</ActionButton>
                        <ActionButton size="sm" variant="ghost" onClick={() => setWriting(false)}>Cancel</ActionButton>
                    </div>
                </div>
            )}
        </div>
    );
}
