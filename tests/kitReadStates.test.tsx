import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { ReadFailed, EmptyNote, Skeleton, SkeletonRows, readFailedWords } from '../components/shared/ui';

// =============================================================================
// The kit's three read states, one look and one set of words app-wide.
// =============================================================================

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('ReadFailed: a read that failed is said, never a confident empty', () => {
    it('names what could not be read in the kit\'s sentence, as one status', () => {
        render(<ReadFailed what="the treasury" />);
        const line = screen.getByRole('status');
        expect(line).toHaveTextContent("Couldn't read the treasury.");
        expect(readFailedWords('the treasury')).toBe("Couldn't read the treasury.");
        expect(readFailedWords()).toBe("Couldn't read this.");
        // No Try again where the read cannot be asked again.
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('takes the server\'s own words in place of the sentence', () => {
        render(<ReadFailed what="the Index" words="You can't open the Index." />);
        expect(screen.getByRole('status')).toHaveTextContent("You can't open the Index.");
        expect(screen.getByRole('status')).not.toHaveTextContent("Couldn't read");
    });

    it('Try again asks again; a promise holds it busy, so a second press asks nothing until it settles', async () => {
        let settle: () => void = () => undefined;
        const onRetry = vi.fn(() => new Promise<void>((resolve) => { settle = resolve; }));
        render(<ReadFailed what="your cases" onRetry={onRetry} />);
        const button = screen.getByRole('button', { name: 'Try again' });
        fireEvent.click(button);
        expect(onRetry).toHaveBeenCalledTimes(1);
        expect(button).toHaveAttribute('aria-busy', 'true');
        fireEvent.click(button);
        expect(onRetry).toHaveBeenCalledTimes(1);
        await act(async () => { settle(); });
        expect(button).not.toHaveAttribute('aria-busy');
        fireEvent.click(button);
        expect(onRetry).toHaveBeenCalledTimes(2);
    });

    it('a retry that fails again leaves Try again pressable', async () => {
        const onRetry = vi.fn(() => Promise.reject(new Error('no')));
        render(<ReadFailed what="the roster" onRetry={onRetry} />);
        const button = screen.getByRole('button', { name: 'Try again' });
        await act(async () => { fireEvent.click(button); });
        expect(button).not.toHaveAttribute('aria-busy');
        await act(async () => { fireEvent.click(button); });
        expect(onRetry).toHaveBeenCalledTimes(2);
    });

    it('a module\'s marker and test id land on the line itself, and the page density carries a second act', () => {
        const { container } = render(
            <ReadFailed density="page" what="the treasury" onRetry={() => undefined} data-testid="finances-unavailable" data-fin-unavailable="">
                <a href="#money">Open my money</a>
            </ReadFailed>,
        );
        const line = screen.getByTestId('finances-unavailable');
        expect(line).toHaveAttribute('role', 'status');
        expect(line).toHaveAttribute('data-read-failed', 'page');
        expect(container.querySelector('[data-fin-unavailable]')).toBe(line);
        expect(line).toContainElement(screen.getByRole('link', { name: 'Open my money' }));
    });
});

describe('EmptyNote: an answered read with nothing in it', () => {
    it('says the one sentence and its detail, and is no status and no warning', () => {
        const { container } = render(<EmptyNote icon="fa-inbox" words="No transfers yet" detail="A transfer you ask for appears here." action={<button type="button">Ask for one</button>} />);
        expect(screen.getByText('No transfers yet')).toBeInTheDocument();
        expect(screen.getByText('A transfer you ask for appears here.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Ask for one' })).toBeInTheDocument();
        expect(screen.queryByRole('status')).toBeNull();
        expect(container.querySelector('.text-warn')).toBeNull();
        expect(container.querySelector('[data-empty-note="block"]')).not.toBeNull();
    });

    it('the line density draws neither glyph nor detail', () => {
        const { container } = render(<EmptyNote density="line" icon="fa-inbox" words="Nothing waiting" detail="never drawn" />);
        expect(screen.getByText('Nothing waiting')).toBeInTheDocument();
        expect(screen.queryByText('never drawn')).toBeNull();
        expect(container.querySelector('i')).toBeNull();
    });
});

describe('SkeletonRows: the wait, named once', () => {
    it('with a label it is the one status, its bars inside it', () => {
        render(<SkeletonRows rows={4} label="Loading the vacancies" ragged />);
        const wait = screen.getByRole('status', { name: 'Loading the vacancies' });
        expect(wait).toHaveAttribute('aria-busy', 'true');
        const bars = wait.querySelectorAll('[data-skeleton]');
        expect(bars).toHaveLength(4);
        expect(bars[0]).toHaveClass('w-2/3');
        expect(bars[1]).toHaveClass('w-1/2');
        expect(bars[3]).toHaveClass('w-2/3');
    });

    it('a data-testid or data-* lands on the rows, named or not, so a line that became a skeleton keeps its hook', () => {
        render(<><SkeletonRows rows={2} label="Reading the log" data-testid="log-reading" data-log-wait="" /><SkeletonRows rows={1} data-testid="decor" /></>);
        const wait = screen.getByRole('status', { name: 'Reading the log' });
        expect(wait).toHaveAttribute('data-testid', 'log-reading');
        expect(wait).toHaveAttribute('data-log-wait', '');
        expect(screen.getByTestId('decor')).toHaveAttribute('aria-hidden', 'true');
    });

    it('without one it is decoration, hidden from a screen reader', () => {
        const { container } = render(<SkeletonRows rows={2} />);
        expect(screen.queryByRole('status')).toBeNull();
        expect(container.querySelector('[data-skeleton-rows]')).toHaveAttribute('aria-hidden', 'true');
    });

    it('a bar takes the kit radius unless the caller gives its own, so the two never race in the stylesheet', () => {
        const { container } = render(<><Skeleton className="h-3" /><Skeleton className="size-[92px] rounded-[22%]" /></>);
        const [plain, own] = Array.from(container.querySelectorAll('[data-skeleton]'));
        expect(plain).toHaveClass('rounded-[4px]');
        expect(own).toHaveClass('rounded-[22%]');
        expect(own).not.toHaveClass('rounded-[4px]');
    });

    it('a short wait draws nothing', () => {
        vi.useFakeTimers();
        const { container } = render(<SkeletonRows rows={2} label="Loading" delay={200} />);
        expect(container.querySelector('[data-skeleton-rows]')).toBeNull();
        act(() => { vi.advanceTimersByTime(200); });
        expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    });
});
