// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import apiService from '../services/apiService';
import type { ReadFailure } from '../lib/readRetry';

// A read's error carries what its retry needs beside its words (lib/readRetry.ts); the status, the server's Retry-After and
// whether the platform is closed. Every read a signal asks for, whole list and by id.

const READS: Array<[string, () => Promise<unknown>, string]> = [
    ['getStateSubset', () => apiService.getStateSubset('duty'), 'Failed to fetch state subset: duty'],
    ['getPlaces', () => apiService.getPlaces(), 'Failed to fetch places'],
    ['getUserDetail', () => apiService.getUserDetail(6), 'Failed to fetch user detail: 6'],
    ['getServiceRequest', () => apiService.getServiceRequest('SR-1'), 'Failed to fetch request detail: SR-1'],
    ['getOperation', () => apiService.getOperation('op'), 'Failed to fetch operation detail: op'],
    ['getWarehouseCatalogItem', () => apiService.getWarehouseCatalogItem('1'), 'Failed to fetch warehouse catalog detail: 1'],
    ['getWarehouseStockRow', () => apiService.getWarehouseStockRow('1'), 'Failed to fetch warehouse stock detail: 1'],
    ['getWarehouseRequest', () => apiService.getWarehouseRequest('1'), 'Failed to fetch warehouse request detail: 1'],
    ['getTreasuryAccount', () => apiService.getTreasuryAccount('1'), 'Failed to fetch treasury account detail: 1'],
    ['getLedgerEntryDetail', () => apiService.getLedgerEntryDetail('1'), 'Failed to fetch ledger entry detail: 1'],
    ['getQmCatalogItemDetail', () => apiService.getQmCatalogItemDetail('1'), 'Failed to fetch QM catalog detail: 1'],
    ['getQmLocationDetail', () => apiService.getQmLocationDetail('1'), 'Failed to fetch QM location detail: 1'],
    ['getQmIssuanceDetail', () => apiService.getQmIssuanceDetail('1'), 'Failed to fetch QM issuance detail: 1'],
    ['getHRDetail', () => apiService.getHRDetail('hr_job_detail', '1'), 'Failed to fetch hr_job_detail: 1'],
    ['getUserShipDetail', () => apiService.getUserShipDetail('1'), 'Failed to fetch user ship detail: 1'],
    ['getFleetGroupDetail', () => apiService.getFleetGroupDetail('1'), 'Failed to fetch fleet group detail: 1'],
];

const answer = (status: number, body: unknown, headers?: Record<string, string>) =>
    vi.stubGlobal('fetch', async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }));
const failureOf = async (read: () => Promise<unknown>): Promise<Error & ReadFailure> => {
    try { await read(); } catch (e) { return e as Error & ReadFailure; }
    throw new Error('the read did not fail');
};

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.each(READS)('%s', (_name, read, words) => {
    it('a 429 carries its status and its Retry-After; the words are unchanged', async () => {
        answer(429, 'Too many requests, please try again later.', { 'Retry-After': '17' });
        const e = await failureOf(read);
        expect(e.message).toBe(words);
        expect({ ...e }).toMatchObject({ status: 429, retryAfterMs: 17_000 });
        expect(e.closed).toBeUndefined();
    });

    it('a 503 with none carries the status alone; the closed platform\'s says so', async () => {
        answer(503, { code: 'DATABASE_UNAVAILABLE', message: 'no' });
        const down = await failureOf(read);
        expect([down.status, down.retryAfterMs, down.closed]).toEqual([503, undefined, undefined]);
        answer(503, { code: 'PLATFORM_CLOSED', message: 'closed', window: null });
        expect((await failureOf(read)).closed).toBe(true);
    });

    it('a 403 carries its status', async () => {
        answer(403, { message: 'no' });
        expect((await failureOf(read)).status).toBe(403);
    });
});

describe('a list read refused by the closed platform still tells the shell', () => {
    it('once, with its window; a 503 that is not one tells nothing', async () => {
        const heard: unknown[] = [];
        const off = apiService.onPlatformSignal((s) => heard.push(s));
        answer(503, { code: 'DATABASE_UNAVAILABLE' });
        await failureOf(() => apiService.getStateSubset('main'));
        expect(heard).toEqual([]);
        answer(503, { code: 'PLATFORM_CLOSED', message: 'MyRSI is closed.' });
        await failureOf(() => apiService.getStateSubset('main'));
        expect(heard).toHaveLength(1);
        expect(heard[0]).toMatchObject({ kind: 'closed' });
        off();
    });
});
