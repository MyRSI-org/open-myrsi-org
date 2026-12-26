import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

// =============================================================================
// The frame is the shell's (its open state, the `?` key, the close, the report door, the way to every answer); what it says is
// code of its own, started in an idle moment and drawn on the first press. Here that code never arrives (its module comes back
// without its part, as a purged file does), so every test is of the frame. What the answers say: tests/helpPanel.test.tsx.
// =============================================================================

const h = vi.hoisted(() => ({ asked: 0, openReport: vi.fn(), setActiveView: vi.fn() }));

vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.setActiveView }) }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ isClient: false, hasPermission: () => true, features: undefined, governmentsEnabled: false }) }));
vi.mock('../components/help/report/reportSheetContext', () => ({ useReportSheet: () => ({ openReport: h.openReport }) }));
vi.mock('../components/help/panel/HelpAnswers', () => { h.asked += 1; return { default: undefined }; });

const { HelpPanelProvider } = await import('../components/help/panel/helpPanelContext');
const HelpPanel = (await import('../components/help/HelpPanel')).default;
const { HelpAnswers } = await import('../components/help/panel/helpAnswersCode');
const { IDLE_AFTER_MS } = await import('../lib/screenPreload');

const App = () => <HelpPanelProvider><HelpPanel activeView="dispatch" /></HelpPanelProvider>;
const step = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const connection = (value: unknown) => Object.defineProperty(navigator, 'connection', { value, configurable: true });

beforeEach(() => {
    vi.useFakeTimers();
    window.sessionStorage.clear();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
    cleanup();
    // A load a test left waiting runs out, so the next test starts its own.
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(2000);
    await vi.dynamicImportSettled();
    vi.restoreAllMocks();
    vi.useRealTimers();
    delete (navigator as { connection?: unknown }).connection;
});

describe('the answers are code of their own', () => {
    it('shut, they are asked for in an idle moment after the boot and not before; never on a connection to spare', async () => {
        const preload = vi.spyOn(HelpAnswers, 'preload').mockResolvedValue(undefined);
        const first = render(<App />);
        await step(IDLE_AFTER_MS - 1);
        expect(preload).not.toHaveBeenCalled();
        await step(400);
        expect(preload).toHaveBeenCalledTimes(1);
        first.unmount();
        connection({ saveData: true });
        render(<App />);
        await step(IDLE_AFTER_MS + 400);
        expect(preload).toHaveBeenCalledTimes(1);
        // The part itself has been drawn by nothing yet.
        expect(h.asked).toBe(0);
    });

    it('a shut panel that goes away before the idle moment asks for nothing', async () => {
        const preload = vi.spyOn(HelpAnswers, 'preload').mockResolvedValue(undefined);
        render(<App />).unmount();
        await step(IDLE_AFTER_MS + 400);
        expect(preload).not.toHaveBeenCalled();
    });

    it('a press opens the frame at once, whatever they are doing: the screen, the close, the report door, every answer', async () => {
        render(<App />);
        fireEvent.keyDown(window, { key: '?' });
        expect(screen.getByRole('heading', { name: /^Help · Dispatch/ })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /Something's broken here/ }));
        expect(h.openReport).toHaveBeenCalledWith('bug');
        fireEvent.click(screen.getByRole('button', { name: 'All answers' }));
        expect(h.setActiveView).toHaveBeenCalledWith('help');
        fireEvent.click(screen.getByRole('button', { name: 'Close help' }));
        expect(screen.queryByRole('heading', { name: /^Help · Dispatch/ })).toBeNull();
    });

    it('when they do not load, the panel says so and the rest of it, the report door with it, stays', async () => {
        render(<App />);
        fireEvent.keyDown(window, { key: '?' });
        // Two tries, a second and a half apart.
        await vi.dynamicImportSettled();
        await step(1400);
        expect(document.querySelector('[data-help-panel-failed]')).toBeNull();
        // While the code is on its way the body says so (the kit's skeleton, drawn after its delay).
        expect(screen.getByRole('status', { name: 'Loading the answers' })).toBeInTheDocument();
        expect(document.querySelector('[data-help-answers-loading]')).not.toBeNull();
        await step(200);
        await vi.dynamicImportSettled();
        await step(0);
        expect(document.querySelector('[data-help-panel-failed]')?.textContent).toBe("Couldn't load the answers. Reload the page to try again.");
        // The loading line goes with the answers' failure: it is said once, by the boundary.
        expect(document.querySelector('[data-help-answers-loading]')).toBeNull();
        expect(screen.getByRole('button', { name: /Something's broken here/ })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Close help' })).toBeInTheDocument();
        expect(h.asked).toBeGreaterThan(0);
    });
});
