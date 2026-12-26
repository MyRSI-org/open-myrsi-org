import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent  } from '@testing-library/react';
vi.mock('../services/apiService', () => ({ default: { portalRpc: async () => null, rpc: async () => null } }));
const roster = vi.hoisted(() => ({ meta: null as { saturated: boolean } | null }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ rosterState: 'loaded', refreshRoster: async () => {}, usersMeta: roster.meta }) }));
const { default: MemberPickEmpty } = await import('../components/shared/MemberPickEmpty');

afterEach(cleanup);

describe('an Academy member picker over a cut roster window', () => {
    it('says only that nobody listed matches when the roster was cut (usersMeta.saturated)', () => {
        roster.meta = { saturated: true };
        render(<MemberPickEmpty testId="none" />);
        expect(screen.getByTestId('none').textContent).toBe('Nobody listed here matches.');
    });

    it('a whole roster with no match: Nobody matches.', () => {
        roster.meta = { saturated: false };
        render(<MemberPickEmpty testId="none" />);
        expect(screen.getByTestId('none').textContent).toBe('Nobody matches.');
    });
});

const { default: ModelessSheet } = await import('../components/shared/ui/surface/ModelessSheet');

describe('a modeless sheet (Help here at narrow width) and Escape', () => {
    it('Escape on the page beneath is the page’s; Escape inside the sheet closes it', () => {
        const onClose = vi.fn();
        render(<><button type="button">On the page</button><ModelessSheet onClose={onClose} title="Help here"><button type="button">In the sheet</button></ModelessSheet></>);
        screen.getByRole('button', { name: 'On the page' }).focus();
        fireEvent.keyDown(screen.getByRole('button', { name: 'On the page' }), { key: 'Escape' });
        expect(onClose).not.toHaveBeenCalled();
        fireEvent.keyDown(screen.getByRole('button', { name: 'In the sheet' }), { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('an Escape a dialog inside the sheet already took is not the sheet’s', () => {
        const onClose = vi.fn();
        render(<ModelessSheet onClose={onClose} title="Help here"><button type="button">In the sheet</button></ModelessSheet>);
        const inside = screen.getByRole('button', { name: 'In the sheet' });
        inside.addEventListener('keydown', (e) => e.preventDefault());
        fireEvent.keyDown(inside, { key: 'Escape' });
        expect(onClose).not.toHaveBeenCalled();
    });
});
