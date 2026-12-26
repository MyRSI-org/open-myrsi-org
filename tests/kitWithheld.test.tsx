import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import WithheldRow, { WithheldSummary, WithheldInfo, WithheldRowProps } from '../components/shared/ui/surface/Withheld';

// Three-part rule: keeps its place, keeps its count, explains the mechanism and never the
// content. Behaviour, not markup: what each state renders, what NEVER renders (the content, a
// zero-count panel), and the keyboard path of the disclosure.
//
// The date column goes through lib/time's prefs-aware formatter; the tests pin the ISO preset
// in UTC so the string does not depend on the runner's locale data (en-GB renders "Sept").

const ISO_UTC = { dateFormat: 'iso_24h', timezone: 'UTC' } as const;

describe('WithheldRow — keeps its place', () => {
    it('renders the Withheld chip, the reason, the allowlisted meta and the hatch — nothing else', () => {
        const info: WithheldInfo = { reason: 'Above your clearance', level: 'L5', kind: 'Report', date: '2026-09-11T14:12:00Z' };
        const { container } = render(<WithheldRow info={info} prefs={ISO_UTC} />);
        const root = container.firstElementChild;
        expect(root).not.toBeNull();
        if (root === null) return;

        expect(root.className).toContain('sf-hatch');
        expect(root.className).toContain('bg-panel');
        expect(root).toHaveAttribute('aria-label', 'Withheld · Above your clearance');

        const chip = screen.getByText('Withheld');
        expect(chip).toHaveAttribute('data-status', 'Withheld');
        expect(screen.getByText('Above your clearance')).toBeInTheDocument();
        expect(screen.getByText('L5 · Report')).toBeInTheDocument();

        const time = root.querySelector('time');
        expect(time).not.toBeNull();
        expect(time).toHaveAttribute('datetime', '2026-09-11T14:12:00Z');
        expect(time).toHaveTextContent('2026-09-11');

        // Colour is never the only signal: a lock glyph sits beside the chip, hidden from readers.
        const lock = root.querySelector('.fa-lock');
        expect(lock).not.toBeNull();
        expect(lock).toHaveAttribute('aria-hidden', 'true');
    });

    it('is hatching, not a blur: nothing in the row carries a blur', () => {
        const { container } = render(<WithheldRow info={{ reason: 'Sealed to named readers' }} />);
        const all = Array.from(container.querySelectorAll<HTMLElement>('*'));
        expect(all.length).toBeGreaterThan(0);
        for (const el of all) {
            expect(el.className).not.toMatch(/blur/);
            expect(el.style.filter).toBe('');
        }
    });

    it('prints "—" for the missing half of Intel\'s level · kind pair, never a blank', () => {
        render(<WithheldRow info={{ reason: 'Above your clearance', level: 'L5' }} />);
        expect(screen.getByText('L5 · not sent')).toBeInTheDocument();
    });

    it('prints People Ops\' age as its own unit', () => {
        // The age is a count of days, drawn 'day 3' (tests/kitPeopleOps.test.tsx holds the rest).
        render(<WithheldRow info={{ reason: 'Names you — recusal applies', ageDays: 3 }} />);
        expect(screen.getByText('day 3')).toBeInTheDocument();
        expect(screen.queryByText(/—\s·|·\s—/)).toBeNull();
    });

    it('renders no meta line and no date column when the module adds nothing (Shell)', () => {
        const { container } = render(<WithheldRow info={{ reason: 'Client-identifying marker' }} />);
        expect(container.querySelector('time')).toBeNull();
        // The chip, the reason — and only those as visible text.
        expect(container.textContent).toBe('WithheldClient-identifying marker');
    });

    it('renders the generic grantor pointer when given', () => {
        render(<WithheldRow info={{ reason: 'Above your clearance', grantor: 'Set in Admin › Vetting' }} />);
        expect(screen.getByText('Set in Admin › Vetting')).toBeInTheDocument();
    });

    it('holds the row floor: 56px at house density, 44px compact', () => {
        const house = render(<WithheldRow info={{ reason: 'Above your clearance' }} />);
        expect(house.container.firstElementChild?.className).toContain('min-h-14');
        house.unmount();
        const compact = render(<WithheldRow info={{ reason: 'Above your clearance' }} density="compact" />);
        expect(compact.container.firstElementChild?.className).toContain('min-h-11');
    });

    it('spreads the caller\'s attributes onto the root and appends className last', () => {
        const { container } = render(
            <WithheldRow info={{ reason: 'Above your clearance' }} role="row" data-testid="w" className="border-b" />,
        );
        const root = container.firstElementChild;
        expect(root).toHaveAttribute('role', 'row');
        expect(root).toHaveAttribute('data-testid', 'w');
        expect(root?.className.endsWith('border-b')).toBe(true);
        expect(root).toHaveAttribute('aria-label', 'Withheld · Above your clearance');
    });

    it('an unreadable date prints "—" in a plain span, never inside a <time> whose machine value is not a date', () => {
        const { container } = render(<WithheldRow info={{ reason: 'Above your clearance', date: 'not-a-date' }} />);
        expect(container.querySelector('time')).toBeNull();
        const dash = screen.getByText('·');
        expect(dash.tagName).toBe('SPAN');
        // The raw string reaches neither the text nor any attribute.
        expect(container.innerHTML).not.toContain('not-a-date');
        // The column still holds its place beside the chip.
        expect(screen.getByText('Withheld')).toBeInTheDocument();
    });
});

