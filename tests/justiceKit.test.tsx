import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import StatementRow from '../components/shared/ui/surface/StatementRow';
import BenchCard from '../components/shared/ui/surface/BenchCard';
import { drawLineWords } from '../components/shared/ui/surface/governmentMeasure';
import GovernmentKitPreview from '../components/shared/ui/surface/GovernmentKitPreview';

// =============================================================================
// Justice's two kit parts (Government 24s): StatementRow (the role chip, the speaker's MemberChip, the date, the
// statement in the serif; the member's side marked; the dashed awaiting row) and BenchCard (one card per judge with the
// office and term end, the checks the server ran, and the draw as a COUNT only, never the list of who could sit).
// =============================================================================

const VANCE = { id: 9002, name: 'T. Vance' };
const KRAUS = { id: 9003, name: 'A. Kraus' };
const RAGHUNATHAN = { id: 9004, name: 'Lt Raghunathan' };

describe('StatementRow', () => {
    it('draws the role chip, the speaker, the date and the statement in the serif', () => {
        const { container } = render(<ol><StatementRow role="Putting the case" person={KRAUS} when="12 Sep" body="The order is unambiguous." /></ol>);
        const row = container.querySelector('[data-statement]') as HTMLElement;
        expect(row.tagName).toBe('LI');
        expect(within(row).getByText('Putting the case')).toHaveAttribute('data-statement-role');
        expect(within(row).getByText('A. Kraus')).toBeInTheDocument();
        expect(within(row).getByText('· 12 Sep')).toBeInTheDocument();
        const body = within(row).getByText('The order is unambiguous.');
        expect(body.className).toContain('font-serif');
        expect(row).toHaveAttribute('data-side', 'other');
    });

    it('marks the member\'s own side (the accent rule and chip), an edit, and a former member without a row', () => {
        const { container } = render(
            <ol>
                <StatementRow role="The member" side="member" person={VANCE} when="13 Sep" edited body="I was already there." />
                <StatementRow role="Reply" person={null} when="14 Sep" body="It stands as taken." />
            </ol>,
        );
        const [member, former] = Array.from(container.querySelectorAll('[data-statement]')) as HTMLElement[];
        expect(member).toHaveAttribute('data-side', 'member');
        expect(member.className).toContain('border-accent-line');
        expect(within(member).getByText('The member').className).toContain('text-accent');
        expect(within(member).getByText('· 13 Sep · edited')).toBeInTheDocument();
        expect(within(former).getByText('A former member')).toBeInTheDocument();
        expect(former.className).not.toContain('border-accent-line');
    });

    it('A statement is set in quotes drawn by the page, so its words stay exactly as taken', () => {
        const { container } = render(<ol><StatementRow role="Reply" person={KRAUS} when="14 Sep" body="It stands as taken." /></ol>);
        const body = container.querySelector('[data-statement-body]') as HTMLElement;
        expect(body.textContent).toBe('It stands as taken.');
        expect(body.className).toContain("before:content-['“']");
        expect(body.className).toContain("after:content-['”']");
    });

    it('the awaiting row is the dashed row with what the hearing waits on, in words, and no chip or speaker', () => {
        const { container } = render(<ol><StatementRow awaiting="the member's answer" /></ol>);
        const row = container.querySelector('[data-statement-awaiting]') as HTMLElement;
        expect(row.className).toContain('border-dashed');
        expect(row).toHaveTextContent("Awaiting: the member's answer");
        expect(row.querySelector('[data-statement-role]')).toBeNull();
        expect(container.querySelector('[data-statement]')).toBeNull();
    });
});

