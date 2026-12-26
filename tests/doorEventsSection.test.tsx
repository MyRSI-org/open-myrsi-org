// v16 Events EB: the door's Events section. The server decides which open days a stranger reads (lib/db/eventsPublic.ts: the
// switch on, never a unit's, upcoming, Operations on) and sends exactly title, start and place. The door draws exactly what
// the read sent, keeps nothing else a row carries, and draws no section when it sent none.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, screen, within } from '@testing-library/react';

const DoorShell = (await import('../components/public/DoorShell')).default;
const { normalizeDoorPayload } = await import('../components/public/doorCopy');

const payload = (over: Record<string, unknown> = {}) => normalizeDoorPayload({
    enabled: true, org: { name: 'Lyra Rescue', iconUrl: '' }, purpose: 'presence', modules: { stats: false, testimonials: false, services: false, links: false },
    ...over,
})!;

const OPEN_DAY = { title: 'Open day at Lorville', startsAt: '2026-11-21T14:00:00.000Z', placeLabel: 'Lorville, Hurston' };
const RACE = { title: 'Murray Cup heat', startsAt: '2026-11-28T19:30:00.000Z', placeLabel: null };

beforeEach(() => { cleanup(); });

describe('the door draws exactly what the read sends', () => {
    it('one row per event sent, in the order sent: its title, its time and its place', () => {
        render(<DoorShell payload={payload({ events: [OPEN_DAY, RACE] })} onSignIn={vi.fn()} />);
        const card = screen.getByRole('region', { name: 'Events' });
        const rows = within(card).getAllByTestId('door-event');
        expect(rows).toHaveLength(2);
        expect(rows[0]).toHaveTextContent('Open day at Lorville');
        expect(rows[0]).toHaveTextContent('Lorville, Hurston');
        expect(rows[0].querySelector('time')).toHaveAttribute('dateTime', OPEN_DAY.startsAt);
        expect(rows[1]).toHaveTextContent('Murray Cup heat');
        expect(rows[1].textContent).not.toContain(' · ');
        // The band offers the section as an anchor.
        expect(within(screen.getByTestId('door-anchors')).getByRole('link', { name: 'Events' })).toHaveAttribute('href', '#events');
    });

    it('only the three keys are kept: anything else a row carries is never drawn', () => {
        const p = payload({ events: [{ ...OPEN_DAY, id: 'aaaaaaaa-0000-4000-8000-000000000001', postedBy: 'Rhea Voss', audience: 'unit', going: 937 }] });
        expect(p.events).toEqual([OPEN_DAY]);
        render(<DoorShell payload={p} onSignIn={vi.fn()} />);
        const card = screen.getByRole('region', { name: 'Events' });
        for (const leak of ['Rhea Voss', 'aaaaaaaa', '937', 'unit']) expect(card.textContent).not.toContain(leak);
    });

    it('a row without a title or a real start is not drawn', () => {
        const p = payload({ events: [OPEN_DAY, { title: '', startsAt: OPEN_DAY.startsAt }, { title: 'x', startsAt: 'soon' }, null, 'Open day'] });
        expect(p.events).toEqual([OPEN_DAY]);
    });
});

describe('none sent, no section', () => {
    it('an empty list draws no Events section and no anchor', () => {
        render(<DoorShell payload={payload({ events: [] })} onSignIn={vi.fn()} />);
        expect(screen.queryByRole('region', { name: 'Events' })).toBeNull();
        expect(screen.queryByTestId('door-events')).toBeNull();
        expect(screen.queryByRole('link', { name: 'Events' })).toBeNull();
    });

    it('no key (an older server, or the off projection) draws none', () => {
        render(<DoorShell payload={payload()} onSignIn={vi.fn()} />);
        expect(screen.queryByTestId('door-events')).toBeNull();
    });

    it('the off door draws none, even if a payload carried rows', () => {
        const p = payload({ events: [OPEN_DAY] });
        render(<DoorShell payload={{ ...p, enabled: false }} onSignIn={vi.fn()} />);
        expect(screen.queryByTestId('door-events')).toBeNull();
        // And the normaliser keeps none for an off projection.
        expect(normalizeDoorPayload({ enabled: false, org: { name: 'J', iconUrl: '' }, events: [OPEN_DAY] })?.events).toBeUndefined();
    });
});
