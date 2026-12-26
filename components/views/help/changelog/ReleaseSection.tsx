import React, { memo, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { ActionButton, MonoLabel, Panel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { CHANGE_TYPE_WORDS, releaseIsoDate, type ChangeType, type ReleaseLine } from '../../../../lib/changelog/releases';
import { changesWords, kindFold, kindIdOf, kindsOf, lineIdOf, type ReadMode, type Treatment } from '../../../../lib/changelog/pageShape';
import LineItem from './LineItem';
import CopyLink from './CopyLink';

/** A release as the page draws it. */
export interface ReleaseView {
    /** Its anchor: `v16.0.0`. */
    readonly id: string;
    readonly version: string;
    readonly title: string;
    readonly date: string | null;
    readonly summary?: string;
    readonly yanked: boolean;
    readonly lines: readonly ReleaseLine[];
    readonly treatment: Treatment;
}

export interface ReleaseSectionProps {
    release: ReleaseView;
    current: boolean;
    isNew: boolean;
    /** The filter's answer for a line (Show, Module and the search). */
    shown: (l: ReleaseLine) => boolean;
    /** A filter narrows the page (a stub is drawn for a release it keeps nothing of). */
    narrowed: boolean;
    mode: ReadMode;
    searching: boolean;
    isUnfolded: (kindId: string) => boolean;
    setUnfolded: (kindId: string, open: boolean) => void;
    /** What changed for you, in the release that opened its line. */
    whatChanged?: ReactNode;
    /** The release the reader is at (the timeline's light). */
    inView: boolean;
    /** A timeline press arrived here: its count, so the header's hairline draws again on each. */
    arrived: number | null;
    onShowEverything: () => void;
    /** A compact release after another in the Previous releases panel: a hairline above it. */
    ruled?: boolean;
}

/** "Version 16.0.0". */
const headingOf = (r: ReleaseView): string => `Version ${r.version}`;
const whatOf = (r: ReleaseView): string => `version ${r.version}`;

function Marks({ current, yanked, isNew }: { current: boolean; yanked: boolean; isNew: boolean }) {
    return (
        <>
            {current && <MonoLabel size="xs" tone="accent" weight="bold">Current</MonoLabel>}
            {yanked && <MonoLabel size="xs" tone="risk" weight="bold" data-release-yanked="">YANKED</MonoLabel>}
            {isNew && <MonoLabel size="xs" tone="ok" weight="bold" data-release-new="">New since you last read</MonoLabel>}
        </>
    );
}

function DateLabel({ date }: { date: string | null }) {
    const iso = releaseIsoDate(date);
    return (
        <MonoLabel size="xs" tone="dim" data-release-date="">
            {iso !== null ? <time dateTime={iso} className="tabular-nums">{iso}</time> : 'Undated'}
        </MonoLabel>
    );
}

/**
 * One release. A v16 release is its own card: the header (the version, its marks and Copy link; the title; the
 * date and how many changes), the summary, What changed for you where it lives, then its kinds in Keep a Changelog's order, each
 * kind's heading in a gutter beside its lines from a 640px card. A release before v16 is a compact section of the one Previous
 * releases panel: a one-row header, the summary in the reading serif, and each line a one-line row.
 *
 * The section is always the card's child, so `:scope > ul` and `:scope > [data-change-group]` read it. Under a filter, the lines
 * it takes out are counted at the foot ("12 more in 16.0.0"); a release it keeps nothing of is a stub, its header and that line,
 * so its anchor still has its place.
 *
 * Memoised, and its kinds too: the reader's place (the timeline's light) changes as the page scrolls, and only the shell of the
 * release that gains or loses it draws again, never its lines. The page hands it stable props for that.
 */
const ReleaseSection = memo(function ReleaseSection(props: ReleaseSectionProps) {
    const { release, narrowed, shown } = props;
    const compact = release.treatment === 'compact';
    const { keptCount, kinds } = useMemo(() => {
        const kept = release.lines.map((line, index) => ({ line, id: lineIdOf(release.id, line, index) })).filter((e) => shown(e.line));
        return { keptCount: kept.length, kinds: kindsOf(kept.map((e) => ({ ...e, type: e.line.type }))) };
    }, [release, shown]);
    const hidden = release.lines.length - keptCount;
    const stub = narrowed && keptCount === 0;

    const section = (
        <section
            id={release.id}
            data-release={release.version}
            data-release-anchor=""
            data-in-view={compact && props.inView ? '' : undefined}
            tabIndex={-1}
            aria-labelledby={`${release.id}-heading`}
            className={cx(
                'grid scroll-mt-16 outline-hidden focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent-line @min-[50rem]/cl:scroll-mt-4',
                compact
                    ? cx('grid-cols-[64px_minmax(0,1fr)] gap-x-3 px-4 py-4 @min-[40rem]/rel:grid-cols-[88px_minmax(0,1fr)] @min-[40rem]/rel:gap-x-4 @min-[40rem]/rel:px-6', props.ruled && 'border-t border-line-2')
                    : 'grid-cols-1 px-4 py-4 @min-[40rem]/rel:grid-cols-[88px_minmax(0,1fr)] @min-[40rem]/rel:gap-x-4 @min-[40rem]/rel:px-6 @min-[40rem]/rel:py-5',
            )}
        >
            {compact ? (
                <header className="col-span-full flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                    <h2 id={`${release.id}-heading`} className="m-0 text-row text-accent">{headingOf(release)}</h2>
                    <p className="m-0 min-w-0 text-meta text-ink-2">{release.title}</p>
                    <div className="ml-auto flex flex-wrap items-center gap-x-3">
                        <DateLabel date={release.date} />
                        <Marks current={props.current} yanked={release.yanked} isNew={props.isNew} />
                        <CopyLink anchor={release.id} what={whatOf(release)} />
                    </div>
                </header>
            ) : (
                <header className="relative col-span-full border-b border-line-2 pb-3">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <h2 id={`${release.id}-heading`} className="m-0 text-section text-accent">{headingOf(release)}</h2>
                        <Marks current={props.current} yanked={release.yanked} isNew={props.isNew} />
                        <CopyLink anchor={release.id} what={whatOf(release)} className="ml-auto" />
                    </div>
                    <p className="m-0 text-body font-medium text-ink-2">{release.title}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2">
                        <DateLabel date={release.date} />
                        <span aria-hidden="true" className="text-note text-faint">·</span>
                        <MonoLabel size="xs" tone="dim" className="tabular-nums">{changesWords(release.lines.length)}</MonoLabel>
                    </div>
                    {props.arrived !== null && (
                        <span key={props.arrived} aria-hidden="true" data-arrived="" className="pointer-events-none absolute inset-x-0 -bottom-px h-px origin-left bg-accent animate-grow" />
                    )}
                </header>
            )}
            {release.summary !== undefined && (
                <p
                    data-release-summary=""
                    className={cx('col-span-full m-0 max-w-[68ch] text-ink-2', compact ? 'mt-2 font-serif text-body italic' : 'mt-3 text-body')}
                >
                    {release.summary}
                </p>
            )}
            {props.whatChanged}
            {!stub && kinds.map(({ type, lines }, k) => (
                <Kind
                    key={type}
                    release={release}
                    type={type}
                    first={k === 0}
                    compact={compact}
                    entries={lines}
                    mode={props.mode}
                    searching={props.searching}
                    open={props.isUnfolded(kindIdOf(release.id, type))}
                    setUnfolded={props.setUnfolded}
                />
            ))}
            {hidden > 0 && (
                <div data-release-more="" className={cx('col-span-full flex flex-wrap items-center gap-x-3 gap-y-1', stub ? 'mt-3' : 'mt-3 border-t border-line-2 pt-3')}>
                    <MonoLabel size="xs" tone="dim">{`${hidden} more in ${release.version}`}</MonoLabel>
                    <ActionButton variant="link" size="sm" className="ml-auto min-h-11" onClick={props.onShowEverything}>Show everything</ActionButton>
                </div>
            )}
        </section>
    );

    if (compact) return section;
    return (
        <Panel
            padding="none"
            clip={false}
            className={cx('@container/rel transition-[border-color] duration-200', props.inView && 'border-l-accent')}
            data-release-card={release.version}
            data-in-view={props.inView ? '' : undefined}
        >
            {section}
        </Panel>
    );
});

export default ReleaseSection;

interface KindProps {
    release: ReleaseView;
    type: ChangeType;
    first: boolean;
    compact: boolean;
    entries: readonly { line: ReleaseLine; id: string }[];
    mode: ReadMode;
    searching: boolean;
    /** Its fold is open. */
    open: boolean;
    setUnfolded: (kindId: string, open: boolean) => void;
}

/**
 * One kind of change: its heading (in the gutter, sticking beside a long run) and its lines, folded past six in Short. Memoised
 * on what it reads alone, so its lines draw again only when they change.
 */
const Kind = memo(function Kind(props: KindProps) {
    const { release, type, entries, compact, open } = props;
    const kindId = kindIdOf(release.id, type);
    // The fold the reader opened with its own press rises in; one opened by a find in page or a landing is simply there.
    const [risen, setRisen] = useState(false);
    // "Show fewer" pressed (its count): the kind's start comes back into view once its rows have folded.
    const [foldedBack, setFoldedBack] = useState(0);
    const { first, folded } = kindFold(entries.length, { mode: props.mode, searching: props.searching, treatment: release.treatment });
    const folds = folded > 0;
    // In Short every line is a headline that opens in place, a patch's too; In full or a search, whole.
    const form = props.mode === 'full' || props.searching ? 'whole' : 'headline';
    const words = CHANGE_TYPE_WORDS[type];
    // In full or a search unfolds everything; back in Short, rows the reader once opened are simply there, never risen again.
    if (!folds && risen) setRisen(false);

    const toggle = () => {
        if (open) {
            props.setUnfolded(kindId, false);
            setRisen(false);
            setFoldedBack((n) => n + 1);
            return;
        }
        setRisen(true);
        props.setUnfolded(kindId, true);
    };

    // After the commit that folded the rows (the lines' own layout effects have hidden them by now, children first), so the
    // measure is of the folded kind: a browser without scroll anchoring would otherwise leave the reader far below it. Beside its
    // lines (from a 640px card) the heading sticks, so where it is drawn is not where the kind starts; its list is.
    useLayoutEffect(() => {
        if (foldedBack === 0) return;
        const heading = document.getElementById(`${kindId}-heading`);
        if (!heading) return;
        const list = document.getElementById(kindId);
        const start = list !== null && getComputedStyle(heading).position === 'sticky' ? list : heading;
        start.scrollIntoView?.({ block: 'nearest' });
    }, [foldedBack, kindId]);

    return (
        <>
            <MonoLabel
                as="h3"
                id={`${kindId}-heading`}
                tabIndex={-1}
                size="xs"
                tone="accent"
                weight="bold"
                data-change-group={type}
                className={cx(
                    'm-0 scroll-mt-16 rounded-xs pb-1 outline-hidden focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent-line @min-[50rem]/cl:scroll-mt-4',
                    // Sticky inside the card's one grid, so every kind's heading stays stuck to the card's end and they meet at the
                    // same place: the card's ground on each lets the kind reached last cover the ones before it.
                    compact ? 'col-start-1 pt-2.5' : 'pt-2.5 @min-[40rem]/rel:col-start-1 @min-[40rem]/rel:sticky @min-[40rem]/rel:top-(--kind-top) @min-[40rem]/rel:self-start @min-[40rem]/rel:bg-panel',
                    !props.first && (compact ? 'mt-1' : 'mt-3 @min-[40rem]/rel:mt-4'),
                    props.first && !compact && 'mt-2',
                    folds && '@min-[40rem]/rel:row-span-2',
                )}
            >
                {words}
            </MonoLabel>
            <ul
                id={kindId}
                data-change-type={type}
                className={cx(
                    'm-0 min-w-0 scroll-mt-16 list-none p-0 @min-[50rem]/cl:scroll-mt-4',
                    compact ? 'col-start-2' : '@min-[40rem]/rel:col-start-2',
                    !props.first && (compact ? 'mt-1' : '@min-[40rem]/rel:mt-4'),
                    props.first && !compact && '@min-[40rem]/rel:mt-2',
                )}
            >
                {entries.map(({ line, id }, i) => (
                    <LineItem
                        key={id}
                        line={line}
                        id={id}
                        form={form}
                        folded={folds && !open && i >= first}
                        onFound={() => props.setUnfolded(kindId, true)}
                        riseAt={folds && open && risen && i >= first ? i - first : null}
                    />
                ))}
            </ul>
            {folds && (
                <div data-kind-fold={type} className="@min-[40rem]/rel:col-start-2">
                    <ActionButton
                        variant="link"
                        size="sm"
                        className="min-h-11"
                        aria-expanded={open}
                        aria-controls={kindId}
                        onClick={toggle}
                        icon={<i aria-hidden="true" className={cx('fa-solid fa-chevron-down text-[10px] transition-transform duration-(--dur-fast)', open && 'rotate-180')} />}
                    >
                        {open ? 'Show fewer' : `${folded} more in ${words}`}
                    </ActionButton>
                </div>
            )}
        </>
    );
});
