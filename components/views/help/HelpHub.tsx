import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActionButton } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import { useHelpLinks } from '../../help/useHelpLinks';
import { consoleModuleOn } from '../../../lib/navManifest';
import { APP_VERSION } from '../../../lib/version';
import { HELP_ANSWER_BANDS } from '../../../lib/help/answerIds';
import { HELP_BAND_LABELS, type HelpAnswer, type HelpAnswerLink } from '../../../lib/help/answers';
import { answerAside, answerMatches, answersForViewer, searchWords, stampWords, type HubViewer } from '../../../lib/help/hubModel';
import HelpFrame from './HelpFrame';
import PageBody from '../../shared/ui/surface/PageBody';

/**
 * Jobs in the member's words, in six bands, filtered to what this viewer can start: a module that is off leaves its answers out, a
 * job behind a permission they lack folds into one line to read as another role's, and a Client (by the system Client ROLE ID)
 * reads no staff answer at all (lib/help/hubModel.ts). One answer is one paragraph, its step card, the button that takes them
 * there (drawn only where they can open it) and the build it was checked against. Wide: the list beside the answer, which stays in
 * view (sticky) so a choice far down the list moves nothing. Narrow: the list, then the answer on its own at its top, and All
 * answers brings the list back where the reader left it. Either way the focus goes to the answer's heading without scrolling the
 * page.
 */

const BAND_HEAD = 'm-0 font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-accent';
const ROW = 'flex w-full min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-[14px] transition-colors duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';

