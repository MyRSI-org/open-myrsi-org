import React, { useState } from 'react';
import { ActionButton, ConfidencePips, StandingMark, SubjectChip } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { INTEL_GONE_WORDS, type IntelIndexRow, type IntelSubjectFile } from '../../../lib/intelReads';
import VerdictWorking from './VerdictWorking';
import OverrideDialog, { type OverrideAccess } from './OverrideDialog';
import { INDEX_GRID, KIND_WORD, SEVERITY_TONE, SEVERITY_WORD, landSubjectFile, leadAdvisory, nextStepOf, rowFlag, statusOf, type NextStep } from './intelScreensModel';
import { IntelSkeleton, IntelUnavailable } from './intelStates';
import { useIntelRead } from './useIntelRead';

/**
 * The Index direction (1 Dec): one subject on the Index: the threat assessment first, the subject, how sure the file is, the next step,
 * when it was last seen, the records and one flag. The row opens IN PLACE to show why the verdict is what it is (VerdictWorking, read from
 * the subject's file the first time it opens) beside what the reader is meant to do and the way into the full file. Everything it draws is
 * the row the server answered for this reader (intel_index_page); a word it could not compute reads Not checked, and a confidence withheld
 * from this reader is said to be withheld, never guessed.
 */
const FLAG_TONE: Record<'risk' | 'info', string> = { risk: 'text-risk', info: 'text-info' };
const ADVISORY_BOX: Record<'risk' | 'warn' | 'info', string> = { risk: 'border-risk/35 bg-risk/[0.06]', warn: 'border-warn/35 bg-warn/[0.06]', info: 'border-info/35 bg-info/[0.06]' };
const ADVISORY_WORD: Record<'risk' | 'warn' | 'info', string> = { risk: 'text-risk', warn: 'text-warn', info: 'text-info' };
const DAY_MS = 86_400_000;

export interface SubjectRowProps {
    row: IntelIndexRow;
    expanded: boolean;
    onToggle: () => void;
    onOpen: (id: string) => void;
    now: number;
    rel: (iso: string) => string;
    when: (iso: string) => string;
    clock: (iso: string) => string;
    /** An officer's Override with a reason (intel:verify); null for anyone else. */
    override?: OverrideAccess | null;
}

function Expansion({ row, onOpen, when, clock, override = null }: Pick<SubjectRowProps, 'row' | 'onOpen' | 'when' | 'clock' | 'override'>) {
    const read = useIntelRead<IntelSubjectFile>(`intel_subject&id=${encodeURIComponent(row.id)}`, landSubjectFile);
    const [overriding, setOverriding] = useState(false);
    const gone = read.status === 'error' && statusOf(read.error) === 404;
    const state = { status: read.status, file: read.data };

    const lead = state.file ? leadAdvisory(state.file.advisories) : null;
    const tone = lead ? SEVERITY_TONE[lead.severity] : 'risk';
    return (
        <div data-subject-expansion={row.id} className="animate-rise flex flex-col gap-3 border-t border-line-2 bg-panel-2 px-3 py-3.5 md:flex-row md:gap-4 md:pl-10 md:pr-4">
            <div className="min-w-0 flex-1">
                {state.status === 'loading' && <IntelSkeleton rows={3} label={`Reading the file on ${row.handle}`} />}
                {state.status === 'error' && (
                    <IntelUnavailable what="this file" words={gone ? INTEL_GONE_WORDS.subject : null} onRetry={gone ? undefined : read.retry} />
                )}
                {state.file && <VerdictWorking assessment={state.file.assessment} overrideBy={state.file.overrideBy} when={when} clock={clock} {...(override ? { onOverride: () => setOverriding(true) } : {})} />}
                {overriding && override && state.file && (
                    <OverrideDialog subjectId={row.id} handle={row.handle} assessment={state.file.assessment} access={override} onClose={() => setOverriding(false)} onDone={read.reread} />
                )}
            </div>
            <div className="flex w-full flex-col gap-2.5 md:w-[18rem] md:flex-none">
                {lead && (
                    <div data-row-advisory="" className={cx('rounded-[10px] border px-3 py-2.5', ADVISORY_BOX[tone])}>
                        <p className={cx('font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em]', ADVISORY_WORD[tone])}>{`Standing advisory · ${SEVERITY_WORD[lead.severity]}`}</p>
                        <p className="mt-1.5 text-[12.5px] leading-snug text-ink">{lead.instruction ?? lead.reason}</p>
                        {lead.reviewDueAt && <p className="mt-1.5 font-mono text-[9.5px] uppercase tracking-[0.08em] text-mute">{`Review due ${when(lead.reviewDueAt)}`}</p>}
                    </div>
                )}
                <ActionButton variant="primary" size="sm" className="w-full justify-center max-md:min-h-11" icon={<i className="fa-solid fa-folder-open text-[11px]" aria-hidden="true" />} onClick={() => onOpen(row.id)}>
                    Open the full file
                </ActionButton>
            </div>
        </div>
    );
}

