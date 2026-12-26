import { use } from 'react';
import { useModalRegistry, useOptionalModalRegistry, type ModalActions } from './ModalRegistryContext';
import { ModalActionsContext } from './modalActionsContext';

/**
 * The modal registry's openers and setters without its open flags: one value for the tree's life, so a component that only
 * opens a dialog (a page, a route wrapper, a button) never re-renders when one opens or closes. Only the shell's dialog host
 * reads whether a dialog is open (useModalRegistry, `useModalState` in UIContext; tests/shellDialogReaders.test.ts).
 */
export const useModalActions = (): ModalActions => {
    const actions = use(ModalActionsContext);
    if (actions !== null) return actions;
    // No actions provider above: a screen test that mocks useModalRegistry (the real provider always gives both). As
    // useNavActions: one use() read, and a tree never gains or loses the provider.
    // eslint-disable-next-line react-hooks/rules-of-hooks -- the branch is fixed for a tree's life; see above
    return useModalRegistry();
};

/** The movers where a registry is mounted, else null: for a screen that offers a dialog only when it can open (never throws). */
export const useOptionalModalActions = (): ModalActions | null => {
    const actions = use(ModalActionsContext);
    if (actions !== null) return actions;
    // As useModalActions: a screen test that mocks the registry's module, or no registry at all.
    // eslint-disable-next-line react-hooks/rules-of-hooks -- the branch is fixed for a tree's life; see above
    return useOptionalModalRegistry();
};
