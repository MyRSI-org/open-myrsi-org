import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import React from 'react';

// Operations' Events tab is a module page on the 1480 cap and the house gutter, under the same header as the board (the board's
// lanes are full bleed and keep their own frame).

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => false }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ opsTab: null, openOperations: vi.fn(), setActiveView: vi.fn() }) }));
vi.mock('../hooks/useTabModule', () => ({ useTabModule: () => ({ sections: [], here: 'events' }) }));
vi.mock('../components/shared/nav/TabModuleNav', () => ({ TabModuleHeader: () => <header data-testid="tab-header" /> }));
vi.mock('../components/views/operations/centre/OperationsCentre', () => ({ default: () => <div data-testid="centre" /> }));
vi.mock('../components/views/events/EventsTab', () => ({ default: () => <div data-testid="events-tab" /> }));
vi.mock('../components/views/events/PatchDayCard', () => ({ default: () => <div data-testid="patch-day" /> }));

const OperationsModule = (await import('../components/views/events/OperationsModule')).default;

afterEach(() => cleanup());

describe('the Events tab frame', () => {
    it('sits on the 1480 cap on the house gutter', () => {
        const { getByTestId } = render(<OperationsModule tab="events" />);
        const body = getByTestId('events-tab').parentElement as HTMLElement;
        expect(body).toHaveAttribute('data-page-body', 'default');
        const classes = body.className.split(/\s+/);
        expect(classes).toEqual(expect.arrayContaining(['max-w-[1480px]', 'px-4', 'md:px-8']));
        expect(classes).not.toContain('md:px-[22px]');
        expect(getByTestId('patch-day').parentElement).toBe(body);
    });

    it('the board tab is not drawn inside a capped body', () => {
        const { getByTestId } = render(<OperationsModule tab="board" />);
        expect(getByTestId('centre').closest('[data-page-body]')).toBeNull();
    });
});