export default function SubjectRow({ row, expanded, onToggle, onOpen, now, rel, when, clock, override = null }: SubjectRowProps) {
    const flag = rowFlag(row, now);
    const last = row.lastAt ? Date.parse(row.lastAt) : NaN;
    const live = row.word === 'hostile' && Number.isFinite(last) && now - last <= DAY_MS;
    const confidence = row.word === null ? null : row.confidence ?? (row.records === 0 ? 'none' : undefined);
    const step = nextStepOf(row);
    const seen = row.lastAt ? rel(row.lastAt) : 'Never';
    const records = row.records.toLocaleString('en-GB');
    const panelId = `subject-row-${row.id}`;
    return (
        <li data-subject-row={row.id} data-word={row.word ?? 'not-checked'} className="border-b border-line-2 last:border-b-0">
            <button
                type="button"
                aria-expanded={expanded}
                aria-controls={expanded ? panelId : undefined}
                onClick={onToggle}
                className={cx(
                    'grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3.5 py-2.5 text-left transition-colors md:min-h-11 md:py-1.5 md:pr-3',
                    INDEX_GRID,
                    'hover:bg-ghost/60 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line',
                    expanded && 'bg-ghost/40',
                )}
            >
                <span className="col-start-2 row-start-1 justify-self-end md:col-start-auto md:row-start-auto md:justify-self-start" data-index-col="standing">
                    <StandingMark standing={row.word} size="sm" live={live} />
                </span>
                <span className="col-start-1 row-start-1 min-w-0 md:col-start-auto md:row-start-auto">
                    <SubjectChip subject={{ id: row.id, handle: row.handle, kind: row.kind, meta: KIND_WORD[row.kind] }} density="row" link="none" peek={false} />
                </span>
                <span data-index-col="confidence" className="col-start-2 row-start-2 justify-self-end md:col-start-auto md:row-start-auto md:justify-self-start">
                    {confidence === undefined
                        ? <span className="text-[11px] text-faint">Above your clearance</span>
                        : <ConfidencePips step={confidence} size="sm" layout="stacked" />}
                </span>
                <span data-index-col="next" className="col-start-1 row-start-2 min-w-0 truncate text-[12px] md:col-start-auto md:row-start-auto">
                    <span className="text-mute md:hidden">{`${row.lastAt ? `Seen ${seen}` : 'Never seen'} · ${records} ${row.records === 1 ? 'record' : 'records'}${flag ? ` · ${flag.word}` : ''} · `}</span>
                    <NextStepWords step={step} when={when} />
                </span>
                <span data-index-col="last" className="hidden min-w-0 truncate font-mono text-[11px] tabular-nums text-ink-2 md:block">{seen}</span>
                <span data-index-col="records" className="hidden text-right font-mono text-[12px] tabular-nums text-ink-2 md:block">{records}</span>
                <span data-index-col="flag" className="hidden min-w-0 md:block">
                    {flag && <span className={cx('text-[11px] font-semibold', FLAG_TONE[flag.tone])}>{flag.word}</span>}
                </span>
                <span aria-hidden="true" className="hidden md:inline-flex"><i className={cx('fa-solid text-[9.5px] text-faint', expanded ? 'fa-chevron-up' : 'fa-chevron-down')} /></span>
            </button>
            {expanded && (
                <div id={panelId} role="region" aria-label={`Why ${row.handle} reads ${row.word ?? 'not checked'}`}>
                    <Expansion row={row} onOpen={onOpen} when={when} clock={clock} override={override} />
                </div>
            )}
        </li>
    );
}

/** The next step in words: a date, held, withheld or none due (each said, never a blank). */
function NextStepWords({ step, when }: { step: NextStep; when: (iso: string) => string }) {
    switch (step.kind) {
        case 'at': return <span className="text-ink-2">{`Steps down ${when(step.at)}`}</span>;
        case 'held': return <span className="text-ink-2">Held</span>;
        case 'withheld': return <span className="text-faint">Withheld</span>;
        default: return <span className="text-faint">None due</span>;
    }
}
