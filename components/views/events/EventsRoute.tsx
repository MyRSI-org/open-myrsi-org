import React from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useNavigation } from '../../../contexts/NavigationContext';
import OperationsModule from './OperationsModule';
import EventCreate from './EventCreate';
import EventPage from './EventPage';

/**
 * v16 Events EB: what DashboardApp draws for Operations and its two event views, in one place so the screens' tests drive the
 * same routing the app does. `event-new` is behind operations:create (a viewer without it lands on the Events tab, which offers
 * no New event either); `event-detail` is keyed on its event, so another event is a new page and the same one never remounts.
 * All three ride the Operations gate (lib/navManifest.ts): a Client and Operations off never reach here.
 */
export default function EventsRoute({ view }: { view: string }) {
    const { hasPermission } = useAuth();
    const { selectedEventId } = useNavigation();
    if (view === 'event-new') return hasPermission('operations:create') ? <EventCreate /> : <OperationsModule tab="events" />;
    if (view === 'event-detail') return selectedEventId ? <EventPage key={selectedEventId} eventId={selectedEventId} /> : <OperationsModule tab="events" />;
    return <OperationsModule />;
}
