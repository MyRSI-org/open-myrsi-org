import React, { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import StepRail from '../components/shared/ui/surface/StepRail';
import LevelBar from '../components/shared/ui/surface/LevelBar';
import DivisionGrid from '../components/shared/ui/surface/DivisionGrid';
import EmptyChair from '../components/shared/ui/surface/EmptyChair';
import RankedBallot, { type RankedChoice } from '../components/shared/ui/surface/RankedBallot';
import StatusChip from '../components/shared/ui/surface/StatusChip';
import GovernmentKitPreview from '../components/shared/ui/surface/GovernmentKitPreview';
import { divisionTally, divisionWords, emptyChairDays, emptyDays, markerPercent, moveRank, ordinal, passageFill, rankAnnouncement } from '../components/shared/ui/surface/governmentMeasure';

// =============================================================================
// The Government kit parts (1o, the material layer): the passage rail (StepRail variant="passage"), the quorum line
// (LevelBar `marker`), the division grid, the empty chair and the ranked ballot, and the one loop (an open vote's
// dot). Each part says its figure in words; nothing counts up.
// =============================================================================

describe('StepRail variant="passage"', () => {
    const BILL = [
        { key: 'draft', label: 'Draft' }, { key: 'proposed', label: 'Proposed' }, { key: 'debate', label: 'Debate' },
        { key: 'voting', label: 'Voting', count: { done: 3, of: 7 } }, { key: 'decided', label: 'Decided' },
    ];

    it('one segment per stage: done in full, the current one filled to its count and saying it, the rest empty', () => {
        const { container } = render(<StepRail variant="passage" steps={BILL} current="voting" label="The bill's passage" />);
        const items = within(screen.getByRole('list', { name: "The bill's passage" })).getAllByRole('listitem');
        expect(items.map((li) => li.getAttribute('data-state'))).toEqual(['done', 'done', 'done', 'current', 'pending']);
        expect(items[3]).toHaveAttribute('aria-current', 'step');
        // The count is its own line under the word (never a trailing "·" run into the next segment's word).
        expect(within(items[3]).getByText('Voting')).toBeInTheDocument();
        expect(within(items[3]).getByTestId('passage-count')).toHaveTextContent(/^3 of 7$/);
        expect(items[3].className).toContain('flex-[1.4_1_0%]');
        const fills = container.querySelectorAll<HTMLElement>('[data-testid="passage-fill"]');
        expect(fills).toHaveLength(4);
        expect(fills[0].style.width).toBe('100%');
        // A percentage reads back to six significant digits, as a browser's CSSOM gives it.
        expect(parseFloat(fills[3].style.width)).toBeCloseTo((3 / 7) * 100, 3);
        // Never a button: a passage is read, not stepped through.
        expect(container.querySelector('button')).toBeNull();
    });

    it('a note sits under its word; the count shows only on the current step', () => {
        render(<StepRail variant="passage" current="voting" label="An election" steps={[
            { key: 'nominations', label: 'Nominations', note: 'Closed 12 Sep · 3 stood', count: { done: 3, of: 3 } },
            { key: 'voting', label: 'Voting' }, { key: 'count', label: 'Count' }, { key: 'certify', label: 'Certify' },
        ]} />);
        const items = screen.getAllByRole('listitem');
        expect(items[0]).toHaveTextContent('NominationsClosed 12 Sep · 3 stood');
        expect(items[0]).not.toHaveTextContent('3 of 3');
    });

    it('in a narrow rail (by its own width) only the current, next and last segments keep their words; a screen reader hears every one', () => {
        render(<StepRail variant="passage" steps={BILL} current="debate" label="Rail" />);
        const words = screen.getAllByRole('listitem').map((li) => li.querySelector('[data-passage-words]') as HTMLElement);
        // draft, proposed: hidden under sm; debate (current), voting (next), decided (last): shown.
        expect(words.map((w) => w.className.split(/\s+/).includes('@max-[30rem]:sr-only'))).toEqual([true, true, false, false, false]);
        // sr-only, never display:none: every word stays in the accessibility tree.
        expect(words.every((w) => w.textContent !== '')).toBe(true);
        expect(screen.getByRole('list', { name: 'Rail' }).className.split(/\s+/)).toEqual(expect.arrayContaining(['@container', 'gap-2']));
    });

    it('in a narrow rail the finished segments that lose their words keep one short note, "N done", under the first', () => {
        const ELECTION = [{ key: 'nominations', label: 'Nominations' }, { key: 'voting', label: 'Voting' }, { key: 'count', label: 'Count' }, { key: 'certify', label: 'Certify' }];
        render(<StepRail variant="passage" steps={ELECTION} current="certify" label="Election" />);
        const items = screen.getAllByRole('listitem');
        const notes = screen.getAllByTestId('passage-done-narrow');
        expect(notes).toHaveLength(1);
        expect(items[0]).toContainElement(notes[0]);
        expect(notes[0]).toHaveTextContent(/^3 done$/);
        // Drawn only in the narrow rail (by its own width), and never read twice: the steps already say themselves.
        expect(notes[0].className.split(/\s+/)).toEqual(expect.arrayContaining(['hidden', '@max-[30rem]:block']));
        expect(notes[0]).toHaveAttribute('aria-hidden', 'true');
    });

    it('a decided rail (no current step) folds its finished run into one note, never beside a finished word; the last keeps its words', () => {
        const ELECTION = [{ key: 'nominations', label: 'Nominations' }, { key: 'voting', label: 'Voting' }, { key: 'count', label: 'Count' }, { key: 'certify', label: 'Certify', note: 'Void: nobody is seated' }];
        render(<StepRail variant="passage" steps={ELECTION} current="none" done={['nominations', 'voting', 'count']} label="Void" />);
        const items = within(screen.getByRole('list', { name: 'Void' })).getAllByRole('listitem');
        const words = items.map((li) => li.querySelector('[data-passage-words]') as HTMLElement);
        expect(words.map((w) => w.className.split(/\s+/).includes('@max-[30rem]:sr-only'))).toEqual([true, true, true, false]);
        expect(within(items[0]).getByTestId('passage-done-narrow')).toHaveTextContent(/^3 done$/);
    });

    it('counts only the finished segments that lose their words; none finished, no note', () => {
        render(<StepRail variant="passage" steps={BILL} current="proposed" label="Rail" />);
        // draft is done but hidden narrow (proposed current, debate next, decided last): one note, "1 done".
        expect(screen.getByTestId('passage-done-narrow')).toHaveTextContent(/^1 done$/);
        render(<StepRail variant="passage" steps={BILL} current="draft" label="Start" />);
        expect(within(screen.getByRole('list', { name: 'Start' })).queryByTestId('passage-done-narrow')).toBeNull();
    });

    it('the fill is clamped and a count with nothing to measure fills nothing', () => {
        expect(passageFill({ done: 9, of: 7 })).toBe(1);
        expect(passageFill({ done: 2, of: 0 })).toBe(0);
        expect(passageFill(undefined)).toBe(1);
    });

    it('the dots rail is unchanged when no variant is named', () => {
        const { container } = render(<StepRail steps={BILL} current="voting" label="Setup" onGoTo={() => {}} />);
        expect(container.querySelector('[data-variant="passage"]')).toBeNull();
        expect(container.querySelectorAll('button')).toHaveLength(3);
        expect(screen.getByText('Voting')).toBeInTheDocument();
    });
});

describe('LevelBar `marker`: the quorum line', () => {
    it('the marker stands where the threshold is, and the bar is ok at or over it', () => {
        const { container } = render(<LevelBar held={156} level={412} marker={144.2} markerLabel="Quorum 35%" words="below" />);
        const marker = container.querySelector<HTMLElement>('[data-testid="level-marker"]');
        expect(parseFloat(marker?.style.left ?? '')).toBeCloseTo(35, 5);
        const group = screen.getByRole('group');
        expect(group).toHaveAttribute('data-tone', 'ok');
        expect(group).toHaveAttribute('data-marker-reached', 'true');
        expect(group).toHaveAccessibleName('156 of 412 · Quorum 35% reached');
        // A quorum line is a result: it appears, it never grows in.
        expect(container.querySelector('[data-testid="level-fill"]')?.className).not.toContain('sf-level-fill');
    });

    it('under the line is warn, and says so in words (whatever the level alone would say)', () => {
        render(<LevelBar held={98} level={412} marker={144.2} markerLabel="Quorum 35%" />);
        const group = screen.getByRole('group');
        expect(group).toHaveAttribute('data-tone', 'warn');
        expect(group).toHaveTextContent('98 of 412 · Quorum 35% not reached');
    });

    it('no marker is the level bar as before; nothing to measure against draws no marker', () => {
        const { container, rerender } = render(<LevelBar held={20} level={100} />);
        expect(container.querySelector('[data-testid="level-marker"]')).toBeNull();
        expect(screen.getByRole('group')).toHaveAttribute('data-tone', 'risk');
        // The level bar keeps its one grow.
        expect(container.querySelector('[data-testid="level-fill"]')?.className).toContain('sf-level-fill');
        rerender(<LevelBar held={20} level={null} marker={10} />);
        expect(container.querySelector('[data-testid="level-marker"]')).toBeNull();
        expect(markerPercent(500, 412)).toBe(100);
        expect(markerPercent(null, 412)).toBeNull();
    });
});

describe('LevelBar `share`: a turnout with no level to fall short of', () => {
    it('the accent fill at the share, no level tone, the 10px track, and it appears (never grows in)', () => {
        const { container } = render(<LevelBar share held={1} level={7} words="below" />);
        const group = screen.getByRole('group');
        // 1 of 7 would be a level bar's risk; a share is not a shortfall.
        expect(group).toHaveAttribute('data-tone', 'share');
        expect(group).toHaveAccessibleName('1 of 7');
        const fill = container.querySelector<HTMLElement>('[data-testid="level-fill"]');
        expect(fill).toHaveClass('bg-accent');
        expect(fill?.className).not.toMatch(/bg-(risk|warn|ok)\b/);
        expect(fill?.className).not.toContain('sf-level-fill');
        expect(fill?.style.width).toMatch(/%$/);
        expect(parseFloat(fill?.style.width ?? '')).toBeCloseTo((1 / 7) * 100, 3);
        expect(fill?.parentElement).toHaveClass('h-2.5');
    });

    it('nothing to measure against draws no fill; a marker decides the tone over a share', () => {
        const { container, rerender } = render(<LevelBar share held={3} level={0} />);
        expect(container.querySelector('[data-testid="level-fill"]')).toBeNull();
        rerender(<LevelBar share held={156} level={412} marker={144.2} markerLabel="Quorum 35%" />);
        expect(screen.getByRole('group')).toHaveAttribute('data-tone', 'ok');
        expect(container.querySelector('[data-testid="level-marker"]')).not.toBeNull();
    });
});

describe('DivisionGrid: every seat, empty ones included', () => {
    const SEATS = [
        { key: 'a', office: 'Quartermaster-General', holder: 'CPO Okonkwo', vote: 'for' as const },
        { key: 'b', office: 'Assembly seat 2', holder: 'A. Kraus', vote: 'for' as const },
        { key: 'c', office: 'Assembly seat 4', holder: 'T. Vance', vote: 'against' as const },
        { key: 'd', office: 'Director', holder: 'Cdr Vale', vote: null },
        { key: 'e', office: 'Assembly seat 6', holder: null },
    ];

    it('one cell per seat, never omitted: a seat that has not voted is drawn "Not voted", an empty one "Vacant"', () => {
        render(<DivisionGrid label="The division" seats={SEATS} />);
        const cells = within(screen.getByRole('list', { name: 'The division' })).getAllByRole('listitem');
        expect(cells).toHaveLength(5);
        expect(cells.map((c) => c.getAttribute('data-cell'))).toEqual(['for', 'for', 'against', 'not_voted', 'vacant']);
        expect(cells[3]).toHaveTextContent('Not voted');
        expect(cells[4]).toHaveTextContent('Vacant');
        expect(cells[4]).toHaveTextContent('Nobody in the seat');
        expect(screen.getByTestId('division-summary')).toHaveTextContent('2 for · 1 against · 1 has not voted · 1 vacant');
        // Only the seats that have not voted are amber; the rest of the tally is quiet.
        const summary = screen.getByTestId('division-summary');
        expect(summary.className).not.toContain('text-warn');
        expect(summary.querySelector('[data-part="not_voted"]')?.className).toContain('text-warn');
        expect(summary.querySelector('[data-part="for"]')?.className ?? '').not.toContain('text-warn');
    });

    it('the marks density keeps every seat, its words for a screen reader', () => {
        render(<DivisionGrid label="Glance" seats={SEATS} density="marks" summary={false} />);
        const cells = screen.getAllByRole('listitem');
        expect(cells).toHaveLength(5);
        expect(cells[3]).toHaveTextContent('Director, Cdr Vale: Not voted');
        expect(screen.queryByTestId('division-summary')).toBeNull();
        // No colour carries the vote alone: For and Against differ by their glyph as well as their hue.
        const glyph = (i: number) => cells[i].querySelector('[data-mark-glyph]')?.className ?? '';
        expect(glyph(0)).toContain('fa-check');
        expect(glyph(2)).toContain('fa-xmark');
        expect(cells[3].querySelector('[data-mark-glyph]')).toBeNull();
    });

    it('the tally accounts for every seat', () => {
        const t = divisionTally(SEATS);
        expect(t.for + t.against + t.abstain + t.notVoted + t.vacant).toBe(t.seats);
        expect(divisionWords(divisionTally([]))).toBe('No seats');
    });
});

describe('EmptyChair: a vacancy with its days counted', () => {
    // One sentence in the text a screen reader reads in place (browse mode included); the drawing beside it is hidden.
    const readable = (root: HTMLElement) => Array.from(root.querySelectorAll('*'))
        .filter((el) => !el.closest('[aria-hidden="true"]') && el.children.length === 0)
        .map((el) => el.textContent).join('');

    it('says the office, Vacant and the days; risk from 13 days, warn before', () => {
        const { container, rerender } = render(<EmptyChair office="Treasurer" days={13} />);
        const chair = container.querySelector('[data-empty-chair]') as HTMLElement;
        // Never a labelled group with nothing readable inside it.
        expect(chair).not.toHaveAttribute('role');
        expect(readable(chair)).toBe('Treasurer, vacant for 13 days');
        expect(chair).toHaveAttribute('data-tone', 'risk');
        expect(screen.getByTestId('empty-chair-days')).toHaveTextContent('13 days');
        rerender(<EmptyChair office="Treasurer" days={1} />);
        expect(chair).toHaveAttribute('data-tone', 'warn');
        expect(screen.getByTestId('empty-chair-days')).toHaveTextContent('1 day');
    });

    it('days not known say Vacant and nothing more, never a guessed 0', () => {
        const { container } = render(<EmptyChair office="Speaker" days={null} />);
        expect(readable(container.querySelector('[data-empty-chair]') as HTMLElement)).toBe('Speaker, vacant');
        expect(screen.queryByTestId('empty-chair-days')).toBeNull();
    });

    it('days are counted from when the seat emptied', () => {
        const now = Date.parse('2026-10-07T12:00:00Z');
        expect(emptyDays('2026-09-24T09:00:00Z', now)).toBe(13);
        expect(emptyDays(null, now)).toBeNull();
        expect(emptyDays('not a date', now)).toBeNull();
        expect(emptyChairDays(0)).toBe('Today');
    });
});

describe('RankedBallot: drag and keyboard reorder, each move announced', () => {
    const CHOICES: RankedChoice[] = [
        { key: 'kraus', name: 'Ander Kraus', statement: 'Same again, with receipts.' },
        { key: 'vance', name: 'Teodor Vance' },
        { key: 'priya', name: 'Priya Raghunathan' },
    ];
    function Harness() {
        const [order, setOrder] = useState(CHOICES.map((c) => c.key));
        return <RankedBallot label="Rank the candidates" choices={order.map((k) => CHOICES.find((c) => c.key === k) as RankedChoice)} onReorder={setOrder} />;
    }
    const names = () => within(screen.getByRole('list', { name: 'Rank the candidates' })).getAllByRole('listitem').map((li) => li.getAttribute('data-key'));
    const said = () => screen.getByTestId('rank-said').textContent;

    it('the grip\'s arrow keys move the candidate one place, focus stays on it, and the move is announced', () => {
        render(<Harness />);
        const grip = screen.getAllByTestId('rank-grip')[0];
        grip.focus();
        fireEvent.keyDown(grip, { key: 'ArrowDown' });
        expect(names()).toEqual(['vance', 'kraus', 'priya']);
        expect(said()).toBe('Ander Kraus is now your 2nd choice of 3.');
        expect(document.activeElement).toHaveAccessibleName(/^Ander Kraus, 2nd choice/);
        fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'End' });
        expect(names()).toEqual(['vance', 'priya', 'kraus']);
        expect(said()).toBe('Ander Kraus is now your 3rd choice of 3.');
        fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Home' });
        expect(names()).toEqual(['kraus', 'vance', 'priya']);
    });

    it('Alt with the arrows works anywhere in the row; a move past the end moves nothing and says nothing', () => {
        render(<Harness />);
        const rows = within(screen.getByRole('list', { name: 'Rank the candidates' })).getAllByRole('listitem');
        fireEvent.keyDown(rows[2], { key: 'ArrowUp', altKey: true });
        expect(names()).toEqual(['kraus', 'priya', 'vance']);
        expect(said()).toBe('Priya Raghunathan is now your 2nd choice of 3.');
        const grip = screen.getAllByTestId('rank-grip')[0];
        fireEvent.keyDown(grip, { key: 'ArrowUp' });
        expect(names()).toEqual(['kraus', 'priya', 'vance']);
    });

    it('Move up and Move down buttons do the same; the first has no Move up, the last no Move down', () => {
        render(<Harness />);
        expect(screen.queryByRole('button', { name: 'Move Ander Kraus up' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Move Priya Raghunathan down' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Move Teodor Vance up' }));
        expect(names()).toEqual(['vance', 'kraus', 'priya']);
        expect(said()).toBe('Teodor Vance is now your 1st choice of 3.');
        // Moved to the top it has no Move up: focus falls to its Move down (drawn at every width; the grip is not drawn on
        // a phone), never to nothing.
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move Teodor Vance down' }));
        fireEvent.click(screen.getByRole('button', { name: 'Move Ander Kraus down' }));
        expect(names()).toEqual(['vance', 'priya', 'kraus']);
        // Moved to the bottom it has no Move down: focus falls to its Move up.
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move Ander Kraus up' }));
        // No empty slot stands in for a missing arrow.
        const rows = within(screen.getByRole('list', { name: 'Rank the candidates' })).getAllByRole('listitem');
        expect(rows.every((li) => li.querySelector('span.size-8[aria-hidden="true"]') === null)).toBe(true);
    });

    it('focus follows a move once: a later render (a realtime re-read) never takes it back', () => {
        let reorder: (keys: string[]) => void = () => {};
        function Controlled({ order, tick }: { order: string[]; tick: number }) {
            return (
                <div data-tick={tick}>
                    <RankedBallot label="Rank the candidates" choices={order.map((k) => CHOICES.find((c) => c.key === k) as RankedChoice)} onReorder={(k) => reorder(k)} />
                    <button type="button">Cast</button>
                </div>
            );
        }
        let order = CHOICES.map((c) => c.key);
        const { rerender } = render(<Controlled order={order} tick={0} />);
        reorder = (k) => { order = k; rerender(<Controlled order={order} tick={1} />); };
        const grip = screen.getAllByTestId('rank-grip')[0];
        grip.focus();
        fireEvent.keyDown(grip, { key: 'ArrowDown' });
        expect(names()).toEqual(['vance', 'kraus', 'priya']);
        expect(document.activeElement).toHaveAccessibleName(/^Ander Kraus, 2nd choice/);
        // The voter moves on; the caller re-renders with a NEW array of the same order (as a refetch does).
        const cast = screen.getByRole('button', { name: 'Cast' });
        cast.focus();
        rerender(<Controlled order={[...order]} tick={2} />);
        rerender(<Controlled order={[...order]} tick={3} />);
        expect(document.activeElement).toBe(cast);
    });

    it('Alt with the arrows from a Move button keeps focus on that kind of button', () => {
        render(<Harness />);
        const down = screen.getByRole('button', { name: 'Move Teodor Vance down' });
        down.focus();
        fireEvent.keyDown(down, { key: 'ArrowUp', altKey: true });
        expect(names()).toEqual(['vance', 'kraus', 'priya']);
        // Now first: no Move up, so its Move down keeps focus (never the grip, which a phone does not draw).
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move Teodor Vance down' }));
    });

    it('a drag dropped on a row moves the candidate there', () => {
        render(<Harness />);
        const rows = within(screen.getByRole('list', { name: 'Rank the candidates' })).getAllByRole('listitem');
        const dataTransfer = { effectAllowed: '', dropEffect: '', setData: () => {} };
        fireEvent.dragStart(rows[2], { dataTransfer });
        fireEvent.dragOver(rows[0], { dataTransfer, clientY: 0 });
        fireEvent.drop(rows[0], { dataTransfer, clientY: 0 });
        expect(names()).toEqual(['priya', 'kraus', 'vance']);
        expect(said()).toBe('Priya Raghunathan is now your 1st choice of 3.');
    });

    it('read only: every control is left out', () => {
        render(<RankedBallot label="Your ballot" readOnly choices={CHOICES} onReorder={() => {}} />);
        expect(screen.queryAllByRole('button')).toEqual([]);
    });

    it('the pure rules', () => {
        expect(moveRank(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
        const same = ['a', 'b'];
        expect(moveRank(same, 1, 5)).toBe(same);
        expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st']);
        expect(rankAnnouncement('A', 1, 1)).toBe('A is now your 1st choice of 1.');
    });
});

describe('the one loop: an open vote\'s dot', () => {
    it('Voting pulses on the dot shape when asked; every other stage is still', () => {
        const live = render(<StatusChip word="Voting" dot live />);
        expect(live.container.firstElementChild?.className).toContain('animate-pulse-live');
        live.unmount();
        for (const word of ['Counting', 'Candidacy', 'Debate']) {
            const r = render(<StatusChip word={word} dot live />);
            expect(r.container.firstElementChild?.className, word).not.toContain('animate-pulse-live');
            r.unmount();
        }
        const boxed = render(<StatusChip word="Voting" live />);
        expect(boxed.container.firstElementChild?.className).not.toContain('animate-pulse-live');
    });
});

describe('GovernmentKitPreview', () => {
    it('draws every part on example data, and the Government module bar with its six sections', () => {
        const { container } = render(<GovernmentKitPreview />);
        expect(container.querySelector('[data-kit-government]')).not.toBeNull();
        expect(container.querySelectorAll('[data-variant="passage"]').length).toBeGreaterThanOrEqual(4);
        expect(container.querySelectorAll('[data-division-grid]').length).toBe(2);
        expect(container.querySelectorAll('[data-empty-chair]').length).toBeGreaterThanOrEqual(4);
        expect(container.querySelector('[data-ranked-ballot]')).not.toBeNull();
        expect(container.querySelector('[data-testid="level-marker"]')).not.toBeNull();
        expect(container.querySelector('[data-tone="share"]')).not.toBeNull();
        const nav = container.querySelector('[data-kit-nav="government"]') as HTMLElement;
        expect(within(nav).getAllByRole('button').map((b) => b.textContent?.replace(/\s*\d.*$/, '').trim())).toEqual(expect.arrayContaining(['Overview', 'Elections', 'Legislation', 'Motions', 'Orders', 'Constitution']));
    });
});
