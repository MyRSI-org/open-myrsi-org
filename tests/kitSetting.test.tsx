import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, act, screen, within } from '@testing-library/react';
import React, { useState } from 'react';
import Setting, { SettingProps } from '../components/shared/ui/surface/Setting';

// Behaviour and the rule, not markup: what each part says in each state, that the switch
// never calls onChange without the confirm, the pending state while the change is out, the
// honest zero, the rendered-out switch, and that no copy in any state offers a purchase.
//
// The Modal is a native <dialog>; tests/setup.ts stubs showModal()/close(). The confirm is
// mounted only while a question is open, so "closed" is "no <dialog> in the document".

const NAME = 'Can members sell things as the org?';
const EXPLAINER = 'When this is on, a listing can be posted by the organisation instead of by a person.';
const NOW = '0 of 14 live listings are the org’s. 412 members can list as themselves.';
const ALSO_TRUE = 'Stock below your own minimum levels still cannot be listed. That rule is not a setting.';

const base: Omit<SettingProps, 'checked' | 'onChange'> = {
    name: NAME,
    explainer: EXPLAINER,
    now: NOW,
    consequence: {
        count: 6,
        who: 'everyone holding marketplace:sell_as_org',
        what: 'the ability to commit org stock',
        not: 'Not the 412 who can list.',
        alsoTrue: ALSO_TRUE,
    },
    lands: [
        { label: 'Marketplace › Listings', href: '/marketplace/listings' },
        { label: 'Roles › who holds it', onOpen: () => undefined },
    ],
};

const dialog = (): HTMLDialogElement | null => document.querySelector('dialog');
const openDialog = (): HTMLDialogElement => {
    const d = dialog();
    if (!d) throw new Error('no confirm open');
    return d;
};
const switchEl = () => screen.getByRole('switch', { name: NAME });
// The count sits in its own <span> (tabular, bold), so getByText — which matches an element's
// own text nodes — never sees "6 people…" as one string. Match the paragraph's full text instead.
const sentences = (re: RegExp, root: ParentNode = document): HTMLParagraphElement[] =>
    Array.from(root.querySelectorAll('p')).filter((p) => re.test(p.textContent ?? ''));

/** The caller's half: owns `checked`, accepts the confirmed value. */
function Host({ initial = false, onChange, ...rest }: { initial?: boolean; onChange?: (next: boolean) => void | Promise<void> } & Partial<Omit<SettingProps, 'checked' | 'onChange'>>) {
    const [on, setOn] = useState(initial);
    return (
        <Setting
            {...base}
            {...rest}
            checked={on}
            onChange={async (next) => { await onChange?.(next); setOn(next); }}
        />
    );
}

describe('Setting — the six parts', () => {
    it('renders the name as the switch’s label, the explainer, and the three eyebrowed blocks', () => {
        render(<Setting {...base} checked={false} onChange={() => undefined} />);
        // 1 — the plain name names the control.
        const sw = switchEl();
        expect(sw).toHaveAccessibleName(NAME);
        // 2 — the explainer is part of the switch's description, under the name.
        expect(screen.getByText(EXPLAINER)).toBeInTheDocument();
        expect(sw).toHaveAccessibleDescription(`${EXPLAINER} 6 people would gain the ability to commit org stock.`);
        // 3, 4, 5 — the eyebrows and their content.
        expect(screen.getByText('What it is doing now')).toBeInTheDocument();
        expect(screen.getByText(NOW, { exact: false })).toBeInTheDocument();
        expect(screen.getByText('Consequence, in people')).toBeInTheDocument();
        expect(screen.getByText('everyone holding marketplace:sell_as_org', { exact: false })).toBeInTheDocument();
        expect(screen.getByText('Not the 412 who can list.')).toBeInTheDocument();
        expect(screen.getByText(ALSO_TRUE)).toBeInTheDocument();
        expect(screen.getByText('Where this lands')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Marketplace › Listings' })).toHaveAttribute('href', '/marketplace/listings');
        expect(screen.getByRole('button', { name: 'Roles › who holds it' })).toHaveAttribute('type', 'button');
    });

    it('part 6 is the erratum: there is no save bar and no Save control anywhere', () => {
        render(<Setting {...base} checked onChange={() => undefined} />);
        expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
        expect(document.body.textContent).not.toMatch(/save/i);
    });

    it('is a region named by the question', () => {
        render(<Setting {...base} checked={false} onChange={() => undefined} />);
        expect(screen.getByRole('region', { name: NAME })).toBeInTheDocument();
    });

    it('part 3 prefixes `now` with the state word: On. / Off — the org’s choice.', () => {
        const { rerender } = render(<Setting {...base} checked={false} onChange={() => undefined} />);
        expect(screen.getByText('Off. The org’s choice.')).toBeInTheDocument();
        expect(screen.queryByText('On.')).toBeNull();

        rerender(<Setting {...base} checked onChange={() => undefined} />);
        expect(screen.getByText('On.')).toBeInTheDocument();
        expect(screen.queryByText('Off. The org’s choice.')).toBeNull();
        // The numbers follow the word in the same sentence.
        expect(screen.getByText('On.').parentElement).toHaveTextContent(`On. ${NOW}`);
    });

    it('a place with neither href nor onOpen is named, not offered', () => {
        render(<Setting {...base} lands={[{ label: 'Admin › Vetting' }]} checked={false} onChange={() => undefined} />);
        expect(screen.getByText('Admin › Vetting')).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Admin › Vetting' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Admin › Vetting' })).toBeNull();
    });

    it('an onOpen place is a button that calls its handler', () => {
        const onOpen = vi.fn();
        render(<Setting {...base} lands={[{ label: 'Roles', onOpen }]} checked={false} onChange={() => undefined} />);
        fireEvent.click(screen.getByRole('button', { name: 'Roles' }));
        expect(onOpen).toHaveBeenCalledTimes(1);
    });

    it('no places → no "Where this lands" block at all', () => {
        render(<Setting {...base} lands={[]} checked={false} onChange={() => undefined} />);
        expect(screen.queryByText('Where this lands')).toBeNull();
    });
});

