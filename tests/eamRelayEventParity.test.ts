// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { EAM_RELAY_EVENT, REALTIME_RECONNECTED_EVENT } from '../contexts/DataCoreContext';
import { EAM_UPDATE_WINDOW_EVENT, RECONNECTED_WINDOW_EVENT } from '../components/views/broadcasts/eamModel';

// =============================================================================
// DataCoreContext (Lane D) turns the realtime `eam_update` signal and a socket reconnect into two
// window events; the composer's count (components/eam/ useEamReach.ts) and OPERATE › Broadcasts
// (BroadcastsView, Lane E) listen for them by name, from their own pure model file. If the names drift
// apart nothing fails loudly: the sender's count and the log simply stop re-reading on a new message or
// a reconnect. So the values are compared here.
// =============================================================================

describe('the window events the EAM screens listen for are the ones the realtime layer fires', () => {
    it('`eam_update` is relayed under the name the composer and Broadcasts listen for', () => {
        expect(EAM_UPDATE_WINDOW_EVENT).toBe(EAM_RELAY_EVENT);
    });

    it('a reconnect is announced under the name they listen for', () => {
        expect(RECONNECTED_WINDOW_EVENT).toBe(REALTIME_RECONNECTED_EVENT);
    });

    it('the two events are different events', () => {
        expect(EAM_RELAY_EVENT).not.toBe(REALTIME_RECONNECTED_EVENT);
    });
});