describe('WithheldRow — never the content', () => {
    it('WithheldInfo is a closed allowlist: a title, subject, author or body is a type error', () => {
        // @ts-expect-error `title` is not a field the server may send for a withheld record
        const withTitle: WithheldInfo = { reason: 'Above your clearance', title: 'Raid on Hurston' };
        // @ts-expect-error `subject` is not a field the server may send for a withheld record
        const withSubject: WithheldInfo = { reason: 'Above your clearance', subject: 'Mara Voss' };
        // @ts-expect-error `author` is not a field the server may send for a withheld record
        const withAuthor: WithheldInfo = { reason: 'Above your clearance', author: 'Holt' };
        // @ts-expect-error `body` is not a field the server may send for a withheld record
        const withBody: WithheldInfo = { reason: 'Above your clearance', body: 'Full text' };
        expect([withTitle, withSubject, withAuthor, withBody].length).toBe(4);
    });

    it('at runtime an unknown key is not rendered: the row reads by name and spreads nothing', () => {
        const leaked = {
            reason: 'Above your clearance',
            level: 'L5',
            title: 'Raid on Hurston',
            subject: 'Mara Voss',
            author: 'Holt',
            body: 'The full text of the report',
            holders: 3,
        } as unknown as WithheldInfo;
        const { container } = render(<WithheldRow info={leaked} />);
        const text = container.textContent ?? '';
        expect(text).not.toContain('Raid on Hurston');
        expect(text).not.toContain('Mara Voss');
        expect(text).not.toContain('Holt');
        expect(text).not.toContain('full text');
        expect(text).not.toContain('3');
        // No attribute carries it either.
        expect(container.innerHTML).not.toContain('Raid on Hurston');
        expect(container.innerHTML).not.toContain('holders');
        // The allowlisted fields still render.
        expect(screen.getByText('L5 · not sent')).toBeInTheDocument();
        expect(screen.getByText('Above your clearance')).toBeInTheDocument();
    });

    it('the row\'s attributes are a closed allowlist too: title, aria-label, aria-labelledby, aria-describedby, aria-description and children are type errors', () => {
        const info: WithheldInfo = { reason: 'Above your clearance' };
        // TypeScript never checks a hyphenated JSX attribute (aria-*, data-*) against the props
        // type, so the aria channels are pinned as typed prop objects — the shape a wrapper or a
        // spread is built from — and the runtime test below is what binds the JSX path.
        // @ts-expect-error `title` is a tooltip: content on the hatched row
        const titleProps: WithheldRowProps = { info, title: 'Raid on Hurston' };
        // @ts-expect-error — `aria-label` is fixed to the mechanism; a caller may not rename the row
        const labelProps: WithheldRowProps = { info, 'aria-label': 'Raid on Hurston' };
        // @ts-expect-error — `aria-labelledby` beats aria-label in the accessible-name algorithm
        const labelledByProps: WithheldRowProps = { info, 'aria-labelledby': 'leak-name' };
        // @ts-expect-error — `aria-describedby` describes the row with content from elsewhere
        const describedByProps: WithheldRowProps = { info, 'aria-describedby': 'leak-desc' };
        // @ts-expect-error — `aria-description` describes the row inline
        const descriptionProps: WithheldRowProps = { info, 'aria-description': 'Filed by Holt' };
        // @ts-expect-error — `children` is a body; a withheld row has none
        const childrenProps: WithheldRowProps = { info, children: 'The full text of the report' };
        // The two channels JSX does check are pinned in JSX as well.
        // @ts-expect-error `title` on the element itself
        const withTitle = <WithheldRow info={info} title="Raid on Hurston" />;
        // @ts-expect-error a body between the tags
        const withChildren = <WithheldRow info={info}>The full text of the report</WithheldRow>;
        expect([titleProps, labelProps, labelledByProps, describedByProps, descriptionProps, childrenProps, withTitle, withChildren]).toHaveLength(8);
        // `role` is deliberately still passable — the integrator says what the row IS, not what it holds.
        const roleProps: WithheldRowProps = { info, role: 'row' };
        const withRole = <WithheldRow {...roleProps} />;
        expect(withRole).toBeTruthy();
    });

    it('at runtime a loosely typed spread cannot name, describe, tooltip or fill the row — role still passes', () => {
        const smuggled = {
            title: 'Raid on Hurston',
            'aria-label': 'Raid on Hurston',
            'aria-labelledby': 'leak-name',
            'aria-describedby': 'leak-desc',
            'aria-description': 'Filed by Holt',
            children: 'The full text of the report',
            role: 'row',
            'data-testid': 'w',
        } as object;
        const { container } = render(
            <>
                <span id="leak-name">Mara Voss</span>
                <span id="leak-desc">Filed by Holt</span>
                <WithheldRow info={{ reason: 'Above your clearance' }} {...smuggled} />
            </>,
        );
        const root = screen.getByTestId('w');
        expect(root).toHaveAttribute('role', 'row');
        expect(root).not.toHaveAttribute('title');
        expect(root).not.toHaveAttribute('aria-labelledby');
        expect(root).not.toHaveAttribute('aria-describedby');
        expect(root).not.toHaveAttribute('aria-description');
        expect(root).toHaveAttribute('aria-label', 'Withheld · Above your clearance');
        // The behaviour that matters: the name a reader hears is the mechanism, not the
        // labelledby target that is sitting right there in the DOM, and there is no description.
        expect(root).toHaveAccessibleName('Withheld · Above your clearance');
        expect(root).not.toHaveAccessibleDescription();
        expect(root.textContent).not.toContain('full text');
        // Nothing of it reaches the row's own markup either.
        expect(root.outerHTML).not.toContain('Raid on Hurston');
        expect(root.outerHTML).not.toContain('Filed by Holt');
        expect(root.outerHTML).not.toContain('leak-');
        expect(container.querySelector('#leak-name')).not.toBeNull();
    });
});

