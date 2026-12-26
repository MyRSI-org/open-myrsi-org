/// <reference types="vite/client" />
// Types `import.meta.env` for the DEV-only item-count guard below; nothing else here
// reads Vite env.
import React, { useId } from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';
import { BRIEFING_ALSO_IN_NOTICES, BRIEFING_SUB_LINE, briefingMoreLine } from '../../../../lib/releaseBriefing';
import { releaseBodyRuns } from '../../../../lib/releaseNotices';

/**
 * One change-to-you. A `release_notices` row after the server has already applied its audience —
 * the component draws what it is given and never filters, because permission scoping is the
 * server's job, not the shell's.
 */
export interface UpliftItem {
    /** Stable identity for the row (the notice id). */
    key: string;
    /** The word the change is filed under ("Duty", "Notices": lib/releaseNotices.ts releaseTagLabel), drawn on the right. */
    tag: string;
    /** The row's glyph, a `fa-` class without the family prefix (releaseTagIcon). */
    icon: string;
    /** The change in the viewer's terms ("Notices go away when somebody deals with them"), never a feature name. */
    title: string;
    /**
     * What it means for them, frozen when the row was written. A phrase between a pair of `**` is drawn
     * in the stronger ink.
     */
    body: string;
    /**
     * The one place to go, opened in the app. Pass it only when the viewer's view gate admits the
     * target (lib/addressable.ts linkTargetView + lib/viewGates.ts canOpenView): a link that would be
     * refused is left out, never offered and then refused. A label that does not end in an arrow is
     * drawn with one (every way in the passes draw ends "→"), the arrow kept out of the name.
     */
    action?: { label: string; onClick: () => void };
    /**
     * The row's owed work is in the viewer's notices right now (their own OPEN action with the same
     * subject — lib/releaseBriefing.ts briefingRows): the row is warn-tinted, wears the triangle and
     * says so. Never set from the row alone.
     */
    alsoInNotices?: boolean;
}

/**
 * `role` is Omitted: the notice is fixed at `role="status"` (polite) and a caller must not be able
 * to turn it into an alert — not even through a loosely typed spread, which is why the render also
 * pins it after `...rest`.
 */
export interface UpliftNoticeProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title' | 'children' | 'role'> {
    /** The release line the changes belong to: "16.0" (drawn as "v16.0"). */
    version: string;
    /** The headline ("Four things changed that you'll notice." — lib/releaseBriefing.ts briefingLead). */
    lead: string;
    /** At most five. Dev throws on a sixth; prod draws five and counts the rest. */
    items: UpliftItem[];
    /** Rows past these five ("And two more."). Never silent: rows prod had to clamp are added to it. */
    moreCount?: number;
    /** Where "See all" goes. Without it the count is said and nothing is offered. */
    onMore?: () => void;
    /**
     * The notice never blocks; it is dismissible, always, from Got it and from the ×. There is no
     * optional form of this prop because a notice with no way out is a modal.
     */
    onDismiss: () => void;
    /** "Read the full changelog". */
    onChangelog: () => void;
    className?: string;
}

export const MAX_UPLIFT_ITEMS = 5;

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/**
 * Dev throws so the mistake is seen; prod clamps so a live screen never blanks over a long
 * release (the count says what it clamped).
 */
function boundItems(items: UpliftItem[]): UpliftItem[] {
    if (items.length <= MAX_UPLIFT_ITEMS) return items;
    if (import.meta.env.DEV) {
        throw new Error(`UpliftNotice takes at most ${MAX_UPLIFT_ITEMS} items, got ${items.length}. More than five is a changelog, not a notice.`);
    }
    return items.slice(0, MAX_UPLIFT_ITEMS);
}

/**
 * The entrance (modern CSS motion that folds under reduced motion): the card rises, then its rows rise
 * one after another, then what follows them. `motion-safe:` only — under reduced motion there is no
 * animation at all, so no delay can hold a row invisible.
 */
const RISE = 'motion-safe:animate-rise';
const ROW_RISE_FIRST_MS = 90;
const ROW_RISE_STEP_MS = 60;
const riseDelay = (i: number): React.CSSProperties => ({ animationDelay: `${ROW_RISE_FIRST_MS + i * ROW_RISE_STEP_MS}ms` });