describe('Setting — the consequence, in people', () => {
    it('off → the count would GAIN; on → the count would LOSE', () => {
        const { rerender } = render(<Setting {...base} checked={false} onChange={() => undefined} />);
        expect(sentences(/^6 people would gain the ability to commit org stock, everyone holding marketplace:sell_as_org\.$/)).toHaveLength(1);
        expect(document.body.textContent).not.toMatch(/would lose/);

        rerender(<Setting {...base} checked onChange={() => undefined} />);
        expect(sentences(/^6 people would lose the ability to commit org stock, everyone holding marketplace:sell_as_org\.$/)).toHaveLength(1);
        expect(document.body.textContent).not.toMatch(/would gain/);
    });

    it('the count is grouped and tabular, and "1 person" is singular', () => {
        const { rerender } = render(
            <Setting {...base} consequence={{ count: 1204, who: 'everyone with a linked Discord' }} checked={false} onChange={() => undefined} />,
        );
        const count = screen.getByText('1,204');
        expect(count).toHaveClass('tabular-nums');
        expect(count.parentElement).toHaveTextContent('1,204 people would gain this, everyone with a linked Discord.');

        rerender(<Setting {...base} consequence={{ count: 1, who: 'the one member holding it' }} checked onChange={() => undefined} />);
        expect(screen.getByText('1').parentElement).toHaveTextContent('1 person would lose this, the one member holding it.');
        expect(document.body.textContent).not.toMatch(/1 people/);
    });

    it('alsoTrue is prose at the 12px floor under part 4 — two sentences are never a mono microlabel', () => {
        render(<Setting {...base} checked={false} onChange={() => undefined} />);
        const line = screen.getByText(ALSO_TRUE);
        expect(line.tagName).toBe('P');
        expect(line).toHaveClass('text-[12px]');
        expect(line).toHaveClass('text-mute');
        // Neither the line nor anything above it is the mono eyebrow style.
        expect(line).not.toHaveClass('font-mono');
        expect(line).not.toHaveClass('uppercase');
        expect(line).not.toHaveClass('text-[9.5px]');
        expect(line.closest('.font-mono')).toBeNull();
        // It sits under part 4, after the ruled-out number, inside the same block as its eyebrow.
        expect(line.previousElementSibling).toHaveTextContent('Not the 412 who can list.');
        expect(line.parentElement).toContainElement(screen.getByText('Consequence, in people'));
    });

    it('nobody affected is said in words — never "0 people" — and the rest still renders', () => {
        render(
            <Setting
                {...base}
                consequence={{ count: 0, who: 'everyone holding marketplace:sell_as_org', not: 'Not the 412 who can list.' }}
                checked={false}
                onChange={() => undefined}
            />,
        );
        expect(screen.getAllByText('No one gains or loses anything by this.').length).toBeGreaterThan(0);
        expect(document.body.textContent).not.toMatch(/\b0 people\b/);
        expect(document.body.textContent).not.toMatch(/would gain/);
        expect(screen.getByText('Not the 412 who can list.')).toBeInTheDocument();
    });
});

