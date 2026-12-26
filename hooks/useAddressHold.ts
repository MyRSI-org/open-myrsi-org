import { useCallback, useRef, useState, type RefObject } from 'react';
import { peekBootAddress } from '../lib/addressable';
import { HOME_VIEW, bootAddressView, mayFollowAddress } from '../lib/bootAddress';
import type { ViewGateContext } from '../lib/viewGates';

/**
 * The hold on Home while the boot address is followed (a push tap, a shared link, a reload on a record). `heldView` is the view
 * the address names, where this viewer may open it, while Home is held back for it: the shell draws its frame and a loading mark, and Home is never mounted, so
 * none of its reads are sent. Null once the address has settled (AddressableRecords says, or its own limit does), or as soon as
 * anything but Home is on screen: the address's own page, or whatever the member pressed meanwhile. Released once, for good.
 * `declineAddress`: the member pressed something in the shell (Home itself included, which no change of view says, and after the
 * hold's own limit): the hold ends, and an address still out lands nowhere.
 * `selfId`: the member, once the boot has answered and the shell is drawn (null before). A sign-in has its member earlier than
 * that, and judged by a gate without the org's modules and roles its address would never be held for.
 */
export interface AddressHold {
    heldView: string | null;
    settleAddress: () => void;
    declineAddress: () => void;
    declined: RefObject<boolean>;
}

export function useAddressHold(selfId: number | null, activeView: string, gate: ViewGateContext): AddressHold {
    // Read in the render that first draws the shell, before AddressableRecords takes the stash and rewrites the bar.
    const [named, setNamed] = useState<string | null | undefined>(undefined);
    const [over, setOver] = useState(false);
    let target = named;
    if (target === undefined && selfId !== null) {
        const address = peekBootAddress();
        const view = bootAddressView(address, selfId);
        target = view !== null && mayFollowAddress(view, address, gate) ? view : null;
        setNamed(target);
    }
    const moved = target !== undefined && activeView !== HOME_VIEW;
    if (moved && !over) setOver(true);
    const declined = useRef(false);
    const settleAddress = useCallback(() => setOver(true), []);
    const declineAddress = useCallback(() => {
        declined.current = true;
        setOver(true);
    }, []);
    return { heldView: target && !over && !moved ? target : null, settleAddress, declineAddress, declined };
}

/**
 * The shell's own navigation press (the sidebar, the header): any press declines a boot address still out, Home included and
 * after the hold's limit, then goes. Once the address has landed nothing reads the decline.
 */
export function useShellNavigate(declineAddress: () => void, setActiveView: (view: string) => void): (view: string) => void {
    return useCallback((next: string) => {
        declineAddress();
        setActiveView(next);
    }, [declineAddress, setActiveView]);
}
