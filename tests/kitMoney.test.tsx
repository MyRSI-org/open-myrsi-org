import React, { useState } from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import Money from '../components/shared/ui/surface/Money';
import CommitBar from '../components/shared/ui/surface/CommitBar';
import CategoryBar from '../components/shared/ui/surface/CategoryBar';
import TrendComb from '../components/shared/ui/surface/TrendComb';
import SignedLine from '../components/shared/ui/surface/SignedLine';
import CopyValue from '../components/shared/ui/surface/CopyValue';
import ChoiceCard from '../components/shared/ui/surface/ChoiceCard';
import PageBar from '../components/shared/ui/surface/PageBar';
import OwedRow from '../components/shared/ui/surface/OwedRow';
import StatStrip from '../components/shared/ui/surface/StatStrip';
import { compactAuec, formatAuec, formatSignedAuec, parseAuecInput, wholePercents, MINUS } from '../lib/money';

// =============================================================================
// The money kit (Finances 1q); one way to print money, the committed hatch, a split, a run of periods, the signed
// line, a value to copy, a choice drawn as cards, a module page's bar, and the two kit edits.
// =============================================================================

afterEach(cleanup);

describe('lib/money', () => {
    it('writes whole aUEC, grouped, with a real minus and no sign on zero', () => {
        expect(formatAuec(9_240_000)).toBe('9,240,000');
        expect(formatAuec(-412_000)).toBe('412,000');
        expect(formatSignedAuec(840_000)).toBe('+840,000');
        expect(formatSignedAuec(-412_000)).toBe(`${MINUS}412,000`);
        expect(formatSignedAuec(0)).toBe('0');
        expect(formatAuec(Number.NaN)).toBeNull();
    });
    it('compacts for a legend only, never with a trailing .0', () => {
        expect(compactAuec(2_100_000)).toBe('2.1M');
        expect(compactAuec(1_000_000)).toBe('1M');
        expect(compactAuec(870_000)).toBe('870K');
        expect(compactAuec(950)).toBe('950');
    });
    it('splits percentages that always sum to 100', () => {
        expect(wholePercents([7_659_500, 1_580_500])).toEqual([83, 17]);
        expect(wholePercents([1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(100);
        expect(wholePercents([0, 0])).toEqual([0, 0]);
    });
    it('reads what a member typed as whole aUEC and refuses anything else', () => {
        expect(parseAuecInput('840,000')).toBe(840_000);
        expect(parseAuecInput(' 1 500 ')).toBe(1500);
        expect(parseAuecInput('12.5k')).toBeNull();
        expect(parseAuecInput('-5')).toBeNull();
    });
});

describe('Money', () => {
    it('says a movement three ways: arrow, sign and the word, and once in words for a reader', () => {
        render(<Money amount={-412_000} sign="flow" />);
        const m = document.querySelector('[data-money]') as HTMLElement;
        expect(m.dataset.flow).toBe('out');
        expect(m).toHaveTextContent(`${MINUS}412,000`);
        expect(m).toHaveTextContent('OUT');
        expect(m.querySelector('.fa-arrow-up')).not.toBeNull();
        expect(screen.getByText('minus 412,000 aUEC, out')).toHaveClass('sr-only');
    });
    it('draws four states: pending dimmed (the breathing bar on a figure of its own, never in a row), reversed struck', () => {
        const { rerender } = render(<Money amount={840_000} sign="signed" state="pending" />);
        expect(screen.getByText('plus 840,000 aUEC, pending')).toBeInTheDocument();
        // A row's pending figure carries no bar: the row's tint and its Pending word say it (no stray underline).
        expect(document.querySelector('[data-waiting-bar]')).toBeNull();
        rerender(<Money amount={840_000} sign="signed" state="pending" size="lg" />);
        expect(document.querySelector('[data-money-state="pending"] [data-waiting-bar] .sf-wait')).not.toBeNull();
        rerender(<Money amount={840_000} sign="signed" state="pending" waitingBar />);
        expect(document.querySelector('[data-waiting-bar]')).not.toBeNull();
        rerender(<Money amount={840_000} sign="signed" state="reversed" />);
        expect(document.querySelector('[data-money-state="reversed"] .line-through')).not.toBeNull();
        expect(document.querySelector('[data-waiting-bar]')).toBeNull();
    });
    it('a paired movement reads net 0, never a sign', () => {
        render(<Money amount={0} paired />);
        expect(document.querySelector('[data-money]')).toHaveTextContent('net 0');
        expect(document.querySelector('[data-money]')).toHaveTextContent('PAIRED');
    });
    it('renders nothing for a figure it was not given (unavailable is the caller\'s to say, never a zero)', () => {
        const { container } = render(<Money amount={Number.NaN} />);
        expect(container).toBeEmptyDOMElement();
    });
});

describe('CommitBar', () => {
    it('labels the split it draws, the promised part hatched', () => {
        render(<CommitBar free={7_659_500} promised={1_580_500} />);
        expect(document.querySelector('[data-commit-free]')).toHaveTextContent('Available 83%');
        expect(document.querySelector('[data-commit-promised]')).toHaveTextContent('Committed 17%');
        expect(document.querySelector('.sf-hatch-commit')).not.toBeNull();
    });
    it('more promised than held draws the whole bar hatched', () => {
        render(<CommitBar free={-200} promised={1000} />);
        expect(document.querySelector('[data-commit-free]')).toHaveTextContent('Available 0%');
        expect(document.querySelectorAll('.sf-dial-x')).toHaveLength(1);
    });
});

describe('CategoryBar', () => {
    it('ranks the parts in one hue, puts the unsorted part last and hatched, and names each exactly', () => {
        render(
            <CategoryBar
                caption="Money out"
                format={(v) => compactAuec(v) ?? ''}
                exact={(v) => `${formatAuec(v)} aUEC`}
                segments={[
                    { key: 'unsorted', label: 'Unsorted', value: 9_000_000, hatched: true },
                    { key: 'repairs', label: 'Repairs', value: 1_400_000 },
                    { key: 'payout', label: 'Payout', value: 2_100_000 },
                ]}
            />,
        );
        expect(screen.getByRole('group', { name: 'Money out' })).toBeInTheDocument();
        const parts = screen.getAllByRole('img');
        expect(parts.map((p) => p.getAttribute('data-segment'))).toEqual(['payout', 'repairs', 'unsorted']);
        expect(parts[0]).toHaveAccessibleName('Payout 2,100,000 aUEC');
        expect(parts[2].querySelector('.sf-hatch')).not.toBeNull();
        expect(parts[0].querySelector('.bg-accent')).not.toBeNull();
        expect(parts.every((p) => p.tabIndex === 0)).toBe(true);
    });
    it('a status tone replaces the ramp where the colour is the state', () => {
        render(<CategoryBar caption="Hulls" segments={[{ key: 'ok', label: 'Ready', value: 3, tone: 'ok' }]} />);
        expect(screen.getByRole('img').querySelector('.bg-ok')).not.toBeNull();
    });
});

describe('TrendComb', () => {
    it('one tooth per period, the current one in the accent, a loss below the line in the risk hue', () => {
        render(<TrendComb caption="Net per week" format={String} bars={[{ key: 'a', label: 'W1', value: 100 }, { key: 'b', label: 'W2', value: -50 }, { key: 'c', label: 'W3', value: 80 }]} />);
        const teeth = screen.getAllByRole('img');
        expect(teeth).toHaveLength(3);
        expect(teeth[2]).toHaveAttribute('data-current');
        expect(teeth[2].querySelector('.bg-accent')).not.toBeNull();
        expect(teeth[1].querySelector('[data-below]')).toHaveClass('bg-risk/45');
        expect(teeth[1]).toHaveAccessibleName('W2: -50');
    });
});

describe('SignedLine', () => {
    it('is a fixed format: verb, name, when', () => {
        render(<SignedLine name="Cdr Vale" when="14 Sep 2026 21:40" />);
        expect(document.querySelector('[data-signed-line]')).toHaveTextContent('Stated by Cdr Vale · 14 Sep 2026 21:40');
        expect(document.querySelector('[data-signed-line]')).toHaveClass('font-serif');
    });
});

describe('CopyValue', () => {
    it('copies the value and says so', async () => {
        const writeText = vi.fn(async () => undefined);
        Object.assign(navigator, { clipboard: { writeText } });
        render(<CopyValue label="Reference" value="LYRA-8F2KQ" tone="accent" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy reference' })); });
        expect(writeText).toHaveBeenCalledWith('LYRA-8F2KQ');
        expect(screen.getByRole('button', { name: 'Reference copied' })).toHaveTextContent('Copied');
    });
    it('a refused clipboard says to select it by hand, never claims a copy', async () => {
        Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => { throw new Error('no'); }) } });
        const exec = document.execCommand;
        document.execCommand = (() => false) as typeof document.execCommand;
        render(<CopyValue label="To" value="LYRAR_BANK" />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy to' })); });
        expect(screen.getByRole('button')).toHaveTextContent('Not copied');
        document.execCommand = exec;
    });
});

describe('ChoiceCard', () => {
    function Harness({ variant }: { variant: 'card' | 'chip' }) {
        const [v, setV] = useState<string | null>(null);
        return (
            <ChoiceCard name="t" legend="Who sees the money?" variant={variant} value={v} onChange={setV}
                options={[{ value: 'open', title: 'Open books', sentence: 'Every member reads it.', consequence: '412 members.', badge: 'Today' }, { value: 'officers', title: 'Officers only' }]} />
        );
    }
    it('is a native radio group: the legend names it, a pick checks one and marks its card', () => {
        render(<Harness variant="card" />);
        expect(screen.getByRole('group', { name: 'Who sees the money?' })).toBeInTheDocument();
        const radios = screen.getAllByRole('radio');
        expect(radios).toHaveLength(2);
        fireEvent.click(screen.getByText('Officers only'));
        expect(radios[1]).toBeChecked();
        expect(document.querySelector('[data-choice="officers"]')).toHaveAttribute('data-checked');
        expect(document.querySelector('[data-choice="open"]')).not.toHaveAttribute('data-checked');
        expect(screen.getByText('412 members.')).toBeInTheDocument();
    });
    it('draws the same group as chips', () => {
        render(<Harness variant="chip" />);
        expect(document.querySelector('[data-choice-card="chip"]')).not.toBeNull();
        fireEvent.click(screen.getByText('Open books'));
        expect(screen.getAllByRole('radio')[0]).toBeChecked();
    });
});

describe('PageBar', () => {
    it('earlier crumbs go back when given a way; the last is where you are', () => {
        const back = vi.fn();
        render(<PageBar icon="fa-vault" crumbs={[{ label: 'Treasury', onClick: back }, { label: 'Committed' }]} meta="Append-only" actions={<button type="button">Export</button>} />);
        fireEvent.click(screen.getByRole('button', { name: 'Treasury' }));
        expect(back).toHaveBeenCalled();
        expect(screen.getByText('Committed')).toHaveAttribute('aria-current', 'page');
        expect(screen.getByText('Append-only')).toBeInTheDocument();
    });
});

describe('kit edits', () => {
    it('OwedRow: a counted rail tile reads its count and an arrow CTA keeps its word for a reader', () => {
        render(<OwedRow kind="action" variant="rail" at="2026-09-12T12:00:00Z" title="Deposits to confirm" tile={{ icon: 'fa-inbox', tone: 'accent', count: 5 }} onOpen={() => undefined} cta={{ label: 'Open', hot: true, arrow: true }} />);
        const button = screen.getByRole('button');
        expect(button).toHaveTextContent('5');
        expect(button).toHaveTextContent('Open');
        expect(document.querySelector('[data-tile-count="5"]')).not.toBeNull();
    });
    it('StatStrip: an operator stands between two cells and is read out', () => {
        render(<StatStrip cells={[{ key: 'a', label: 'Earned', value: '3' }, { key: 'b', label: 'Costs', value: '1', operator: '−' }]} />);
        expect(document.querySelector('[data-stat-operator="−"]')).toHaveTextContent('minus');
    });
});
