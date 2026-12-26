import { use } from 'react';
import { useNavigation, type NavigationActions } from './NavigationContext';
import { NavigationActionsContext } from './navigationActionsContext';

/**
 * The navigation movers without the place. A component that only moves (a row, a link, a button) reads this and keeps
 * its render when the route changes; one that reads where the viewer is reads useNavigation().
 */
export const useNavActions = (): NavigationActions => {
    const actions = use(NavigationActionsContext);
    if (actions !== null) return actions;
    // No actions provider above: a screen test that mocks useNavigation (the real provider always gives both). The real
    // useNavigation is one use() read, which React allows under a condition, and a tree never gains or loses the provider.
    // eslint-disable-next-line react-hooks/rules-of-hooks -- the branch is fixed for a tree's life; see above
    return useNavigation();
};