/** The body, with its one emphasised phrase in the stronger ink. */
function UpliftBody({ body }: { body: string }) {
    return (
        <>
            {releaseBodyRuns(body).map((run) => (run.strong
                ? <strong key={run.at} className="font-semibold text-ink-2">{run.text}</strong>
                : <React.Fragment key={run.at}>{run.text}</React.Fragment>))}
        </>
    );
}

/** The glyph, the title, the body, the way in, and the tag word on the right. */
function UpliftItemCard({ item, lead, rise }: { item: UpliftItem; lead: boolean; rise: number | null }) {
    const also = item.alsoInNotices === true;
    const label = item.action?.label ?? '';
    const arrowed = /→\s*$/.test(label);
    return (
        <li
            data-uplift-item={item.key}
            style={rise === null ? undefined : riseDelay(rise)}
            className={cx(
                // The tag sits on the right from `sm`; at phone width it drops under the title.
                'grid grid-cols-[16px_minmax(0,1fr)] sm:grid-cols-[16px_minmax(0,1fr)_auto] gap-x-[13px] items-start',
                'rounded-[10px] border px-[15px] py-[14px]',
                // Pass 1i's row edge is #223651, between line and line-strong: line-strong at 80% over the panel.
                also ? 'border-warn/40 bg-warn/8' : lead ? 'border-accent-line bg-accent-soft' : 'border-line-strong/80 bg-panel',
                rise !== null && RISE,
            )}
        >
            <i
                aria-hidden="true"
                className={cx(
                    'fa-solid col-start-1 row-start-1 row-span-5 mt-[2px] w-4 text-center text-[14px]',
                    // One accent plus fixed hues: the lead the accent, owed work warn, the rest info. Pass 1i's
                    // per-tag glyph colours are the drawing's literals, which the Baseline overrides.
                    also ? 'fa-triangle-exclamation text-warn' : cx(item.icon, lead ? 'text-accent' : 'text-info'),
                )}
            />
            <p className="col-start-2 row-start-1 text-[13.5px] font-semibold leading-[1.3] text-ink break-words">{item.title}</p>
            <MonoLabel
                as="p"
                size="sm"
                tone="dim"
                // Pass 1i draws the tag word untracked (10px, 500, dim), not the label's default .16em.
                className="col-start-2 row-start-2 mt-1.5 sm:col-start-3 sm:row-start-1 sm:mt-0 sm:text-right whitespace-nowrap tracking-normal"
            >
                {item.tag}
            </MonoLabel>
            <p className="col-start-2 row-start-3 sm:row-start-2 mt-1.5 text-[12px] leading-[1.6] text-mute text-pretty break-words">
                <UpliftBody body={item.body} />
            </p>
            {also && (
                /* A sentence, so prose at the 12px floor — never a mono microlabel. */
                <p className="col-start-2 row-start-4 sm:row-start-3 mt-1.5 text-[12px] leading-[1.5] text-ink-2">{BRIEFING_ALSO_IN_NOTICES}</p>
            )}
            {item.action && (
                /* 10px under the body, the row's own padding below. */
                <div className="col-start-2 row-start-5 sm:row-start-4 -mt-1.5 -mb-4">
                    <button
                        type="button"
                        onClick={item.action.onClick}
                        className={cx('inline-flex items-center gap-[0.3em] min-h-11 text-[11.5px] font-semibold text-accent hover:text-accent-hover rounded-md', FOCUS)}
                    >
                        {label}
                        {!arrowed && <span aria-hidden="true">→</span>}
                    </button>
                </div>
            )}
        </li>
    );
}

/**
 * The rows, as the notice draws them — also the changelog's "What changed for you" list (one row
 * renderer, no cap there). `accentFirst` paints the first row as the lead; `entrance` staggers
 * the rows' rise (the notice's moment; a list read later just appears).
 */
export function UpliftItemList({ items, accentFirst = false, entrance = false, className }: {
    items: UpliftItem[];
    accentFirst?: boolean;
    entrance?: boolean;
    className?: string;
}) {
    return (
        <ul className={cx('flex flex-col gap-2.5', className)}>
            {items.map((item, i) => <UpliftItemCard key={item.key} item={item} lead={accentFirst && i === 0} rise={entrance ? i : null} />)}
        </ul>
    );
}