describe('BenchCard', () => {
    it('one card per judge with the office and the term end, then the checks, then the draw as a count', () => {
        const { container } = render(
            <BenchCard
                judges={[{ id: 'r', person: RAGHUNATHAN, office: 'Judge', termEnds: 'Mar 26' }, { id: 'k', person: KRAUS, office: null, termEnds: null }]}
                checks={['Holds a seat that can judge cases', "Not in the member's chain of command"]}
                eligibleCount={5}
            />,
        );
        const judges = Array.from(container.querySelectorAll('[data-bench-judge]')) as HTMLElement[];
        expect(judges).toHaveLength(2);
        expect(within(judges[0]).getByText('Lt Raghunathan')).toBeInTheDocument();
        expect(within(judges[0]).getByText('Judge · term to Mar 26')).toBeInTheDocument();
        // No office named reads "Judge"; an open-ended seat has no term words.
        expect(within(judges[1]).getByText('Judge')).toBeInTheDocument();
        expect(within(container.querySelector('[data-bench-checks]') as HTMLElement).getAllByRole('listitem')).toHaveLength(2);
        expect(screen.getByText('Drawn at random from 5 judges who can sit')).toHaveAttribute('data-eligible-count', '5');
    });

    it('the draw is the count alone, never a list: only the seated judges are named, however many could sit', () => {
        const { container } = render(<BenchCard judges={[{ id: 'r', person: RAGHUNATHAN, office: 'Judge', termEnds: null }]} checks={[]} eligibleCount={12} />);
        // One person on the card; the twelve who could sit are a number, nowhere a name.
        expect(container.querySelectorAll('[data-bench-judge]')).toHaveLength(1);
        expect(container.querySelector('[data-bench-draw]')).toHaveTextContent('Drawn at random from 12 judges who can sit');
        expect(container.querySelector('[data-bench-draw]')?.children).toHaveLength(1); // the glyph, then the words
        expect(drawLineWords(1)).toBe('Drawn at random from 1 judge who can sit');
        expect(drawLineWords(1200)).toBe('Drawn at random from 1,200 judges who can sit');
    });

    it('it takes a number and nothing else: a list handed to it draws no line and no name; an unknown count draws no line', () => {
        const listed = render(
            // @ts-expect-error the draw is a count, never the eligible list
            <BenchCard judges={[]} checks={[]} eligibleCount={[KRAUS, VANCE]} />,
        );
        expect(listed.container.querySelector('[data-bench-draw]')).toBeNull();
        expect(listed.container.textContent).not.toMatch(/Kraus|Vance/);
        listed.unmount();
        const unknown = render(<BenchCard judges={[{ id: 'r', person: RAGHUNATHAN, office: 'Judge', termEnds: null }]} checks={[]} eligibleCount={null} />);
        expect(unknown.container.querySelector('[data-bench-draw]')).toBeNull();
    });

    it('A former member\'s card keeps the avatar slot, so every judge\'s name starts on one line', () => {
        const { container } = render(
            <BenchCard judges={[{ id: 'r', person: RAGHUNATHAN, office: 'Judge', termEnds: null }, { id: 'f', person: null, office: 'Judge', termEnds: 'Mar 26' }]} checks={[]} eligibleCount={2} />,
        );
        const [, former] = Array.from(container.querySelectorAll('[data-bench-judge]')) as HTMLElement[];
        expect(former).toHaveTextContent('A former member');
        expect(former.querySelector('[data-former-avatar]')).not.toBeNull();
    });
});

describe('GovernmentKitPreview: the Justice parts on example data', () => {
    it('draws statements in turn with the awaiting row last, and a Court and a Tribunal bench', () => {
        const { container } = render(<GovernmentKitPreview />);
        const kit = container.querySelector('[data-kit-justice]') as HTMLElement;
        expect(kit.querySelectorAll('[data-statement]')).toHaveLength(4);
        const rows = kit.querySelectorAll('ol > li');
        expect(rows[rows.length - 1]).toHaveAttribute('data-statement-awaiting');
        expect(kit.querySelectorAll('[data-bench-card]')).toHaveLength(2);
        expect(within(kit).getByText('Drawn at random from 5 judges who can sit')).toBeInTheDocument();
    });
});
