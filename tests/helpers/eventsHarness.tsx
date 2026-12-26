import React, { useEffect } from 'react';
import { NavigationProvider, useNavigation } from '../../contexts/NavigationContext';
import { EMPTY_MEMBER_CHIP_ROSTER, MemberChipRosterContext } from '../../components/shared/ui/surface/memberChipRoster';
import EventsRoute from '../../components/views/events/EventsRoute';
import { ChipLinksProvider } from '../../components/layout/ChipLinksProvider';
import type { User } from '../../types';

// v16 Events EB: the screens' router harness. The REAL NavigationProvider and the REAL EventsRoute (what DashboardApp draws for
// `operations`, `event-new` and `event-detail`), so a test drives the moves the app makes (a row opens its page, a post swaps the
// form for the new event's page, another event is another page) instead of mounting a screen on a fixed id.

const person = (id: number, name: string) => ({ id, name, organizationId: 'org-1' }) as unknown as User;
const ROSTER = { ...EMPTY_MEMBER_CHIP_ROSTER, byId: new Map<number, User>([[7, person(7, 'Rhea Voss')], [8, person(8, 'Kael Dorn')]]) };

/** What a test may do to the navigation, as the app does it. */
export interface NavHandle {
    view: () => string;
    eventId: () => string | null;
    openOperations: (tab: 'board' | 'events' | null) => void;
    viewEvent: (id: string) => void;
    setActiveView: (view: string) => void;
}

function Grip({ handleRef, start }: { handleRef: { current: NavHandle | null }; start: (nav: NavHandle) => void }) {
    const nav = useNavigation();
    const h: NavHandle = {
        view: () => nav.activeView,
        eventId: () => nav.selectedEventId,
        openOperations: (tab) => nav.openOperations(tab),
        viewEvent: (id) => nav.viewEvent(id),
        setActiveView: (v) => nav.setActiveView(v),
    };
    useEffect(() => { handleRef.current = h; });
    useEffect(() => { start(h); }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return null;
}

function Screen() {
    const { activeView } = useNavigation();
    if (activeView !== 'operations' && activeView !== 'event-new' && activeView !== 'event-detail') return <p data-testid="elsewhere">{activeView}</p>;
    return <EventsRoute view={activeView} />;
}

/** The app's routing around the Events screens, started where `start` moves it. */
export function EventsHarness({ handle, start }: { handle: { current: NavHandle | null }; start: (nav: NavHandle) => void }) {
    return (
        <NavigationProvider>
            {/* The shell's chip links, as DashboardApp gives every chip. */}
            <ChipLinksProvider>
                <MemberChipRosterContext value={ROSTER}>
                    <Grip handleRef={handle} start={start} />
                    <Screen />
                </MemberChipRosterContext>
            </ChipLinksProvider>
        </NavigationProvider>
    );
}
