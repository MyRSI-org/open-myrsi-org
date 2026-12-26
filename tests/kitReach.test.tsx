import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, within } from '@testing-library/react';
import React from 'react';
import Reach, { ReachProps } from '../components/shared/ui/surface/Reach';

// v16 kit — Reach.
//
// The rule under test: a count of HUMANS, not of channels; unreachable is part of the reach
// and is named when the caller may name them; and there is no confirm step — the count is
// the confirmation.
//
// On the names: they are in the client only because the caller was permitted to pass them —
// that gate is the server's, not this component's. The tap REVEALS, it does not fetch. The
// "not in the DOM before the tap" assertions below pin when the Popover mounts its list (on
// open, on both of its paths: jsdom has no Popover API, so the panel itself is only in the
// DOM while open; a Popover-API browser keeps the hidden panel shell in the DOM and mounts
// the list on open). They are a mount-timing check, not a privacy boundary.

const channels = [
    { key: 'app', label: 'In the app', count: 23 },
    { key: 'discord', label: 'Discord only', count: 18 },
    { key: 'push', label: 'Push device', count: 29 },
];

const base: ReachProps = {
    total: 41,
    channels,
    unreachable: { count: 3, why: 'no push device, not in the guild, not signed in' },
    send: { onSend: () => {} },
};

const renderReach = (over: Partial<ReachProps> = {}) => render(<Reach {...base} {...over} />);

describe('Reach — the figure is a count of humans', () => {
    it('renders the eyebrow and "41 people", and names the group by them', () => {
        const { getByRole, getByText } = renderReach();
        expect(getByText('This will reach')).toBeInTheDocument();
        expect(getByText('41 people')).toBeInTheDocument();
        // aria-labelledby: the block's accessible name IS the reach.
        expect(getByRole('group', { name: /This will reach\s*41 people/ })).toBeInTheDocument();
    });

    it('prints the humans total, never the channel sum (23 + 18 + 29 = 70 is one person three times)', () => {
        const { queryByText, getByText } = renderReach();
        expect(getByText('41 people')).toBeInTheDocument();
        expect(queryByText(/70/)).toBeNull();
    });

    it('groups digits and says "person" for one', () => {
        const { getByText, rerender } = renderReach({ total: 4312 });
        expect(getByText('4,312 people')).toBeInTheDocument();
        expect(getByText('Send to 4,312')).toBeInTheDocument();
        rerender(<Reach {...base} total={1} />);
        expect(getByText('1 person')).toBeInTheDocument();
    });

    it('the figure is a polite live region so a narrowed count is read out', () => {
        const { getByRole } = renderReach();
        const status = getByRole('status');
        expect(status).toHaveTextContent('41 people');
    });
});

describe('Reach — the audience says who the figure counts', () => {
    it('renders beside the figure, inside the live region, and is part of the group\'s name', () => {
        const { getByRole, getByText } = renderReach({ audience: 'Every member who gets emergency messages' });
        const status = getByRole('status');
        // Inside the region: a narrowing that changes who it reaches is read out with the count.
        expect(status).toHaveTextContent(/41 people\s*·\s*Every member who gets emergency messages/);
        expect(getByText('Every member who gets emergency messages').closest('[role="status"]')).toBe(status);
        expect(getByRole('group', { name: /This will reach\s*41 people\s*Every member who gets emergency messages/ })).toBeInTheDocument();
    });

    it('the separating dot is not read out', () => {
        const { container } = renderReach({ audience: 'Your wing' });
        const audience = container.querySelector('[data-slot="audience"]') as HTMLElement;
        expect(audience).not.toBeNull();
        expect(audience.querySelector('[aria-hidden="true"]')?.textContent).toBe('· ');
    });

    it('absent: nothing beside the figure', () => {
        const { container, getByRole } = renderReach();
        expect(container.querySelector('[data-slot="audience"]')).toBeNull();
        expect(getByRole('status').textContent).toBe('This will reach41 people');
    });

    it('stays beside "Nobody" too: the sender reads who would have been counted', () => {
        const { getByRole } = renderReach({ total: 0, channels: [], unreachable: { count: 0 }, audience: 'Your wing' });
        expect(getByRole('status')).toHaveTextContent(/Nobody\s*·\s*Your wing/);
    });
});

