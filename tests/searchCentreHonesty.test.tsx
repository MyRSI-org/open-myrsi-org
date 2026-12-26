import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, act, fireEvent, cleanup, within } from '@testing-library/react';
import { answer, announced, callFor, fail, group, groupLine, hit, land, typeTerm, uuid, type RpcCall } from './fixtures/searchPageWorld';

// =============================================================================
// Ported to the Search page from the Search Centre's honesty test. The Centre asked the server for Intelligence alone
// and filtered the rest from the browser's cache; the page asks every kind on the server and each group says where it
// looked. Each old claim, on the new page.
//   - a failure is a failure with a Retry, never a confident empty; an answer that is not an answer is a failure;
//   - switched off says so; a kind the viewer may not read is not drawn; a late answer for an older term is dropped and a
//     new term drops the old rows at once;
//   - a cap is named only when a further row is proved; rows are drawn as the server answered them;
//   - every subject is the SubjectChip; the only filters are the server's (the module lists keep theirs);
//   - the four kinds of nothing (27o) replace the cache's bounded empty; Retry keeps the keyboard's focus;
//   - the landing guard is an allowlist rebuild (landSearchAnswer).
// =============================================================================

const h = vi.hoisted(() => ({ calls: [] as RpcCall[], open: vi.fn() }));

vi.mock('../services/apiService', async () => {
    const { makeRpc } = await import('./fixtures/searchPageWorld');
    // These tests answer band c (the ledger) themselves.
    return { default: { rpc: makeRpc(h.calls, { bandC: 'record' }) } };
});
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => h.open }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign(() => '', { date: () => '', time: () => '', prefs: {} });
    return { useAuth: () => ({ currentUser: { id: 5 }, hasPermission: () => true }), useFormatDate: () => fmt };
});
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ memberById: new Map() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn() }) }));

const { SearchProvider } = await import('../contexts/SearchContext');
const SearchPage = (await import('../components/views/search/SearchPage')).default;
const { landSearchAnswer } = await import('../components/views/search/useSearchAnswer');

let n = 0;
const report = (over: Parameters<typeof hit>[3] = {}) => { n += 1; return hit('report', uuid(500 + n), `Target${n}`, { snippet: `Kestrel report ${n}`, sub: 'Person · Low', ...over }); };
const subject = (handle: string) => { n += 1; return hit('subject', uuid(700 + n), handle, { sub: 'Person · Hostile' }); };
const mount = () => render(<SearchProvider><SearchPage /></SearchProvider>);
const card = (kind: string) => document.querySelector<HTMLElement>(`[data-empty-kind="${kind}"]`);

/** Band a answers People with nothing; band b answers with the groups given. */
async function search(term: string, ...b: ReturnType<typeof group>[]) {
    await typeTerm(term);
    await land(callFor(h.calls, 'member'), answer(group('member', 'server', [])));
    await land(callFor(h.calls, 'report'), answer(...b));
    await land(callFor(h.calls, 'ledger'), answer());
}

