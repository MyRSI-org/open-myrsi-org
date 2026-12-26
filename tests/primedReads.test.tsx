import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';

/**
 * A read started beside its screen's bundle, taken by the screen when it mounts (one wave where it was two). Pins the two
 * primed reads on the REAL hooks, every read held and counted.
 *   - Government: the Overview's `gov_overview`, started as the page opens, is the Overview's first read (no second send);
 *     a Government change heard before it was taken drops it, so the screen reads for itself; a reload never takes one;
 *   - Wiki: a deep link's page read, started as the Wiki opens, is the page's first read when the tree row describes the
 *     page it answered (`updatedAt`); a newer row, a 404 or a failure reads again; a page outside the tree takes it as it is;
 *     left untaken it is aborted;
 *   - A navigation into Government or Finances sends that page's mount reads with the call, for a viewer its gate and module
 *     switch admit, and the page takes each once; no read added on a navigation that completes.
 */

type Sent = { what: string; signal?: AbortSignal; answer: (v: unknown) => void; fail: (e: unknown) => void };
const h = vi.hoisted(() => ({ sent: [] as Sent[], acts: new Set<(action: string) => void>() }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: (subset: string) => new Promise((answer, fail) => { h.sent.push({ what: `state:${subset}`, answer, fail }); }),
        onAct: (l: (action: string) => void) => { h.acts.add(l); return () => { h.acts.delete(l); }; },
        getWikiPage: (id: string, signal?: AbortSignal) => new Promise((answer, fail) => { h.sent.push({ what: `wiki:${id}`, signal, answer, fail }); }),
    },
}));

const { primeGovRead, useGovRead } = await import('../components/views/government/shell/useGovRead');
const { primeWikiPageDetail, useWikiPageDetail } = await import('../hooks/useWikiPageDetail');
const { GOVERNMENT_UPDATE_EVENT } = await import('../lib/governmentRealtime');
const pagePrime = await import('../hooks/pagePrime');
const { canOpenView } = await import('../lib/viewGates');
const { useFinanceRead } = await import('../components/views/finances/useFinanceRead');
const { LIVE_SIGNAL_EVENT } = await import('../contexts/DataCoreContext');

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const sends = (what: string) => h.sent.filter((s) => s.what === what);
const answer = async (s: Sent, v: unknown) => { await act(async () => { s.answer(v); for (let i = 0; i < 5; i++) await Promise.resolve(); }); };
const land = (raw: unknown) => (raw && typeof raw === 'object' ? raw as { n: number } : null);

const PAGE = 'a1b2c3d4-0000-4000-8000-000000000001';
const page = (updatedAt: string) => ({ wikiPage: { id: PAGE, title: 'Doctrine', updatedAt } });

beforeEach(() => { h.sent = []; });
afterEach(() => cleanup());

describe('Government: the Overview takes the read its shell started', () => {
    it('one send: the primed read is the Overview\'s first', async () => {
        const drop = primeGovRead('gov_overview');
        expect(sends('state:gov_overview')).toHaveLength(1);
        const { result } = renderHook(() => useGovRead('gov_overview', land));
        await flush();
        expect(sends('state:gov_overview')).toHaveLength(1);
        await answer(h.sent[0], { n: 1 });
        expect(result.current.state).toEqual({ status: 'ok', data: { n: 1 } });
        drop();
    });

    it('a Government change heard before it was taken drops it: the screen reads for itself', async () => {
        primeGovRead('gov_overview');
        act(() => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: {} })); });
        const { result } = renderHook(() => useGovRead('gov_overview', land));
        await flush();
        const reads = sends('state:gov_overview');
        expect(reads).toHaveLength(2);
        // The older answer lands nowhere; the screen's own read is what it draws.
        await answer(reads[0], { n: 1 });
        await answer(reads[1], { n: 2 });
        expect(result.current.state).toEqual({ status: 'ok', data: { n: 2 } });
    });

    it('a failed primed read is the screen\'s own failure, and a reload sends afresh', async () => {
        primeGovRead('gov_overview');
        const { result } = renderHook(() => useGovRead('gov_overview', land));
        await flush();
        await act(async () => { h.sent[0].fail(Object.assign(new Error('no'), { status: 500 })); for (let i = 0; i < 5; i++) await Promise.resolve(); });
        expect(result.current.state).toEqual({ status: 'error' });
        act(() => { void result.current.reload(); });
        await flush();
        expect(sends('state:gov_overview')).toHaveLength(2);
    });

    it('another subset never takes it', async () => {
        const drop = primeGovRead('gov_overview');
        renderHook(() => useGovRead('gov_citizen', land));
        await flush();
        expect(h.sent.map((s) => s.what)).toEqual(['state:gov_overview', 'state:gov_citizen']);
        drop();
    });
});

