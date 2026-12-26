import React, { type ReactNode } from 'react';
import Panel from '../../shared/ui/surface/Panel';
import MonoLabel from '../../shared/ui/surface/MonoLabel';
import { cx } from '../../shared/ui/surface/cx';
import { standingHue } from '../../shared/ui/surface/intelMeasure';
import { STRIPE, WORD_LABEL, type IndexWordKey } from './intelScreensModel';

/**
 * The Index direction (1 Dec): the band at the top of the Index. Under watch as one figure and a proportional bar whose
 * segments are the threat filter (each the quick row's exact count, so a segment lists what it says), then the server's
 * figures (Hostile, Going stale, the records this reader can read, the subjects above their clearance as a count, and
 * Awaiting acceptance for an officer who accepts reports), then the live bulletins. A figure not read says Not counted,
 * never 0; nothing is drawn from a read that has not landed.
 */
export interface BandFigureSpec {
    key: string;
    label: string;
    /** null: not counted. */
    count: number | null;
    sub?: string;
    tone?: 'risk' | 'warn';
    onSelect?: () => void;
    pressed?: boolean;
}

export interface IndexBandProps {
    /** The first read is on its way: every figure waits. */
    loading: boolean;
    /** Under watch and the subjects on file (null: not counted). */
    underWatch: number | null;
    total: number | null;
    /** The bar's three words with their counts; null when they were not counted (no bar is drawn). */
    bar: Array<{ key: IndexWordKey; count: number }> | null;
    /**
     * The bar is the last one read, held while a new filter's first page is on its way: drawn dimmed with its counts unsaid,
     * so a pressed segment stays on the page and keeps the focus.
     */
    barHeld?: boolean;
    /** The words the list is narrowed to (a segment is pressed when the list is its word alone). */
    words: readonly IndexWordKey[] | null;
    onWord: (key: IndexWordKey) => void;
    /** Narrow to the three words under watch, pressed when the list is. */
    onUnderWatch: () => void;
    underWatchPressed: boolean;
    figures: readonly BandFigureSpec[];
    /** The live bulletins, under the figures. */
    children?: ReactNode;
}

const COUNT_TONE = { risk: 'text-risk', warn: 'text-warn' } as const;
const whole = (n: number): string => n.toLocaleString('en-GB');

function Wait() {
    return <span aria-label="Loading" className="block h-7 w-12 rounded-[6px] bg-well motion-safe:animate-pulse" />;
}

function Figure({ spec, loading, className }: { spec: BandFigureSpec; loading: boolean; className?: string }) {
    const { label, count, sub, tone, onSelect, pressed } = spec;
    const body = (
        <>
            <MonoLabel size="xs" tone="mute">{label}</MonoLabel>
            {loading ? <Wait /> : count === null
                ? <span className="text-[15px] text-mute">Not counted</span>
                : <span className={cx('font-mono text-[24px] font-semibold leading-none tabular-nums', tone && count > 0 ? COUNT_TONE[tone] : 'text-ink')}>{whole(count)}</span>}
            {sub && <span className="text-[12px] text-faint">{sub}</span>}
        </>
    );
    // The background is one class or the other: cx keeps both, and Tailwind emits .bg-panel after .bg-accent-soft.
    const box = cx('flex min-w-0 flex-col items-start gap-1.5 px-4 py-3.5 text-left', className);
    return onSelect
        ? (
            <button
                type="button"
                aria-pressed={pressed ?? false}
                onClick={onSelect}
                data-band-figure={spec.key}
                className={cx(box, 'transition-colors hover:bg-panel-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line', pressed ? 'bg-accent-soft' : 'bg-panel')}
            >
                {body}
            </button>
        )
        : <div data-band-figure={spec.key} className={cx(box, 'bg-panel')}>{body}</div>;
}

