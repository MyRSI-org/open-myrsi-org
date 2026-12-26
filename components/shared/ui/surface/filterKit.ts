/**
 * The filter bar's and the pager's words and shared classes. Pure, so FilterBar, FacetMenu, ActiveChips,
 * FilterSheet and Pager say a count the same way and a test can pin it.
 */

/** More choices than this and a facet's menu opens on a find field. */
export const FACET_FIND_AT = 12;

/** The page sizes a reader may choose; the first is the default. */
export const PAGE_SIZES = [25, 50, 100] as const;

export const KIT_FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/** Clear all: a link-weight button in the accent, 44px under md and 34px from md. */
export const CLEAR_ALL_CLASS = `rounded-sm px-1 min-h-[34px] max-md:min-h-11 text-[12px] font-semibold text-accent hover:text-accent-hover transition-colors duration-150 ${KIT_FOCUS}`;

/** A number as the kit prints a count: grouped, never a sign. */
export const grouped = (n: number): string => n.toLocaleString('en-GB');

/** The noun for n of something: `nounOne` for exactly one, else `noun`. */
export const nounFor = (n: number, noun: string, nounOne?: string): string => (n === 1 ? (nounOne ?? noun) : noun);

/** The word a facet's value shows: its option's label, or the unset word. */
export function facetWord<V extends string | number>(options: readonly { value: V; label: string }[], value: V | null, anyLabel = 'Any'): string {
    if (value === null) return anyLabel;
    return options.find((o) => o.value === value)?.label ?? String(value);
}

/**
 * The bar's live count. "6 of 120" while the list is narrowed, "120 members" while it is not; null when the shown
 * count could not be read (the bar then says nothing rather than a 0).
 */
export function countWords(shown: number | null, total: number | null | undefined, noun: string, nounOne?: string): string | null {
    if (shown === null) return null;
    if (total !== null && total !== undefined && total !== shown) return `${grouped(shown)} of ${grouped(total)}`;
    return `${grouped(shown)} ${nounFor(shown, noun, nounOne)}`;
}

/**
 * The pager's line. "Page 2 of 5" (pages known), "Page 2" (a cursor list, the end not known yet), then the total in
 * the caller's noun; a list on one page says "6 members · One page".
 */
export function pageWords(page: number, pages: number | null, total: number | null | undefined, noun: string, nounOne?: string): { where: string; what: string | null } {
    const what = total === null || total === undefined ? null : `${grouped(total)} ${nounFor(total, noun, nounOne)}`;
    if (pages === 1) return { where: what ?? 'One page', what: what ? 'One page' : null };
    return { where: pages === null ? `Page ${grouped(page)}` : `Page ${grouped(page)} of ${grouped(pages)}`, what };
}
