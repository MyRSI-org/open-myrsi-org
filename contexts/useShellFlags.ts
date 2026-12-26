import { use } from 'react';
import { useNavigation } from './NavigationContext';
import { ShellFlagsContext, type ShellFlags } from './shellFlagsContext';

/**
 * The shell's own flags (contexts/shellFlagsContext.ts): read by the frame, the header, the dock, the toast stack and the
 * alert, never by a page, so flipping one never redraws the open page.
 */
export const useShellFlags = (): ShellFlags => {
    const flags = use(ShellFlagsContext);
    if (flags !== null) return flags;
    // No flags provider above: a screen test that mocks useNavigation and names the flags on it (the real provider always
    // gives both). As useNavActions: one use() read, and a tree never gains or loses the provider.
    // eslint-disable-next-line react-hooks/rules-of-hooks -- the branch is fixed for a tree's life; see above
    return useNavigation() as unknown as ShellFlags;
};
