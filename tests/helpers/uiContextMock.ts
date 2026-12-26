import { createContext, createElement, use, type ReactNode } from 'react';

/**
 * contexts/UIContext's surface for a screen test that stands its providers in: every reader the shell takes from the module
 * answers from the one object the test's `ui()` builds (read at each call, so a test that changes what it holds is read
 * afresh). The shell reads its slices through narrow hooks; a test that names one of them in its object is answered with
 * it, else with an empty stack, no question and the default volume.
 *
 * The shell's layers are memoised (ActiveView, a request's record), so a re-render from the test's root reaches a reader
 * inside them only through a context, as the real UIProvider's does: `UiMockRoot` (the mocked UIProvider is one too) hands
 * every reader a new value on each of its renders. A test that changes what `ui()` holds and re-renders the shell mounts it
 * under `UiMockRoot` (`render(<AppContent />, { wrapper: UiMockRoot })`; `rerender` keeps the wrapper).
 */
type Ui = Record<string, unknown>;

const NO_QUESTION = { isOpen: false, options: { title: '', message: '' }, resolve: null };

/** A new object on each render of the root: every reader under it renders again, memoised or not. */
const UiMockRenderContext = createContext<object | null>(null);

export function UiMockRoot({ children }: { children?: ReactNode }) {
    return createElement(UiMockRenderContext, { value: {} }, children);
}

export function uiContextMock(ui: () => Ui) {
    const useRead = () => { use(UiMockRenderContext); return ui(); };
    return {
        UIProvider: UiMockRoot,
        useUI: useRead,
        useUIActions: useRead,
        useUIPlace: useRead,
        useModalState: useRead,
        useShellFlags: useRead,
        useToasts: () => (useRead().toasts as readonly unknown[] | undefined) ?? [],
        useConfirmState: () => useRead().confirmState ?? NO_QUESTION,
        useSoundVolume: () => (useRead().volume as number | undefined) ?? 50,
    };
}
