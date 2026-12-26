import React, { createContext, use, useCallback, useMemo, useState } from 'react';
import { PANEL_SESSION_KEY } from '../../../lib/help/panelKeys';

/**
 * Remembered for the session (a member who wants it always on keeps it), never opened on its own. The header's help icon and `?`
 * (when no text field has focus; components/help/HelpPanel.tsx) open and close it.
 */
export interface HelpPanelApi {
    open: boolean;
    setOpen: (open: boolean) => void;
    toggle: () => void;
}

const HelpPanelContext = createContext<HelpPanelApi | null>(null);

/** The panel's door. Outside the provider (a test, the portal) there is none. */
export function useHelpPanel(): HelpPanelApi | null {
    return use(HelpPanelContext);
}

function readRemembered(): boolean {
    try {
        return window.sessionStorage.getItem(PANEL_SESSION_KEY) === 'open';
    } catch {
        return false;
    }
}

function remember(open: boolean): void {
    try {
        if (open) window.sessionStorage.setItem(PANEL_SESSION_KEY, 'open');
        else window.sessionStorage.removeItem(PANEL_SESSION_KEY);
    } catch {
        // A private window or blocked storage: the panel still opens and closes, it just forgets.
    }
}

export function HelpPanelProvider({ children }: { children: React.ReactNode }) {
    const [open, setOpen] = useState<boolean>(readRemembered);
    const choose = useCallback((next: boolean) => {
        setOpen(next);
        remember(next);
    }, []);
    const toggle = useCallback(() => {
        setOpen((was) => {
            remember(!was);
            return !was;
        });
    }, []);

    const api = useMemo<HelpPanelApi>(() => ({ open, setOpen: choose, toggle }), [open, choose, toggle]);
    return <HelpPanelContext value={api}>{children}</HelpPanelContext>;
}
