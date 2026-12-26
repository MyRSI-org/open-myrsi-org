// The subjects on file the reader may read, through the Index's own SQL (intel_index_page; the reader's clearance and
// caveats, a subject listed only on something readable), its rows alone (readIntelIndexRows; no figures, no counts, never
// the subjects above the reader's clearance). The Index matches the handle with the longest word; every other word must be
// in the handle too, kept here before the cut. When more than one word was asked and the Index had a further page, the
// group reads RECENT RECORDS ONLY: the page was cut before every word was applied. Opens the subject's file.

import { readIntelIndexRows } from '../../intel/reads/index.js';
import { readOpenableSubjectRefs } from '../../intel/reads/subject.js';
import { intelReaderOf } from '../../../intelReader.js';
import { INTEL_PAGE_SIZES } from '../../../intelReads.js';
import { hitOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit } from '../../../search/kinds.js';

export const longestWord = (words: readonly string[]): string =>
    words.reduce((best, w) => (Array.from(w).length > Array.from(best).length ? w : best), '');

const wordLabel = (w: string | null): string => (w ? w.charAt(0).toUpperCase() + w.slice(1).replace(/_/g, ' ') : '');

export const subjectAdapter: SearchAdapter = {
    kind: 'subject',
    mirrors: { subset: 'intel_index' },
    dated: true,
    involves: false,
    statements: 1,
    matches: ['intel_subjects.handle_key'],
    async read({ organizationId, viewer, words, since, before, involves, cap }) {
        if (since !== null || before !== null || involves !== null) throw new Error('subject: `since:`, `before:` and `@` arrive with T3');
        const limit = INTEL_PAGE_SIZES.find((n) => n > cap) ?? INTEL_PAGE_SIZES[INTEL_PAGE_SIZES.length - 1];
        const { rows: page, more } = await readIntelIndexRows(organizationId, intelReaderOf(viewer), {
            filters: { q: longestWord(words), words: null, kind: null, tag: null, advisory: null, decaying: null, source: null, place: null },
            limit,
            after: null,
        });
        const rows: SearchHit[] = [];
        for (const r of page) {
            const hit = hitOf(words, { exact: [r.handle], names: [r.handle], body: [] }, {
                id: r.id,
                kind: 'subject',
                title: r.handle,
                sub: [r.kind === 'org' ? 'Org' : 'Person', wordLabel(r.word)].filter((s) => s !== '').join(' · '),
                at: r.lastAt,
                link: `?view=intel&subject=${r.id}`,
                mine: false,
                marks: r.openAdvisory ? ['advisory'] : undefined,
            });
            if (hit) rows.push(hit);
        }
        const cutBeforeWords = more && words.length > 1 && rows.length <= cap;
        return { rows, more: rows.length > cap || (more && words.length === 1), state: cutBeforeWords ? 'recent' : 'server' };
    },
    // The file's own rule by id (a subject listed on something the reader clears that is not a decision record): the one 404.
    recheck: {
        // The subject rows, the blocked sources, then the listing's legs (two tables, own and gated) at once.
        statements: 4,
        async read({ organizationId, viewer, ids }) {
            const refs = await readOpenableSubjectRefs(organizationId, intelReaderOf(viewer), ids);
            return refs.map((r) => ({ kind: 'subject' as const, id: r.id, title: r.handle, sub: r.kind === 'org' ? 'Org' : 'Person', link: `?view=intel&subject=${r.id}` }));
        },
    },
};
