import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

// =============================================================================
// The shell's rare parts are code of their own. Jump to keeps a press made before its palette's code is here and draws it on
// landing (Esc first lets it go); the dock's body is asked for when the dock opens or voice comes on, never by the shell's
// mount. Each module is a stand-in whose import is counted or held.
// =============================================================================

const h = vi.hoisted(() => {
    const held = () => { let release: () => void = () => undefined; const gate = new Promise<void>((r) => { release = r; }); return { gate, release }; };
    return {
        held, code: held(), dockLoads: 0,
        flags: { isRadioOpen: false },
        radio: { isEnabled: false, orders: [] as unknown[], calls: [] as unknown[], latched: false, nets: [] as unknown[] },
    };
});

vi.mock('../components/layout/JumpToDialog', async () => {
    await h.code.gate;
    return { default: ({ onClose }: { onClose: () => void }) => <div role="dialog" data-testid="palette"><button type="button" onClick={onClose}>shut</button></div> };
});
vi.mock('../components/ui/radio/DockPanel', () => {
    h.dockLoads += 1;
    return { default: () => <div data-testid="dock-panel" />, DockBody: () => <div data-testid="dock-body" /> };
});
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7 } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ radioConfig: { configured: false } }) }));
vi.mock('../contexts/RadioContext', () => ({ useRadio: () => h.radio }));
vi.mock('../contexts/useShellFlags', () => ({ useShellFlags: () => h.flags }));
vi.mock('../contexts/useNavActions', () => ({ useNavActions: () => ({ setIsRadioOpen: () => undefined }) }));
vi.mock('../components/ui/radio/dockMedia', async (orig) => ({ ...(await orig<object>()), useNarrow: () => false }));

import JumpTo from '../components/layout/JumpTo';
import RadioWidget from '../components/ui/RadioWidget';
import { JUMP_TO_EVENT } from '../hooks/useJumpTo';

afterEach(cleanup);

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

describe('Jump to before its code is here', () => {
    it('Esc lets an early open go: the code lands and nothing is drawn', async () => {
        render(<JumpTo />);
        act(() => { window.dispatchEvent(new CustomEvent(JUMP_TO_EVENT)); });
        fireEvent.keyDown(window, { key: 'Escape' });
        h.code.release();
        await flush();
        expect(screen.queryByTestId('palette')).toBeNull();
    });

    it('an open is kept while the code is on its way, and the palette draws as it lands', async () => {
        vi.resetModules();
        h.code = h.held();
        const tl = await import('@testing-library/react');
        const Fresh = (await import('../components/layout/JumpTo')).default;
        tl.render(<Fresh />);
        tl.act(() => { window.dispatchEvent(new CustomEvent(JUMP_TO_EVENT)); });
        expect(tl.screen.queryByTestId('palette')).toBeNull();
        h.code.release();
        await tl.act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
        expect(tl.screen.getByTestId('palette')).toBeTruthy();
        tl.fireEvent.click(tl.screen.getByText('shut'));
        expect(tl.screen.queryByTestId('palette')).toBeNull();
        tl.cleanup();
    });
});

describe('the dock\'s body', () => {
    it('is not asked for by the shell\'s mount; opening the dock asks for it', async () => {
        const { rerender } = render(<RadioWidget />);
        await flush();
        expect(h.dockLoads).toBe(0);
        h.flags = { isRadioOpen: true };
        rerender(<RadioWidget />);
        await flush();
        expect(h.dockLoads).toBe(1);
        expect(screen.getByTestId('dock-panel')).toBeTruthy();
    });
});