// The words-only form. The switch that publishes a page hands it to anyone holding the address:
// an audience nobody can count. Counting it as 0 made the card AND the confirm say "No one
// gains or loses anything by this." before the one flip that gives strangers a page. The worded
// form names the audience instead, as ONE headline sentence in the card, in the switch's own
// line and in the confirm — where the number would sit — with `not` and `alsoTrue` under it
// exactly as the counted form carries them.
describe('Setting — the consequence, in words (an audience nobody can count)', () => {
    const PAGE = 'Public page';
    const NOT = 'It does not list you in the directory. That is the second switch, and it stays off.';
    const REVERSIBLE = 'Reversible, immediately: unpublishing takes the page down at once.';
    const worded: Omit<SettingProps, 'checked' | 'onChange'> = {
        name: PAGE,
        explainer: 'This page becomes readable without signing in.',
        now: 'Nobody outside the org can see it.',
        consequence: { audience: 'Anyone with the address', gains: 'this page, exactly as previewed', not: NOT, alsoTrue: REVERSIBLE },
        lands: [],
    };
    const GAINS = 'Anyone with the address gains this page, exactly as previewed.';
    const LOSES = 'Anyone with the address loses this page, exactly as previewed.';
    const pageSwitch = () => screen.getByRole('switch', { name: PAGE });

    it('off: the card’s headline names the audience — never the honest zero, never "0 people"', () => {
        render(<Setting {...worded} checked={false} onChange={() => undefined} />);
        // The card's paragraph (the switch's own line carries the same sentence in a span).
        const [line] = sentences(new RegExp(`^${GAINS.replace(/[.,]/g, '\\$&')}$`));
        expect(line).toBeDefined();
        expect(line.tagName).toBe('P');
        expect(line).toHaveClass('text-[13px]', 'text-ink-2');
        expect(line.parentElement).toContainElement(screen.getByText('Consequence, in people'));
        expect(screen.queryByText('No one gains or loses anything by this.')).toBeNull();
        expect(document.body.textContent).not.toMatch(/\b0 people\b/);
        expect(document.body.textContent).not.toMatch(/would (gain|lose)/);
        // The two lines under it are the counted form's, unchanged.
        expect(line.nextElementSibling).toHaveTextContent(NOT);
        expect(screen.getByText(REVERSIBLE)).toHaveClass('text-[12px]');
    });

    it('the switch’s own line reads the same sentence, as its description', () => {
        render(<Setting {...worded} checked={false} onChange={() => undefined} />);
        expect(pageSwitch()).toHaveAccessibleDescription(`${worded.explainer} ${GAINS}`);
        // The same sentence, so it appears twice: the switch's line and the card's headline.
        expect(screen.getAllByText(GAINS)).toHaveLength(2);
    });

    it('on: the audience LOSES it — the sentence follows the switch like the counted verb does', () => {
        render(<Setting {...worded} checked onChange={() => undefined} />);
        expect(screen.getAllByText(LOSES)).toHaveLength(2);
        expect(screen.queryByText(GAINS)).toBeNull();
        expect(screen.getByText('On.')).toBeInTheDocument();
    });

    it('the confirm carries the headline in the number’s place, then `not`; the primary is "Turn on" — there is no count to name', () => {
        const onChange = vi.fn();
        render(<Setting {...worded} checked={false} onChange={onChange} />);
        fireEvent.click(pageSwitch());
        const d = openDialog();
        expect(within(d).getByRole('heading', { name: `Turn on: ${PAGE}` })).toBeInTheDocument();
        expect(within(d).getByText(GAINS)).toBeInTheDocument();
        expect(within(d).getByText(NOT)).toBeInTheDocument();
        expect(within(d).queryByText('No one gains or loses anything by this.')).toBeNull();
        expect(within(d).queryByText(/people/)).toBeNull();
        expect(within(d).getByRole('button', { name: 'Turn on' })).toBeInTheDocument();
        expect(within(d).getByRole('button', { name: 'Keep it off' })).toBeInTheDocument();
        expect(onChange).not.toHaveBeenCalled();
        // The headline precedes `not` inside the dialog, as in the card.
        const gains = within(d).getByText(GAINS);
        expect(gains.tagName).toBe('P');
        expect(gains.nextElementSibling).toHaveTextContent(NOT);
    });

    it('turning it off asks with "loses" and confirms with onChange(false)', async () => {
        const onChange = vi.fn();
        render(<Setting {...worded} checked onChange={onChange} />);
        fireEvent.click(pageSwitch());
        const d = openDialog();
        expect(within(d).getByRole('heading', { name: `Turn off: ${PAGE}` })).toBeInTheDocument();
        expect(within(d).getByText(LOSES)).toBeInTheDocument();
        expect(within(d).queryByText(GAINS)).toBeNull();
        await act(async () => { fireEvent.click(within(d).getByRole('button', { name: 'Turn off' })); });
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith(false);
        expect(dialog()).toBeNull();
    });

    it('confirming the publish calls onChange(true) once, exactly as the counted form does', async () => {
        const onChange = vi.fn();
        render(<Setting {...worded} checked={false} onChange={onChange} />);
        fireEvent.click(pageSwitch());
        await act(async () => { fireEvent.click(within(openDialog()).getByRole('button', { name: 'Turn on' })); });
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith(true);
    });

    it('disabled (rendered out) still shows the worded headline and no control', () => {
        render(<Setting {...worded} checked onChange={() => undefined} disabled />);
        expect(screen.queryByRole('switch')).toBeNull();
        expect(screen.getByText(LOSES)).toBeInTheDocument();
        expect(screen.getByText(NOT)).toBeInTheDocument();
    });

    it('the counted form is untouched beside it: the same render still counts, and the honest zero still says nobody', () => {
        const { rerender } = render(<Setting {...base} checked={false} onChange={() => undefined} />);
        expect(sentences(/^6 people would gain the ability to commit org stock, everyone holding marketplace:sell_as_org\.$/)).toHaveLength(1);
        expect(screen.getByText('6')).toHaveClass('tabular-nums');
        rerender(<Setting {...base} consequence={{ count: 0, who: 'nobody inside the org' }} checked={false} onChange={() => undefined} />);
        expect(screen.getAllByText('No one gains or loses anything by this.').length).toBeGreaterThan(0);
        fireEvent.click(switchEl());
        expect(within(openDialog()).getByRole('button', { name: 'Turn on' })).toBeInTheDocument();
    });

    it('the type: the worded form is `audience` + `gains`, both required; the counted form is `count` + `who`', () => {
        // Built, not rendered: the point is each compile error the directives pin.
        const ok: SettingProps['consequence'][] = [
            { audience: 'Anyone with the address', gains: 'this page' },
            { count: 6, who: 'everyone holding it' },
            { count: 0, who: 'nobody', not: 'Not them.', alsoTrue: 'Still true.' },
        ];
        // @ts-expect-error an audience with nothing gained is not a consequence
        const noGains: SettingProps['consequence'] = { audience: 'Anyone with the address' };
        // @ts-expect-error a gain with no audience is not a consequence
        const noAudience: SettingProps['consequence'] = { gains: 'this page' };
        expect(ok).toHaveLength(3);
        expect(noGains).toBeTruthy();
        expect(noAudience).toBeTruthy();
    });
});

