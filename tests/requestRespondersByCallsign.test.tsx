import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import React from 'react';
import type { HydratedServiceRequest, User } from '../types';
import RespondersByCallsign from '../components/views/operations/requests/RespondersByCallsign';

// =============================================================================
// The request detail's responders by callsign
// =============================================================================
// Where a crew was tasked, its responders sit under its callsign ("Rescue 1 · 3 crew"), the rest after them. Drawn from
// `responderElements` alone: a Client's projection carries none (projectRequestForViewer), so nothing is drawn from
// absent data, and a solo's tasking (no callsign) groups nothing either.

const member = (id: number, name: string): User => ({ id, name, avatarUrl: `/${id}.png`, rsiHandle: name.toLowerCase(), permissions: [] } as unknown as User);
const DEE = member(4, 'Dee');
const FIN = member(6, 'Fin');
const GUS = member(7, 'Gus');
const ANN = member(1, 'Ann');

const req = (over: Partial<HydratedServiceRequest>): HydratedServiceRequest => ({
    id: 'SR-ABC123', status: 'In-Progress', assignedMembers: [DEE, FIN, GUS, ANN], assignedMemberIds: [4, 6, 7, 1],
    ...over,
} as unknown as HydratedServiceRequest);

const crewOf = (callsign: string, ids: number[], elementId = 'e-crew') => ids.map(userId => ({ userId, elementId, callsign }));

afterEach(cleanup);

describe('the responders by callsign', () => {
    it('groups a tasked crew under its callsign, then the rest', () => {
        render(<RespondersByCallsign request={req({ responderElements: [...crewOf('Rescue 1', [4, 6, 7]), { userId: 1, elementId: 'e-ann', callsign: null }] })} />);
        const group = screen.getByRole('region', { name: 'Rescue 1' });
        expect(within(group).getByRole('heading')).toHaveTextContent('Rescue 1 · 3 crew');
        expect(within(group).getAllByRole('listitem').map(li => li.textContent)).toEqual(['Dee', 'Fin', 'Gus']);
        const rest = screen.getByTestId('responders-uncrewed');
        expect(within(rest).getAllByRole('listitem').map(li => li.textContent)).toEqual(['Ann']);
        // The callsign is free text that may name a person: it carries the capture marking.
        expect(within(group).getByRole('heading')).toHaveAttribute('data-capture', 'classified');
    });

    it('two crews on one request each get their own group', () => {
        render(<RespondersByCallsign request={req({ responderElements: [...crewOf('Rescue 1', [4, 6]), ...crewOf('Salvage 2', [7], 'e-two')] })} />);
        expect(screen.getByRole('region', { name: 'Rescue 1' })).toHaveTextContent('Rescue 1 · 2 crew');
        expect(screen.getByRole('region', { name: 'Salvage 2' })).toHaveTextContent('Salvage 2 · 1 crew');
    });

    it('a Client\'s projection carries no responderElements: nothing is drawn', () => {
        const { container } = render(<RespondersByCallsign request={req({})} />);
        expect(container).toBeEmptyDOMElement();
    });

    it('a solo\'s tasking has no callsign: nothing is grouped, nothing is drawn', () => {
        const { container } = render(<RespondersByCallsign request={req({ responderElements: [{ userId: 1, elementId: 'e-ann', callsign: null }] })} />);
        expect(container).toBeEmptyDOMElement();
    });

    it('a callsign for somebody no longer on the crew draws nothing for them', () => {
        const { container } = render(<RespondersByCallsign request={req({ assignedMembers: [ANN], assignedMemberIds: [1], responderElements: crewOf('Rescue 1', [4]) })} />);
        expect(container).toBeEmptyDOMElement();
    });
});
