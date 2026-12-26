import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

// Help here: a screen with no name of its own is headed "Help" alone, never "Help · This screen"; pressed before the answers'
// code is here, the body says the answers are loading, and the answers take its place when they arrive.

const h = vi.hoisted(() => {
    let release!: () => void;
    const arrived = new Promise<void>((done) => { release = done; });
    return { arrived, release: () => release() };
});

vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ isClient: false, hasPermission: () => true, features: undefined, governmentsEnabled: false }) }));
vi.mock('../components/help/report/reportSheetContext', () => ({ useReportSheet: () => ({ openReport: vi.fn() }) }));
vi.mock('../components/help/panel/HelpAnswers', async () => {
    await h.arrived;
    return { default: ({ view }: { view: string }) => <p data-testid="answers">{`The answers for ${view}`}</p> };
});

const { HelpPanelProvider } = await import('../components/help/panel/helpPanelContext');
const HelpPanel = (await import('../components/help/HelpPanel')).default;

const App = ({ view }: { view: string }) => <HelpPanelProvider><HelpPanel activeView={view} /></HelpPanelProvider>;

beforeEach(() => { window.sessionStorage.clear(); });
afterEach(cleanup);

describe('Help here', () => {
    it('a screen with no name of its own: the heading is "Help" alone', () => {
        render(<App view="zz-no-such-screen" />);
        fireEvent.keyDown(window, { key: '?' });
        const heading = screen.getByRole('heading', { level: 2 });
        expect(heading.textContent).toBe('Help');
        expect(document.body.textContent).not.toContain('This screen');
    });

    it("pressed before the answers' code is here: the loading line, then the answers in its place", async () => {
        render(<App view="dispatch" />);
        fireEvent.keyDown(window, { key: '?' });
        expect(screen.getByRole('heading', { name: /^Help · Dispatch/ })).toBeInTheDocument();
        expect(await screen.findByRole('status', { name: 'Loading the answers' }, { timeout: timeBudget(3_000) })).toBeInTheDocument();
        expect(screen.queryByTestId('answers')).toBeNull();
        h.release();
        expect(await screen.findByTestId('answers', {}, { timeout: timeBudget(3_000) })).toHaveTextContent('The answers for dispatch');
        await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading the answers' })).toBeNull(), { timeout: timeBudget(3_000) });
    });
});
