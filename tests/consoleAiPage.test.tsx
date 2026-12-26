import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// =============================================================================
// Admin Console › Connections › AI, a console page off LegacyMount (the v15 AIConfigTab gone).
//   - opens on admin:config:ai, the permission its one write sits on, and is mapped to its own page;
//   - the key: only whether one is saved (console_home's fact), never the key, masked or not; a failed read says it could
//     not check, with Try again, never "No AI key";
//   - the switch and the model each send ONLY their own field through updateAIConfig (v15 sent the whole blob back, provider
//     and all); a refusal is said in the server's words and the control goes back to what is saved;
//   - a saved model Google has retired is drawn as the one it became.
// =============================================================================

const h = vi.hoisted(() => ({
    update: vi.fn(),
    retry: vi.fn(),
    aiConfig: {} as Record<string, unknown>,
    home: { status: 'loading' } as unknown,
}));
vi.mock('../components/open/ConnectionKeys', () => ({ default: () => null }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ aiConfig: h.aiConfig, updateAIConfig: h.update }) }));
vi.mock('../components/views/admin/console/shell/ConsoleHomeContext', () => ({ useConsoleHome: () => ({ read: h.home, retry: h.retry }) }));
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({
    default: ({ children }: { children?: React.ReactNode }) => <div data-console-page-stub="">{children}</div>,
}));

const { default: AiPage } = await import('../components/views/admin/console/connections/AiPage');
// The area's registry file, loaded here rather than through the lazy map (CONSOLE_REGISTRY names it by the same export).
const area = await import('../components/views/admin/console/registry/connections');
const { canOpenPage } = await import('../lib/adminConsole/pages');

const homeWith = (ai: 'own_key' | 'not_set_up') => ({ status: 'ok', data: { areas: { connections: { state: 'ok', data: { ai } } } } });
const mount = () => render(<AiPage page="connections.ai" item={null} />);
const radio = (name: RegExp) => screen.getByRole('radio', { name });

beforeEach(() => {
    h.update.mockReset().mockResolvedValue(undefined);
    h.retry.mockReset();
    h.aiConfig = { enabled: false, model: 'gemini-2.5-flash', provider: 'gemini' };
    h.home = homeWith('own_key');
});
afterEach(cleanup);

describe('the page', () => {
    it('opens on admin:config:ai and is its own page, not a legacy mount', () => {
        expect(canOpenPage(['admin:config:ai'], 'connections.ai', () => true)).toBe(true);
        expect(canOpenPage(['admin:config:discord'], 'connections.ai', () => true)).toBe(false);
        render(<area.AiPage page="connections.ai" item={null} />);
        expect(screen.getByTestId('ai-page')).toBeInTheDocument();
        expect(document.querySelector('[data-console-legacy-body]')).toBeNull();
    });

    it('says whether a key is saved, and never shows a key field', () => {
        mount();
        expect(screen.getByTestId('ai-key-saved')).toHaveTextContent('Your own key is saved.');
        expect(screen.queryByLabelText(/key/i)).toBeNull();
        expect(document.querySelector('input[type="password"]')).toBeNull();
        cleanup();
        h.home = homeWith('not_set_up');
        mount();
        expect(screen.getByTestId('ai-key-missing')).toHaveTextContent('No AI key yet.');
    });

    it('a failed read says it could not check, with Try again, never "No AI key"', () => {
        h.home = { status: 'error' };
        mount();
        expect(screen.getByTestId('ai-key-unread')).toHaveTextContent('Couldn’t check the key.');
        expect(screen.queryByTestId('ai-key-missing')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(h.retry).toHaveBeenCalled();
    });
});

describe('the writes', () => {
    it('the switch sends only { enabled }', async () => {
        mount();
        expect(screen.getByRole('switch', { name: 'AI features' })).toHaveAttribute('aria-checked', 'false');
        fireEvent.click(screen.getByRole('switch', { name: 'AI features' }));
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        expect(h.update).toHaveBeenCalledWith({ enabled: true });
    });

    it('a model pick sends only { model }', async () => {
        mount();
        expect(radio(/^Gemini 3.5 Flash.?Lite/)).toBeChecked();
        fireEvent.click(radio(/^Gemini 3.8 Flash/));
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        expect(h.update).toHaveBeenCalledWith({ model: 'gemini-3.8-flash' });
    });

    it('a refusal is said in the server\'s words and the switch goes back to what is saved', async () => {
        h.update.mockRejectedValue(new Error('You do not have permission to do that. (ref: r1)'));
        mount();
        fireEvent.click(screen.getByRole('switch', { name: 'AI features' }));
        expect(await screen.findByTestId('ai-refusal')).toHaveTextContent('You do not have permission to do that.');
        expect(screen.getByTestId('ai-refusal')).not.toHaveTextContent('ref:');
        expect(screen.getByRole('switch', { name: 'AI features' })).toHaveAttribute('aria-checked', 'false');
    });

    it('with no model saved, the first is chosen; a retired one is drawn as the model it became', () => {
        h.aiConfig = { enabled: true };
        mount();
        expect(radio(/^Gemini 3.5 Flash.?Lite/)).toBeChecked();
        cleanup();
        h.aiConfig = { enabled: true, model: 'gemini-1.5-pro' };
        mount();
        expect(radio(/^Gemini 3.8 Flash/)).toBeChecked();
        expect(screen.queryByTestId('ai-model-unknown')).toBeNull();
    });
});