describe('Setting — the flip is a confirm, never a click', () => {
    it('the switch opens the confirm and onChange is NOT called', () => {
        const onChange = vi.fn();
        render(<Setting {...base} checked={false} onChange={onChange} />);
        expect(dialog()).toBeNull();
        fireEvent.click(switchEl());
        const d = openDialog();
        expect(d.open).toBe(true);
        expect(within(d).getByRole('heading', { name: `Turn on: ${NAME}` })).toBeInTheDocument();
        expect(sentences(/^6 people gain the ability to commit org stock, everyone holding marketplace:sell_as_org\.$/, d)).toHaveLength(1);
        expect(within(d).getByText('Not the 412 who can list.')).toBeInTheDocument();
        expect(within(d).getByRole('button', { name: 'Turn on for 6 people' })).toBeInTheDocument();
        expect(within(d).getByRole('button', { name: 'Keep it off' })).toBeInTheDocument();
        expect(onChange).not.toHaveBeenCalled();
        // The switch still shows what the caller says.
        expect(switchEl()).toHaveAttribute('aria-checked', 'false');
    });

    it('the keyboard opens it too (Space on the switch), and the title reads the other way when on', () => {
        const onChange = vi.fn();
        render(<Setting {...base} checked onChange={onChange} />);
        fireEvent.keyDown(switchEl(), { key: ' ' });
        const d = openDialog();
        expect(within(d).getByRole('heading', { name: `Turn off: ${NAME}` })).toBeInTheDocument();
        expect(sentences(/^6 people lose the ability/, d)).toHaveLength(1);
        expect(within(d).getByRole('button', { name: 'Turn off for 6 people' })).toBeInTheDocument();
        expect(within(d).getByRole('button', { name: 'Keep it on' })).toBeInTheDocument();
        expect(onChange).not.toHaveBeenCalled();
    });

    it('Keep it → closes, nothing changes', () => {
        const onChange = vi.fn();
        render(<Host onChange={onChange} />);
        fireEvent.click(switchEl());
        fireEvent.click(within(openDialog()).getByRole('button', { name: 'Keep it off' }));
        expect(dialog()).toBeNull();
        expect(onChange).not.toHaveBeenCalled();
        expect(switchEl()).toHaveAttribute('aria-checked', 'false');
    });

    it('Esc (the dialog’s cancel event) → closes, nothing changes', () => {
        const onChange = vi.fn();
        render(<Host onChange={onChange} />);
        fireEvent.click(switchEl());
        fireEvent(openDialog(), new Event('cancel', { cancelable: true }));
        expect(dialog()).toBeNull();
        expect(onChange).not.toHaveBeenCalled();
        expect(switchEl()).toHaveAttribute('aria-checked', 'false');
    });

    it('confirm → onChange(next) exactly once, then the confirm closes and the switch shows the new state', async () => {
        const onChange = vi.fn();
        render(<Host onChange={onChange} />);
        fireEvent.click(switchEl());
        await act(async () => { fireEvent.click(within(openDialog()).getByRole('button', { name: 'Turn on for 6 people' })); });
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith(true);
        expect(dialog()).toBeNull();
        expect(switchEl()).toHaveAttribute('aria-checked', 'true');

        // And back the other way.
        fireEvent.click(switchEl());
        await act(async () => { fireEvent.click(within(openDialog()).getByRole('button', { name: 'Turn off for 6 people' })); });
        expect(onChange).toHaveBeenCalledTimes(2);
        expect(onChange).toHaveBeenLastCalledWith(false);
        expect(switchEl()).toHaveAttribute('aria-checked', 'false');
    });

    it('the pending state: while an async onChange is out the switch is held, the primary is busy, Keep it is held, a second confirm is ignored; then it settles', async () => {
        let settle: (() => void) | null = null;
        const onChange = vi.fn(() => new Promise<void>((resolve) => { settle = resolve; }));
        render(<Host onChange={onChange} />);
        fireEvent.click(switchEl());
        const d = openDialog();
        const primary = within(d).getByRole('button', { name: 'Turn on for 6 people' });
        await act(async () => { fireEvent.click(primary); });

        expect(onChange).toHaveBeenCalledTimes(1);
        expect(switchEl()).toBeDisabled();
        expect(primary).toHaveAttribute('aria-busy', 'true');
        expect(primary).toBeDisabled();
        // "Keep it off" can no longer keep anything: the change is out.
        expect(within(d).getByRole('button', { name: 'Keep it off' })).toBeDisabled();
        expect(screen.getByRole('region', { name: NAME })).toHaveAttribute('aria-busy', 'true');
        // A second confirm is ignored mid-flight, and a backdrop press still does not close it.
        fireEvent.click(primary);
        fireEvent.pointerDown(d);
        fireEvent.click(d);
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(dialog()).not.toBeNull();

        await act(async () => { settle?.(); });
        expect(dialog()).toBeNull();
        expect(switchEl()).not.toBeDisabled();
        expect(switchEl()).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByRole('region', { name: NAME })).not.toHaveAttribute('aria-busy');
    });

    describe('a hung onChange never leaves an uncloseable confirm', () => {
        /** Open the confirm and confirm it against a promise the test controls; returns the open dialog. */
        const flipAndHang = async (onChange: (next: boolean) => Promise<void>) => {
            render(<Host onChange={onChange} />);
            fireEvent.click(switchEl());
            const d = openDialog();
            await act(async () => { fireEvent.click(within(d).getByRole('button', { name: 'Turn on for 6 people' })); });
            expect(switchEl()).toBeDisabled();
            return d;
        };

        it('Esc closes the dialog without recalling the change: the switch stays held, then reflects checked once it settles', async () => {
            let settle: (() => void) | null = null;
            const onChange = vi.fn(() => new Promise<void>((resolve) => { settle = resolve; }));
            const d = await flipAndHang(onChange);

            fireEvent(d, new Event('cancel', { cancelable: true }));
            expect(dialog()).toBeNull();
            // Closed, not cancelled: the one call stands, the switch is still held and still off.
            expect(onChange).toHaveBeenCalledTimes(1);
            expect(switchEl()).toBeDisabled();
            expect(switchEl()).toHaveAttribute('aria-checked', 'false');
            expect(screen.getByRole('region', { name: NAME })).toHaveAttribute('aria-busy', 'true');

            await act(async () => { settle?.(); });
            expect(switchEl()).not.toBeDisabled();
            expect(switchEl()).toHaveAttribute('aria-checked', 'true');
            expect(screen.getByRole('region', { name: NAME })).not.toHaveAttribute('aria-busy');
            expect(dialog()).toBeNull();
        });

        it('the X does the same', async () => {
            let settle: (() => void) | null = null;
            const onChange = vi.fn(() => new Promise<void>((resolve) => { settle = resolve; }));
            const d = await flipAndHang(onChange);

            fireEvent.click(within(d).getByRole('button', { name: 'Close' }));
            expect(dialog()).toBeNull();
            expect(onChange).toHaveBeenCalledTimes(1);
            expect(switchEl()).toBeDisabled();

            await act(async () => { settle?.(); });
            expect(switchEl()).not.toBeDisabled();
            expect(switchEl()).toHaveAttribute('aria-checked', 'true');
        });

        it('a change that is closed away and then REJECTED releases the switch where it was', async () => {
            let fail: ((e: Error) => void) | null = null;
            const onChange = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
            const d = await flipAndHang(onChange);
            fireEvent(d, new Event('cancel', { cancelable: true }));
            expect(dialog()).toBeNull();
            expect(switchEl()).toBeDisabled();

            await act(async () => { fail?.(new Error('server said no')); });
            expect(switchEl()).not.toBeDisabled();
            expect(switchEl()).toHaveAttribute('aria-checked', 'false');
            expect(dialog()).toBeNull();
        });
    });

    describe('the confirm is persistent', () => {
        it('a press that lands on the backdrop — a double-click’s second click — does not close it; Esc does', () => {
            const onChange = vi.fn();
            render(<Setting {...base} checked={false} onChange={onChange} />);
            fireEvent.click(switchEl());
            const d = openDialog();
            // The Modal reads a click whose target is the <dialog> element itself, after a press
            // that started there, as the backdrop: the panel has no padding of its own.
            fireEvent.pointerDown(d);
            fireEvent.click(d);
            expect(dialog()).toBe(d);
            expect(d.open).toBe(true);
            expect(within(d).getByRole('heading', { name: `Turn on: ${NAME}` })).toBeInTheDocument();

            fireEvent(d, new Event('cancel', { cancelable: true }));
            expect(dialog()).toBeNull();
            expect(onChange).not.toHaveBeenCalled();
            expect(switchEl()).toHaveAttribute('aria-checked', 'false');
        });

        it('the X still cancels', () => {
            const onChange = vi.fn();
            render(<Setting {...base} checked={false} onChange={onChange} />);
            fireEvent.click(switchEl());
            fireEvent.click(within(openDialog()).getByRole('button', { name: 'Close' }));
            expect(dialog()).toBeNull();
            expect(onChange).not.toHaveBeenCalled();
        });
    });

    describe('a question checked has already answered is dropped', () => {
        it('checked flips under an open confirm (another admin’s settings_update) → no dialog, onChange never called, the switch follows', () => {
            const onChange = vi.fn();
            const { rerender } = render(<Setting {...base} checked={false} onChange={onChange} />);
            fireEvent.click(switchEl());
            expect(within(openDialog()).getByRole('heading', { name: `Turn on: ${NAME}` })).toBeInTheDocument();

            rerender(<Setting {...base} checked onChange={onChange} />);
            expect(dialog()).toBeNull();
            expect(onChange).not.toHaveBeenCalled();
            expect(switchEl()).toHaveAttribute('aria-checked', 'true');
            expect(switchEl()).not.toBeDisabled();
            expect(screen.getByRole('region', { name: NAME })).not.toHaveAttribute('aria-busy');
            expect(screen.getByText('On.')).toBeInTheDocument();
        });

        it('dropped, not hidden: when checked flips back the old question does not resurface, and the next click asks afresh', () => {
            const onChange = vi.fn();
            const { rerender } = render(<Setting {...base} checked={false} onChange={onChange} />);
            fireEvent.click(switchEl());
            openDialog();
            rerender(<Setting {...base} checked onChange={onChange} />);
            expect(dialog()).toBeNull();
            rerender(<Setting {...base} checked={false} onChange={onChange} />);
            expect(dialog()).toBeNull();
            expect(onChange).not.toHaveBeenCalled();

            fireEvent.click(switchEl());
            expect(within(openDialog()).getByRole('heading', { name: `Turn on: ${NAME}` })).toBeInTheDocument();
            expect(onChange).not.toHaveBeenCalled();
        });

        it('the same the other way round: on → off under an open "Turn off" confirm', () => {
            const onChange = vi.fn();
            const { rerender } = render(<Setting {...base} checked onChange={onChange} />);
            fireEvent.click(switchEl());
            expect(within(openDialog()).getByRole('heading', { name: `Turn off: ${NAME}` })).toBeInTheDocument();
            rerender(<Setting {...base} checked={false} onChange={onChange} />);
            expect(dialog()).toBeNull();
            expect(onChange).not.toHaveBeenCalled();
            expect(screen.getByText('Off. The org’s choice.')).toBeInTheDocument();
        });

        it('an optimistic caller that flips checked before its promise settles: the dialog goes at once, the switch stays held until it settles', async () => {
            let settle: (() => void) | null = null;
            const onChange = vi.fn(() => new Promise<void>((resolve) => { settle = resolve; }));
            function Optimistic() {
                const [on, setOn] = useState(false);
                return <Setting {...base} checked={on} onChange={(next) => { setOn(next); return onChange(); }} />;
            }
            render(<Optimistic />);
            fireEvent.click(switchEl());
            await act(async () => { fireEvent.click(within(openDialog()).getByRole('button', { name: 'Turn on for 6 people' })); });
            expect(onChange).toHaveBeenCalledTimes(1);
            expect(dialog()).toBeNull();
            expect(switchEl()).toHaveAttribute('aria-checked', 'true');
            expect(switchEl()).toBeDisabled();
            expect(screen.getByRole('region', { name: NAME })).toHaveAttribute('aria-busy', 'true');

            await act(async () => { settle?.(); });
            expect(switchEl()).not.toBeDisabled();
            expect(screen.getByRole('region', { name: NAME })).not.toHaveAttribute('aria-busy');
        });
    });

    it('a rejected onChange ends the pending state, closes the confirm, and the switch stays where it was', async () => {
        const onChange = vi.fn(() => Promise.reject(new Error('server said no')));
        render(<Setting {...base} checked={false} onChange={onChange} />);
        fireEvent.click(switchEl());
        await act(async () => { fireEvent.click(within(openDialog()).getByRole('button', { name: 'Turn on for 6 people' })); });
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(dialog()).toBeNull();
        expect(switchEl()).not.toBeDisabled();
        expect(switchEl()).toHaveAttribute('aria-checked', 'false');
    });

    it('nobody affected still asks — the confirm has no exception — and says so', () => {
        const onChange = vi.fn();
        render(<Setting {...base} consequence={{ count: 0, who: 'everyone holding marketplace:sell_as_org' }} checked={false} onChange={onChange} />);
        fireEvent.click(switchEl());
        const d = openDialog();
        expect(within(d).getByText('No one gains or loses anything by this.')).toBeInTheDocument();
        expect(within(d).getByRole('button', { name: 'Turn on' })).toBeInTheDocument();
        expect(within(d).queryByText(/0 people/)).toBeNull();
        expect(onChange).not.toHaveBeenCalled();
    });

    it('focus: the confirm never opens on its primary (Enter cannot confirm blind), and returns to the switch on cancel', () => {
        render(<Host />);
        const sw = switchEl();
        sw.focus();
        fireEvent.click(sw);
        const d = openDialog();
        const active = document.activeElement;
        expect(d.contains(active)).toBe(true);
        expect(active).not.toBe(within(d).getByRole('button', { name: 'Turn on for 6 people' }));
        fireEvent.click(within(d).getByRole('button', { name: 'Keep it off' }));
        expect(document.activeElement).toBe(switchEl());
    });
});

