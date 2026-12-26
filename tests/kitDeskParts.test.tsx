import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import AgeingBars from '../components/shared/ui/surface/AgeingBars';
import BeforeAfter from '../components/shared/ui/surface/BeforeAfter';

// =============================================================================
// The two kit parts the desk's rail added; how old the waiting work is, and a figure now and once something is done.
// =============================================================================

afterEach(cleanup);

describe('AgeingBars', () => {
    it('draws every bucket with its count, a bar only where there is work, and the bars as decoration', () => {
        const { container } = render(
            <AgeingBars buckets={[
                { key: 'day', label: '< 24h', count: 2, tone: 'ok' },
                { key: 'week', label: '3–7d', count: 0, tone: 'warn' },
                { key: 'old', label: '> 7d', count: 4, tone: 'risk' },
            ]} />,
        );
        const rows = container.querySelectorAll('[data-ageing]');
        expect([...rows].map((r) => r.textContent)).toEqual(['< 24h2', '3–7d0', '> 7d4']);
        expect(rows[1].querySelector('.sf-dial-x')).toBeNull();
        const full = rows[2].querySelector('.sf-dial-x') as HTMLElement;
        expect(full.style.width).toBe('100%');
        expect(full.className).toContain('bg-risk');
        expect((rows[0].querySelector('.sf-dial-x') as HTMLElement).style.width).toBe('50%');
        expect(rows[0].querySelector('[aria-hidden="true"]')).not.toBeNull();
    });
});

describe('BeforeAfter', () => {
    it('reads a move once, in words, with the after figure in its direction\'s hue', () => {
        const { container } = render(<BeforeAfter label="Held" before={9_240_000} after={10_742_000} />);
        expect(screen.getByText('Held, 9,240,000 to 10,742,000 aUEC')).toHaveClass('sr-only');
        expect(container.querySelector('[data-after] [aria-hidden="true"]')?.className).toContain('text-ok');
    });

    it('a figure that does not move says it stays and draws one figure', () => {
        const { container } = render(<BeforeAfter label="Available" before={7_412_500} after={7_412_500} />);
        expect(screen.getByText('Available stays 7,412,500 aUEC')).toBeInTheDocument();
        expect(container.querySelectorAll('[data-money]')).toHaveLength(1);
        expect(container).toHaveTextContent('stays');
    });
});
