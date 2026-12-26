import React, { ReactNode } from 'react';
import { consolePage, type ConsolePageId } from '../../../../../lib/adminConsole/pages';
import { PageBar, type PageCrumb } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import { ConsoleFootnote } from './ConsolePage';
import { AREA_DRESS, PAGE_DRESS, areaLabel, pageLabel } from './consoleNav';

/**
 * One record inside the console: a client, a ban, an appeal. The rail stays; the kit PageBar leads with the crumbs (the
 * area, the page as the way back, the record), and the record is laid out at the console's width under it. The record
 * draws its own title as the page's one h1 at the record title's size, so the bar passes `heading={false}`; while there is
 * no title on screen (`heading`) the bar's last crumb is the h1. The page's footnote follows the record, as on every
 * console page.
 *
 * The list the record came from stays mounted under it (`useListKept`, ./useListKept.ts), so Back or the crumb finds its search, filter, page
 * and scroll where they were.
 */
export interface ConsoleRecordProps {
    page: ConsolePageId;
    /** The record's own words: the last crumb. */
    name: string;
    /** The last crumb names this member (a client's record), so a report's picture draws it as a name. */
    nameMemberId?: number;
    /** Back to the page's list. */
    onBack: () => void;
    /** True while the record draws no title of its own (reading, gone): the last crumb is then the h1. */
    heading?: boolean;
    meta?: ReactNode;
    actions?: ReactNode;
    footnoteVerb?: 'change' | 'see';
    /** Off for a record whose acts sit elsewhere (an appeal's case, read-only here). */
    footnote?: boolean;
    /** The section's own name, where the record inside it is a region of the same name (a module's page: "Wiki settings"). */
    regionLabel?: string;
    className?: string;
    children: ReactNode;
}

function recordCrumbs(page: ConsolePageId, name: string, onBack: () => void, nameMemberId?: number): PageCrumb[] {
    const area = consolePage(page).area;
    return [
        ...(area === null ? [] : [{ label: areaLabel(area), hideNarrow: true }]),
        { label: pageLabel(page), onClick: onBack },
        nameMemberId === undefined ? { label: name } : { label: name, member: nameMemberId },
    ];
}

export default function ConsoleRecord({ page, name, nameMemberId, onBack, heading = false, meta, actions, footnoteVerb = 'change', footnote = true, regionLabel, className = '', children }: ConsoleRecordProps) {
    const area = consolePage(page).area;
    return (
        <section aria-label={regionLabel ?? name} className={cx('min-h-full flex flex-col', className)} data-console-page={page} data-console-record="">
            <PageBar
                icon={area === null ? PAGE_DRESS[page].icon : AREA_DRESS[area].icon}
                crumbs={recordCrumbs(page, name, onBack, nameMemberId)}
                heading={heading}
                meta={meta}
                actions={actions}
            />
            <div className="flex-1 w-full max-w-[1480px] px-4 md:px-8 py-6 animate-rise">
                {children}
                {footnote && <ConsoleFootnote page={page} verb={footnoteVerb} />}
            </div>
        </section>
    );
}