describe('Setting — disabled means rendered out', () => {
    it('renders no switch, still names the setting, and still shows the state and the numbers', () => {
        render(<Setting {...base} checked onChange={() => undefined} disabled />);
        expect(screen.queryByRole('switch')).toBeNull();
        expect(screen.getByText(NAME)).toBeInTheDocument();
        expect(screen.getByText(EXPLAINER)).toBeInTheDocument();
        expect(screen.getByText('On.')).toBeInTheDocument();
        expect(screen.getByText(NOW, { exact: false })).toBeInTheDocument();
        expect(sentences(/^6 people would lose/)).toHaveLength(1);
        // Nothing here can open a confirm.
        expect(dialog()).toBeNull();
        expect(screen.queryByRole('button', { name: /turn (on|off)/i })).toBeNull();
    });
});

describe('Setting — never "upgrade to unlock"', () => {
    it.each([false, true])('checked=%s: neither word appears anywhere, with the confirm open or closed', (checked) => {
        const { container } = render(<Setting {...base} checked={checked} onChange={() => undefined} />);
        const forbidden = /upgrade|unlock/i;
        expect(container.innerHTML).not.toMatch(forbidden);
        fireEvent.click(switchEl());
        expect(openDialog()).toBeTruthy();
        expect(document.body.innerHTML).not.toMatch(forbidden);
        // Off is the org's choice, said in those words.
        if (!checked) expect(screen.getByText('Off. The org’s choice.')).toBeInTheDocument();
    });

    it('disabled (the viewer may not change it) still offers nothing to buy', () => {
        const { container } = render(<Setting {...base} checked={false} onChange={() => undefined} disabled />);
        expect(container.innerHTML).not.toMatch(/upgrade|unlock/i);
        expect(screen.getByText('Off. The org’s choice.')).toBeInTheDocument();
    });
});

