import { createContext } from 'react';
import type { NavigationActions } from './NavigationContext';

/**
 * The navigation movers alone. NavigationProvider gives one value for the life of the tree (every mover reads the
 * committed place through a ref), so a reader of this context never re-renders on a route change. Its own module so a
 * screen test that mocks NavigationContext still reaches it.
 */
export const NavigationActionsContext = createContext<NavigationActions | null>(null);