describe('Reach — the caller\'s own unreachable sentence', () => {
    const line = '3 have no push device and aren\'t on a net. They\'ll see it when they open the app or Discord.';

    it('replaces "cannot be reached at all", word for word, and keeps the glyph', () => {
        const { getByText, queryByText, container } = renderReach({ unreachable: { count: 3, why: 'should not show', line } });
        expect(getByText(line)).toBeInTheDocument();
        expect(queryByText(/cannot be reached/)).toBeNull();
        expect(queryByText(/should not show/)).toBeNull();
        expect(container.querySelector('.fa-triangle-exclamation')).not.toBeNull();
    });

    it.each([
        ['zero', 0],
        ['NaN', NaN],
        ['negative', -1],
        ['Infinity', Infinity],
    ])('a %s count is silence, whatever the line says', (_label, count) => {
        const { queryByText, container } = renderReach({ unreachable: { count, line } });
        expect(queryByText(line)).toBeNull();
        expect(container.querySelector('.fa-triangle-exclamation')).toBeNull();
    });

    it('names, when the caller may give them, are still offered beside the caller\'s sentence', () => {
        const { getByRole } = renderReach({ unreachable: { count: 1, line: 'One is out of reach.', names: ['Mara Voss'] } });
        fireEvent.click(getByRole('button', { name: 'Named on tap' }));
        expect(within(getByRole('dialog', { name: 'Cannot be reached' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Mara Voss']);
    });
});

describe('Reach — channels', () => {
    it('renders each channel as a dt/dd pair with grouped tabular digits', () => {
        const { container } = renderReach({ channels: [...channels, { key: 'mail', label: 'Mail', count: 1204 }] });
        const dl = container.querySelector('dl');
        expect(dl).not.toBeNull();
        const dts = Array.from((dl as HTMLElement).querySelectorAll('dt')).map((el) => el.textContent);
        const dds = Array.from((dl as HTMLElement).querySelectorAll('dd')).map((el) => el.textContent);
        expect(dts).toEqual(['In the app', 'Discord only', 'Push device', 'Mail']);
        expect(dds).toEqual(['23', '18', '29', '1,204']);
        for (const dd of (dl as HTMLElement).querySelectorAll('dd')) expect(dd.className).toContain('tabular-nums');
    });

    it('renders no list when there are no channels', () => {
        const { container } = renderReach({ channels: [] });
        expect(container.querySelector('dl')).toBeNull();
    });

    it.each([
        ['NaN', NaN],
        ['negative', -4],
        ['Infinity', Infinity],
        ['-Infinity', -Infinity],
    ])('a %s channel count prints "—", never the raw value', (_label, count) => {
        const { container, queryByText } = renderReach({ channels: [{ key: 'app', label: 'In the app', count: 23 }, { key: 'bad', label: 'Discord only', count }] });
        const dds = Array.from((container.querySelector('dl') as HTMLElement).querySelectorAll('dd')).map((el) => el.textContent);
        expect(dds).toEqual(['23', '·']);
        expect(queryByText(/NaN|Infinity|-4/)).toBeNull();
    });
});

describe('Reach — unreachable is part of the reach', () => {
    it('states the count and the mechanism', () => {
        const { getByText } = renderReach();
        expect(getByText('3 people cannot be reached at all · no push device, not in the guild, not signed in')).toBeInTheDocument();
    });

    it('states the count alone when no mechanism is given, and "person" for one', () => {
        const { getByText } = renderReach({ unreachable: { count: 1 } });
        expect(getByText('1 person cannot be reached at all')).toBeInTheDocument();
    });

    it('offers no "Named on tap" when names are absent', () => {
        const { queryByRole } = renderReach();
        expect(queryByRole('button', { name: 'Named on tap' })).toBeNull();
    });

    it('offers no "Named on tap" when names is an empty list', () => {
        const { queryByRole } = renderReach({ unreachable: { count: 3, names: [] } });
        expect(queryByRole('button', { name: 'Named on tap' })).toBeNull();
    });

    it('with names: the button opens a dialog "Cannot be reached" listing them, and the names are not in the DOM before that', () => {
        const names = ['Mara Voss', 'T. Holt', 'Ren Adair'];
        const { getByRole, queryByRole, queryByText } = renderReach({ unreachable: { count: 3, why: 'not signed in', names } });
        for (const n of names) expect(queryByText(n)).toBeNull();
        const trigger = getByRole('button', { name: 'Named on tap' });
        expect(trigger.tagName).toBe('BUTTON');
        expect(trigger).toHaveAttribute('type', 'button');
        expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
        expect(queryByRole('dialog')).toBeNull();
        fireEvent.click(trigger);
        const dialog = getByRole('dialog', { name: 'Cannot be reached' });
        const items = within(dialog).getAllByRole('listitem').map((li) => li.textContent);
        expect(items).toEqual(names);
        expect(trigger).toHaveAttribute('aria-expanded', 'true');
    });

    it('a zero renders NO unreachable line — silence, never "Everyone can be reached." (a claim the app cannot make)', () => {
        const { queryByText, queryByRole, container } = renderReach({ unreachable: { count: 0, why: 'not signed in', names: ['Should never show'] } });
        expect(queryByText(/can be reached/i)).toBeNull();
        expect(queryByText(/cannot be reached/)).toBeNull();
        expect(queryByText(/^0 /)).toBeNull();
        expect(queryByText('Should never show')).toBeNull();
        expect(queryByText(/not signed in/)).toBeNull();
        expect(queryByRole('button', { name: 'Named on tap' })).toBeNull();
        expect(container.querySelector('.fa-triangle-exclamation')).toBeNull();
        // The rest of the block is untouched by the silence.
        expect(queryByText('41 people')).toBeInTheDocument();
        expect(queryByRole('button', { name: 'Send to 41' })).toBeInTheDocument();
    });

    it.each([
        ['NaN', NaN],
        ['negative', -2],
        ['Infinity', Infinity],
        ['-Infinity', -Infinity],
    ])('a %s count is not a count: no line, no glyph, no names button, no raw value', (_label, count) => {
        const { queryByText, queryByRole, container } = renderReach({ unreachable: { count, why: 'not in the guild', names: ['Mara Voss'] } });
        expect(queryByText(/cannot be reached/)).toBeNull();
        expect(queryByText(/can be reached/i)).toBeNull();
        expect(queryByText(/NaN|Infinity|-2/)).toBeNull();
        expect(queryByText(/not in the guild/)).toBeNull();
        expect(queryByText('Mara Voss')).toBeNull();
        expect(queryByRole('button', { name: 'Named on tap' })).toBeNull();
        expect(container.querySelector('.fa-triangle-exclamation')).toBeNull();
        // The send still stands: a bad unreachable figure does not block a real reach.
        expect(queryByRole('button', { name: 'Send to 41' })).toBeInTheDocument();
    });
});

describe('Reach — send: no confirm step', () => {
    it('the send button carries the count and fires onSend once, with no dialog in between', () => {
        const onSend = vi.fn();
        const { getByRole, queryByRole } = renderReach({ send: { onSend } });
        const btn = getByRole('button', { name: 'Send to 41' });
        expect(btn.tagName).toBe('BUTTON');
        expect(btn).toHaveAttribute('type', 'button');
        fireEvent.click(btn);
        expect(onSend).toHaveBeenCalledTimes(1);
        expect(queryByRole('dialog')).toBeNull();
        expect(queryByRole('alertdialog')).toBeNull();
    });

    it('a custom label replaces the default', () => {
        const { getByRole, queryByRole } = renderReach({ send: { onSend: () => {}, label: 'Publish to 41' } });
        expect(getByRole('button', { name: 'Publish to 41' })).toBeInTheDocument();
        expect(queryByRole('button', { name: 'Send to 41' })).toBeNull();
    });

    it('send.disabled greys the button and a click does nothing', () => {
        const onSend = vi.fn();
        const { getByRole } = renderReach({ send: { onSend, disabled: true } });
        const btn = getByRole('button', { name: 'Send to 41' });
        expect(btn).toBeDisabled();
        fireEvent.click(btn);
        expect(onSend).not.toHaveBeenCalled();
    });

    // The rule stays (no confirm, onSend once, above); the sentence goes. The footer holds the
    // actions and nothing else.
    it('the footer carries the actions and no designer note', () => {
        const { getByRole, queryByText } = renderReach({ narrow: { label: 'Narrow to my wing (9)', onNarrow: () => {} } });
        expect(queryByText(/no confirm step|count is the confirmation/i)).toBeNull();
        const send = getByRole('button', { name: 'Send to 41' });
        const footer = send.parentElement as HTMLElement;
        expect(Array.from(footer.children).map((el) => el.textContent)).toEqual(['Send to 41', 'Narrow to my wing (9)']);
    });
});

describe('Reach — nobody', () => {
    it('total 0: the figure reads "Nobody" in the risk tone and the send button is rendered out', () => {
        const onSend = vi.fn();
        const { getByText, queryByRole, queryByText } = renderReach({ total: 0, channels: [], unreachable: { count: 0 }, send: { onSend } });
        const figure = getByText('Nobody');
        expect(figure.className).toContain('text-risk-soft');
        expect(queryByText(/0 people/)).toBeNull();
        expect(queryByRole('button', { name: /^Send/ })).toBeNull();
        // Nobody reached AND nobody unreachable: no unreachable line of any kind.
        expect(queryByText(/can be reached/i)).toBeNull();
        expect(queryByText(/cannot be reached/)).toBeNull();
    });

    it('total 0 with unreachable people still names how many cannot be reached', () => {
        const { getByText } = renderReach({ total: 0, channels: [], unreachable: { count: 3, why: 'not in the guild' } });
        expect(getByText('Nobody')).toBeInTheDocument();
        expect(getByText('3 people cannot be reached at all · not in the guild')).toBeInTheDocument();
    });

    it('total 0 keeps Narrow when given (it is how the sender changes who this reaches)', () => {
        const onNarrow = vi.fn();
        const { getByRole } = renderReach({ total: 0, unreachable: { count: 0 }, narrow: { label: 'Widen to the org (412)', onNarrow } });
        fireEvent.click(getByRole('button', { name: 'Widen to the org (412)' }));
        expect(onNarrow).toHaveBeenCalledTimes(1);
    });
});

describe('Reach — narrow', () => {
    it('renders only with a handler', () => {
        const { queryByRole } = renderReach();
        expect(queryByRole('button', { name: /Narrow/ })).toBeNull();
    });

    it('renders the caller\'s label and fires onNarrow, not onSend', () => {
        const onSend = vi.fn();
        const onNarrow = vi.fn();
        const { getByRole } = renderReach({ send: { onSend }, narrow: { label: 'Narrow to my wing (9)', onNarrow } });
        fireEvent.click(getByRole('button', { name: 'Narrow to my wing (9)' }));
        expect(onNarrow).toHaveBeenCalledTimes(1);
        expect(onSend).not.toHaveBeenCalled();
    });
});

describe('Reach — busy', () => {
    it('the primary reads "Sending…", is disabled and aria-busy; narrow is held too', () => {
        const onSend = vi.fn();
        const onNarrow = vi.fn();
        const { getByRole, queryByRole } = renderReach({ busy: true, send: { onSend }, narrow: { label: 'Narrow to my wing (9)', onNarrow } });
        const btn = getByRole('button', { name: 'Sending…' });
        expect(btn).toBeDisabled();
        expect(btn).toHaveAttribute('aria-busy', 'true');
        expect(queryByRole('button', { name: 'Send to 41' })).toBeNull();
        fireEvent.click(btn);
        expect(onSend).not.toHaveBeenCalled();
        const narrow = getByRole('button', { name: 'Narrow to my wing (9)' });
        expect(narrow).toBeDisabled();
        fireEvent.click(narrow);
        expect(onNarrow).not.toHaveBeenCalled();
    });
});

describe('Reach — note, className, rest', () => {
    it('renders the note', () => {
        const { getByText } = renderReach({ note: 'An EAM ignores quiet hours and cannot be muted. That is why it says so here.' });
        expect(getByText('An EAM ignores quiet hours and cannot be muted. That is why it says so here.')).toBeInTheDocument();
    });

    it('appends className to the root and spreads rest attributes onto it', () => {
        const { getByRole } = renderReach({ className: 'mt-4', 'data-testid': 'reach' } as Partial<ReachProps>);
        const root = getByRole('group');
        expect(root.className).toContain('mt-4');
        expect(root.className).toContain('bg-panel');
        expect(root).toHaveAttribute('data-testid', 'reach');
    });
});

describe('Reach — role and name are fixed', () => {
    it('role, aria-label and aria-labelledby are not props: each is a type error', () => {
        // @ts-expect-error `role` is fixed to "group"; the block is not re-rolable
        const withRole: ReachProps = { ...base, role: 'region' };
        // @ts-expect-error the group is named by its own figure; `aria-label` is not a prop
        const withLabel: ReachProps = { ...base, 'aria-label': 'Hijacked' };
        // @ts-expect-error `aria-labelledby` is fixed to the figure
        const withLabelledBy: ReachProps = { ...base, 'aria-labelledby': 'elsewhere' };
        expect([withRole, withLabel, withLabelledBy].length).toBe(3);
    });

    it('a loosely typed spread cannot re-role the group, rename it, or point its name elsewhere', () => {
        const hostile = {
            role: 'region',
            'aria-label': 'Hijacked',
            'aria-labelledby': 'somewhere-else',
            'data-testid': 'reach',
        } as unknown as Partial<ReachProps>;
        const { getByRole, queryByRole, getByTestId } = renderReach(hostile);
        const root = getByTestId('reach');
        expect(root).toHaveAttribute('role', 'group');
        expect(root).not.toHaveAttribute('aria-label');
        expect(root.getAttribute('aria-labelledby')).not.toBe('somewhere-else');
        // The name still resolves through aria-labelledby to the figure, not to the stray label.
        expect(getByRole('group', { name: /This will reach\s*41 people/ })).toBe(root);
        expect(queryByRole('group', { name: 'Hijacked' })).toBeNull();
        expect(queryByRole('region')).toBeNull();
        // Other rest attributes still land — the spread is kept, only the three are pinned.
        expect(root).toHaveAttribute('data-testid', 'reach');
    });
});
