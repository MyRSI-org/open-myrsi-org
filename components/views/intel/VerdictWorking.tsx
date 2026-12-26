import React, { useId, useState } from 'react';
import { ActionButton, SignedLine } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import type { IntelAssessment } from '../../../lib/intelAssessment';
import type { IntelPerson } from '../../../lib/intelReads';
import { WORD_LABEL, lineWords, signed, totalWords } from './intelScreensModel';

/**
 * How the threat assessment was reached (1a's expanded row, 1c and 12a's working). The lines are the ones the server
 * projected for THIS reader (lib/intelAssessment.ts projectAssessment: a line only to a reader who clears it); the score
 * and the time it was computed come only with everything it rests on, so a reader who does not clear it all is told so in
 * words, never shown a sum of the lines they can see. The override's signer and reason are the server's decision too.
 * Nothing is added up here.
 *
 * `density="aside"` is the subject file's right column, at its head: the one-line total first, then the
 * lines, opened on request when there are more than `ASIDE_LINES_OPEN`.
 */
const VALUE_TONE: Record<string, string> = { risk: 'text-risk', warn: 'text-warn', info: 'text-info', ok: 'text-ok', mute: 'text-mute' };

/** In the right column, a working of more lines than this opens on request. */
export const ASIDE_LINES_OPEN = 3;

export interface VerdictWorkingProps {
    assessment: IntelAssessment;
    overrideBy?: IntelPerson | null;
    /** Formats an instant in the reader's own settings. */
    when: (iso: string) => string;
    /** The time a recompute stamps ("02:41"). */
    clock: (iso: string) => string;
    /** An officer's Override with a reason (intel:verify): absent for anyone else (hidden, never greyed). */
    onOverride?: () => void;
    /** `full` (the Index's open row) or `aside` (the subject file's right column). */
    density?: 'full' | 'aside';
    className?: string;
}

export default function VerdictWorking({ assessment, overrideBy = null, when, clock, onOverride, density = 'full', className = '' }: VerdictWorkingProps) {
    const aside = density === 'aside';
    const [open, setOpen] = useState(false);
    const linesId = useId();
    if (assessment.state !== 'checked') {
        return (
            <section aria-label="How the threat assessment was reached" data-verdict-working="not-checked" data-verdict-density={density} className={cx('rounded-[10px] border border-line bg-panel px-4 py-3.5', className)}>
                <p className="text-[13px] text-ink-2">Not checked. This subject has no threat assessment on file yet.</p>
                {onOverride && <OverrideButton onClick={onOverride} className="mt-2.5" />}
            </section>
        );
    }
    const { lines, score, word, computedAt, override, clearsAll } = assessment;
    const long = aside && lines.length > ASIDE_LINES_OPEN;
    const linesShown = !long || open;
    const total = (
        <span data-verdict-total="" className="grid min-w-0 flex-1 grid-cols-[2.25rem_minmax(0,1fr)] items-baseline gap-x-3">
            <span className="font-mono text-[11.5px] font-bold tabular-nums text-ink">{score !== null ? `= ${score}` : '='}</span>
            <span className="text-[12.5px] font-semibold text-ink">{override ? `${WORD_LABEL[word]}, set by an officer` : totalWords(word)}</span>
        </span>
    );
    return (
        <section aria-labelledby="verdict-working-head" data-verdict-working="" data-verdict-density={density} className={cx('min-w-0 overflow-hidden rounded-[10px] border border-line bg-panel', className)}>
            <header className={cx('flex items-center gap-2.5 px-3.5', aside ? 'flex-wrap pt-3' : 'border-b border-line-2 bg-panel-2 py-2.5')}>
                <i className="fa-solid fa-calculator text-[10px] text-accent" aria-hidden="true" />
                <h3 id="verdict-working-head" className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-accent">How the verdict was reached</h3>
                {computedAt && <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.08em] text-faint">{`Recomputed ${clock(computedAt)}`}</span>}
            </header>
            {aside && (
                <div className="flex flex-col items-start gap-1.5 border-b border-line-2 px-3.5 pb-2.5 pt-2">
                    {total}
                    {long && (
                        <ActionButton size="sm" variant="link" aria-expanded={open} aria-controls={linesId} onClick={() => setOpen((o) => !o)} data-testid="verdict-working-toggle">
                            {open ? 'Hide the working' : `Show the working (${lines.length} lines)`}
                        </ActionButton>
                    )}
                </div>
            )}
            {linesShown && (
                <ol id={linesId} className={cx('flex flex-col px-3.5', aside ? 'pb-1' : 'pb-2 pt-1')} aria-label="The lines">
                    {lines.map((line) => {
                        const w = lineWords(line, when);
                        return (
                            <li key={JSON.stringify(line)} data-line-kind={line.kind} className={cx('grid grid-cols-[2.25rem_minmax(0,1fr)] items-baseline gap-x-3 border-b border-line-2 py-2 last:border-b-0', !aside && 'sm:grid-cols-[2.25rem_minmax(0,1fr)_auto]')}>
                                <span className={cx('font-mono text-[11.5px] font-bold tabular-nums', VALUE_TONE[w.tone])}>{signed(line.value)}</span>
                                <span className={cx('text-[12.5px] leading-snug', w.tone === 'info' || w.tone === 'mute' ? 'text-mute' : 'text-ink-2')}>{w.text}</span>
                                <span className={cx('col-start-2 font-mono text-[9.5px] uppercase tracking-[0.1em] text-faint', !aside && 'sm:col-start-auto')}>{w.tag}</span>
                            </li>
                        );
                    })}
                    {lines.length === 0 && (
                        <li className="py-2 text-[12.5px] text-mute">No line you can read moves this verdict.</li>
                    )}
                    {!aside && (
                        <li className="flex flex-wrap items-center gap-x-3 gap-y-2 pb-1 pt-2.5">
                            {total}
                            {onOverride && <OverrideButton onClick={onOverride} />}
                        </li>
                    )}
                </ol>
            )}
            {!clearsAll && (
                <p data-verdict-partial="" className="border-t border-line-2 px-3.5 py-2 text-[11.5px] leading-snug text-mute">
                    Some of what this verdict rests on is above your clearance, so its score is not shown.
                </p>
            )}
            {override && (
                <div data-verdict-override="" className="border-t border-line-2 px-3.5 py-2.5">
                    {override.reason !== null && <p className="text-[12.5px] leading-snug text-ink-2">{override.reason}</p>}
                    {overrideBy && <SignedLine verb="Set by" name={overrideBy.name} when={when(override.at)} className="mt-1" />}
                    <p className="mt-1 text-[11px] text-faint">An override stands until an officer clears it. The score keeps running underneath.</p>
                </div>
            )}
            {aside && onOverride && (
                <div className="border-t border-line-2 px-3.5 py-2.5">
                    <OverrideButton onClick={onOverride} />
                </div>
            )}
        </section>
    );
}

function OverrideButton({ onClick, className = '' }: { onClick: () => void; className?: string }) {
    return (
        <ActionButton size="sm" variant="ghost" onClick={onClick} className={cx('max-md:min-h-11', className)} icon={<i className="fa-solid fa-pen text-[10px]" aria-hidden="true" />} data-testid="verdict-override">
            Override with a reason
        </ActionButton>
    );
}
