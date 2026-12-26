import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// 27m as data. Four viewers, by permission set and the Client role id, search one org for "kestrel" through the REAL
// kinds, gates and readers against the generic PostgREST evaluator. Every fixture row holds the word; each is placed
// above a clearance, behind a caveat, as a PIN stub, a draft, another org's, another member's request, a hidden column,
// or a description carrying a link. The answer is exactly the rows each viewer may read in full, kind by kind, and a kind
// the viewer may not read is absent.
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as null | { client: { from: (t: string) => unknown; rpc: (f: string, a: Record<string, unknown>) => unknown } } }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.from(t); },
            rpc: (f: string, a: Record<string, unknown>) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.rpc(f, a); },
        },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { cache } from '../lib/cache';
import { runSearch } from '../lib/db/search/run';
import { liveGateMaps } from '../api/actions/search';
import { parseSearchQuery, type SearchQuery } from '../lib/search/parseQuery';
import { baseWorld, fakeOf, EXPECTED, VIEWERS, ORG, NOW, TERM, uuid, reportRow, type ViewerName, type World } from './fixtures/searchWorld';
import type { SearchAnswer } from '../lib/search/kinds';

const q = (s: string): SearchQuery => {
    const p = parseSearchQuery(s);
    if (!p.ok) throw new Error(p.problem);
    return p.query;
};

async function search(name: ViewerName, features: Record<string, unknown> = {}): Promise<SearchAnswer> {
    h.fake = fakeOf(baseWorld(), features);
    return runSearch({ organizationId: ORG, viewer: VIEWERS[name], query: q(TERM), kinds: null, ended: false, maps: await liveGateMaps(), nowMs: NOW });
}

const idsByKind = (a: SearchAnswer): Record<string, string[]> =>
    Object.fromEntries(a.groups.map((g) => [g.kind, g.hits.map((x) => x.id).sort()]));

beforeEach(() => { cache.clear(); });

describe('27m: each viewer finds exactly what they may read in full', () => {
    for (const name of ['member', 'officer', 'narrow'] as const) {
        it(`${name}: every group and every row`, async () => {
            const answer = await search(name);
            const want = Object.fromEntries(Object.entries(EXPECTED[name]).map(([k, v]) => [k, [...(v as string[])].sort()]));
            expect(idsByKind(answer)).toEqual(want);
            for (const g of answer.groups) expect(g.state, g.kind).toBe('server');
        });
    }

    it('a Client (by role id, whatever its role holds) reads no kind at all', async () => {
        const answer = await search('client');
        expect(answer.groups).toEqual([]);
    });

    it('a row holding the word only in a column its row never shows is found by nobody, the feedback reader included', async () => {
        for (const name of ['member', 'officer', 'narrow'] as const) {
            const answer = await search(name);
            const ids = answer.groups.flatMap((g) => g.hits.map((x) => x.id));
            expect(ids, name).not.toContain('SR-KES004');
        }
    });

    it('a switched-off module is OFF for a kind the viewer would read, and absent for one they would not', async () => {
        const member = await search('member', { intel: { enabled: false } });
        expect(member.groups.find((g) => g.kind === 'subject')?.state).toBe('off');
        expect(member.groups.find((g) => g.kind === 'report')?.state).toBe('off');
        expect(member.groups.find((g) => g.kind === 'report')?.hits).toEqual([]);
        const narrow = await search('narrow', { intel: { enabled: false } });
        expect(narrow.groups.map((g) => g.kind)).toEqual(['request', 'case']);
    });

    it('Government switched off is OFF for its two kinds to a gov:view holder, and absent to a member without it', async () => {
        const off = async (name: ViewerName) => {
            h.fake = fakeOf(baseWorld(), {}, false);
            return runSearch({ organizationId: ORG, viewer: VIEWERS[name], query: q(TERM), kinds: null, ended: false, maps: await liveGateMaps(), nowMs: NOW });
        };
        const member = await off('member');
        for (const k of ['law', 'order']) {
            expect(member.groups.find((g) => g.kind === k), k).toEqual({ kind: k, state: 'off', hits: [], truncated: false, cap: 20 });
        }
        expect((await off('narrow')).groups.map((g) => g.kind)).toEqual(['request', 'case']);
    });
});


