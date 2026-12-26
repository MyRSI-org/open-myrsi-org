import { cx } from './cx';

/**
 * The page frame: one wide cap of 1480px for every module page, full bleed for the boards (Dispatch, the Operations lanes, Requests), and a reading
 * width for the pages that are read (the Wiki, Help, Terms, Settings). A reading page with its list beside it (Help's Answers hub) takes `split`,
 * 1080px, so the answer keeps a reading measure beside the list. The reading width is 820px, the console's settings width, so a reading page reads
 * alike in the app and in the console. The gutter is ModuleHeader's (16px on a phone, 32px from md), so a page's content starts under its header's
 * title. Pure (no React), so a module's page rules can name the frame; the element is PageBody.
 */
export type PageWidth = 'default' | 'read' | 'split' | 'bleed';

export const PAGE_WIDTH: Readonly<Record<PageWidth, string>> = Object.freeze({
    default: 'max-w-[1480px]',
    read: 'max-w-[820px]',
    split: 'max-w-[1080px]',
    bleed: '',
});

/** The house gutter, ModuleHeader's title inset (`pl-4 md:pl-8`) on both sides. */
export const PAGE_GUTTER = 'px-4 md:px-8';

/** The frame's classes, for a body named in a module's page rules (FLEET_BODY, FINANCE_BODY, GOVERNMENT_BODY). */
export function pageBodyClass(width: PageWidth = 'default', gutter = true): string {
    return cx('mx-auto w-full', PAGE_WIDTH[width], gutter && PAGE_GUTTER);
}
