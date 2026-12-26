import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import KitPreview from '../components/shared/ui/surface/KitPreview';
import { SLOT_ORDER } from '../lib/platformNotices';

// The dev-only kit page's specimen: "One slot, seven shapes" and the three voice marks, drawn from the REAL kit
// components on the showcase's pinned clock. The slot specimen is the six tenant kinds in slot order; billing is drawn
// apart (it is the portal's, never the slot's).

describe('KitPreview — the notices specimen', () => {
    it('the slot shows the six tenant kinds in SLOT_ORDER as full-width strips, each with the MYRSI mark; billing sits apart', () => {
        render(<KitPreview />);
        const slot = screen.getByRole('region', { name: 'Notices from MyRSI (example)' });
        const bands = Array.from(slot.querySelectorAll('[data-platform-notice]'));
        expect(bands.map((b) => b.getAttribute('data-platform-notice'))).toEqual([...SLOT_ORDER]);
        for (const b of bands) {
            expect(b.querySelector('[data-voice="platform"]')).not.toBeNull();
            expect(b.className).not.toContain('rounded');
        }
        const billing = document.querySelectorAll('[data-platform-notice="billing"]');
        expect(billing).toHaveLength(1);
        expect(slot.contains(billing[0])).toBe(false);
        // The kicker reads the pinned clock in UTC.
        expect(within(slot).getByText(/LIVE SINCE 19:40/)).toBeInTheDocument();
        expect(within(slot).getByText(/SUN 03:00–03:40 YOUR TIME/)).toBeInTheDocument();
        expect(within(slot).getByText(/LASTED 2H 14M/)).toBeInTheDocument();
    });

    it('the three voice marks, in both sizes', () => {
        render(<KitPreview />);
        const heading = screen.getByRole('heading', { name: /^Voices/ });
        const section = heading.closest('section') as HTMLElement;
        for (const voice of ['org', 'platform', 'build']) {
            expect(section.querySelectorAll(`[data-voice="${voice}"]`).length).toBeGreaterThanOrEqual(2);
        }
    });
});
