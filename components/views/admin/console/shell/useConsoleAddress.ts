import { useCallback, useMemo } from 'react';
import { useNavigation } from '../../../../../contexts/NavigationContext';
import type { ConsolePageId } from '../../../../../lib/adminConsole/pages';

/**
 * The console's address, for the pages slices 3–5 build.
 *
 *   const { page, item, open, setItem } = useConsoleAddress();
 *   open('structure.units')            // another page (the app's one page transition, lib/motion.ts)
 *   open('structure.units', '12')      // a page on one thing
 *   setItem('12') / setItem(null)      // one thing on THIS page, or back to its list
 *
 * Every change is a history entry (components/layout/AddressableRecords.tsx writes
 * `?view=admin&page=…&item=…`), so Back returns to the previous page or list. An item is an id or a word
 * (lib/addressable.ts CONSOLE_ITEM_RE); the page that reads it resolves it through its own gated read and
 * says so when the thing is not there — never trusts it.
 *
 * The address follows what is DRAWN: a page that draws something other than its address names — an item it does
 * not draw, a thing that is not there — corrects it with `{ replace: true }`, which replaces the entry instead
 * of adding one (never a View Transition: nothing on screen moves), so Back never returns to it.
 *
 *   setItem(null, { replace: true })   // this page does not draw that item
 *
 * The CALLER gates `open`: offer only pages `canOpenConsolePage` (lib/navManifest.ts) opens. The frame
 * refuses a page the viewer cannot open whatever asks for it.
 */
export interface ConsoleAddressMove {
    /** A correction to what is drawn, not a navigation: the entry is replaced, never pushed. */
    replace?: boolean;
}

export interface ConsoleAddress {
    page: ConsolePageId;
    item: string | null;
    open: (page: ConsolePageId, item?: string | null, how?: ConsoleAddressMove) => void;
    setItem: (item: string | null, how?: ConsoleAddressMove) => void;
}

export function useConsoleAddress(): ConsoleAddress {
    const { consolePage, consoleItem, openConsole, replaceConsole } = useNavigation();
    const open = useCallback((page: ConsolePageId, item: string | null = null, how?: ConsoleAddressMove) => {
        // A move to another page is a View Transition; one thing on the same page swaps in place (openConsole decides).
        if (how?.replace) replaceConsole(page, item);
        else openConsole(page, item);
    }, [openConsole, replaceConsole]);
    const setItem = useCallback((item: string | null, how?: ConsoleAddressMove) => (how?.replace
        ? replaceConsole(consolePage, item)
        : openConsole(consolePage, item)), [consolePage, openConsole, replaceConsole]);
    return useMemo(() => ({ page: consolePage, item: consoleItem, open, setItem }), [consolePage, consoleItem, open, setItem]);
}