describe('Wiki: a deep link\'s page read, taken by the page its tree row describes', () => {
    it('the row\'s own page: one send', async () => {
        primeWikiPageDetail(PAGE);
        const { result } = renderHook(() => useWikiPageDetail(PAGE, '2026-12-01T00:00:00Z'));
        await flush();
        expect(sends(`wiki:${PAGE}`)).toHaveLength(1);
        await answer(h.sent[0], page('2026-12-01T00:00:00Z'));
        expect(result.current.status).toBe('ready');
        expect(sends(`wiki:${PAGE}`)).toHaveLength(1);
    });

    it('a row newer than the answer reads again, and draws the newer page', async () => {
        primeWikiPageDetail(PAGE);
        const { result } = renderHook(() => useWikiPageDetail(PAGE, '2026-12-02T00:00:00Z'));
        await flush();
        await answer(h.sent[0], page('2026-12-01T00:00:00Z'));
        expect(sends(`wiki:${PAGE}`)).toHaveLength(2);
        expect(result.current.status).toBe('loading');
        await answer(h.sent[1], page('2026-12-02T00:00:00Z'));
        expect(result.current.page?.updatedAt).toBe('2026-12-02T00:00:00Z');
    });

    it('a 404 or a failure under a tree row reads again (the row says the page is there)', async () => {
        primeWikiPageDetail(PAGE);
        renderHook(() => useWikiPageDetail(PAGE, '2026-12-01T00:00:00Z'));
        await flush();
        await act(async () => { h.sent[0].fail(Object.assign(new Error('gone'), { status: 404 })); for (let i = 0; i < 5; i++) await Promise.resolve(); });
        expect(sends(`wiki:${PAGE}`)).toHaveLength(2);
    });

    it('a page outside the tree takes it as it is, its one 404 included', async () => {
        primeWikiPageDetail(PAGE);
        const { result } = renderHook(() => useWikiPageDetail(PAGE));
        await flush();
        await answer(h.sent[0], { wikiPage: null });
        expect(result.current.status).toBe('notFound');
        expect(sends(`wiki:${PAGE}`)).toHaveLength(1);
    });

    it('left untaken it is aborted, and another page never takes it', async () => {
        const drop = primeWikiPageDetail(PAGE);
        const other = 'a1b2c3d4-0000-4000-8000-000000000002';
        renderHook(() => useWikiPageDetail(other));
        await flush();
        expect(h.sent.map((s) => s.what)).toEqual([`wiki:${PAGE}`, `wiki:${other}`]);
        expect(h.sent[0].signal?.aborted).toBe(false);
        drop();
        expect(h.sent[0].signal?.aborted).toBe(true);
    });
});

