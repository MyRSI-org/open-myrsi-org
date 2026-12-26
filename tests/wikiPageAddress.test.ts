// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';

// =============================================================================
// A wiki page is addressable (lib/addressable.ts `page`): `?view=wiki&page=<uuid>&section=<heading id>`, an id and never
// a slug. `page=` is every other view's own page word, so it names a wiki page only on a Wiki address or one naming no
// view; a section rides only with a page and only in a heading id's shape.
// =============================================================================

import { parseAddress, formatAddress, linkTargetView, ENTITY_VIEWS } from '../lib/addressable';

const PAGE = '5a000000-0000-4000-8000-0000000000aa';

describe('the wiki page address', () => {
    it('reads a page and its section on a Wiki address, the id lower-cased', () => {
        expect(parseAddress(`?view=wiki&page=${PAGE.toUpperCase()}&section=h2`)).toEqual({ entity: { kind: 'page', id: PAGE }, view: 'wiki', wikiSection: 'h2' });
        expect(parseAddress(`?page=${PAGE}`)).toEqual({ entity: { kind: 'page', id: PAGE }, view: 'wiki' });
    });

    it('never reads another view\'s `page=` as a wiki page', () => {
        expect(parseAddress(`?view=fleet&page=${PAGE}`).entity).toBeUndefined();
        expect(parseAddress('?view=government&page=bills').entity).toBeUndefined();
        expect(parseAddress(`?view=intel&page=${PAGE}`).entity).toBeUndefined();
    });

    it('drops a section that is not a heading id, and a slug is never a page', () => {
        expect(parseAddress(`?view=wiki&page=${PAGE}&section=../x`)).toEqual({ entity: { kind: 'page', id: PAGE }, view: 'wiki' });
        expect(parseAddress('?view=wiki&page=how-we-fly').entity).toBeUndefined();
    });

    it('writes back what it reads', () => {
        expect(formatAddress('/', { entity: { kind: 'page', id: PAGE }, wikiSection: 'h2' })).toBe(`/?view=wiki&page=${PAGE}&section=h2`);
        expect(formatAddress('/', { entity: { kind: 'page', id: PAGE }, wikiSection: 'not ok' })).toBe(`/?view=wiki&page=${PAGE}`);
    });

    it('a link to a page opens the Wiki, behind its gate', () => {
        expect(ENTITY_VIEWS.page).toBe('wiki');
        expect(linkTargetView(`?view=wiki&page=${PAGE}`, 1)).toBe('wiki');
    });
});
