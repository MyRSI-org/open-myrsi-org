// The Academy's catalogue, gated as the catalogue is (academy_catalogue; academy:view, the Academy switch, never a
// Client), its rule in SQL (the org's published courses), its select (CATALOGUE_COLS). Matches the title, as the
// catalogue's own search does; never a lesson or a description. Opens the course's page.

import { COURSE_SEARCH_COLUMNS, searchCatalogueCourses, type CatalogueCourseRow } from '../../academy/reads/catalogue.js';
import { hitOf, snippetOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';

const DELIVERY_WORDS: Readonly<Record<string, string>> = Object.freeze({ cohort: 'Cohort', self_paced: 'Self-paced', assessment: 'Assessment' });

/** A course as the search draws it and the recents re-check names it. */
const courseRecordOf = (c: CatalogueCourseRow): SearchRecord => ({
    kind: 'course',
    id: c.id,
    title: c.title,
    sub: [DELIVERY_WORDS[c.delivery] ?? null, c.access === 'gated' ? 'Gated' : null].filter((s): s is string => !!s).join(' · '),
    link: `?view=academy&course=${c.id}`,
});

export const courseAdapter: SearchAdapter = {
    kind: 'course',
    mirrors: { subset: 'academy_catalogue' },
    dated: false,
    involves: false,
    statements: 1,
    // A getter: the module's list is read when asked, never at load (a test that mocks the module loads this file too).
    get matches() { return COURSE_SEARCH_COLUMNS; },
    async read({ organizationId, words, since, before, involves, cap }) {
        if (since !== null || before !== null || involves !== null) throw new Error('course: no date or member narrows a course');
        const found = await searchCatalogueCourses(organizationId, { words }, cap + 1);
        const rows: SearchHit[] = [];
        for (const c of found.slice(0, cap)) {
            const hit = hitOf(words, { exact: [], names: [c.title], body: [] }, { ...courseRecordOf(c), at: null, mine: false, snippet: snippetOf(c.description) });
            if (hit) rows.push(hit);
        }
        return { rows, more: found.length > cap, state: 'server' };
    },
    // The catalogue's rule by id.
    recheck: {
        statements: 1,
        async read({ organizationId, ids }) {
            return (await searchCatalogueCourses(organizationId, { ids }, ids.length)).map(courseRecordOf);
        },
    },
};