// The report kind reads intel:search's reader with one word and cuts at its 50: what the group withholds is withheld in that
// SQL, before the cut, and a cut that came before every word was applied is never a complete search.
describe('the report kind: nothing it withholds takes a place before the reader cut, and no cut reads as a complete search', () => {
    const reportsOnly = (): World => ({ ...baseWorld(), users: [], requests: [], ops: [], participants: [], reports: [], subjects: [], pages: [] });

    async function reportGroup(world: World, term: string) {
        h.fake = fakeOf(world);
        const a = await runSearch({ organizationId: ORG, viewer: VIEWERS.member, query: q(term), kinds: ['report'], ended: false, maps: await liveGateMaps(), nowMs: NOW });
        const g = a.groups.find((x) => x.kind === 'report');
        if (!g) throw new Error('no report group');
        return { state: g.state, ids: g.hits.map((x) => x.id), truncated: g.truncated };
    }

    it('a report moved to the right subject is found by the handle it was filed under and by the one it is on, which names it', async () => {
        const w = reportsOnly();
        w.reports.push(reportRow(uuid(2001), 10, { target_id: 'Kestrl_9', summary: 'Seen at Yela.', subject: { handle: 'Kestrel_9' } }));
        h.fake = fakeOf(w);
        for (const words of ['kestrl', 'kestrel', 'kestrel yela', 'kestrl kestrel']) {
            const a = await runSearch({ organizationId: ORG, viewer: VIEWERS.member, query: q(words), kinds: ['report'], ended: false, maps: await liveGateMaps(), nowMs: NOW });
            const g = a.groups.find((x) => x.kind === 'report');
            expect([g?.state, g?.hits.map((x) => x.title)], words).toEqual(['server', ['Kestrel_9']]);
        }
    });

    it('51 newer reports on no subject do not push out the older report on one', async () => {
        const w = reportsOnly();
        for (let i = 0; i < 51; i++) w.reports.push(reportRow(uuid(1000 + i), 100 + i, { subject_id: null }));
        w.reports.push(reportRow(uuid(2000), 10));
        expect(await reportGroup(w, 'kestrel')).toEqual({ state: 'server', ids: [uuid(2000)], truncated: false });
    });

    it('two words and a cut reader: RECENT RECORDS ONLY, and no "more match" over rows that do not hold both', async () => {
        const w = reportsOnly();
        for (let i = 0; i < 51; i++) w.reports.push(reportRow(uuid(1000 + i), 100 + i, { summary: 'kestrel salvage at Yela' }));
        w.reports.push(reportRow(uuid(2000), 10, { summary: 'kestrel landed at daymar' }));
        expect(await reportGroup(w, 'kestrel daymar')).toEqual({ state: 'recent', ids: [], truncated: false });
        // Some of the 50 hold both: listed, still RECENT RECORDS ONLY, and no further match claimed.
        for (const n of [140, 141, 142]) w.reports.push(reportRow(uuid(3000 + n), n, { summary: 'kestrel salvage near daymar' }));
        const some = await reportGroup(w, 'kestrel daymar');
        expect(some.state).toBe('recent');
        expect([...some.ids].sort()).toEqual([uuid(3140), uuid(3141), uuid(3142)]);
        expect(some.truncated).toBe(false);
    });

    it('one word and a cut reader is a proved further match, searched on the server', async () => {
        const w = reportsOnly();
        for (let i = 0; i < 51; i++) w.reports.push(reportRow(uuid(1000 + i), 100 + i));
        const g = await reportGroup(w, 'kestrel');
        expect(g.state).toBe('server');
        expect(g.ids).toHaveLength(50); // one kind asked: its cap is 50, the reader's own
        expect(g.truncated).toBe(true);
    });

    it('one word holding `_` (an RSI handle) and a cut reader: the reader\'s `ilike` read `_` as any character, so RECENT RECORDS ONLY, never a further match or a looked-everywhere', async () => {
        const w = reportsOnly();
        for (let i = 0; i < 51; i++) w.reports.push(reportRow(uuid(1000 + i), 100 + i, { target_id: `pilot${i}`, summary: `red-fox seen near Yela ${i}` }));
        w.reports.push(reportRow(uuid(2000), 10, { target_id: 'red_fox', summary: 'red_fox seen at Daymar' }));
        expect(await reportGroup(w, 'red_fox')).toEqual({ state: 'recent', ids: [], truncated: false });
        // Uncut, the looser rows are dropped on the row and the search is complete.
        const few = reportsOnly();
        for (let i = 0; i < 3; i++) few.reports.push(reportRow(uuid(1000 + i), 100 + i, { target_id: `pilot${i}`, summary: `red-fox seen near Yela ${i}` }));
        few.reports.push(reportRow(uuid(2000), 10, { target_id: 'red_fox', summary: 'red_fox seen at Daymar' }));
        expect(await reportGroup(few, 'red_fox')).toEqual({ state: 'server', ids: [uuid(2000)], truncated: false });
    });

    it('beside a word holding `_`, the reader is sent a word it matches exactly, though shorter', async () => {
        const w = reportsOnly();
        for (let i = 0; i < 51; i++) w.reports.push(reportRow(uuid(1000 + i), 100 + i, { target_id: `pilot${i}`, summary: `redXfoxXone seen near Yela ${i}` }));
        w.reports.push(reportRow(uuid(2000), 10, { target_id: 'red_fox_one', summary: 'red_fox_one landed at daymar' }));
        expect(await reportGroup(w, 'red_fox_one daymar')).toEqual({ state: 'server', ids: [uuid(2000)], truncated: false });
    });

    it('a word the reader cannot search as typed is never sent changed: alone it did not answer, never a confident empty', async () => {
        const w = reportsOnly();
        w.reports.push(reportRow(uuid(2001), 10, { summary: "O'Neil sighted at Yela" }));
        w.reports.push(reportRow(uuid(2002), 11, { summary: 'Пилот kestrel сбит' }));
        expect(await reportGroup(w, "o'neil")).toEqual({ state: 'failed', ids: [], truncated: false });
        expect(await reportGroup(w, 'пилот')).toEqual({ state: 'failed', ids: [], truncated: false });
        // Beside a word it can search, the reader takes that one and the other is checked on the row.
        expect(await reportGroup(w, "o'neil yela")).toEqual({ state: 'server', ids: [uuid(2001)], truncated: false });
        expect(await reportGroup(w, 'пилот kestrel')).toEqual({ state: 'server', ids: [uuid(2002)], truncated: false });
    });
});
