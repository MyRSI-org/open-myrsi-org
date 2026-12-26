import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, within, screen } from '@testing-library/react';
import React from 'react';
import UpliftNotice, { UpliftItemList, UpliftItem, UpliftNoticeProps, MAX_UPLIFT_ITEMS } from '../components/shared/ui/surface/UpliftNotice';

// One shell for "what changed for you in this release". Pinned here on the rendered DOM.
//   - the shape: the eyebrow "What changed for you · v{version}", the headline it is handed, the one
//     sub-line, one card per item (glyph · title · body · the way in · the tag word), the footer's
//     Got it and Read the full changelog;
//   - never blocks: role="status" (which no caller can turn into an alert), no dialog, nothing
//     focused on mount, no key bound (Escape is the emergency message's), onDismiss required, the ×
//     and Got it both dismiss, the changelog button calls its own handler only;
//   - max five: dev throws on a sixth; prod draws five and COUNTS the rest with what it was told is
//     past the five ("And two more."), "See all" only when there is somewhere to go;
//   - the row shapes: "Also in your notices…" only on a row flagged so (warn-tinted, the triangle), a
//     way in only when one is handed (a button, never a dead link), the first card the lead.

const DUTY: UpliftItem = {
    key: 'n-1',
    tag: 'Duty',
    icon: 'fa-clock-rotate-left',
    title: 'You can see when your duty runs out, and top it up',
    body: 'Going on duty now starts a three-hour shift that you can see and top up.',
};

const FLEET: UpliftItem = {
    key: 'n-2',
    tag: 'Fleet',
    icon: 'fa-rocket',
    title: "6 hull placements couldn't be moved",
    body: 'Listed, not lost.',
    action: { label: 'Have a look →', onClick: () => undefined },
    alsoInNotices: true,
};

const base = (over: Partial<UpliftNoticeProps> = {}): UpliftNoticeProps => ({
    version: '16.0',
    lead: "Two things changed that you'll notice.",
    items: [DUTY, FLEET],
    onDismiss: () => undefined,
    onChangelog: () => undefined,
    ...over,
});

