import { useCallback } from 'react';
import { useNavActions } from '../../contexts/useNavActions';
import { useAuth } from '../../contexts/AuthContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useViewGateContext } from '../../hooks/useJumpTo';
import { useOpenNotificationLink } from '../../hooks/useOpenNotificationLink';
import { consoleAddressPage } from '../../lib/navManifest';
import { parseAddress } from '../../lib/addressable';
import { linkOpens } from '../../lib/changelog/readerFacts';
import type { HelpAnswer, HelpAnswerLink } from '../../lib/help/answers';

/**
 * An answer's button, shared by the hub and the panel. Drawn only where the viewer can open it (`linkOpens`; the radio only
 * where a voice server is set up), opened through the app's own opener (a console page through `openConsole`).
 */
export function useHelpLinks(): { linkFor: (a: HelpAnswer) => HelpAnswerLink | null; openLink: (to: string) => void } {
    const nav = useNavActions();
    const { currentUser } = useAuth();
    const { radioConfig, starCommsConfig } = useConfig();
    const gate = useViewGateContext();
    const openNotice = useOpenNotificationLink();
    const selfId = currentUser?.id ?? null;
    // The radio is a link only where the header draws it: a voice server set up (LiveKit or Star Comms).
    const voiceReady = radioConfig?.configured === true || starCommsConfig?.configured === true;

    const openLink = useCallback((to: string) => {
        if (to.startsWith('?')) {
            const address = parseAddress(to);
            if (address.view === 'admin' && address.page !== undefined) {
                const page = consoleAddressPage(address.page, address.pageFallbacks, gate);
                if (page !== null) nav.openConsole(page, address.item ?? null, address.recordTab ?? 'record');
                return;
            }
        }
        openNotice(to);
    }, [gate, nav, openNotice]);

    const linkFor = useCallback((a: HelpAnswer): HelpAnswerLink | null => {
        const link = gate.isClient && a.clientLink ? a.clientLink : a.link;
        if (link.to === 'radio' && !voiceReady) return null;
        return linkOpens(link, gate, selfId) ? link : null;
    }, [gate, selfId, voiceReady]);

    return { linkFor, openLink };
}
