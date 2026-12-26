import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ErrorBoundary } from '../components/utility/ErrorBoundary';

// =============================================================================
// The crash card (components/utility/ErrorBoundary.tsx). An error's own text never reaches the screen (the console keeps it);
// the words are plain. Offline, the card for a page whose code did not load blames no deploy, clears nothing and navigates
// nowhere, and reloads when the browser says it is online again.
// =============================================================================

const Boom = ({ message }: { message: string }): React.ReactElement => { throw new Error(message); };
const CHUNK = 'Failed to fetch dynamically imported module: https://x.myrsi.org/assets/WeekView-abc.js';

let online = true;
const cacheKeys = vi.fn(async () => ['app-shell']);
const cacheDelete = vi.fn(async () => true);

beforeEach(() => {
    online = true;
    cacheKeys.mockClear();
    cacheDelete.mockClear();
    vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => online);
    vi.stubGlobal('caches', { keys: cacheKeys, delete: cacheDelete });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('the crash card', () => {
    it("draws plain words and never the error's own text, which the console keeps", () => {
        render(<ErrorBoundary><Boom message="secret detail" /></ErrorBoundary>);
        expect(screen.getByText('Something went wrong')).toBeInTheDocument();
        expect(screen.getByText('This part of the page stopped working.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
        expect(document.body.textContent).not.toContain('secret detail');
        expect(document.body.textContent).not.toMatch(/System Module Failure|Reinitialize/);
        expect(console.error).toHaveBeenCalled();
    });

    it('offline: no Reload to a page that cannot load', () => {
        online = false;
        render(<ErrorBoundary><Boom message="secret detail" /></ErrorBoundary>);
        expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
        expect(screen.getByText(/Reload when you're back online/)).toBeInTheDocument();
    });
});

describe('the card for code that did not load', () => {
    it('online: says a new version, and Reload clears the old caches before it reloads', async () => {
        render(<ErrorBoundary><Boom message={CHUNK} /></ErrorBoundary>);
        expect(screen.getByText('Update available')).toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload' })); });
        expect(cacheKeys).toHaveBeenCalledTimes(1);
        expect(document.body.textContent).not.toContain('WeekView');
    });

    it('offline: blames no deploy, offers nothing that clears or navigates, then reloads on the online event', async () => {
        online = false;
        render(<ErrorBoundary><Boom message={CHUNK} /></ErrorBoundary>);
        expect(screen.getByText("You're offline")).toBeInTheDocument();
        expect(screen.queryByText('Update available')).toBeNull();
        expect(document.body.textContent).not.toMatch(/new version/i);
        expect(screen.queryByRole('button')).toBeNull();
        // A stale offline event changes nothing.
        await act(async () => { window.dispatchEvent(new Event('offline')); });
        expect(cacheKeys).not.toHaveBeenCalled();
        expect(cacheDelete).not.toHaveBeenCalled();

        online = true;
        await act(async () => { window.dispatchEvent(new Event('online')); });
        expect(cacheKeys).toHaveBeenCalledTimes(1);
        expect(cacheDelete).toHaveBeenCalledWith('app-shell');
    });

    it('a boundary with its own fallback never reloads on the online event, even when it caught the error offline', async () => {
        online = false;
        render(<div><p>Half-typed operation</p><ErrorBoundary fallback={<></>}><Boom message={CHUNK} /></ErrorBoundary></div>);
        expect(screen.getByText('Half-typed operation')).toBeInTheDocument();
        expect(screen.queryByText("You're offline")).toBeNull();
        online = true;
        await act(async () => { window.dispatchEvent(new Event('online')); });
        expect(cacheKeys).not.toHaveBeenCalled();
        expect(screen.getByText('Half-typed operation')).toBeInTheDocument();
    });

    it('the online card nobody pressed: a network blip reloads nothing and promises no reload', async () => {
        render(<ErrorBoundary><Boom message={CHUNK} /></ErrorBoundary>);
        expect(screen.getByText('Update available')).toBeInTheDocument();
        online = false;
        await act(async () => { window.dispatchEvent(new Event('offline')); });
        expect(screen.getByText("You're offline")).toBeInTheDocument();
        expect(screen.getByText("Reload this page when you're back online.")).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/It reloads when/);
        online = true;
        await act(async () => { window.dispatchEvent(new Event('online')); });
        expect(cacheKeys).not.toHaveBeenCalled();
        expect(screen.getByText('Update available')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    });

    it('offline even when the online card is drawn (the event missed): its Reload clears nothing', async () => {
        render(<ErrorBoundary><Boom message={CHUNK} /></ErrorBoundary>);
        online = false;
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload' })); });
        expect(cacheKeys).not.toHaveBeenCalled();
        expect(cacheDelete).not.toHaveBeenCalled();
    });
});
