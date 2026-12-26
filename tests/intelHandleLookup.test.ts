// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

// A way in by handle finds the subject whose handle is EXACTLY it, however many handles contain it. The Index search
// matches every handle containing the words, newest first; the lookup read its first 25 only, so "Bob" behind 25 newer
// "Bobby…" files opened the Index instead of Bob's file. It walks the pages now, as this reader reads them.

const h = vi.hoisted(() => ({ pages: new Map<string, unknown>(), asked: [] as string[] }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: vi.fn(async (q: string) => {
            h.asked.push(q);
            if (!h.pages.has(q)) throw new Error(`unexpected read ${q}`);
            return h.pages.get(q);
        }),
    },
}));

vi.mock('../components/views/intel/IntelSubjectChip', () => ({
    default: ({ subject }: { subject: { handle: string } }) => React.createElement('span', { 'data-chip': '' }, subject.handle),
}));

const { findSubjectRowByHandle } = await import('../components/views/intel/shell/useHandleOpen');
const { default: CaseScreening } = await import('../components/views/peopleOps/caseFile/CaseScreening');

const row = (id: string, handle: string) => ({ id, kind: 'person', handle });
const page = (rows: unknown[], next: string | null) => ({
    intelIndex: rows, intelIndexNext: next, intelIndexFigures: {}, intelIndexAbove: 0, intelIndexCounts: {},
});
const crowd = (n: number, from: number) => Array.from({ length: n }, (_, i) => row(`s${from + i}`, `Bobby${from + i}`));

beforeEach(() => {
    h.pages.clear();
    h.asked = [];
});

describe('findSubjectRowByHandle walks the Index for the exact handle', () => {
    it('Bob behind a hundred newer Bobby files is found on the second page', async () => {
        h.pages.set('intel_index&limit=100&q=Bob', page(crowd(100, 0), 'c1'));
        h.pages.set('intel_index&limit=100&q=Bob&after=c1', page([...crowd(3, 100), row('bob', 'bob ')], null));
        expect(await findSubjectRowByHandle('Bob')).toEqual(row('bob', 'bob '));
        expect(h.asked).toHaveLength(2);
    });

    it('A handle pasted as "@Bob" is searched and compared as "Bob"', async () => {
        h.pages.set('intel_index&limit=100&q=Bob', page([...crowd(2, 0), row('bob', 'Bob')], null));
        expect(await findSubjectRowByHandle(' @Bob ')).toEqual(row('bob', 'Bob'));
        expect(await findSubjectRowByHandle('Bob')).toEqual(row('bob', 'Bob'));
        expect(h.asked).toEqual(['intel_index&limit=100&q=Bob', 'intel_index&limit=100&q=Bob']);
    });

    // The server keeps a pasted "@" (handle_key = lower(btrim(handle))), so a subject may be on file as "@Hostile".
    // Dropping the "@" on the typed side only made that subject unreachable by its own exact handle.
    it('a subject on file as "@Hostile" is found as "@Hostile", "Hostile" and " hostile "', async () => {
        h.pages.set('intel_index&limit=100&q=Hostile', page([row('h2', 'Hostiles'), row('at', '@Hostile')], null));
        h.pages.set('intel_index&limit=100&q=hostile', page([row('h2', 'Hostiles'), row('at', '@Hostile')], null));
        expect(await findSubjectRowByHandle('@Hostile')).toEqual(row('at', '@Hostile'));
        expect(await findSubjectRowByHandle('Hostile')).toEqual(row('at', '@Hostile'));
        expect(await findSubjectRowByHandle(' hostile ')).toEqual(row('at', '@Hostile'));
    });

    it('with "Hostile" and "@Hostile" both on file, the handle as typed wins, walking on past the other form', async () => {
        h.pages.set('intel_index&limit=100&q=Hostile', page([row('plain', 'Hostile')], 'c1'));
        h.pages.set('intel_index&limit=100&q=Hostile&after=c1', page([row('at', '@Hostile')], null));
        expect(await findSubjectRowByHandle('@Hostile')).toEqual(row('at', '@Hostile'));
        expect(h.asked).toHaveLength(2);
        h.asked = [];
        expect(await findSubjectRowByHandle('Hostile')).toEqual(row('plain', 'Hostile'));
        expect(h.asked).toHaveLength(1);
    });

    it('the other form found, a later page that fails answers that row; with none found it throws', async () => {
        h.pages.set('intel_index&limit=100&q=Hostile', page([row('plain', 'Hostile')], 'c1'));
        expect(await findSubjectRowByHandle('@Hostile')).toEqual(row('plain', 'Hostile'));
        h.pages.set('intel_index&limit=100&q=Hostile', page([row('h2', 'Hostiles')], 'c1'));
        await expect(findSubjectRowByHandle('@Hostile')).rejects.toThrow();
    });

    it('the case file screening names "@Hostile" on file for an applicant typed as "@Hostile", never "Nothing on file"', async () => {
        h.pages.set('intel_index&limit=100&q=Hostile', page([{ ...row('at', '@Hostile'), word: 'hostile', records: 3 }], null));
        render(React.createElement(CaseScreening, { handle: '@Hostile', find: findSubjectRowByHandle }));
        expect(await screen.findByTestId('case-screening-found')).toHaveTextContent('@Hostile');
        expect(screen.queryByTestId('case-screening-none')).toBeNull();
        cleanup();
    });

    it('no exact handle on any page is none (the Index is searched instead), and a bad page throws', async () => {
        h.pages.set('intel_index&limit=100&q=Bob', page(crowd(2, 0), null));
        expect(await findSubjectRowByHandle('Bob')).toBeNull();
        h.pages.set('intel_index&limit=100&q=Bob', { nope: true });
        await expect(findSubjectRowByHandle('Bob')).rejects.toThrow();
    });
});