const HelpHub: React.FC = () => {
    const gate = useViewGateContext();
    const { linkFor, openLink } = useHelpLinks();

    const viewer = useMemo<HubViewer>(
        () => ({ isClient: gate.isClient, hasPermission: gate.hasPermission, moduleOn: consoleModuleOn(gate) }),
        [gate],
    );
    const all = useMemo(() => answersForViewer(viewer), [viewer]);

    const [query, setQuery] = useState('');
    const words = useMemo(() => searchWords(query), [query]);
    const mine = useMemo(() => all.mine.filter((a) => answerMatches(a, words)), [all, words]);
    const theirs = useMemo(() => all.theirs.filter((a) => answerMatches(a, words)), [all, words]);
    const [foldOpen, setFoldOpen] = useState(false);

    // `picked` is the viewer's own choice (narrow: it swaps the list for the answer); wide, the first of theirs stands in.
    const [picked, setPicked] = useState<string | null>(null);
    const pickedIsMine = picked !== null && mine.some((a) => a.id === picked);
    const pickedIsTheirs = picked !== null && theirs.some((a) => a.id === picked);
    const shown: HelpAnswer | null = (pickedIsMine ? mine.find((a) => a.id === picked) : pickedIsTheirs ? theirs.find((a) => a.id === picked) : mine[0]) ?? null;
    const shownIsTheirs = shown !== null && !mine.includes(shown);
    const narrowAnswer = pickedIsMine || pickedIsTheirs;

    const scrollerRef = useRef<HTMLDivElement>(null);
    const paneRef = useRef<HTMLDivElement>(null);
    const answerHeadingRef = useRef<HTMLHeadingElement>(null);
    // Where the list stood when an answer was chosen, and the answer to come back to (set only by All answers).
    const listTopRef = useRef(0);
    const backToRef = useRef<string | null>(null);
    const [focusAnswer, setFocusAnswer] = useState(0);
    useLayoutEffect(() => {
        if (focusAnswer === 0) return;
        const scroller = scrollerRef.current;
        const pane = paneRef.current;
        if (pane) pane.scrollTop = 0;
        if (scroller && pane) revealTop(scroller, pane);
        answerHeadingRef.current?.focus({ preventScroll: true });
    }, [focusAnswer]);
    const pick = (id: string) => {
        listTopRef.current = scrollerRef.current?.scrollTop ?? 0;
        setPicked(id);
        setFocusAnswer((n) => n + 1);
    };
    const backToList = () => {
        backToRef.current = picked;
        setPicked(null);
    };
    useLayoutEffect(() => {
        const id = backToRef.current;
        if (id === null || narrowAnswer) return;
        backToRef.current = null;
        if (scrollerRef.current) scrollerRef.current.scrollTop = listTopRef.current;
        scrollerRef.current?.querySelector<HTMLElement>(`[data-help-list] [data-help-answer="${id}"]`)?.focus({ preventScroll: true });
    }, [narrowAnswer]);

    const searchId = useId();
    const countWords = words.length === 0 ? null : `${mine.length} ${mine.length === 1 ? 'answer' : 'answers'}`;

    return (
        <HelpFrame tab="help" meta={`Build ${APP_VERSION}`}>
            <div ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto" data-page-scroll="" data-help-hub="">
                {/* The list beside the answer at `split`; the answer keeps its measure. */}
                <PageBody width="split" className="py-5 md:py-7">
                    <section aria-labelledby={`${searchId}-h`} className="rounded-xl border border-line bg-panel p-4 md:p-6">
                        <h2 id={`${searchId}-h`} className="m-0 text-[20px] font-semibold leading-tight text-ink md:text-[24px]">What are you trying to do?</h2>
                        <div className="relative mt-3 flex items-center">
                            <i aria-hidden="true" className="fa-solid fa-magnifying-glass pointer-events-none absolute left-3.5 text-[13px] text-faint" />
                            <input
                                id={searchId}
                                type="search"
                                value={query}
                                onChange={(e) => { setQuery(e.target.value); setPicked(null); }}
                                aria-label="Search help"
                                placeholder="Search the answers"
                                autoComplete="off"
                                className="min-h-12 w-full rounded-[11px] border border-line-strong bg-chrome pl-10 pr-28 text-[15px] text-ink placeholder:text-mute outline-hidden focus-visible:border-accent-line"
                            />
                            {countWords !== null && (
                                <span aria-live="polite" data-help-count="" className="pointer-events-none absolute right-3.5 font-mono text-[10.5px] uppercase tracking-[0.12em] text-mute tabular-nums">{countWords}</span>
                            )}
                        </div>
                    </section>

                    <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)] lg:items-start">
                        <nav aria-label="Answers" data-help-list="" className={cx(narrowAnswer ? 'hidden lg:block' : 'block')}>
                            {mine.length === 0 && (
                                <p className="m-0 rounded-xl border border-line bg-panel p-4 text-[14px] text-mute">No answer matches that. Try fewer words.</p>
                            )}
                            <div className="space-y-4">
                                {HELP_ANSWER_BANDS.map((band) => {
                                    const inBand = mine.filter((a) => a.band === band);
                                    if (inBand.length === 0) return null;
                                    return (
                                        <section key={band} data-help-band={band} aria-labelledby={`${searchId}-${band}`}>
                                            <h3 id={`${searchId}-${band}`} className={cx(BAND_HEAD, 'px-3 pb-1.5')}>{`${HELP_BAND_LABELS[band]} · ${inBand.length}`}</h3>
                                            <ul className="m-0 list-none space-y-0.5 p-0">
                                                {inBand.map((a) => (
                                                    <li key={a.id}>
                                                        <button
                                                            type="button"
                                                            data-help-answer={a.id}
                                                            aria-current={shown?.id === a.id ? 'true' : undefined}
                                                            onClick={() => pick(a.id)}
                                                            className={cx(ROW, shown?.id === a.id ? 'bg-accent-soft font-semibold text-ink' : 'text-mute hover:bg-ghost hover:text-ink')}
                                                        >
                                                            {a.title}
                                                        </button>
                                                    </li>
                                                ))}
                                            </ul>
                                        </section>
                                    );
                                })}
                            </div>

                            {theirs.length > 0 && (
                                <div className="mt-4 rounded-xl border border-line bg-panel" data-help-fold="">
                                    <button
                                        type="button"
                                        aria-expanded={foldOpen}
                                        onClick={() => setFoldOpen((o) => !o)}
                                        className={cx(ROW, 'text-mute hover:text-ink')}
                                    >
                                        <i aria-hidden="true" className="fa-solid fa-eye-slash w-4 flex-none text-center text-[12px] text-faint" />
                                        <span className="min-w-0 flex-1">{theirs.length === 1 ? '1 job another role does' : `${theirs.length} jobs other roles do`}</span>
                                        <i aria-hidden="true" className={cx('fa-solid fa-chevron-down flex-none text-[11px] transition-transform duration-150', foldOpen && 'rotate-180')} />
                                    </button>
                                    {foldOpen && (
                                        <ul className="m-0 list-none space-y-0.5 border-t border-line-2 p-1.5" data-help-theirs="">
                                            {theirs.map((a) => (
                                                <li key={a.id}>
                                                    <button
                                                        type="button"
                                                        data-help-answer={a.id}
                                                        aria-current={shown?.id === a.id ? 'true' : undefined}
                                                        onClick={() => pick(a.id)}
                                                        className={cx(ROW, 'flex-col items-start gap-0.5', shown?.id === a.id ? 'bg-accent-soft text-ink' : 'text-mute hover:bg-ghost hover:text-ink')}
                                                    >
                                                        <span>{a.title}</span>
                                                        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-faint">{HELP_BAND_LABELS[a.band]}</span>
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </div>
                            )}
                        </nav>

                        {shown !== null && (
                            // Wide, the answer holds its place beside the list as it scrolls, and scrolls itself only when taller than the screen.
                            <div ref={paneRef} data-help-pane="" className={cx(narrowAnswer ? 'block' : 'hidden lg:block', 'lg:sticky lg:top-4 lg:max-h-[calc(100dvh-14rem)] lg:overflow-y-auto lg:overscroll-contain')}>
                                {narrowAnswer && (
                                    <ActionButton variant="link" size="sm" className="mb-3 min-h-11 lg:hidden" onClick={backToList} icon={<i aria-hidden="true" className="fa-solid fa-chevron-left" />}>
                                        All answers
                                    </ActionButton>
                                )}
                                <AnswerCard
                                    answer={shown}
                                    aside={answerAside(shown, viewer, shownIsTheirs)}
                                    link={shownIsTheirs ? null : linkFor(shown)}
                                    onOpen={openLink}
                                    showWho={shown.ifYouCant !== null && (shown.permission === null || !gate.hasPermission(shown.permission)) && !gate.isClient}
                                    headingRef={answerHeadingRef}
                                />
                            </div>
                        )}
                    </div>
                </PageBody>
            </div>
        </HelpFrame>
    );
};

/** Brings `el`'s top into the scroller's sight when it is out of it (the narrow answer, opened in the list's place); in sight, nothing moves. */
function revealTop(scroller: HTMLElement, el: HTMLElement): void {
    const box = scroller.getBoundingClientRect();
    const top = el.getBoundingClientRect().top;
    if (top >= box.top && top < box.bottom - 48) return;
    scroller.scrollTop += top - box.top - 16;
}

function AnswerCard({ answer, aside, link, onOpen, showWho, headingRef }: {
    answer: HelpAnswer;
    aside: string | null;
    link: HelpAnswerLink | null;
    onOpen: (to: string) => void;
    showWho: boolean;
    headingRef: React.RefObject<HTMLHeadingElement | null>;
}) {
    const headingId = useId();
    // A step's number is its key: the same words can be two steps of one card (Press Lend., twice).
    const numbered = useMemo(() => answer.steps.map((text, i) => ({ text, num: i + 1 })), [answer.steps]);
    return (
        <article aria-labelledby={headingId} data-help-shown={answer.id} className="rounded-xl border border-line bg-panel p-4 md:p-6">
            <div className={cx(BAND_HEAD, 'flex flex-wrap items-center gap-2')}>
                <span>{HELP_BAND_LABELS[answer.band]}</span>
                {aside !== null && (
                    <>
                        <i aria-hidden="true" className="fa-solid fa-chevron-right text-[8px] text-faint" />
                        <span data-help-aside="">{aside}</span>
                    </>
                )}
            </div>
            <h2 id={headingId} ref={headingRef} tabIndex={-1} className="m-0 mt-2 text-[19px] font-semibold leading-snug text-ink outline-hidden md:text-[22px]">{answer.title}</h2>
            <p className="m-0 mt-3 max-w-[68ch] text-[14.5px] leading-relaxed text-ink-2">{answer.body}</p>

            {link !== null && (
                <div className="mt-4">
                    <ActionButton variant="primary" size="sm" className="min-h-11" onClick={() => onOpen(link.to)} icon={<i aria-hidden="true" className="fa-solid fa-arrow-right" />} data-help-link="">
                        {link.label}
                    </ActionButton>
                </div>
            )}

            {answer.steps.length > 0 && (
                <section className="mt-5 rounded-lg border border-line-2 bg-chrome p-4" aria-label="Steps">
                    <h3 className={BAND_HEAD}>Steps</h3>
                    <ol className="m-0 mt-2.5 list-none space-y-2 p-0">
                        {numbered.map(({ text: step, num }) => (
                            <li key={num} className="flex gap-3 text-[14px] leading-relaxed text-ink-2">
                                <span aria-hidden="true" className="inline-flex size-6 flex-none items-center justify-center rounded-full border border-accent-line bg-accent-soft font-mono text-[11px] text-accent tabular-nums">{num}</span>
                                <span className="min-w-0 pt-0.5">{step}</span>
                            </li>
                        ))}
                    </ol>
                </section>
            )}

            {showWho && (
                <p className="m-0 mt-4 flex gap-2.5 text-[13.5px] leading-relaxed text-mute" data-help-who="">
                    <i aria-hidden="true" className="fa-solid fa-user-shield mt-1 flex-none text-[12px] text-faint" />
                    <span>{answer.ifYouCant}</span>
                </p>
            )}

            <p className="m-0 mt-5 border-t border-line-2 pt-3 font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint" data-help-stamp="">{stampWords(answer.checked)}</p>
        </article>
    );
}

export default HelpHub;