const REASONS = [
    { count: 1, mechanism: 'Above your clearance', how: 'Your clearance is set by an officer in Admin › Vetting' },
    { count: 1, mechanism: 'Client-identifying marker', how: 'Set by whoever filed the entry; no clearance overrides it' },
];

describe('WithheldSummary — keeps its count', () => {
    it('renders nothing at zero — a panel about what was not hidden is a claim it cannot make', () => {
        const { container } = render(<WithheldSummary withheld={0} total={6} what="entries" reasons={[]} />);
        expect(container.firstElementChild).toBeNull();
        expect(container.textContent).toBe('');
    });

    it('states the ratio in words and is a note', () => {
        render(<WithheldSummary withheld={2} total={6} what="entries" reasons={REASONS} />);
        const note = screen.getByRole('note');
        expect(note).toHaveTextContent('2 of 6 entries are withheld');
        expect(note).not.toHaveTextContent('%');
    });

    it('the ratio line never says "at your clearance": a client-identifying marker is not a clearance matter', () => {
        render(<WithheldSummary withheld={2} total={6} what="entries" reasons={REASONS} />);
        const ratio = screen.getByText(/entries are withheld/);
        expect(ratio.textContent?.trim()).toBe('2 of 6 entries are withheld');
        expect(ratio).not.toHaveTextContent(/at your clearance/);
        // The mechanism for each is named under the disclosure instead, one line per reason.
        expect(screen.getByText(/1 client-identifying marker/)).toBeInTheDocument();
    });

    it('groups digits', () => {
        render(<WithheldSummary withheld={1204} total={8412} what="records" reasons={[{ count: 1204, mechanism: 'Above your clearance', how: 'Set in Admin › Vetting' }]} />);
        const note = screen.getByRole('note');
        expect(note).toHaveTextContent('1,204 of 8,412 records are withheld');
        expect(note).toHaveTextContent('1,204 above your clearance');
    });
});

