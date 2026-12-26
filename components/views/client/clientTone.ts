import { ServiceRequestStatus } from '../../../types';
import type { StopsTone } from './ClientStops';

/**
 * The hue a request's own block wears on the client's pages (the live card on Home, the request page's head): COMING in
 * the info hue, a job done well ok, a job the crew could not finish warn, a stand-down quiet. Never the org accent: info is
 * a STATUS hue the design law keeps apart from it.
 */
export const standTone = (status: ServiceRequestStatus): StopsTone => {
    switch (status) {
        case ServiceRequestStatus.Success: return 'ok';
        case ServiceRequestStatus.Failed:
        case ServiceRequestStatus.GameError: return 'warn';
        case ServiceRequestStatus.Refused:
        case ServiceRequestStatus.Aborted:
        case ServiceRequestStatus.Cancelled: return 'mute';
        default: return 'info';
    }
};

export const STAND_DOT: Readonly<Record<StopsTone, string>> = { info: 'bg-info', ok: 'bg-ok', warn: 'bg-warn', mute: 'bg-dim' };

/** "REF-9F4D2E": the six characters after `SR-`, the reference a client quotes to the org. */
export const shortRef = (id: string): string => id.split('-')[1]?.toUpperCase() ?? id.slice(0, 8).toUpperCase();
