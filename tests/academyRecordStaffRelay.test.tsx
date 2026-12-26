import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';

// =============================================================================
// Two instructors on one run or course workspace see each other's changes. useAcademyRecord reads its record again on the
// staff relay (ACADEMY_UPDATE_EVENT, DataCore's cooled academy_update), once per window however many events fall in it,
// never while the tab is hidden (an event heard then is read on when it shows), and never once unmounted.
// =============================================================================

const h = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock('../services/apiService', () => ({
    default: { getStateSubset: vi.fn(async (q: string) => { h.asked.push(q); return { academyRun: { id: 'r1' } }; }) },
}));

import { useAcademyRecord, ACADEMY_RECORD_RELAY_MS } from '../components/views/academy/record/useAcademyRecord';
import { ACADEMY_CATALOGUE_EVENT, ACADEMY_UPDATE_EVENT } from '../components/views/academy/shell/academyShellModel';
import { useAcademyLearning } from '../components/views/academy/learning/useAcademyLearning';

const land = (raw: unknown) => ((raw as { academyRun?: unknown }).academyRun ?? null);
const fire = () => act(() => { window.dispatchEvent(new CustomEvent(ACADEMY_UPDATE_EVENT, { detail: {} })); });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
let hidden = false;

beforeEach(() => {
    h.asked = [];
    hidden = false;
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

async function mounted() {
    const view = renderHook(() => useAcademyRecord('academy_run', 'r1', land));
    await pass(0);
    expect(h.asked).toHaveLength(1);
    return view;
}

describe('useAcademyRecord hears the staff relay', () => {
    it('one event: one read again, after the window', async () => {
        await mounted();
        await fire();
        await pass(ACADEMY_RECORD_RELAY_MS);
        expect(h.asked).toEqual(['academy_run&id=r1', 'academy_run&id=r1']);
    });

    it('two events inside the window: one read again', async () => {
        await mounted();
        await fire();
        await pass(ACADEMY_RECORD_RELAY_MS / 2);
        await fire();
        // The window's read lands; the second event joined it and starts no read of its own after it.
        await pass(ACADEMY_RECORD_RELAY_MS / 2);
        expect(h.asked).toHaveLength(2);
        await pass(ACADEMY_RECORD_RELAY_MS * 3);
        expect(h.asked).toHaveLength(2);
    });

    it('unmounted: no read, the waiting one dropped too', async () => {
        const view = await mounted();
        await fire();
        view.unmount();
        await fire();
        await pass(ACADEMY_RECORD_RELAY_MS * 3);
        expect(h.asked).toHaveLength(1);
    });

    it('a hidden tab reads nothing on the event, and reads once when it shows again', async () => {
        await mounted();
        hidden = true;
        await fire();
        await fire();
        await pass(ACADEMY_RECORD_RELAY_MS * 3);
        expect(h.asked).toHaveLength(1);
        hidden = false;
        await act(() => { document.dispatchEvent(new Event('visibilitychange')); });
        await pass(ACADEMY_RECORD_RELAY_MS);
        expect(h.asked).toHaveLength(2);
    });
});

// A member who holds academy:view alone is off the staff stream. DataCore's base academy_catalogue_update relay
// (ACADEMY_CATALOGUE_EVENT) reads their Learning and an open record again, cooled as the staff relay is.
describe('the catalogue relay', () => {
    const fireCatalogue = () => act(() => { window.dispatchEvent(new CustomEvent(ACADEMY_CATALOGUE_EVENT, { detail: {} })); });

    it('an open record reads again on it, once per window', async () => {
        await mounted();
        await fireCatalogue();
        await fireCatalogue();
        await pass(ACADEMY_RECORD_RELAY_MS);
        expect(h.asked).toEqual(['academy_run&id=r1', 'academy_run&id=r1']);
    });

    it('Learning reads again on it, and not on the staff event', async () => {
        renderHook(() => useAcademyLearning());
        await pass(0);
        expect(h.asked).toHaveLength(1);
        await fire();
        await pass(ACADEMY_RECORD_RELAY_MS * 2);
        expect(h.asked).toHaveLength(1);
        await fireCatalogue();
        await pass(ACADEMY_RECORD_RELAY_MS);
        expect(h.asked).toHaveLength(2);
        expect(h.asked[1]).toBe(h.asked[0]);
    });
});