describe('Setting — root props', () => {
    it('appends className last and spreads the rest onto the section', () => {
        render(<Setting {...base} checked={false} onChange={() => undefined} className="mt-2" data-testid="setting" />);
        const root = screen.getByTestId('setting');
        expect(root.tagName).toBe('SECTION');
        expect(root.className.endsWith('mt-2')).toBe(true);
        expect(root).toContainElement(switchEl());
    });

    it('the region’s role, name and busy state survive a loosely typed spread', () => {
        const loose = { role: 'alert', 'aria-label': 'Something else', 'aria-busy': 'true' } as unknown as Partial<SettingProps>;
        render(<Setting {...base} checked={false} onChange={() => undefined} data-testid="setting" {...loose} />);
        const root = screen.getByTestId('setting');
        expect(root).toHaveAttribute('role', 'region');
        expect(root).toHaveAttribute('aria-label', NAME);
        expect(root).not.toHaveAttribute('aria-busy');
        expect(screen.getByRole('region', { name: NAME })).toBe(root);
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByRole('region', { name: 'Something else' })).toBeNull();
    });

    it('rejects role and aria-label at the type level: the region is named by the question, and only that', () => {
        // Built, not rendered: the point is the compile error each directive pins.
        // @ts-expect-error role is fixed — the root is a region, never an alert
        const el = <Setting {...base} checked={false} onChange={() => undefined} role="alert" />;
        // TypeScript never checks a hyphenated JSX attribute (aria-*, data-*) against the props
        // type, so `aria-label="…"` in JSX cannot be pinned; the pin is the props object, where
        // the excess-property check applies. That gap is also why the runtime test above strips
        // it after the spread instead of trusting the type.
        // @ts-expect-error aria-label is the question itself, never a prop
        const props: SettingProps = { ...base, checked: false, onChange: () => undefined, 'aria-label': 'Something else' };
        expect(el).toBeTruthy();
        expect(props.name).toBe(NAME);
    });
});

