import React, { memo, useId, useRef, useState } from 'react';
import { ActionButton, Chip, MonoLabel } from '../../../shared/ui';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import { cx } from '../../../shared/ui/surface/cx';
import { moduleSpec } from '../../../../lib/modules';
import { PERMISSION_WORDS, type ReleaseLine } from '../../../../lib/changelog/releases';
import { markRuns } from '../../../../lib/changelog/pageShape';
import { useUntilFound } from './useUntilFound';
import { useLinePage } from './linePage';

/** Words with the searched ones marked; memoised, so a line drawn again for anything but the search reuses its marks. */
const Marked = memo(function Marked({ text, words }: { text: string; words: readonly string[] }) {
    if (words.length === 0) return <>{text}</>;
    return (
        <>
            {markRuns(text, words).map((run) => (run.hit
                ? <mark key={run.start} data-search-hit="" className="rounded-xs bg-accent-soft text-ink">{run.text}</mark>
                : <React.Fragment key={run.start}>{run.text}</React.Fragment>))}
        </>
    );
});

/** The body, its outward link kept as a link (15.0's source address), the searched words marked. */
function Body({ line, words }: { line: ReleaseLine; words: readonly string[] }) {
    const link = line.bodyLink;
    if (!link || !line.body.includes(link.text)) return <Marked text={line.body} words={words} />;
    const [before, ...rest] = line.body.split(link.text);
    return (
        <>
            <Marked text={before} words={words} />
            <a href={link.href} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2 hover:text-ink"><Marked text={link.text} words={words} /></a>
            <Marked text={rest.join(link.text)} words={words} />
        </>
    );
}

/**
 * One line (its words are never touched). Its lead, then at the right the module it is about and "Affects you"; under it, its
 * body, the permission it needs and its link; Reported by drawn whether open or not.
 *
 *   - whole: the body always under the lead (In full, a search);
 *   - headline: the lead is a button that opens the rest in place, which stays in the page (`hidden="until-found"`) so the
 *     browser's find in page reaches it and opens it.
 * A line with nothing to open (no body, no permission, no link) is drawn whole. `folded` hides the whole line inside its kind's
 * fold, in the same way.
 */
export default function LineItem({ line, id, form, folded = false, onFound, riseAt = null }: {
    line: ReleaseLine;
    /** The line's identity on the page (lineIdOf). */
    id: string;
    form: 'whole' | 'headline';
    folded?: boolean;
    /** The browser's find in page reached this folded line: its kind opens. */
    onFound?: () => void;
    /** The line's place in a fold just opened: it rises in turn. */
    riseAt?: number | null;
}) {
    const page = useLinePage();
    const moreId = `${useId()}-more`;
    const liRef = useRef<HTMLLIElement>(null);
    const moreRef = useRef<HTMLDivElement>(null);
    const module = line.module === null ? null : moduleSpec(line.module)?.name ?? null;
    const needs = line.permission === null ? null : PERMISSION_WORDS[line.permission] ?? null;
    const link = page.link(line);
    const people = page.people(line);
    const affects = page.affects(line);
    const landed = line.key !== null && line.key === page.landed;
    const hasMore = line.body !== '' || needs !== null || link !== null;
    const toggles = form === 'headline' && hasMore;
    const open = !toggles || page.isOpen(id);
    // The body rises in on the reader's own press only: a line opened by a landing or a find in page is simply there, and one
    // still open when Read goes back to Short (or a search is cleared) does not rise again.
    const [risen, setRisen] = useState(false);
    if (!toggles && risen) setRisen(false);

    useUntilFound(liRef, folded, onFound);
    useUntilFound(moreRef, !open, () => page.setOpen(id, true));

    return (
        <li
            ref={liRef}
            data-release-line={line.key ?? undefined}
            data-affects={affects ? '' : undefined}
            className={cx('cl-until-found rounded-lg outline-hidden', landed && 'ring-2 ring-accent/40 animate-land', riseAt !== null && 'animate-rise')}
            style={riseAt !== null ? { animationDelay: `${Math.min(riseAt * 20, 240)}ms` } : undefined}
            {...(landed ? { 'data-landed': '', tabIndex: -1 } : {})}
        >
            <div className={cx('grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 py-1.5 max-md:min-h-11', landed && 'px-2')}>
                <p className="m-0 min-w-0">
                    <strong data-line-lead="" className="block text-row text-ink">
                        {toggles ? (
                            <button
                                type="button"
                                aria-expanded={open}
                                aria-controls={moreId}
                                onClick={() => { setRisen(!open); page.setOpen(id, !open); }}
                                className="group flex w-full items-baseline text-left outline-hidden hover:text-accent focus-visible:rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line max-md:min-h-11"
                            >
                                <i aria-hidden="true" className={cx('fa-solid fa-chevron-right mr-2 inline-block w-2.5 shrink-0 text-[10px] text-faint transition-transform duration-(--dur-fast) group-hover:text-accent', open && 'rotate-90')} />
                                <span className="min-w-0"><Marked text={line.lead} words={page.words} /></span>
                            </button>
                        ) : <Marked text={line.lead} words={page.words} />}
                    </strong>
                </p>
                {(module !== null || affects) && (
                    <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1 pt-0.5 @max-[32rem]/rel:col-span-full @max-[32rem]/rel:justify-start @max-[32rem]/rel:pl-4.5">
                        {module !== null && <MonoLabel size="xs" tone="accent" weight="bold" data-line-module="">{module}</MonoLabel>}
                        {affects && <Chip tone="accent" size="sm" data-line-affects="">Affects you</Chip>}
                    </div>
                )}
            </div>
            <div ref={moreRef} id={moreId} data-line-more="" className="cl-until-found">
                {hasMore && (
                    <div className={cx('pb-2', toggles && 'pl-4.5', toggles && open && risen && 'animate-rise', landed && 'pr-2', landed && !toggles && 'pl-2')}>
                        {line.body !== '' && (
                            <p data-line-body="" className="m-0 max-w-[68ch] text-body text-ink-2"><Body line={line} words={page.words} /></p>
                        )}
                        {(needs !== null || link !== null) && (
                            <div className="flex flex-wrap items-center gap-x-3">
                                {needs !== null && <span className="text-note text-mute" data-line-permission="">{`Needs ${needs}`}</span>}
                                {link !== null && (
                                    <ActionButton variant="link" size="sm" className="ml-auto min-h-11" onClick={() => page.onOpenLink(link)} data-line-link="">
                                        <i className="fa-solid fa-arrow-right mr-1.5 text-[10px]" aria-hidden="true" />
                                        {link.label}
                                    </ActionButton>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </div>
            {people.length > 0 && (
                <div className={cx('flex flex-wrap items-center gap-x-2 gap-y-1 pb-2', toggles && 'pl-4.5', landed && 'px-2')} data-line-credits="">
                    <MonoLabel size="xs" tone="dim">Reported by</MonoLabel>
                    <ul className="m-0 flex list-none flex-wrap items-center gap-x-2 gap-y-1 p-0">
                        {people.map((p) => (
                            <li key={p.id}><MemberChip userId={p.id} person={{ id: p.id, name: p.name, avatarUrl: p.avatarUrl }} density="inline" /></li>
                        ))}
                    </ul>
                </div>
            )}
        </li>
    );
}
