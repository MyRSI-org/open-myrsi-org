import React from 'react';
import Banner from '../shared/ui/surface/Banner';
import { useOnline } from '../../hooks/useOnline';

export const OFFLINE_WORDS = "You're offline. Nothing was changed.";

/**
 * The shell's own strip in the top stack while the browser says it has no network. It names the state and promises nothing
 * more: an act tried meanwhile answers for itself. It goes when the browser is back online.
 */
export default function OfflineBanner() {
    const online = useOnline();
    if (online) return null;
    return (
        <Banner
            tone="warn"
            data-offline-banner=""
            className="rounded-none! px-4! py-2.5! md:px-6!"
            icon={<i className="fa-solid fa-wifi" />}
            title={OFFLINE_WORDS}
        />
    );
}