// =============================================================================
// The same six parts and the same confirm, on one row of a list: the name is the switch's label with the state
// chip beside it, the explainer under it, "Right now: …" with the doors, then the consequence — in the warn hue
// behind a rule when the flip takes something from somebody, quiet otherwise. The card above is untouched (its
// tests are unchanged).
// =============================================================================
describe('Setting — compact (Admin 1m)', () => {
    const MOD = 'Warehouse';
    const compact: Omit<SettingProps, 'checked' | 'onChange'> = {
        density: 'compact',
        name: MOD,
        explainer: 'Tracks what the org owns and where it is stored.',
        now: '214 stock lines and 9 open draw requests.',
        consequence: { count: 61, who: 'everyone holding warehouse:view', what: 'Warehouse' },
        lands: [{ label: 'Warehouse', onOpen: () => undefined }],
    };
    const sw = () => screen.getByRole('switch', { name: MOD });
    const row = () => screen.getByRole('region', { name: MOD });
    const consequenceLine = () => row().querySelector('[data-setting-consequence]') as HTMLElement;

    it('one row: the name is the switch, the chip its state, the explainer and the consequence its description', () => {
        const onOpen = vi.fn();
        render(<Setting {...compact} lands={[{ label: 'Warehouse', onOpen }]} stateNote="in-use" checked onChange={() => undefined} />);
        expect(sw()).toHaveAccessibleName(MOD);
        expect(sw()).toHaveAttribute('aria-checked', 'true');
        expect(within(row()).getByText('On · in use')).toHaveAttribute('data-status', 'On · in use');
        expect(sw()).toHaveAccessibleDescription('Tracks what the org owns and where it is stored. 61 people would lose Warehouse.');
        expect(row().querySelector('[data-setting-now]')).toHaveTextContent('Right now: 214 stock lines and 9 open draw requests.');
        fireEvent.click(within(row()).getByRole('button', { name: 'Open Warehouse' }));
        expect(onOpen).toHaveBeenCalledTimes(1);
        // The card's eyebrows are the card's: a row says the parts in place.
        expect(within(row()).queryByText('What it is doing now')).toBeNull();
        expect(within(row()).queryByText('Consequence, in people')).toBeNull();
        expect(within(row()).queryByText('Where this lands')).toBeNull();
        // No save bar and no Save.
        expect(row().textContent).not.toMatch(/save/i);
        expect(row()).toHaveAttribute('data-setting-density', 'compact');
    });

    it('the chip follows the switch: a note that does not fit the state is never drawn', () => {
        const chipOf = (checked: boolean, stateNote?: 'in-use' | 'never-on') => {
            const { unmount } = render(<Setting {...compact} stateNote={stateNote} checked={checked} onChange={() => undefined} />);
            const word = row().querySelector('[data-status]')?.getAttribute('data-status');
            unmount();
            return word;
        };
        expect(chipOf(true)).toBe('On');
        expect(chipOf(true, 'in-use')).toBe('On · in use');
        expect(chipOf(true, 'never-on')).toBe('On');
        expect(chipOf(false)).toBe('Off');
        expect(chipOf(false, 'never-on')).toBe('Off · never turned on');
        expect(chipOf(false, 'in-use')).toBe('Off');
    });

    it('the consequence warns only when the flip takes something from somebody', () => {
        const { rerender } = render(<Setting {...compact} checked onChange={() => undefined} />);
        expect(consequenceLine()).toHaveAttribute('data-setting-consequence', 'warn');
        // At rest the taking flip is marked by its rule; the warn hue comes with the viewer's hand on its switch.
        expect(consequenceLine()).toHaveClass('border-l-2');
        expect(consequenceLine()).not.toHaveClass('text-warn-soft');
        fireEvent.pointerEnter(sw().closest('div') as HTMLElement);
        expect(consequenceLine()).toHaveClass('border-l-2', 'text-warn-soft');
        fireEvent.pointerLeave(sw().closest('div') as HTMLElement);
        expect(consequenceLine()).not.toHaveClass('text-warn-soft');
        expect(consequenceLine()).toHaveTextContent('61 people would lose Warehouse.');
        // Turning it on gives: quiet, and the verb follows.
        rerender(<Setting {...compact} checked={false} onChange={() => undefined} />);
        expect(consequenceLine()).toHaveAttribute('data-setting-consequence', 'quiet');
        expect(consequenceLine()).toHaveClass('text-faint');
        expect(consequenceLine()).not.toHaveClass('text-warn-soft');
        expect(consequenceLine()).toHaveTextContent('61 people would gain Warehouse.');
        // Nobody affected: the honest zero, quiet, never "0 people".
        rerender(<Setting {...compact} consequence={{ count: 0, who: 'nobody' }} checked onChange={() => undefined} />);
        expect(consequenceLine()).toHaveAttribute('data-setting-consequence', 'quiet');
        expect(consequenceLine()).toHaveTextContent('No one gains or loses anything by this.');
        expect(row().textContent).not.toMatch(/\b0 people\b/);
        // An audience nobody can count: named, and it loses while on.
        rerender(<Setting {...compact} consequence={{ audience: 'Every client', gains: 'the marketplace', not: 'Members keep it.' }} checked onChange={() => undefined} />);
        expect(consequenceLine()).toHaveAttribute('data-setting-consequence', 'warn');
        expect(consequenceLine()).toHaveTextContent('Every client loses the marketplace. Members keep it.');
    });

    it('draws only the doors: a place that cannot open is left out; an empty now draws no "Right now"', () => {
        const { rerender } = render(<Setting {...compact} lands={[{ label: 'Warehouse' }]} checked onChange={() => undefined} />);
        expect(row().querySelector('[data-setting-now]')).toHaveTextContent(/^Right now: 214 stock lines and 9 open draw requests\.$/);
        expect(within(row()).queryByText(/Open Warehouse/)).toBeNull();
        rerender(<Setting {...compact} lands={[{ label: 'Warehouse', href: '/warehouse' }]} now="" checked onChange={() => undefined} />);
        expect(within(row()).getByRole('link', { name: 'Open Warehouse' })).toHaveAttribute('href', '/warehouse');
        expect(row().querySelector('[data-setting-now]')).not.toHaveTextContent(/Right now/);
        rerender(<Setting {...compact} lands={[]} now="" checked onChange={() => undefined} />);
        expect(row().querySelector('[data-setting-now]')).toBeNull();
    });

    it("the flip is the card's confirm: nothing is written until it is confirmed, Keep it writes nothing", async () => {
        const onChange = vi.fn();
        render(<Setting {...compact} checked onChange={onChange} />);
        fireEvent.click(sw());
        const d = openDialog();
        expect(within(d).getByRole('heading', { name: `Turn off: ${MOD}` })).toBeInTheDocument();
        expect(sentences(/^61 people lose Warehouse\.$/, d)).toHaveLength(1);
        fireEvent.click(within(d).getByRole('button', { name: 'Keep it on' }));
        expect(onChange).not.toHaveBeenCalled();
        fireEvent.click(sw());
        await act(async () => { fireEvent.click(within(openDialog()).getByRole('button', { name: 'Turn off for 61 people' })); });
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith(false);
    });

    it('disabled: no switch and no control of its own; the state, the figures and the consequence are still said — quietly', () => {
        render(<Setting {...compact} stateNote="in-use" checked onChange={() => undefined} disabled />);
        expect(screen.queryByRole('switch')).toBeNull();
        expect(within(row()).getByText(MOD)).toBeInTheDocument();
        expect(within(row()).getByText('On · in use')).toBeInTheDocument();
        expect(consequenceLine()).toHaveTextContent('61 people would lose Warehouse');
        // Not this viewer's flip: said, never sounded as a warning.
        expect(consequenceLine()).toHaveAttribute('data-setting-consequence', 'quiet');
        // The doors are places, not the setting: a viewer who can open the place keeps the door.
        expect(within(row()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Open Warehouse']);
    });

    it('nests: children sit under the row inside its region, and a compact Setting among them is a row of its own with no row padding', () => {
        const { unmount } = render(
            <Setting {...compact} checked onChange={() => undefined}>
                <Setting density="compact" name="Can clients see it?" explainer="Clients see the stock." now="" consequence={{ audience: 'Every client', gains: 'the stock' }} lands={[]} checked={false} onChange={() => undefined} />
            </Setting>,
        );
        const inner = screen.getByRole('region', { name: 'Can clients see it?' });
        expect(row()).toContainElement(inner);
        expect(screen.getByRole('switch', { name: 'Can clients see it?' })).toBeInTheDocument();
        expect(row().className).toMatch(/px-\[18px\]/);
        expect(inner.className).not.toMatch(/px-\[18px\]|py-\[14px\]/);
        unmount();
        // No children: no nested block.
        render(<Setting {...compact} checked onChange={() => undefined}>{false}</Setting>);
        expect(row().querySelector('.border-l-2.border-line-2')).toBeNull();
    });

    it('never offers a purchase, in any state, with the confirm open or closed; the region keeps its role and name', () => {
        for (const checked of [false, true]) {
            const loose = { role: 'alert', 'aria-label': 'Something else' } as unknown as Partial<SettingProps>;
            const { container, unmount } = render(<Setting {...compact} {...loose} stateNote="never-on" checked={checked} onChange={() => undefined} />);
            expect(container.innerHTML).not.toMatch(/upgrade|unlock|plan/i);
            expect(screen.getByRole('region', { name: MOD })).toHaveAttribute('role', 'region');
            fireEvent.click(sw());
            expect(document.body.innerHTML).not.toMatch(/upgrade|unlock/i);
            unmount();
        }
    });
});

// =============================================================================
// A question the viewer may no longer ask is dropped. Another admin withdraws the permission a switch's write sits on
// (Government's gov:admin) while this viewer's confirm is open: the page renders the switch OUT (`disabled`), and the
// confirm must go with it — never a live "Turn off" over a switch that is no longer theirs. Both densities; nothing
// is written, and an in-flight write still holds the switch until it settles.
// =============================================================================
describe('Setting — the confirm goes when the switch is rendered out under it (multi-actor)', () => {
    for (const density of ['card', 'compact'] as const) {
        it(`${density}: the switch is taken away under an open confirm → no dialog, nothing written`, () => {
            const onChange = vi.fn();
            const { rerender } = render(<Setting {...base} density={density} checked onChange={onChange} />);
            fireEvent.click(switchEl());
            expect(within(openDialog()).getByRole('heading', { name: `Turn off: ${NAME}` })).toBeInTheDocument();
            rerender(<Setting {...base} density={density} checked onChange={onChange} disabled />);
            expect(dialog()).toBeNull();
            expect(screen.queryByRole('switch')).toBeNull();
            expect(onChange).not.toHaveBeenCalled();
            // Given back: the old question does not resurface; the next flip asks afresh.
            rerender(<Setting {...base} density={density} checked onChange={onChange} />);
            expect(dialog()).toBeNull();
            fireEvent.click(switchEl());
            expect(within(openDialog()).getByRole('heading', { name: `Turn off: ${NAME}` })).toBeInTheDocument();
            expect(onChange).not.toHaveBeenCalled();
        });
    }

    it('a write already out when the switch is taken away is not recalled: the dialog goes, the region stays busy until it settles', async () => {
        let settle: (() => void) | null = null;
        const onChange = vi.fn(() => new Promise<void>((resolve) => { settle = resolve; }));
        const { rerender } = render(<Setting {...base} density="compact" checked={false} onChange={onChange} />);
        fireEvent.click(switchEl());
        await act(async () => { fireEvent.click(within(openDialog()).getByRole('button', { name: 'Turn on for 6 people' })); });
        expect(onChange).toHaveBeenCalledTimes(1);
        rerender(<Setting {...base} density="compact" checked={false} onChange={onChange} disabled />);
        expect(dialog()).toBeNull();
        expect(screen.getByRole('region', { name: NAME })).toHaveAttribute('aria-busy', 'true');
        await act(async () => { settle?.(); });
        expect(screen.getByRole('region', { name: NAME })).not.toHaveAttribute('aria-busy');
        expect(onChange).toHaveBeenCalledTimes(1);
    });
});
