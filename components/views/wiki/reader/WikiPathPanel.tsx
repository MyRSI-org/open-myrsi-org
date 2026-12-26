import React, { useState } from 'react';
import type { WikiPathStep, WikiPathView } from '../../../../types';
import Dial from '../../../shared/ui/surface/Dial';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import { cx } from '../../../shared/ui/surface/cx';
import { nextStepOf, pathDial, pathHeadline, pathTotalWords, stepMinutesWords } from './wikiPathModel';

/**
 * The onboarding frame's path. The Dial, the steps in the body's order with their minutes, Done on each (the member's own
 * tick, `wiki:set_path_step`), the next step lit with its Read it, and Mark the path complete, which needs no step ticked
 * ("it is their week, not ours"). Every row is a step the server sent: one the reader may not read is never named,
 * counted or placed here (the body shows its withheld link in its place). Nobody else sees a tick; nothing is reported. A
 * tick draws the server's answer, never a guess.
 */

export interface WikiPathPanelProps {
    pathId: string;
    /** The path as the page's read sent it. */
    path: WikiPathView;
    /** A step's summary from the reader's own tree (the lit step's second line), when the tree holds one. */
    summaryOf?: (id: string) => string | null;
    openPage?: (id: string) => void;
    /** The tick (absent: the steps read back, no control). */
    setStep?: (pathPageId: string, stepPageId: string, done: boolean) => Promise<WikiPathView>;
}

interface Held { base: WikiPathView; v: WikiPathView }

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

function Mark({ step, lit }: { step: WikiPathStep; lit: boolean }) {
    if (step.done) return <i className="fa-solid fa-circle-check text-[15px] text-ok" aria-hidden="true" />;
    return <span aria-hidden="true" className={cx('block size-[15px] rounded-full', lit ? 'border-2 border-accent' : 'border border-line-strong')} />;
}

export default function WikiPathPanel({ pathId, path, summaryOf, openPage, setStep }: WikiPathPanelProps) {
    const [held, setHeld] = useState<Held | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    // The server's last answer stands until the page is read again.
    const view = held && held.base === path ? held.v : path;
    const next = nextStepOf(view);
    const dial = pathDial(view);

    const tick = async (stepId: string, done: boolean) => {
        if (!setStep || busy !== null) return;
        setBusy(stepId);
        setError(null);
        try {
            const v = await setStep(pathId, stepId, done);
            setHeld({ base: path, v });
        } catch (e) {
            // The server's words end in their own full stop; one is added only to ours.
            setError(`Couldn't save that: ${e instanceof Error && e.message ? e.message.trim().replace(/[.!?]+$/, '') : 'something went wrong'}.`);
        } finally {
            setBusy(null);
        }
    };

    return (
        <section aria-label="Your path" className="overflow-hidden rounded-[11px] border border-line bg-panel" data-wiki-path="">
            <div className="flex items-center gap-4 border-b border-line-2 px-4 py-4 md:px-5">
                <Dial value={dial.value} max={dial.max} size={64} tone="ok" label={dial.label} className="flex-none" data-wiki-path-dial="">
                    {dial.centre ?? <i className="fa-solid fa-check" />}
                </Dial>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <p className="m-0 text-[16px] font-bold leading-snug text-ink md:text-[17px]" data-wiki-path-headline="">{pathHeadline(view)}</p>
                    <p className="m-0 text-[12px] leading-[1.5] text-mute">Nothing here is compulsory and nobody is checking: your ticks are yours alone.</p>
                </div>
            </div>

            {view.steps.length > 0 && (
                <ol className="m-0 list-none p-0" data-wiki-path-steps="">
                    {view.steps.map((s) => {
                        const lit = next?.id === s.id;
                        const summary = lit ? summaryOf?.(s.id) ?? null : null;
                        return (
                            <li
                                key={s.id}
                                className={cx(
                                    'flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-2 px-4 last:border-b-0 md:px-5',
                                    lit ? 'min-h-[72px] border-l-2 border-l-accent bg-accent-soft py-3' : 'min-h-[58px] py-2',
                                )}
                                data-wiki-path-step={s.id}
                                data-done={s.done ? '' : undefined}
                                data-next={lit ? '' : undefined}
                            >
                                {setStep ? (
                                    <button
                                        type="button"
                                        className={cx('-m-3 flex size-11 flex-none items-center justify-center rounded-full hover:bg-panel-2 disabled:opacity-60', FOCUS)}
                                        aria-pressed={s.done}
                                        aria-label={`Done: ${s.title}`}
                                        title={s.done ? 'Take the tick back' : 'Mark done'}
                                        disabled={busy !== null}
                                        onClick={() => { void tick(s.id, !s.done); }}
                                    >
                                        <Mark step={s} lit={lit} />
                                    </button>
                                ) : (
                                    <span className="flex size-5 flex-none items-center justify-center"><Mark step={s} lit={lit} /></span>
                                )}
                                <div className="min-w-0 flex-1 basis-[11rem]">
                                    <button
                                        type="button"
                                        className={cx(
                                            'max-w-full text-left leading-snug hover:underline',
                                            FOCUS,
                                            s.done ? 'text-[12.5px] text-mute line-through' : lit ? 'text-[13.5px] font-semibold text-ink' : 'text-[12.5px] text-ink-2',
                                        )}
                                        onClick={() => openPage?.(s.id)}
                                    >
                                        {s.title}
                                    </button>
                                    {summary && <p className="m-0 mt-0.5 text-[11px] leading-[1.4] text-mute">{summary}</p>}
                                </div>
                                {lit ? (
                                    <ActionButton variant="primary" size="sm" className="max-md:min-h-11 max-sm:ml-8 flex-none" onClick={() => openPage?.(s.id)}>
                                        {`Read it · ${stepMinutesWords(s.minutes)}`}
                                    </ActionButton>
                                ) : (
                                    <span className="flex-none font-mono text-[10px] uppercase tracking-[0.06em] text-dim">{stepMinutesWords(s.minutes)}</span>
                                )}
                            </li>
                        );
                    })}
                </ol>
            )}

            {error && <p role="alert" className="m-0 border-t border-line-2 px-4 py-2.5 text-[12px] text-risk md:px-5">{error}</p>}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line-2 bg-panel-2 px-4 py-3 md:px-5" data-wiki-path-foot="">
                <p className="m-0 flex min-w-0 flex-1 basis-[12rem] items-center gap-2 text-[12px] text-mute">
                    <i className="fa-solid fa-stopwatch text-[10px] text-accent" aria-hidden="true" />
                    <span><b className="font-semibold text-ink">{pathTotalWords(view)}</b> Each step is one page with its reading time.</span>
                </p>
                {setStep && (view.complete ? (
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === pathId} disabled={busy !== null && busy !== pathId} onClick={() => { void tick(pathId, false); }}>
                        Take it back
                    </ActionButton>
                ) : (
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-flag-checkered" aria-hidden="true" />} loading={busy === pathId} disabled={busy !== null && busy !== pathId} onClick={() => { void tick(pathId, true); }}>
                        Mark the path complete
                    </ActionButton>
                ))}
            </div>
        </section>
    );
}
