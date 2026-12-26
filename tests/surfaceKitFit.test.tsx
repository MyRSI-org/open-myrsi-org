import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import Panel from '../components/shared/ui/surface/Panel';
import Banner from '../components/shared/ui/surface/Banner';

// WHY THIS FILE EXISTS
// --------------------
// Two shared primitives clipped content that their consumers had no way to rescue, because
// the card sets `overflow-hidden` for its rounded corners: whatever escapes a row inside it
// is gone, not scrollable. Both were one missing class in the kit, and both were reachable
// from real data rather than a contrived case — three buttons in an org card's footer on a
// 390px phone, and a recipient email in the transfer-pending banner.

const tokens = (el: HTMLElement) => el.className.split(/\s+/);

describe('the kit does not clip what its consumers put in it', () => {
    it("Panel's footer row wraps — three nowrap buttons do not fit a phone line", () => {
        render(
            <Panel footer={<><button type="button">Open login page</button><button type="button">Manage</button><button type="button">Fix payment</button></>}>
                body
            </Panel>,
        );
        const footerRow = screen.getByText('Open login page').parentElement as HTMLElement;
        expect(tokens(footerRow)).toContain('flex-wrap');
        // The card clips, which is why the row has to wrap rather than overflow.
        const card = footerRow.parentElement as HTMLElement;
        expect(tokens(card)).toContain('overflow-hidden');
    });

    it("Banner's body breaks long unbroken tokens instead of running past its box", () => {
        render(<Banner title="Transfer pending">Awaiting acceptance from a-very-long-recipient-address@example.test.</Banner>);
        const body = screen.getByText('Transfer pending').parentElement as HTMLElement;
        expect(tokens(body)).toContain('break-words');
    });
});
