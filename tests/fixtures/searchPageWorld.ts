import { act, fireEvent, screen } from '@testing-library/react';
import { vi } from 'vitest';
import { isSearchKind, SEARCH_KIND_SPECS, type SearchGroupAnswer, type SearchHit, type SearchKind, type SearchState } from '../../lib/search/kinds';

// =============================================================================
// The Search page's test world. Each test file mocks the contexts and `apiService.rpc` itself (vi.mock is per file)
// and hands its hoisted call list here; this builds hits and answers, types a term, and lands a call's answer.
// =============================================================================

export interface RpcCall {
    action: string;
    payload: { q: string; kinds: string[] };
    resolve: (data: unknown) => void;
    reject: (e: unknown) => void;
}

/**
 * `apiService.rpc` as the page calls it: each call waits until the test answers it. A call for band c alone (stores and
 * money, whose first kinds landed after these tests were written) answers at once with no group, as for a viewer who may
 * read none of its kinds, and is not recorded, unless the test asks to answer it itself (`bandC: 'record'`).
 */
export function makeRpc(calls: RpcCall[], opts: { bandC?: 'record' } = {}) {
    return vi.fn((action: string, payload: { q: string; kinds: string[] }) => new Promise((resolve, reject) => {
        const kinds = Array.isArray(payload?.kinds) ? payload.kinds : [];
        if (opts.bandC !== 'record' && kinds.length > 0 && kinds.every((k) => isSearchKind(k) && SEARCH_KIND_SPECS[k].band === 'c')) {
            resolve({ success: true, data: { groups: [], queryUsed: payload.q } });
            return;
        }
        calls.push({ action, payload, resolve: (data) => resolve({ success: true, data }), reject });
    }));
}

const LINK: Record<string, (id: string) => string> = {
    member: (id) => `?view=member-record&member=${id}`,
    request: (id) => `?view=request-detail&request=${id}`,
    operation: (id) => `?view=operation-detail&operation=${id}`,
    subject: (id) => `?view=intel&subject=${id}`,
    report: () => '?view=intel&subject=aaaaaaaa-0000-4000-8000-00000000000f&tab=record',
    wiki: (id) => `?view=wiki&page=${id}`,
    case: (id) => `?view=people-ops&case=${id}`,
    partner: (id) => `?view=alliances&partner=${id}`,
};

/** A uuid from a small number (kinds other than member take uuids). */
export const uuid = (n: number): string => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function hit(kind: SearchKind, id: string, title: string, over: Partial<SearchHit> = {}): SearchHit {
    return { id, kind, title, sub: '', at: '2026-11-01T00:00:00.000Z', link: (LINK[kind] ?? LINK.request)(id), rung: 3, why: 'Word match', mine: false, ...over };
}

export function group(kind: SearchKind, state: SearchState, hits: SearchHit[] = [], over: Partial<SearchGroupAnswer> = {}): SearchGroupAnswer {
    return { kind, state, hits: state === 'server' || state === 'recent' ? hits : [], truncated: false, cap: 20, ...over };
}

export const answer = (...groups: SearchGroupAnswer[]) => ({ groups, queryUsed: '' });

/** The call that asked for this kind (band a holds `member`, band b the text kinds). */
export const callFor = (calls: RpcCall[], kind: SearchKind): RpcCall => {
    const c = [...calls].reverse().find((x) => x.payload.kinds.includes(kind));
    if (!c) throw new Error(`no call asked for ${kind}`);
    return c;
};

export async function land(call: RpcCall, data: unknown) {
    await act(async () => { call.resolve(data); });
}

export async function fail(call: RpcCall, e: unknown = new Error('down')) {
    await act(async () => { call.reject(e); });
}

/** Types into the page's field and waits out the 600 ms debounce. */
export async function typeTerm(value: string, wait = 600) {
    await act(async () => { fireEvent.change(screen.getByRole('searchbox', { name: 'Search the org' }), { target: { value } }); });
    await act(async () => { vi.advanceTimersByTime(wait); });
}

export const pageEl = (): HTMLElement => {
    const el = document.getElementById('search-scroll');
    if (!el) throw new Error('no search page');
    return el;
};

export const key = (k: string) => { fireEvent.keyDown(pageEl(), { key: k }); };

export const groupLine = (g: string): HTMLElement => {
    const el = document.querySelector<HTMLElement>(`[data-search-group="${g}"] [data-group-provenance]`);
    if (!el) throw new Error(`no ${g} group`);
    return el;
};

export const announced = (): string => screen.getByTestId('search-announcement').textContent ?? '';