/**
 * The uplift notice: one shell for "what changed for you in this release", the build's voice in
 * the org's accent.
 *
 * - Changes-to-you, not features — the copy contract on `UpliftItem.title` / `body`.
 * - Permission-scoped upstream — this renders exactly the rows it is handed and never filters.
 * - Never blocks: no dialog, no focus trap, nothing auto-focuses, and NO keyboard binding — Escape
 *   acknowledges an emergency message, and one key must never acknowledge both. `onDismiss` is
 *   required and reachable from Got it and the ×.
 * - Max five — `boundItems`; what is past the five is counted, never dropped silently.
 *
 * Announcement: `role="status"` (polite), set AFTER `{...rest}` and Omitted from the props type, so
 * neither a typed nor a loosely typed caller can make it an alert.
 *
 * Renders nothing with zero items: an empty notice would claim a change that did not happen.
 */
export default function UpliftNotice({
    version, lead, items, moreCount = 0, onMore, onDismiss, onChangelog, className = '', ...rest
}: UpliftNoticeProps) {
    const headId = useId();
    if (items.length === 0) return null;
    const rows = boundItems(items);
    // Non-zero only in prod: dev threw inside boundItems before this line.
    const more = Math.max(0, moreCount) + (items.length - rows.length);

    return (
        <div
            {...rest}
            /* Set AFTER the spread: a loosely typed spread cannot override the role or the label. */
            role="status"
            aria-labelledby={headId}
            className={cx('rounded-[12px] border border-line bg-ground overflow-hidden', RISE, className)}
        >
            <div className="min-h-11 flex items-center gap-2.5 border-b border-line-2 bg-panel pl-4 pr-1">
                <i aria-hidden="true" className="fa-solid fa-rocket text-[11px] text-accent flex-none" />
                <MonoLabel as="p" id={headId} size="sm" tone="mute" weight="bold" className="tracking-[0.16em] min-w-0 truncate">
                    {`What changed for you · v${version}`}
                </MonoLabel>
                <span className="flex-1" />
                <button
                    type="button"
                    onClick={onDismiss}
                    aria-label="Dismiss"
                    className={cx('inline-flex items-center justify-center size-11 flex-none rounded-md text-dim hover:text-ink hover:bg-ghost transition-[color,background-color] duration-150', FOCUS)}
                >
                    <i className="fa-solid fa-xmark text-[13px]" aria-hidden="true" />
                </button>
            </div>
            {/* Pass 1i's body ground is #060b13: the ground token, a step above the page's deepest. */}
            <div className="bg-ground p-4 sm:p-5 flex flex-col gap-[17px]">
                <div>
                    <h2 className="text-[21px] font-bold leading-[1.25] text-ink text-balance">{lead}</h2>
                    <p className="mt-[9px] text-[12.5px] leading-[1.6] text-mute text-pretty">{BRIEFING_SUB_LINE}</p>
                </div>
                <UpliftItemList items={rows} accentFirst entrance />
                {more > 0 && (
                    /* Outside the list: it is not a sixth row, it is the count of the rows not drawn here. */
                    <div className={cx('flex flex-wrap items-center gap-x-3 -my-2', RISE)} style={riseDelay(rows.length)}>
                        <p className="text-[12.5px] leading-[1.5] text-mute">{briefingMoreLine(more)}</p>
                        {onMore && (
                            <button
                                type="button"
                                onClick={onMore}
                                className={cx('inline-flex items-center justify-center min-h-11 min-w-11 text-[12px] font-semibold text-accent hover:text-accent-hover rounded-md', FOCUS)}
                            >
                                See all
                            </button>
                        )}
                    </div>
                )}
                <div className={cx('flex flex-col sm:flex-row sm:items-center gap-[11px] border-t border-line-2 pt-4', RISE)} style={riseDelay(rows.length + (more > 0 ? 1 : 0))}>
                    <button
                        type="button"
                        onClick={onDismiss}
                        className={cx(
                            'inline-flex items-center justify-center min-h-11 w-full sm:w-auto rounded-[8px] px-4 bg-accent text-on-accent',
                            'font-mono font-bold text-[11px] uppercase tracking-[0.1em] hover:brightness-110 transition-[filter] duration-150',
                            FOCUS,
                        )}
                    >
                        Got it
                    </button>
                    <button
                        type="button"
                        onClick={onChangelog}
                        className={cx(
                            'inline-flex items-center justify-center min-h-11 w-full sm:w-auto rounded-[8px] px-[15px] border border-line-strong',
                            'text-[12px] font-semibold text-mute hover:text-ink hover:border-accent-line transition-[color,border-color] duration-150',
                            FOCUS,
                        )}
                    >
                        Read the full changelog
                    </button>
                </div>
            </div>
        </div>
    );
}