beforeEach(() => {
    vi.useFakeTimers();
    if (typeof Element.prototype.scrollTo !== 'function') Element.prototype.scrollTo = () => {};
    h.calls.length = 0;
    h.open.mockReset();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/**
 * Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app, so a chip drawn without a link is
 * the call site's or the gate's doing, never the shell's absence.
 */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;

describe('Search: Intelligence says what it did', () => {
    it('a failed group is a failure with a Retry, never "No records found" and never "Nothing matches"', async () => {
        mount();
        await search('Kestrel', group('subject', 'failed'), group('report', 'failed'));
        expect(card('failed')).toHaveTextContent('Intelligence did not answer');
        expect(screen.queryByText(/No records found|Nothing matches/)).toBeNull();
        await act(async () => { fireEvent.click(within(card('failed') as HTMLElement).getByRole('button', { name: 'Try Intelligence again' })); });
        expect(h.calls.at(-1)?.payload).toEqual({ q: 'Kestrel', kinds: ['subject', 'report'] });
        await land(h.calls.at(-1) as RpcCall, answer(group('subject', 'server'), group('report', 'server', [report()])));
        expect(card('failed')).toBeNull();
        expect(screen.getByText(/Kestrel report/)).toBeInTheDocument();
    });

    it('an answer that is not an answer (an array, the old wire) is a failure, and draws no row', async () => {
        mount();
        await typeTerm('Kestrel');
        await land(callFor(h.calls, 'member'), answer(group('member', 'server', [])));
        await land(callFor(h.calls, 'report'), [report()]);
        await land(callFor(h.calls, 'ledger'), answer());
        expect(card('failed')).toHaveTextContent('Part of the search did not answer');
        expect(screen.queryByText(/Kestrel report/)).toBeNull();
    });

    it('switched off: the group says so in words, draws no row and claims nothing found in it', async () => {
        mount();
        await search('Kestrel', group('subject', 'off'), group('report', 'off'));
        expect(card('off')).toHaveTextContent('Intelligence is switched off');
        expect(card('off')).toHaveTextContent('So subjects and reports are not searched. Your org has not switched this module on.');
        expect(card('off')).not.toHaveTextContent(/plan/i);
        expect(screen.queryByText(/Kestrel report/)).toBeNull();
    });

    it('a viewer the server answers no Intelligence for has no Intelligence chip and no group; the page sends no permission of its own', async () => {
        mount();
        await search('Kestrel', group('request', 'server', [hit('request', uuid(1), 'Recovery')]));
        expect(screen.queryByRole('button', { name: /^Intelligence/ })).toBeNull();
        expect(document.querySelector('[data-search-group="intel"]')).toBeNull();
        expect(h.calls.every((c) => Object.keys(c.payload).sort().join() === 'kinds,q')).toBe(true);
    });

    it('a late answer for an older term is dropped', async () => {
        mount();
        await typeTerm('Alpha');
        await typeTerm('Bravo');
        const alpha = h.calls.filter((c) => c.payload.q === 'Alpha');
        const bravo = h.calls.filter((c) => c.payload.q === 'Bravo');
        await land(bravo[1], answer(group('report', 'server', [report({ snippet: 'BRAVO-ROW' })])));
        await land(alpha[1], answer(group('report', 'server', [report({ snippet: 'ALPHA-ROW' })])));
        expect(screen.getByText(/BRAVO-ROW/)).toBeInTheDocument();
        expect(screen.queryByText(/ALPHA-ROW/)).toBeNull();
    });

    it('a new term drops the old rows at once, before its own answer arrives', async () => {
        mount();
        await search('Alpha', group('report', 'server', [report({ snippet: 'ALPHA-ROW' })]));
        expect(screen.getByText(/ALPHA-ROW/)).toBeInTheDocument();
        await typeTerm('Bravo', 0);
        expect(screen.queryByText(/ALPHA-ROW/)).toBeNull();
    });

    it('exactly 20 and nothing further proved: 20 rows and no cap words', async () => {
        mount();
        await search('Kestrel', group('report', 'server', Array.from({ length: 20 }, () => report())));
        expect(document.querySelectorAll('[data-search-row="report"]')).toHaveLength(20);
        expect(groupLine('intel')).toHaveTextContent('20');
        expect(screen.queryByText(/First 20 shown/)).toBeNull();
    });

    it('a further row proved: one line names the cap, never a total or a withheld row', async () => {
        mount();
        await search('Kestrel', group('report', 'server', Array.from({ length: 20 }, () => report()), { truncated: true }));
        const lines = [...document.querySelectorAll('[data-group-provenance]')].filter((l) => /First 20 shown, more match/.test(l.textContent ?? ''));
        expect(lines).toHaveLength(1);
        expect(lines[0].textContent).not.toMatch(/withheld|hidden|of \d+/i);
    });

    it('rows the server returned are drawn as returned: no re-filter by the raw text', async () => {
        mount();
        await search('kestrel!', group('report', 'server', [report({ snippet: 'MANAGER-VISIBLE-ROW' })]));
        expect(screen.getByText(/MANAGER-VISIBLE-ROW/)).toBeInTheDocument();
    });

    it('every subject is the SubjectChip: a subject\'s row and a report\'s target, drawn inside the row and never a second control', async () => {
        mount();
        await search('Kestrel', group('subject', 'server', [subject('Kestrel_Actual')]), group('report', 'server', [report({ title: 'Kestrel_Pilot' })]));
        const chips = [...document.querySelectorAll('[data-subject-chip]')].map((c) => c.textContent ?? '');
        expect(chips.some((t) => t.includes('Kestrel_Actual'))).toBe(true);
        expect(chips.some((t) => t.includes('Kestrel_Pilot'))).toBe(true);
        for (const c of document.querySelectorAll('[data-subject-chip]')) expect(c.querySelector('a, button')).toBeNull();
        expect(screen.queryByText(/aUEC/)).toBeNull();
    });

    it('the page has no filter of its own: it sends the words and the kinds, nothing else (the threat filter is the Index\'s)', async () => {
        mount();
        await typeTerm('Kestrel');
        expect(h.calls.map((c) => c.payload)).toEqual([
            { q: 'Kestrel', kinds: expect.any(Array) },
            { q: 'Kestrel', kinds: expect.any(Array) },
            { q: 'Kestrel', kinds: expect.any(Array) },
        ]);
        expect(screen.queryByText(/Threat/i)).toBeNull();
    });

    it('nothing this viewer may search: says so, and claims no result', async () => {
        mount();
        await typeTerm('Kestrel');
        await land(callFor(h.calls, 'member'), answer());
        await land(callFor(h.calls, 'report'), answer());
        await land(callFor(h.calls, 'ledger'), answer());
        expect(card('nothing')).toHaveTextContent('Nothing here can be searched');
        expect(screen.queryByText(/Nothing matches|No records found/)).toBeNull();
    });

    it('every group answered in full from the server: the one true negative, with the term as typed', async () => {
        mount();
        await search('Kestrel', group('subject', 'server'), group('report', 'server'));
        expect(card('everywhere')).toHaveTextContent('Nothing matches “Kestrel”');
        expect(card('everywhere')).toHaveTextContent('Searched on the server: People and Intelligence.');
        expect(screen.queryByText(/Recent records only|Nothing in recent records/)).toBeNull();
    });

    it('every group failed: no empty claim at all', async () => {
        mount();
        await typeTerm('Kestrel');
        await land(callFor(h.calls, 'member'), answer(group('member', 'failed')));
        await land(callFor(h.calls, 'report'), answer(group('subject', 'failed'), group('report', 'failed')));
        await land(callFor(h.calls, 'ledger'), answer());
        expect(card('failed')).not.toBeNull();
        expect(card('everywhere')).toBeNull();
        expect(card('recent')).toBeNull();
        expect(screen.queryByText(/Nothing matches|Nothing in recent records/)).toBeNull();
    });
});

describe('Search: a bounded empty says what it looked at (27o, replacing the cache line)', () => {
    it('a group searched on the server that claims a further row and shows none never counts as looking everywhere', async () => {
        mount();
        await search('red_fox', group('request', 'server', []), group('subject', 'server', []), group('report', 'server', [], { truncated: true }));
        expect(card('everywhere')).toBeNull();
        expect(card('recent')).toHaveTextContent('Only recent records were searched in Intelligence.');
        expect(screen.queryByText(/Nothing matches/)).toBeNull();
    });

    it('a group that searched recent records only: "Nothing in recent records", naming it, never the true negative', async () => {
        mount();
        await search('kestrel!', group('request', 'recent'), group('report', 'server'));
        expect(card('recent')).toHaveTextContent('Nothing in recent records');
        expect(card('recent')).toHaveTextContent('Only recent records were searched in Service requests.');
        expect(card('everywhere')).toBeNull();
        expect(screen.queryByText(/No records found|Nothing matches/)).toBeNull();
    });

    it('a failure beside a recent-only group: the failure first with its Retry, then the bounded card, and no "Nothing matches"', async () => {
        mount();
        await search('Kestrel', group('request', 'recent'), group('report', 'failed'));
        const failed = card('failed') as HTMLElement;
        const recent = card('recent') as HTMLElement;
        expect(failed.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(within(failed).getByRole('button', { name: 'Try Intelligence again' })).toBeInTheDocument();
        expect(screen.queryByText(/Nothing matches/)).toBeNull();
    });

    it('one result: "1 result", never "1 results"', async () => {
        mount();
        await search('Kestrel', group('report', 'server', [report()]));
        expect(announced()).toBe('1 result across 1 type.');
    });
});

describe('Search: the chip names the module as Admin does', () => {
    it('"Intelligence", never "Intel"', async () => {
        mount();
        await search('Kestrel', group('report', 'server', [report()]));
        expect(screen.getByRole('button', { name: 'Intelligence 1' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Intel\b/ })).toBeNull();
    });
});

describe('Search: Retry keeps keyboard focus', () => {
    it('focus moves to the results, the group says Searching while the retry runs, and focus survives the answer', async () => {
        mount();
        await search('Kestrel', group('subject', 'failed'), group('report', 'failed'));
        const retry = within(card('failed') as HTMLElement).getByRole('button', { name: 'Try Intelligence again' });
        retry.focus();
        await act(async () => { fireEvent.click(retry); });
        const results = screen.getByRole('region', { name: 'Search results' });
        expect(document.activeElement).toBe(results);
        expect(groupLine('intel')).toHaveTextContent('Searching');
        expect(card('failed')).toBeNull();
        await land(h.calls.at(-1) as RpcCall, answer(group('subject', 'server'), group('report', 'server', [report({ snippet: 'RETRIED-ROW' })])));
        expect(screen.getByText(/RETRIED-ROW/)).toBeInTheDocument();
        expect(document.activeElement).toBe(results);
    });

    it('a retry that fails again puts the failure and its Retry back, focus still in the results', async () => {
        mount();
        await search('Kestrel', group('subject', 'failed'), group('report', 'failed'));
        await act(async () => { fireEvent.click(within(card('failed') as HTMLElement).getByRole('button', { name: 'Try Intelligence again' })); });
        expect(groupLine('intel')).toHaveTextContent('Searching');
        await fail(h.calls.at(-1) as RpcCall);
        expect(card('failed')).toHaveTextContent('Intelligence did not answer');
        expect(within(card('failed') as HTMLElement).getByRole('button', { name: 'Try Intelligence again' })).toBeInTheDocument();
        expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Search results' }));
    });

    it('an ordinary search in flight draws no failure and no Try again', async () => {
        mount();
        await typeTerm('Kestrel');
        expect(card('failed')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Try (.+ )?again$/ })).toBeNull();
    });
});

describe('landSearchAnswer: the landing guard is an allowlist rebuild', () => {
    const ok = (extra: Record<string, unknown> = {}) => ({ groups: [{ kind: 'report', state: 'server', hits: [{ ...report(), secret: 'x' }], truncated: false, cap: 20, withheldCount: 3, ...extra }], total: 96 });

    it('keeps the group\'s five fields and the hit\'s own, and nothing else', () => {
        const got = landSearchAnswer(ok(), ['report']);
        expect(got && Object.keys(got[0]).sort()).toEqual(['cap', 'hits', 'kind', 'state', 'truncated']);
        expect(got && Object.keys(got[0].hits[0]).sort()).toEqual(['at', 'id', 'kind', 'link', 'mine', 'rung', 'snippet', 'sub', 'title', 'why']);
    });

    it.each([
        ['an array (the old wire)', [report()]],
        ['null', null],
        ['a string', 'groups'],
        ['groups not an array', { groups: {} }],
    ])('refuses %s', (_label, value) => {
        expect(landSearchAnswer(value, ['report'])).toBeNull();
    });

    it('drops a group of a kind not asked, a fifth state, a hit that is not a record address, and rows on a failed group', () => {
        const got = landSearchAnswer({
            groups: [
                { kind: 'wiki', state: 'server', hits: [hit('wiki', uuid(1), 'Not asked')], truncated: false, cap: 20 },
                { kind: 'subject', state: 'withheld', hits: [], truncated: false, cap: 20 },
                { kind: 'report', state: 'server', hits: [report(), { ...report(), link: 'javascript:alert(1)' }, { ...report(), kind: 'wiki' }], truncated: false, cap: 20 },
                { kind: 'request', state: 'failed', hits: [hit('request', uuid(2), 'Ghost')], truncated: true, cap: 20 },
            ],
        }, ['subject', 'report', 'request']);
        expect(got?.map((g) => g.kind)).toEqual(['report', 'request']);
        expect(got?.[0].hits).toHaveLength(1);
        expect(got?.[1]).toEqual({ kind: 'request', state: 'failed', hits: [], truncated: false, cap: 20 });
    });
});
