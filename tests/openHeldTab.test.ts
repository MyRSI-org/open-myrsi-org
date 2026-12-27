// @vitest-environment jsdom
// While an import runs, its tab goes nowhere: not on the 401 that ends every session, and not to the closed page.
import { afterEach, expect, it, vi } from 'vitest';
import { holdTab, tabIsHeld } from '../lib/heldTab';
import apiService from '../services/apiService';

const answers = (status: number, body: unknown) => { vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))); };
afterEach(() => { vi.unstubAllGlobals(); });

it('is held until everybody who holds it has let go, each once', () => {
    const a = holdTab(), b = holdTab();
    a(); a();
    expect(tabIsHeld()).toBe(true);
    b();
    expect(tabIsHeld()).toBe(false);
});
it('a 401 and a closed site reach the caller and nobody else', async () => {
    const lost = vi.fn(), signal = vi.fn();
    const off = [apiService.onStandingLost(lost), apiService.onPlatformSignal(signal)];
    const both = async () => {
        answers(401, { message: 'no' });
        await expect(apiService.rpc('admin:import_state', {})).rejects.toMatchObject({ status: 401 });
        answers(503, { code: 'PLATFORM_CLOSED', message: 'Closed.' });
        await expect(apiService.rpc('admin:import_state', {})).rejects.toMatchObject({ status: 503 });
    };
    const letGo = holdTab();
    await both();
    expect(lost).not.toHaveBeenCalled();
    expect(signal).not.toHaveBeenCalled();
    letGo();
    // Let go, both are told as ever
    answers(503, { code: 'PLATFORM_CLOSED', message: 'Closed.' });
    await expect(apiService.rpc('admin:import_state', {})).rejects.toMatchObject({ status: 503 });
    expect(signal).toHaveBeenCalledWith(expect.objectContaining({ kind: 'closed' }));
    for (const o of off) o();
});
