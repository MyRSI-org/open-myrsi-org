// The tree's rules and the home's tree-made counts. Pure: no I/O, no React. The tree is the reader's own, so nothing
// here can name, count or order a page they may not read.
import type { WikiPage } from '../../../types';
import type { WikiTemplate } from '../../../lib/wiki/vocab';

/** A template's glyph (1i's "By what you came for", the tree's rows). */
export const WIKI_TEMPLATE_ICONS: Readonly<Record<WikiTemplate, string>> = {
    plain: 'fa-file-lines', doctrine: 'fa-clipboard-check', lore: 'fa-landmark', reference: 'fa-table-list', onboarding: 'fa-route',
};
/** A template's name on screen. */
export const WIKI_TEMPLATE_WORDS: Readonly<Record<WikiTemplate, string>> = {
    plain: 'Plain', doctrine: 'Doctrine', lore: 'Lore', reference: 'Reference', onboarding: 'Onboarding',
};

/** A page's children in the reader's tree, in the reader's order (a page listed apart is never a child). */
export const childrenOf = (pages: readonly WikiPage[], parentId: string | null): WikiPage[] =>
    pages.filter((p) => (p.parentPageId || null) === parentId && !p.elsewhere).sort((a, b) => a.sortOrder - b.sortOrder);

/**
 * A sibling move (a drag, or Alt+Arrow on a row): `movedId` placed before or after `targetId`, both under the same parent
 * in the reader's tree. Answers only the rows whose place changed (the server's `wiki:reorder_pages`), or nothing when the
 * move is not one: another parent (re-parenting is the page's settings), a page listed apart, or no change at all.
 */
export function siblingReorder(
    pages: readonly WikiPage[], movedId: string, targetId: string, position: 'before' | 'after',
): Array<{ id: string; sortOrder: number }> {
    if (movedId === targetId) return [];
    const moved = pages.find((p) => p.id === movedId);
    const target = pages.find((p) => p.id === targetId);
    if (!moved || !target || moved.elsewhere || target.elsewhere) return [];
    const parent = moved.parentPageId || null;
    if ((target.parentPageId || null) !== parent) return [];
    const others = childrenOf(pages, parent).filter((p) => p.id !== movedId);
    const at = others.findIndex((p) => p.id === targetId);
    if (at === -1) return [];
    const order = [...others.slice(0, position === 'before' ? at : at + 1), moved, ...others.slice(position === 'before' ? at : at + 1)];
    return order.map((p, i) => ({ id: p.id, sortOrder: i })).filter((u) => pages.find((p) => p.id === u.id)?.sortOrder !== u.sortOrder);
}

/** Alt+Arrow on a row: one place up or down among its siblings; nothing at either end. */
export function keyboardReorder(pages: readonly WikiPage[], id: string, direction: 'up' | 'down'): Array<{ id: string; sortOrder: number }> {
    const page = pages.find((p) => p.id === id);
    if (!page || page.elsewhere) return [];
    const siblings = childrenOf(pages, page.parentPageId || null);
    const i = siblings.findIndex((p) => p.id === id);
    const j = direction === 'up' ? i - 1 : i + 1;
    if (i === -1 || j < 0 || j >= siblings.length) return [];
    return siblingReorder(pages, id, siblings[j].id, direction === 'up' ? 'before' : 'after');
}

/** The four templates 1i's "By what you came for" offers, in its order. */
export const WIKI_DOOR_TEMPLATES: readonly Exclude<WikiTemplate, 'plain'>[] = ['doctrine', 'lore', 'reference', 'onboarding'];

export interface WikiTemplateCount { template: Exclude<WikiTemplate, 'plain'>; pages: number; flagged: number }

/** Each template's pages in the reader's tree and how many of them readers flagged out of date (the tree's dot). */
export function templateCounts(pages: readonly WikiPage[]): WikiTemplateCount[] {
    return WIKI_DOOR_TEMPLATES.map((template) => {
        const of = pages.filter((p) => (p.template ?? 'plain') === template);
        return { template, pages: of.length, flagged: of.filter((p) => p.flagged === true).length };
    });
}
