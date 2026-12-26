import React, { createContext, use, useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from './AuthContext';
import { useData } from './DataContext';
import { isClientTier } from '../lib/clientTier';
import { moduleOn } from '../lib/modules';
import { liveWorkAsks, liveWorkFacts, type LiveWorkAnswer } from '../lib/marketplaceLiveWork';
import type { ViewGateContext } from '../lib/navManifest';

type Facts = NonNullable<ViewGateContext['marketplace']>;

const MarketplaceLiveWorkContext = createContext<Facts | null>(null);
/** Reads the live work again now (the shell's Try again once a read failed); null outside the provider. */
const MarketplaceLiveWorkRetryContext = createContext<(() => void) | null>(null);

const READING: Facts = { liveContracts: null, waitingReports: null, myReports: null, reading: true };

/** How often a returning window may read again (focus), so flipping between tabs never floods the server. */
const FOCUS_GAP_MS = 30_000;

/**
 * The live Marketplace work a viewer still has while the module is off for them, read only then (lib/marketplaceLiveWork.ts:
 * their contracts under way, the org's for a seller for the org, the desk's waiting reports; each a read the server keeps open
 * while off). useViewGateContext hands the facts to the navigation, which keeps My contracts and Reports only while that work
 * remains, so a party still reaches a live contract the server keeps open. Read again when the switch, the viewer or their
 * permissions move, and when the window comes back (at most every 30 seconds). Nothing is read while the Marketplace is on.
 * Outside this provider (a test, a page without it) the facts are null: nothing is offered. A read that fails says so
 * (`failed`): a viewer already on the Marketplace is held there and offered Try again, which reads again at once (the facts
 * say `reading` until it answers).
 */
export function MarketplaceLiveWorkProvider({ children }: { children: React.ReactNode }) {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta, rpcAction } = useData();
    const isClient = isClientTier(currentUser, orgMeta);
    const features = orgMeta?.features as Record<string, { enabled?: boolean; client_visible?: boolean } | undefined> | undefined;
    const off = !(moduleOn(features, 'marketplace') && (!isClient || features?.marketplace?.client_visible !== false));
    const asks = useMemo(
        () => (currentUser ? liveWorkAsks({ off, isClient, has: hasPermission }) : []),
        [currentUser, off, isClient, hasPermission],
    );
    const askKey = `${currentUser?.id ?? ''}|${asks.map((a) => JSON.stringify(a.payload)).join(',')}`;
    const [focusTick, setFocusTick] = useState(0);
    useEffect(() => {
        if (asks.length === 0) return undefined;
        let last = Date.now();
        const onFocus = () => {
            if (Date.now() - last < FOCUS_GAP_MS) return;
            last = Date.now();
            setFocusTick((t) => t + 1);
        };
        window.addEventListener('focus', onFocus);
        return () => window.removeEventListener('focus', onFocus);
    }, [askKey, asks.length]);

    const [retryTick, setRetryTick] = useState(0);
    const retry = useCallback(() => setRetryTick((t) => t + 1), []);
    // A retry is a new read (the facts say reading until it answers); a returning window keeps the facts it has meanwhile.
    const readKey = `${askKey}#${retryTick}`;

    const [got, setGot] = useState<{ key: string; facts: Facts } | null>(null);
    useEffect(() => {
        if (asks.length === 0) return undefined;
        let gone = false;
        Promise.all(asks.map((ask) => Promise.resolve(rpcAction(ask.action, ask.payload)).then(
            (raw: unknown): LiveWorkAnswer => ({ ask, raw: raw ?? null }),
            (): LiveWorkAnswer => ({ ask, raw: null }),
        ))).then((answers) => { if (!gone) setGot({ key: readKey, facts: liveWorkFacts(answers) }); });
        return () => { gone = true; };
        // readKey carries the asks and a retry; focusTick reads again.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [readKey, focusTick, rpcAction]);

    // While the reads are out the facts say so (`reading`), so a viewer a notice's link brought here is not sent home first.
    const facts: Facts | null = asks.length === 0 ? null : got?.key === readKey ? got.facts : READING;
    return (
        <MarketplaceLiveWorkRetryContext value={retry}>
            <MarketplaceLiveWorkContext value={facts}>{children}</MarketplaceLiveWorkContext>
        </MarketplaceLiveWorkRetryContext>
    );
}

/** The facts while the Marketplace is off for the viewer; null while it is on, not yet read, or outside the provider. */
export function useMarketplaceLiveWork(): Facts | null {
    return use(MarketplaceLiveWorkContext);
}

/** Read the live work again (Try again); null outside the provider. */
export function useMarketplaceLiveWorkRetry(): (() => void) | null {
    return use(MarketplaceLiveWorkRetryContext);
}
