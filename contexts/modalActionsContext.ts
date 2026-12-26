import { createContext } from 'react';
import type { ModalActions } from './ModalRegistryContext';

/**
 * The modal registry's openers and setters alone. ModalRegistryProvider gives one value for the life of the tree, so a reader
 * of this context (a route wrapper that opens a dialog) never re-renders when a dialog opens or closes. Its own module so a
 * screen test that mocks ModalRegistryContext still reaches it.
 */
export const ModalActionsContext = createContext<ModalActions | null>(null);
