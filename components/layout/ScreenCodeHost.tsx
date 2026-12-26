import { useEffect, useState } from 'react';
import { useViewGateContext } from '../../hooks/useJumpTo';
import { visibleNav, visibleNavItems } from '../../lib/navManifest';
import { setClientApp, startIdlePreload } from '../../lib/screenPreload';

/** The signed-in shell's half of lib/screenPreload.ts: which app's screens this viewer's are, and the idle pass over their own nav. */
export default function ScreenCodeHost({ activeView }: { activeView: string }) {
    const gate = useViewGateContext();
    const { isClient } = gate;
    useEffect(() => { setClientApp(isClient); }, [isClient]);
    // Once, over the nav as the shell came up: the pinned rows, the groups in their order, then the foot row.
    const [boot] = useState(() => {
        const nav = visibleNav(gate);
        return { views: visibleNavItems(nav).map((i) => i.view), onScreen: activeView };
    });
    useEffect(() => startIdlePreload(boot.views, boot.onScreen), [boot]);
    return null;
}
