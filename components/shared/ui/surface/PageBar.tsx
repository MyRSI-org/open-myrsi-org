import React, { ReactNode } from 'react';
import { cx } from './cx';
import { PAGE_GUTTER } from './pageFrame';
import { CLASSIFIED_MARK, nameMark } from '../../../../lib/capture/marks';

/**
 * The record page's bar: a module page opens with the kit ModuleHeader (its sections as tabs); this bar is a RECORD
 * page's, crumbs only (a member, a hull, a Q-Record, Register a hull, Committed, one member's money: a back link and
 * the title). The module's glyph in the accent, then the crumbs: navigation, so sentence-case sans, never mono caps;
 * the earlier ones quiet and going back when they carry `onClick`, the last in ink as the page's `<h1>`. A quiet `meta`
 * line and the page's own actions sit on the right. It wraps under 640px (the actions drop under the crumbs) and never
 * scrolls sideways.
 *
 * It carries no section links: every module moved its sections onto ModuleHeader, and the kit clean-up deleted the
 * section links and the mono crumbs that went with them.
 */
export interface PageCrumb {
    label: string;
    /** Makes the crumb a way back. Pass it only when the reader can open where it goes. */
    onClick?: () => void;
    /** Not drawn under md, so a long trail keeps its last crumbs on a phone. */
    hideNarrow?: boolean;
    /** The crumb names a classified record (a wiki page with a level or a caveat), drawn out of a report's picture. */
    classified?: boolean;
    /**
     * The crumb names a person of this org (a client's record, the client a request was opened from): drawn as a name in a
     * report's picture. Their member id when known; null still marks the words.
     */
    member?: number | null;
}

/** A crumb's words, marked when the crumb names a classified record or a person. */
const crumbWords = (c: PageCrumb): ReactNode => (c.classified ? <span {...CLASSIFIED_MARK}>{c.label}</span>
    : c.member !== undefined ? <span {...nameMark(c.member)}>{c.label}</span> : c.label);

export interface PageBarProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children'> {
    /** Font Awesome fragment for the module's glyph (`fa-vault`). */
    icon?: string;
    crumbs: readonly PageCrumb[];
    /** The bar's quiet right-hand line, a fact about the page ("Append-only", "200 of 1,482"), never who is looking. */
    meta?: ReactNode;
    /** The page's buttons, primary last. */
    actions?: ReactNode;
    /** False draws the last crumb as plain text, not the page's h1 (a kit preview showing the bar as a specimen). */
    heading?: boolean;
    /** True sets the bar on the house gutter (PageBody's, ModuleHeader's inset), so its crumbs line up with a PageBody below it. */
    pageGutter?: boolean;
    className?: string;
}

/** The crumbs (exported for tests/moduleHeader.test.tsx's source rule: no mono on a navigating word). */
export const CRUMB_BACK = 'text-[13px] font-medium text-mute';
export const CRUMB_HERE = 'text-[15px] font-semibold leading-tight tracking-[-0.005em] text-ink';

export default function PageBar({ icon, crumbs, meta, actions, heading = true, pageGutter = false, className = '', ...rest }: PageBarProps) {
    // The first crumb a phone draws carries no chevron before it.
    const firstNarrow = crumbs.findIndex((x) => !x.hideNarrow);
    // A hidden first crumb that goes back keeps its way back on a phone (the glyph becomes the button).
    const back = crumbs.length > 1 && crumbs[0].hideNarrow && crumbs[0].onClick ? { label: crumbs[0].label, onClick: crumbs[0].onClick } : null;
    return (
        <header
            data-page-bar=""
            className={cx('shrink-0 min-h-[52px] py-2.5 border-b border-line-2 bg-chrome/70 flex flex-wrap items-center gap-x-4 gap-y-2', pageGutter ? PAGE_GUTTER : 'px-4 md:px-6', className)}
            {...rest}
        >
            <nav aria-label="Breadcrumb" className="min-w-0 flex-1 basis-[220px]">
                <ol className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    {icon && (
                        <li aria-hidden="true" className={cx('flex shrink-0', back && 'max-md:hidden')}>
                            <span className="inline-flex size-6 items-center justify-center rounded-md bg-accent-soft text-accent">
                                <i className={cx('fa-solid text-[11px]', icon)} />
                            </span>
                        </li>
                    )}
                    {/* A phone hides the first crumb; its way back stays, as the glyph with a back chevron. */}
                    {icon && back && (
                        <li className="flex shrink-0 md:hidden">
                            <button
                                type="button"
                                onClick={back.onClick}
                                aria-label={back.label}
                                className="-ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-faint transition-colors duration-150 hover:text-ink active:scale-95 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
                            >
                                <i aria-hidden="true" className="fa-solid fa-chevron-left text-[10px]" />
                                <span aria-hidden="true" className="inline-flex size-6 items-center justify-center rounded-md bg-accent-soft text-accent">
                                    <i className={cx('fa-solid text-[11px]', icon)} />
                                </span>
                            </button>
                        </li>
                    )}
                    {crumbs.map((c, i) => {
                        const last = i === crumbs.length - 1;
                        // Crumbs are navigation, so sentence-case sans (never mono caps): the way back quiet, the page you
                        // are on in ink.
                        const word = last ? CRUMB_HERE : CRUMB_BACK;
                        // A trail can name one place twice (a dossier's A › B › A), so a crumb is keyed by the path to it, never its label alone.
                        return (
                            <li key={crumbs.slice(0, i + 1).map((x) => x.label).join(' › ')} className={cx('flex items-center gap-2.5 min-w-0', c.hideNarrow && 'max-md:hidden')}>
                                {/* The wrapper hides it: Font Awesome's own display rule outranks a utility on the icon itself. */}
                                {i > 0 && <span aria-hidden="true" className={cx('inline-flex', i === firstNarrow && 'max-md:hidden')}><i className="fa-solid fa-chevron-right text-[8px] text-trace" /></span>}
                                {c.onClick && !last ? (
                                    <button
                                        type="button"
                                        onClick={c.onClick}
                                        className={cx(word, 'rounded-sm hover:text-ink transition-colors duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line max-md:min-h-11')}
                                    >
                                        {crumbWords(c)}
                                    </button>
                                ) : last ? (
                                    React.createElement(
                                        heading ? 'h1' : 'span',
                                        { className: cx(word, 'm-0 truncate outline-hidden') },
                                        <span aria-current="page">{crumbWords(c)}</span>,
                                    )
                                ) : (
                                    <span className={cx(word, 'truncate')}>{crumbWords(c)}</span>
                                )}
                            </li>
                        );
                    })}
                </ol>
            </nav>
            {meta != null && (
                <div className="flex-none font-mono text-[10.5px] uppercase tracking-[0.12em] text-mute max-sm:order-3 max-sm:basis-full">
                    {meta}
                </div>
            )}
            {actions != null && (
                <div data-page-bar-actions="" className="flex-none flex flex-wrap items-center gap-2">{actions}</div>
            )}
        </header>
    );
}
