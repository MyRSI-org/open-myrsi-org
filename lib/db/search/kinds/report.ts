// intel:search's reader, called once, with the longest word it can search as typed; clearance, caveats, a blocked source, a decision record off the board and a report on no
// subject (it has no record to open), all in its SQL before its cap. Its allowlist (lib/pgrest.ts sanitizeOrSearchTerm) keeps [A-Za-z0-9 _-]: a word it would change is never sent
// changed, only checked here; when no word survives as typed the kind did not answer, never a confident empty. A report is kept only when every word is in what its row shows (the
// handle it was filed under, the handle of the subject it is on now, the summary, a tag), before this group's cut. The reader's `ilike` reads `_` as any one character, so it is
// sent a word without one when the search holds such a word. Its cut proves a further match only when its match IS the row check: one word asked, holding no `_`. Any other cut
// reader (more words, or a lone word with `_`, which matched looser rows that the check then dropped) reads RECENT RECORDS ONLY, as the subject kind does. A partner's report is
// marked EXT inside the group. Named by the subject it is on now, whatever handle it was filed under. Opens the subject's record, where the report is read.

import { readIntelReportsById, reportSubjects, searchIntelReports } from '../../intel.js';
import { sanitizeOrSearchTerm } from '../../../pgrest.js';
import { isRecentlyMine } from '../../../search/ladder.js';
import { hitOf, snippetOf } from '../text.js';
import { longestWord } from './subject.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit } from '../../../search/kinds.js';
import type { HydratedIntelligenceReport } from '../../../../types.js';

const shown = (r: HydratedIntelligenceReport, on: string | null | undefined): string[] => [r.targetId ?? '', on ?? '', r.summary ?? '', ...(r.tags ?? [])];

/** The words intel:search's reader searches as typed (its allowlist leaves them as they are). */
export const readerSearchable = (words: readonly string[]): string[] => words.filter((w) => w !== '' && sanitizeOrSearchTerm(w) === w);

/** A word the reader's `ilike` matches exactly as typed (`_` is a LIKE wildcard there; the allowlist leaves no `%`). */
export const likeExact = (w: string): boolean => !w.includes('_');

/** The word sent to the reader: the longest it matches exactly, else the longest it can search at all. */
export const readerWord = (searchable: readonly string[]): string => {
    const exact = searchable.filter(likeExact);
    return longestWord(exact.length > 0 ? exact : searchable);
};

export const reportAdapter: SearchAdapter = {
    kind: 'report',
    mirrors: { action: 'intel:search' },
    dated: true,
    involves: false,
    // The blocked sources, the reports by what they hold, those by their subject's handle, then the subjects: one after another.
    statements: 1,
    matches: ['target_id', 'intel_subjects.handle', 'summary', 'tags'],
    async read({ organizationId, viewer, words, since, before, involves, cap, nowMs }) {
        if (since !== null || before !== null || involves !== null) throw new Error('report: `since:`, `before:` and `@` arrive with T3');
        const searchable = readerSearchable(words);
        // The term is never in the error (run.ts logs the kind and the reason alone).
        if (searchable.length === 0) throw new Error('report: no word the reader can search as typed');
        const sent = readerWord(searchable);
        const found = await searchIntelReports(sent, undefined, organizationId, viewer, { onSubject: true });
        const subjects = await reportSubjects(organizationId, found.reports.map((r) => r.id));
        const holding = found.reports.filter((r) => {
            const text = shown(r, subjects.get(r.id)?.handle).join('\n').toLowerCase();
            return words.every((w) => text.includes(w));
        });
        const rows: SearchHit[] = [];
        for (const r of holding) {
            const subject = subjects.get(r.id);
            if (!subject) continue;
            const name = subject.handle ?? r.targetId;
            const names = [...new Set([name ?? '', r.targetId ?? ''])];
            const hit = hitOf(words, { exact: names, names, body: [r.summary ?? '', ...(r.tags ?? [])] }, {
                id: r.id,
                kind: 'report',
                title: name,
                sub: [r.subjectType, r.threatLevel].map((s) => (s ? String(s) : '')).filter((s) => s !== '').join(' · '),
                at: r.createdAt ?? null,
                link: `?view=intel&subject=${subject.id}&tab=record`,
                mine: isRecentlyMine(r.createdBy?.id === viewer.id, r.createdAt, nowMs),
                snippet: snippetOf(r.summary),
                marks: r.tags && r.tags.length > 0 ? [...r.tags] : undefined,
                ext: r.sourceFeedLabel ? true : undefined,
            });
            if (hit) rows.push(hit);
        }
        const cutProves = words.length === 1 && likeExact(sent);
        const cutBeforeCheck = found.truncated && !cutProves && rows.length <= cap;
        return { rows, more: rows.length > cap || (found.truncated && cutProves), state: cutBeforeCheck ? 'recent' : 'server' };
    },
    // intel:search's gate by id, on a subject only, opened on its subject's record.
    recheck: {
        statements: 1,
        async read({ organizationId, viewer, ids }) {
            const reports = await readIntelReportsById(organizationId, viewer, ids);
            const subjects = await reportSubjects(organizationId, reports.map((r) => r.id));
            const out = [];
            for (const r of reports) {
                const subject = subjects.get(r.id);
                if (!subject) continue;
                out.push({
                    kind: 'report' as const,
                    id: r.id,
                    title: subject.handle ?? r.targetId,
                    sub: [r.subjectType, r.threatLevel].map((s) => (s ? String(s) : '')).filter((s) => s !== '').join(' · '),
                    link: `?view=intel&subject=${subject.id}&tab=record`,
                });
            }
            return out;
        },
    },
};