describe('a navigation into Government or Finances starts the page\'s mount reads, taken once as it mounts', () => {
    const SELF = 5;
    let perms = new Set<string>();
    let isClient = false;
    const gate = () => ({
        hasPermission: (p: string) => perms.has(p), isClient, features: { finances: { enabled: true } }, governmentsEnabled: true,
    } as import('../lib/navManifest').ViewGateContext);
    const signal = (name: string) => act(() => { window.dispatchEvent(new CustomEvent(LIVE_SIGNAL_EVENT, { detail: name })); });
    const sent = () => h.sent.map((x) => x.what);
    beforeEach(() => {
        perms = new Set(['gov:view', 'finance:view']);
        isClient = false;
        pagePrime.setPagePrimeHost({ selfId: SELF, gate: gate(), mayOpen: (v: string) => canOpenView(v, gate()) });
    });
    afterEach(() => { pagePrime.takePageReads('government', SELF); pagePrime.takePageReads('finances', SELF); pagePrime.setPagePrimeHost(null); });

    it('walking into Government sends the bundle and the Overview\'s read; the page takes them once, and its reads send nothing more', async () => {
        pagePrime.primePageReads('dashboard', 'government', { govOverview: true });
        expect(sent()).toEqual(['state:government', 'state:gov_overview']);
        const reads = pagePrime.takePageReads('government', SELF);
        expect([...(reads?.keys() ?? [])]).toEqual(['government', 'gov_overview']);
        expect(pagePrime.takePageReads('government', SELF)).toBeNull();
        // GovernmentView holds the Overview's where the Overview's first read takes it: one gov_overview in all.
        const drop = primeGovRead('gov_overview', reads?.get('gov_overview'));
        const { result } = renderHook(() => useGovRead('gov_overview', land));
        await flush();
        expect(sends('state:gov_overview')).toHaveLength(1);
        await answer(h.sent[1], { n: 1 });
        expect(result.current.state).toEqual({ status: 'ok', data: { n: 1 } });
        drop();
    });

    it('a record or another page reads only the bundle; Finances the bundle and the position, the position\'s first read taking it', async () => {
        pagePrime.primePageReads('dashboard', 'government', { govOverview: false });
        expect(sent()).toEqual(['state:government']);
        pagePrime.primePageReads('government', 'finances');
        expect(sent()).toEqual(['state:government', 'state:finances', 'state:finance_position']);
        // Another page primed: Government's is gone (its navigation given up before the page drew: the one waste).
        expect(pagePrime.takePageReads('government', SELF)).toBeNull();
        const reads = pagePrime.takePageReads('finances', SELF);
        const { result } = renderHook(() => useFinanceRead('finance_position', land, 0, reads?.get('finance_position')));
        await flush();
        expect(sends('state:finance_position')).toHaveLength(1);
        await answer(h.sent[2], { n: 7 });
        expect(result.current.read).toEqual({ status: 'ok', data: { n: 7 }, refreshing: false });
        // A later read is its own.
        await act(async () => { void result.current.retry(); for (let i = 0; i < 5; i++) await Promise.resolve(); });
        expect(sends('state:finance_position')).toHaveLength(2);
    });

    it('only for a viewer the page reads for, from another view: never a Client, without the gate, or the page already open', () => {
        pagePrime.primePageReads('government', 'government', { govOverview: true });
        perms = new Set(['gov:view']);
        pagePrime.setPagePrimeHost({ selfId: SELF, gate: gate(), mayOpen: (v: string) => canOpenView(v, gate()) });
        pagePrime.primePageReads('dashboard', 'finances');
        perms = new Set(['finance:view', 'gov:view']);
        isClient = true;
        pagePrime.setPagePrimeHost({ selfId: SELF, gate: gate(), mayOpen: (v: string) => canOpenView(v, gate()) });
        pagePrime.primePageReads('dashboard', 'government', { govOverview: true });
        pagePrime.primePageReads('dashboard', 'roster');
        pagePrime.setPagePrimeHost(null);
        pagePrime.primePageReads('dashboard', 'government', { govOverview: true });
        expect(sent()).toEqual([]);
    });

    it('dropped, so the page reads for itself, on its module\'s signal or act, or another viewer; kept on anything else', async () => {
        pagePrime.primePageReads('dashboard', 'government', { govOverview: true });
        signal('finances:ledger_update');
        await act(async () => { for (const l of h.acts) l('finance:record_deposit'); });
        // The same viewer's gate changing (a bundle landing) keeps it.
        pagePrime.setPagePrimeHost({ selfId: SELF, gate: gate(), mayOpen: (v: string) => canOpenView(v, gate()) });
        expect(pagePrime.takePageReads('government', SELF)).not.toBeNull();
        pagePrime.primePageReads('dashboard', 'government', { govOverview: true });
        signal('government_update');
        expect(pagePrime.takePageReads('government', SELF)).toBeNull();
        pagePrime.primePageReads('dashboard', 'finances');
        await act(async () => { for (const l of h.acts) l('finance:record_deposit'); });
        expect(pagePrime.takePageReads('finances', SELF)).toBeNull();
        pagePrime.primePageReads('dashboard', 'finances');
        pagePrime.setPagePrimeHost({ selfId: 6, gate: gate(), mayOpen: (v: string) => canOpenView(v, gate()) });
        expect(pagePrime.takePageReads('finances', 6)).toBeNull();
        pagePrime.primePageReads('dashboard', 'finances');
        expect(pagePrime.takePageReads('finances', SELF)).toBeNull();
    });
});
