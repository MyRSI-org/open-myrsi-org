import { preloadable } from '../../../lib/preloadable';

/**
 * The dock's body, code of its own: the panel, the phone sheet's body, the stack, the orders and calls, the push-to-talk settings. The
 * line, the one-line bar and the latch stay in the shell (components/ui/RadioWidget.tsx), which starts this at once when the dock
 * opens, when voice is on or an order or call waits, and in the idle moment the carrier's code is warmed in
 * (contexts/RadioContext.tsx), so a move's three-second Undo never waits on it; until it lands the dock draws its bar alone.
 */
const dockCode = () => import('./DockPanel');
export const DockPanelCode = preloadable(dockCode, { reload: true });
export const DockBodyCode = preloadable(() => dockCode().then((m) => ({ default: m.DockBody })), { reload: true });

/** Start the dock's body. Silent, as every preload is. */
export const preloadDock = (): void => { void DockPanelCode.preload(); void DockBodyCode.preload(); };

/** The dock's body, here: what the idle moment, voice on or an open dock leaves behind (the screen suites start from it). */
export const preloadDockCode = async (): Promise<void> => { await Promise.all([DockPanelCode.preload(), DockBodyCode.preload()]); };