describe('WithheldSummary — explains the mechanism, never the content', () => {
    it('lists one line per reason, mid-sentence, with the closing promise', () => {
        render(<WithheldSummary withheld={2} total={6} what="entries" reasons={REASONS} />);
        const items = screen.getAllByRole('listitem');
        expect(items.map((li) => li.textContent)).toEqual([
            '1 above your clearance. Your clearance is set by an officer in Admin › Vetting',
            '1 client-identifying marker. Set by whoever filed the entry; no clearance overrides it',
        ]);
        expect(screen.getByText('This panel never says what they are, who filed them, or who they concern.')).toBeInTheDocument();
    });

    it('the closing promise is a sentence at the 12px prose floor, not a mono microlabel', () => {
        render(<WithheldSummary withheld={2} total={6} what="entries" reasons={REASONS} />);
        const line = screen.getByText('This panel never says what they are, who filed them, or who they concern.');
        expect(line.tagName).toBe('P');
        expect(line.className).toContain('text-[12px]');
        expect(line.className).not.toContain('font-mono');
        expect(line.className).not.toContain('uppercase');
        expect(line.className).not.toMatch(/text-\[(9\.5|10|10\.5|11)px\]/);
        // It stays inside the disclosure, after the reasons.
        expect(line.closest('details')).not.toBeNull();
    });

    it('lowers only the first letter, so a level keeps its capital', () => {
        render(<WithheldSummary withheld={1} total={3} what="entries" reasons={[{ count: 1, mechanism: 'Above L3', how: 'Set in Admin › Vetting' }]} />);
        expect(screen.getByRole('listitem')).toHaveTextContent('1 above L3. Set in Admin › Vetting');
    });

    it('is a real disclosure: the summary is focusable and toggles the reasons open and shut', () => {
        const { container } = render(<WithheldSummary withheld={2} total={6} what="entries" reasons={REASONS} />);
        const details = container.querySelector('details');
        const summary = container.querySelector('summary');
        expect(details).not.toBeNull();
        expect(summary).not.toBeNull();
        if (details === null || summary === null) return;

        expect(summary).toHaveTextContent('Why am I seeing this?');
        // Closed by default: the reasons are inside the details, not on screen.
        expect(details).not.toHaveAttribute('open');
        expect(within(details).getAllByRole('listitem')[0]).not.toBeVisible();

        // Keyboard parity is the platform's: a <summary> is in the tab order and Enter / Space
        // activate it natively (jsdom synthesises no click from a key, so the click path — the
        // one a key press ends in — is what is driven here).
        summary.focus();
        expect(document.activeElement).toBe(summary);

        fireEvent.click(summary);
        expect(details).toHaveAttribute('open');
        expect(within(details).getAllByRole('listitem')[0]).toBeVisible();

        fireEvent.click(summary);
        expect(details).not.toHaveAttribute('open');
    });
});
