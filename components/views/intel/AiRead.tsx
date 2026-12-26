import React from 'react';
import { ActionButton } from '../../shared/ui';
import type { IntelSubjectFile } from '../../../lib/intelReads';
import type { AiRun } from './intelScreensModel';
import { IntelSkeleton, IntelUnavailable } from './intelStates';

/**
 * The subject file's AI summary, a tab of its own after the file. It draws only what the server returned: a read reaches a
 * reader only when they clear everything it used, and otherwise it is absent with no count. The threat assessment is the
 * arithmetic on the file; the read never sets it.
 *
 * Generate (Regenerate over a read) is drawn only for `intel:manage` (`onGenerate`): the server writes the read from the
 * records at the generator's own clearance and caveats, through the org's own AI. Its run is said on the tab: running, refused
 * in the server's words with Try again, or not set up (the AI off, no key, a key or model it cannot use: the words name who
 * fixes it, so no Try again beside them). A reader who may not generate and has no read has no tab (`aiSummaryTabShown`).
 */
export default function AiRead({ read, when, onGenerate = null, run = { state: 'idle' } }: {
    read: IntelSubjectFile['aiRead'];
    when: (iso: string) => string;
    onGenerate?: (() => void) | null;
    run?: AiRun;
}) {
    if (!read && !onGenerate) return null;
    const running = run.state === 'running';
    const failed = run.state === 'failed' ? run : null;
    const state = running ? 'running' : failed ? (failed.notSetUp ? 'not-set-up' : 'failed') : read ? 'read' : 'empty';
    return (
        <section aria-labelledby="ai-read-head" data-ai-read="" data-ai-state={state} className="rounded-[10px] border border-line bg-panel">
            <header className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-line-2 px-3.5 py-2.5">
                <i className="fa-solid fa-robot text-[10px] text-accent" aria-hidden="true" />
                <h3 id="ai-read-head" className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-accent">AI summary</h3>
                {read && <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.08em] text-faint">{`Generated ${when(read.generatedAt)} · ${read.model}`}</span>}
                {onGenerate && (
                    <ActionButton size="sm" variant="ghost" className={read ? '' : 'ml-auto'} loading={running} onClick={onGenerate} data-testid="ai-read-generate">
                        {read ? 'Regenerate' : 'Generate'}
                    </ActionButton>
                )}
            </header>
            <div className="flex flex-col gap-3 px-3.5 py-3">
                {running && (
                    <div className="flex flex-col gap-2" data-ai-running="">
                        <p className="text-[12.5px] text-ink-2">Writing the summary</p>
                        <IntelSkeleton rows={2} label="Writing the summary" />
                    </div>
                )}
                {failed && !failed.notSetUp && <IntelUnavailable what="the summary" words={failed.words} onRetry={onGenerate ?? undefined} testId="ai-read-failed" />}
                {failed && failed.notSetUp && (
                    <p role="alert" data-testid="ai-read-not-set-up" className="flex items-start gap-2.5 text-[13px] text-ink-2">
                        <i className="fa-solid fa-plug-circle-xmark mt-0.5 text-[12px] text-info" aria-hidden="true" />
                        <span>{failed.words}</span>
                    </p>
                )}
                {read && !running && (
                    <>
                        <p className="whitespace-pre-line text-[13px] leading-relaxed text-ink">{read.summary}</p>
                        <p className="text-[11px] text-faint">Written from records you clear. It does not set the threat assessment.</p>
                    </>
                )}
                {!read && !running && !failed && <p className="text-[12.5px] text-mute" data-ai-empty="">No summary you can read yet.</p>}
            </div>
        </section>
    );
}
