// The Advisories list's own read (intel_advisories; intel:view, the Intelligence switch, the Client role id), open
// advisories, the reader's clearance and caveats and a blocked source in each leg, every word in the handle the row leads
// with (the list's own search) in SQL, newest first, before the cut. An advisory on no subject has no record to open and
// is out in SQL. One statement at a time (lib/db/intel/reads/advisories.ts searchAdvisoryRows). A partner's advisory is
// marked EXT. Opens its subject's record, where it is read.

import { searchAdvisoryRows, ADVISORY_SEARCH_COLUMNS, type AdvisorySearchRow } from '../../intel/reads/advisories.js';
import { intelReaderOf } from '../../../intelReader.js';
import { advisorySeverityOf, type IntelAdvisorySeverity } from '../../../intelVocab.js';
import { isRecentlyMine } from '../../../search/ladder.js';
import { hitOf, snippetOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';

/** The severity words the Advisories list draws. */
const SEVERITY_WORDS: Readonly<Record<IntelAdvisorySeverity, string>> = Object.freeze({
    extreme: 'Extreme', high: 'High', caution: 'Caution', notice: 'Notice',
});

const advisoryRecordOf = ({ row, subject }: AdvisorySearchRow): SearchRecord => ({
    kind: 'advisory',
    id: row.id,
    title: row.target_rsi_handle,
    sub: [subject.kind === 'org' ? 'Org' : 'Person', SEVERITY_WORDS[advisorySeverityOf({ severity: row.severity as IntelAdvisorySeverity | null, action: row.action })]].join(' · '),
    link: `?view=intel&subject=${subject.id}`,
});

export const advisoryAdapter: SearchAdapter = {
    kind: 'advisory',
    mirrors: { subset: 'intel_advisories' },
    dated: true,
    involves: false,
    // The blocked sources, each leg and variant in turn, then the subjects: one after another.
    statements: 1,
    // A getter: the module's list is read when asked, never at load (a test that mocks the module loads this file too).
    get matches() { return ADVISORY_SEARCH_COLUMNS; },
    async read({ organizationId, viewer, words, since, before, involves, cap, nowMs }) {
        if (since !== null || before !== null || involves !== null) throw new Error('advisory: `since:`, `before:` and `@` arrive with T3');
        const reader = intelReaderOf(viewer);
        const found = await searchAdvisoryRows(organizationId, reader, { words, take: cap + 1 });
        const rows: SearchHit[] = [];
        for (const a of found) {
            const foreign = a.row.source_feed_id !== null;
            const hit = hitOf(words, { exact: [a.row.target_rsi_handle], names: [a.row.target_rsi_handle], body: [] }, {
                ...advisoryRecordOf(a),
                at: a.row.created_at ?? null,
                mine: isRecentlyMine(!foreign && a.row.issued_by === viewer.id, a.row.created_at, nowMs),
                snippet: snippetOf(a.row.instruction ?? a.row.reason),
                ext: foreign ? true : undefined,
            });
            if (hit) rows.push(hit);
        }
        return { rows, more: found.length > cap, state: 'server' };
    },
    // The list's legs by id (any state), on a subject only.
    recheck: {
        statements: 1,
        async read({ organizationId, viewer, ids }) {
            return (await searchAdvisoryRows(organizationId, intelReaderOf(viewer), { ids })).map(advisoryRecordOf);
        },
    },
};