export default function IndexBand({ loading, underWatch, total, bar, barHeld = false, words, onWord, onUnderWatch, underWatchPressed, figures, children }: IndexBandProps) {
    const barTotal = bar ? bar.reduce((n, s) => n + s.count, 0) : 0;
    const odd = figures.length % 2 === 1;
    return (
        <Panel as="section" padding="none" aria-label="The file at a glance" data-testid="intel-figures">
            <div className={cx(
                'grid grid-cols-2 gap-px bg-line-2',
                figures.length === 5 ? 'xl:grid-cols-[minmax(0,1.9fr)_repeat(5,minmax(0,1fr))]' : 'xl:grid-cols-[minmax(0,1.9fr)_repeat(4,minmax(0,1fr))]',
            )}>
                {/* Pressed, the cell takes the same look as a pressed figure. */}
                <div className={cx('col-span-2 flex min-w-0 flex-col gap-3 px-5 py-4 transition-colors xl:col-span-1', underWatchPressed ? 'bg-accent-soft' : 'bg-panel')} data-band-figure="under-watch">
                    <MonoLabel as="h3" size="sm" tone="accent" weight="semibold">Under watch</MonoLabel>
                    {/* One button whether its figure is read or on its way, so a press keeps the focus through the read. */}
                    {!loading && underWatch === null ? <span className="text-[15px] text-mute">Not counted</span> : (
                        <button
                            type="button"
                            aria-pressed={underWatchPressed}
                            aria-busy={loading}
                            aria-label={loading || underWatch === null
                                ? 'Under watch'
                                : `Under watch, ${whole(underWatch)}${total !== null ? ` of ${whole(total)} ${total === 1 ? 'subject' : 'subjects'} on file` : ''}`}
                            onClick={onUnderWatch}
                            className="flex flex-wrap items-baseline gap-x-2.5 self-start rounded-[6px] text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
                        >
                            {loading || underWatch === null ? <Wait /> : (
                                <>
                                    <span className="font-mono text-[34px] font-semibold leading-none tabular-nums text-ink">{whole(underWatch)}</span>
                                    {total !== null && <span className="text-[12.5px] text-mute">{`of ${whole(total)} ${total === 1 ? 'subject' : 'subjects'} on file`}</span>}
                                </>
                            )}
                        </button>
                    )}
                    {bar && (
                        <div className={cx('flex flex-col gap-2 transition-opacity', barHeld && 'opacity-50')}>
                            {/* No overflow clip: a segment's focus ring is drawn outside it, so the ends are rounded on the segments. */}
                            <div role="group" aria-label="Under watch by threat assessment" aria-busy={barHeld} className="flex h-2.5 gap-0.5 rounded-[3px] bg-well" data-testid="intel-watch-bar">
                                {barTotal > 0 && bar.filter((s) => s.count > 0).map((s) => {
                                    const pressed = words !== null && words.length === 1 && words[0] === s.key;
                                    const word = WORD_LABEL[s.key as keyof typeof WORD_LABEL];
                                    return (
                                        <button
                                            key={s.key}
                                            type="button"
                                            aria-pressed={pressed}
                                            aria-label={barHeld ? word : `${word}, ${whole(s.count)} ${s.count === 1 ? 'subject' : 'subjects'}`}
                                            onClick={() => onWord(s.key)}
                                            style={{ flexGrow: s.count, flexBasis: 0 }}
                                            className={cx(
                                                'h-full min-w-2 transition-opacity first:rounded-l-[3px] last:rounded-r-[3px] hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent-line',
                                                STRIPE[standingHue(s.key)],
                                                words !== null && !words.includes(s.key) && 'opacity-40',
                                            )}
                                            data-watch-segment={s.key}
                                        />
                                    );
                                })}
                            </div>
                            <p className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-mute" aria-hidden="true">
                                {bar.map((s) => (
                                    <span key={s.key} className="inline-flex items-center gap-1.5">
                                        <span className={cx('size-2 rounded-[2px]', STRIPE[standingHue(s.key)])} />
                                        {WORD_LABEL[s.key as keyof typeof WORD_LABEL]}
                                        {!barHeld && <span className="font-mono tabular-nums text-ink-2">{whole(s.count)}</span>}
                                    </span>
                                ))}
                            </p>
                        </div>
                    )}
                </div>
                {figures.map((f, i) => (
                    <Figure key={f.key} spec={f} loading={loading} className={odd && i === figures.length - 1 ? 'col-span-2 xl:col-span-1' : undefined} />
                ))}
            </div>
            {children && <div className="border-t border-line-2 px-5 py-4">{children}</div>}
        </Panel>
    );
}
