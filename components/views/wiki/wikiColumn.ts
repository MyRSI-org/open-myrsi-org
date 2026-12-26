import { PAGE_WIDTH } from '../../shared/ui/surface/pageFrame';

/**
 * The Wiki's reading column (a page, New page, the editor) is centred in the space beside the page tree on a very wide screen, where
 * it would otherwise sit against the tree with the rest empty. At phone and normal widths (up to 1920) it keeps to the left as
 * drawn. The column keeps its own width.
 */
export const WIKI_WIDE_CENTRE = 'min-[2048px]:mx-auto';

/** The column's width is the kit's reading width (PageBody `read`); a doctrine page keeps its wide frame. */
export const WIKI_READ_COLUMN = PAGE_WIDTH.read;