const status = () => screen.getByRole('status');
const rows = () => within(status()).getAllByRole('listitem');

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe('UpliftNotice — the shell', () => {
    it('draws the eyebrow, the headline, the one sub-line and one card per item with its tag word, title and body', () => {
        render(<UpliftNotice {...base()} />);
        expect(status()).toHaveAccessibleName('What changed for you · v16.0');
        expect(within(status()).getByRole('heading', { level: 2 })).toHaveTextContent("Two things changed that you'll notice.");
        expect(within(status()).getByText('Other changes are in the changelog.')).toBeInTheDocument();
        const items = rows();
        expect(items).toHaveLength(2);
        expect(within(items[0]).getByText('Duty')).toBeInTheDocument();
        expect(items[0]).toHaveTextContent(DUTY.title);
        expect(items[0]).toHaveTextContent(DUTY.body);
        expect(items[0].querySelector('i.fa-clock-rotate-left')).not.toBeNull();
        expect(within(items[1]).getByText('Fleet')).toBeInTheDocument();
        expect(items[1]).toHaveTextContent(FLEET.body);
    });

    it('the footer: Got it and Read the full changelog, as type="button" controls', () => {
        render(<UpliftNotice {...base()} />);
        expect(screen.getByRole('button', { name: 'Got it' })).toHaveAttribute('type', 'button');
        expect(screen.getByRole('button', { name: 'Read the full changelog' })).toHaveAttribute('type', 'button');
    });

    it('the first card is the lead (accent), the rest are plain', () => {
        render(<UpliftNotice {...base({ items: [DUTY, { ...DUTY, key: 'n-3', title: 'Another' }] })} />);
        const [first, second] = rows();
        expect(first.className).toMatch(/bg-accent-soft/);
        expect(second.className).not.toMatch(/bg-accent-soft/);
    });

    it('announces politely (role="status"), never as an alert', () => {
        render(<UpliftNotice {...base()} />);
        expect(status()).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('keeps role="status" when a loosely typed spread carries role="alert"', () => {
        const loose = { role: 'alert' } as unknown as Partial<UpliftNoticeProps>;
        render(<UpliftNotice {...base()} data-testid="uplift" {...loose} />);
        const root = screen.getByTestId('uplift');
        expect(root).toHaveAttribute('role', 'status');
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('rejects role at the type level', () => {
        // @ts-expect-error role is fixed to "status"
        const el = <UpliftNotice {...base()} role="alert" />;
        expect(el).toBeTruthy();
    });

    it('renders nothing at all with zero items — an empty notice would claim a change that did not happen', () => {
        const { container } = render(<UpliftNotice {...base({ items: [] })} />);
        expect(container).toBeEmptyDOMElement();
        expect(screen.queryByRole('button', { name: 'Got it' })).toBeNull();
    });

    it('spreads native attributes onto the root and appends className last', () => {
        render(<UpliftNotice {...base()} className="mb-4" data-testid="uplift" />);
        const root = screen.getByTestId('uplift');
        expect(root.className.endsWith('mb-4')).toBe(true);
    });
});

describe('UpliftNotice — row shapes', () => {
    it('"Also in your notices until somebody deals with it." only on a row flagged so — warn-tinted, the triangle for its glyph', () => {
        render(<UpliftNotice {...base()} />);
        const [duty, fleet] = rows();
        const line = within(fleet).getByText('Also in your notices until somebody deals with it.');
        expect(line.className).toMatch(/text-\[12px\]/);
        expect(line.className).not.toMatch(/font-mono|uppercase/);
        expect(fleet.className).toMatch(/border-warn/);
        expect(fleet.querySelector('i.fa-triangle-exclamation')).not.toBeNull();
        expect(within(duty).queryByText(/also in your notices/i)).toBeNull();
        expect(duty.querySelector('i.fa-triangle-exclamation')).toBeNull();
    });

    it('the way in is a type="button" that calls its handler, inside its own card', () => {
        const onClick = vi.fn();
        render(<UpliftNotice {...base({ items: [{ ...DUTY, action: { label: 'Have a look →', onClick } }] })} />);
        const button = within(rows()[0]).getByRole('button', { name: 'Have a look →' });
        expect(button).toHaveAttribute('type', 'button');
        expect(screen.queryByRole('link')).toBeNull();
        fireEvent.click(button);
        expect(onClick).toHaveBeenCalledTimes(1);
    });

    it('no way in is drawn for a row without one', () => {
        render(<UpliftNotice {...base({ items: [DUTY] })} />);
        expect(within(rows()[0]).queryByRole('button')).toBeNull();
        expect(within(rows()[0]).queryByRole('link')).toBeNull();
    });

    it('UpliftItemList is the same row renderer, with no lead unless asked', () => {
        render(<UpliftItemList items={[DUTY, FLEET]} />);
        const items = screen.getAllByRole('listitem');
        expect(items).toHaveLength(2);
        expect(items[0].className).not.toMatch(/bg-accent-soft/);
        expect(within(items[1]).getByText('Also in your notices until somebody deals with it.')).toBeInTheDocument();
    });

    it('one accent: the lead\'s glyph wears it, every other glyph the info hue whatever its tag — never a colour per module', () => {
        const NOTICES: UpliftItem = { key: 'n-4', tag: 'Notices', icon: 'fa-bell', title: 'Notices go away', body: 'b' };
        const COMMS: UpliftItem = { key: 'n-5', tag: 'Comms', icon: 'fa-headset', title: 'Two channels', body: 'b' };
        render(<UpliftNotice {...base({ items: [{ ...NOTICES, key: 'n-lead' }, NOTICES, COMMS] })} />);
        const glyph = (li: HTMLElement) => li.querySelector('i') as HTMLElement;
        const [lead, notices, comms] = rows();
        expect(glyph(lead).className).toMatch(/(^|\s)text-accent(\s|$)/);
        for (const li of [notices, comms]) {
            expect(glyph(li).className).toMatch(/(^|\s)text-info(\s|$)/);
            expect(glyph(li).className).not.toMatch(/(^|\s)text-(accent|ok|alert|risk)(\s|$)/);
        }
    });

    it('the body\'s one phrase between ** is drawn in the stronger ink; the markers are never shown', () => {
        render(<UpliftNotice {...base({ items: [{ ...DUTY, body: 'Going on duty now starts a shift. **If you were on duty, you stayed on.** Top it up.' }] })} />);
        const strong = within(rows()[0]).getByText('If you were on duty, you stayed on.');
        expect(strong.tagName).toBe('STRONG');
        expect(strong.className).toMatch(/font-semibold/);
        expect(strong.className).toMatch(/text-ink-2/);
        expect(rows()[0]).toHaveTextContent('Going on duty now starts a shift. If you were on duty, you stayed on. Top it up.');
        expect(rows()[0].textContent).not.toContain('*');
    });

    it('a way in whose words carry no arrow is drawn with one, kept out of its name; words that end in one are drawn as written', () => {
        render(<UpliftNotice {...base({ items: [
            { ...DUTY, action: { label: 'Open my record', onClick: () => undefined } },
            { ...DUTY, key: 'n-9', action: { label: 'Have a look →', onClick: () => undefined } },
        ] })} />);
        const [own, arrowed] = rows();
        const button = within(own).getByRole('button', { name: 'Open my record' });
        expect(button).toHaveTextContent('Open my record→');
        expect(button.querySelector('[aria-hidden="true"]')?.textContent).toBe('→');
        const drawn = within(arrowed).getByRole('button', { name: 'Have a look →' });
        expect(drawn.textContent).toBe('Have a look →');
        expect(drawn.querySelector('[aria-hidden="true"]')).toBeNull();
    });
});

describe('UpliftNotice — the entrance (folds under reduced motion)', () => {
    it('the card rises, then each row after the last, then the footer — every one motion-safe, so reduced motion has nothing to wait for', () => {
        render(<UpliftNotice {...base({ items: [DUTY, { ...DUTY, key: 'n-3', title: 'Another' }] })} />);
        expect(status().className).toMatch(/(^|\s)motion-safe:animate-rise(\s|$)/);
        const delays = rows().map((li) => {
            expect(li.className).toMatch(/(^|\s)motion-safe:animate-rise(\s|$)/);
            return Number.parseInt(li.style.animationDelay, 10);
        });
        expect(delays[1]).toBeGreaterThan(delays[0]);
        const footer = screen.getByRole('button', { name: 'Got it' }).parentElement as HTMLElement;
        expect(footer.className).toMatch(/(^|\s)motion-safe:animate-rise(\s|$)/);
        expect(Number.parseInt(footer.style.animationDelay, 10)).toBeGreaterThan(delays[1]);
        // No bare animate-rise anywhere: a delayed rise outside motion-safe would hold a row invisible under reduced motion.
        for (const el of [status(), ...rows(), footer]) expect(el.className).not.toMatch(/(^|\s)animate-rise(\s|$)/);
    });

    it('the changelog\'s list (UpliftItemList without `entrance`) just appears', () => {
        render(<UpliftItemList items={[DUTY, FLEET]} accentFirst />);
        for (const li of screen.getAllByRole('listitem')) {
            expect(li.className).not.toMatch(/animate-rise/);
            expect(li.style.animationDelay).toBe('');
        }
    });
});

describe('UpliftNotice — never blocks', () => {
    it('"Got it" calls onDismiss once, and nothing else', () => {
        const onDismiss = vi.fn();
        const onChangelog = vi.fn();
        render(<UpliftNotice {...base({ onDismiss, onChangelog })} />);
        fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
        expect(onDismiss).toHaveBeenCalledTimes(1);
        expect(onChangelog).not.toHaveBeenCalled();
    });

    it('the × (named "Dismiss") calls onDismiss once, is a 44px target and keyboard-reachable', () => {
        const onDismiss = vi.fn();
        render(<UpliftNotice {...base({ onDismiss })} />);
        const x = screen.getByRole('button', { name: 'Dismiss' });
        expect(x).toHaveAttribute('type', 'button');
        expect(x).not.toHaveAttribute('tabindex', '-1');
        expect(x.className).toMatch(/\bsize-11\b/);
        fireEvent.click(x);
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it('"Read the full changelog" calls onChangelog once — not onDismiss', () => {
        const onDismiss = vi.fn();
        const onChangelog = vi.fn();
        render(<UpliftNotice {...base({ onDismiss, onChangelog })} />);
        fireEvent.click(screen.getByRole('button', { name: 'Read the full changelog' }));
        expect(onChangelog).toHaveBeenCalledTimes(1);
        expect(onDismiss).not.toHaveBeenCalled();
    });

    it('is not a dialog and nothing receives focus on mount', () => {
        render(<UpliftNotice {...base()} />);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.querySelector('dialog')).toBeNull();
        expect(document.activeElement).toBe(document.body);
    });

    it('binds no key: Escape (the emergency message\'s acknowledge) does nothing here', () => {
        const onDismiss = vi.fn();
        const onChangelog = vi.fn();
        render(<UpliftNotice {...base({ onDismiss, onChangelog })} />);
        fireEvent.keyDown(document, { key: 'Escape' });
        fireEvent.keyDown(status(), { key: 'Escape' });
        fireEvent.keyDown(screen.getByRole('button', { name: 'Got it' }), { key: 'Escape' });
        expect(onDismiss).not.toHaveBeenCalled();
        expect(onChangelog).not.toHaveBeenCalled();
        expect(status()).toBeInTheDocument();
    });

    it('requires onDismiss at the type level — a notice with no way out is a modal', () => {
        const { onDismiss: _drop, ...rest } = base();
        // @ts-expect-error onDismiss is required
        const el = <UpliftNotice {...rest} />;
        expect(el).toBeTruthy();
    });
});

describe('UpliftNotice — max five, the rest counted', () => {
    const many = (n: number): UpliftItem[] => Array.from({ length: n }, (_, i) => ({
        key: `n-${i + 1}`, tag: 'Fleet', icon: 'fa-rocket', title: `Change ${i + 1}`, body: 'Nothing to do.',
    }));

    it('five rows and nothing past them: no count line, no See all', () => {
        render(<UpliftNotice {...base({ items: many(MAX_UPLIFT_ITEMS), onMore: () => undefined })} />);
        expect(rows()).toHaveLength(5);
        expect(screen.queryByText(/^And .* more\.$/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'See all' })).toBeNull();
    });

    it('rows past the five are counted in words, and See all calls onMore', () => {
        const onMore = vi.fn();
        render(<UpliftNotice {...base({ items: many(5), moreCount: 2, onMore })} />);
        const line = within(status()).getByText('And two more.');
        expect(line.closest('li')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'See all' }));
        expect(onMore).toHaveBeenCalledTimes(1);
    });

    it('without onMore the count is still said, and nothing is offered', () => {
        render(<UpliftNotice {...base({ items: many(5), moreCount: 12 })} />);
        expect(screen.getByText('And 12 more.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'See all' })).toBeNull();
    });

    it('throws in dev when handed a sixth item — more than five is a changelog', () => {
        vi.stubEnv('DEV', true);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        expect(() => render(<UpliftNotice {...base({ items: many(6) })} />)).toThrow(/at most 5 items, got 6/);
    });

    it('in prod, seven rows draw five and count the two it clamped together with the rest', () => {
        vi.stubEnv('DEV', false);
        render(<UpliftNotice {...base({ items: many(7), moreCount: 1 })} />);
        expect(rows()).toHaveLength(5);
        expect(screen.queryByText('Change 6')).toBeNull();
        expect(screen.getByText('And three more.')).toBeInTheDocument();
    });
});
