import { createContext } from 'react';
import type { OperationAlertShown } from './NavigationContext';

/**
 * The shell's own flags: the phone's drawer, the sidebar's fold, the radio dock, the duty act in flight, the OnlyCitizens
 * overlay and the operation alert on screen. NavigationProvider holds them and gives them here, apart from the place, so
 * flipping one re-renders its readers (the frame, the header, the dock, the alert) and never a reader of where the viewer
 * is: the open page. Their setters are movers (`useNavActions`).
 */
export interface ShellFlags {
    isMobileSidebarOpen: boolean;
    isSidebarCollapsed: boolean;
    isRadioOpen: boolean;
    isOnlyCitizensOpen: boolean;
    /** The operation alert on screen: the oldest not yet acknowledged. `key` is its own (a window of its own). */
    operationAlert: OperationAlertShown | null;
    /** A duty act is in flight: the header's duty control and the crew acts hold. */
    isTogglingDuty: boolean;
}

/** Its own module so a screen test that mocks NavigationContext still reaches it. */
export const ShellFlagsContext = createContext<ShellFlags | null>(null);
