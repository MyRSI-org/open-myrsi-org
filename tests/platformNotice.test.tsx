import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, within, fireEvent } from '@testing-library/react';
import PlatformNotice from '../components/shared/ui/surface/PlatformNotice';
import { PlatformNotice as FromIndex } from '../components/shared/ui';
import { KIND_SPEC, PLATFORM_NOTICE_KINDS, type PlatformNoticeKind } from '../lib/platformNotices';
import type { PlatformNotice as Notice } from '../types';

// MyRSI speaking in the one top slot. What it must do, whichever surface draws it (the tenant's slot, the
// operator's preview, the kit page).
//   - carry the MYRSI mark on every kind, and the kind's own word, glyph and tape.
//   - wear nothing of the org's: no accent or brand utility anywhere in it, its controls and focus rings included.
//   - Never an incident or a degradation, a policy only by Acknowledge, the rest by Dismiss; and draw a control only
//     when its handler is given (hide, never disable).
//   - link a release only to the reader's own briefing, when there is one.
//   - never behave like an EAM: no keyboard shortcut, Esc does nothing, no focus taken.

const NOW = Date.parse('2026-10-04T12:00:00Z');
const UTC = { timezone: 'UTC' };

const base = (kind: PlatformNoticeKind, over: Partial<Notice> = {}): Notice => ({
    id: `n-${kind}`, kind, title: `The ${kind} title`, content: '', type: KIND_SPEC[kind].legacyType, audience: 'members',
    createdAt: '2026-10-04T10:00:00Z', expiresAt: null, component: 'voice', stillWorks: `What still works on the ${kind}.`,
    startsAt: null, endsAt: null, policyPath: null, updatedAt: '2026-10-04T10:00:00Z', ...over,
});
const NOTICES: Record<PlatformNoticeKind, Notice> = {
    incident: base('incident', { startsAt: '2026-10-04T10:40:00Z' }),
    degraded: base('degraded', { component: 'catalogue' }),
    maintenance: base('maintenance', { component: 'database', startsAt: '2026-10-04T18:00:00Z', endsAt: '2026-10-04T18:40:00Z' }),
    resolved: base('resolved', { startsAt: '2026-10-04T08:00:00Z', endsAt: '2026-10-04T10:14:00Z' }),
    release: base('release', { component: 'platform' }),
    policy: base('policy', { component: 'platform', startsAt: '2026-10-14T00:00:00Z', policyPath: '/privacy', content: 'Ninety days becomes thirty.\n\nThe diff is in the full terms.' }),
    billing: base('billing', { component: null, audience: 'portal' }),
};
const everything = () => ({ onDismiss: vi.fn(), onAcknowledge: vi.fn(), briefing: { onOpen: vi.fn() }, termsHref: 'https://myrsi.org/privacy' });

describe('PlatformNotice — the mark and the kind', () => {
    it.each(PLATFORM_NOTICE_KINDS)('%s: one announced band with the MYRSI mark, the label a screen reader hears, and its kind word', (kind) => {
        render(<PlatformNotice notice={NOTICES[kind]} now={NOW} prefs={UTC} {...everything()} />);
        const band = screen.getByRole('status');
        expect(band).toHaveAttribute('data-platform-notice', kind);
        const mark = band.querySelector('[data-voice]');
        expect(mark).toHaveAttribute('data-voice', 'platform');
        expect(within(band).getByText('MYRSI')).toHaveAttribute('aria-hidden', 'true');
        expect(within(band).getByText('MyRSI notice')).toHaveClass('sr-only');
        expect(band.querySelector('[data-kind-word]')).toHaveTextContent(new RegExp(`^${KIND_SPEC[kind].word}$`));
        const glyph = band.querySelector('i.fa-solid');
        expect(glyph).toHaveClass(KIND_SPEC[kind].icon);
        expect(glyph).toHaveAttribute('aria-hidden', 'true');
    });

    it('the title, then what still works', () => {
        render(<PlatformNotice notice={NOTICES.incident} now={NOW} prefs={UTC} />);
        const band = screen.getByRole('status');
        const title = within(band).getByText('The incident title');
        const still = within(band).getByText('What still works on the incident.');
        expect(title.compareDocumentPosition(still) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(still).toHaveAttribute('data-still-works');
    });

    it('is the kit\'s: exported from the index', () => {
        expect(FromIndex).toBe(PlatformNotice);
    });
});

describe('PlatformNotice — nothing of the org\'s', () => {
    it.each(PLATFORM_NOTICE_KINDS)('%s: no class matching accent or brand anywhere in the rendered band, every control drawn', (kind) => {
        const { container } = render(<PlatformNotice notice={NOTICES[kind]} now={NOW} prefs={UTC} {...everything()} variant={kind === 'release' ? 'strip' : 'card'} />);
        const classes = [container.firstElementChild, ...container.querySelectorAll('*')].flatMap((el) => [...(el?.classList ?? [])]);
        expect(classes.length, 'vacuity: the band has classes').toBeGreaterThan(20);
        expect(classes.filter((c) => /accent|brand/.test(c))).toEqual([]);
    });

    it('its focus ring is the platform\'s own violet', () => {
        render(<PlatformNotice notice={NOTICES.maintenance} now={NOW} prefs={UTC} onDismiss={() => {}} />);
        const dismiss = screen.getByRole('button', { name: 'Dismiss' });
        expect(dismiss).toHaveClass('focus-visible:outline-platform', 'focus-visible:outline-solid', 'outline-hidden');
    });
});

describe('PlatformNotice — who may put it away', () => {
    it.each(['incident', 'degraded'] as const)('%s: "Until resolved", and no Dismiss even when one is offered', (kind) => {
        const handlers = everything();
        render(<PlatformNotice notice={NOTICES[kind]} now={NOW} prefs={UTC} {...handlers} />);
        expect(screen.getByText('Until resolved')).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
        expect(screen.queryByRole('link')).toBeNull();
    });

    it.each(['maintenance', 'resolved', 'release', 'billing'] as const)('%s: one Dismiss, named so and described by the title; it calls onDismiss', (kind) => {
        const onDismiss = vi.fn();
        render(<PlatformNotice notice={NOTICES[kind]} now={NOW} prefs={UTC} onDismiss={onDismiss} onAcknowledge={vi.fn()} />);
        const buttons = screen.getAllByRole('button', { name: 'Dismiss' });
        expect(buttons).toHaveLength(1);
        expect(buttons[0]).toHaveAccessibleDescription(`The ${kind} title`);
        expect(screen.queryByRole('button', { name: 'Acknowledge' })).toBeNull();
        expect(screen.queryByText('Until resolved')).toBeNull();
        fireEvent.click(buttons[0]);
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it('policy: Acknowledge (described by the title), the full terms in a new tab, never Dismiss', () => {
        const handlers = everything();
        render(<PlatformNotice notice={NOTICES.policy} now={NOW} prefs={UTC} {...handlers} />);
        expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
        const ack = screen.getByRole('button', { name: 'Acknowledge' });
        expect(ack).toHaveAccessibleDescription('The policy title');
        fireEvent.click(ack);
        expect(handlers.onAcknowledge).toHaveBeenCalledTimes(1);
        expect(handlers.onDismiss).not.toHaveBeenCalled();
        const terms = screen.getByRole('link', { name: /Read the full terms/ });
        expect(terms).toHaveAttribute('href', 'https://myrsi.org/privacy');
        expect(terms).toHaveAttribute('target', '_blank');
        expect(terms.getAttribute('rel')).toMatch(/noopener/);
        expect(terms).toHaveAccessibleName('Read the full terms (opens in a new tab)');
    });

    it('policy: without an apex href the link is the notice\'s own path; its paragraphs read in order before what still works', () => {
        render(<PlatformNotice notice={NOTICES.policy} now={NOW} prefs={UTC} />);
        expect(screen.getByRole('link', { name: /Read the full terms/ })).toHaveAttribute('href', '/privacy');
        const band = screen.getByRole('status');
        const texts = [...band.querySelectorAll('p')].map((p) => p.textContent);
        expect(texts).toEqual(['Ninety days becomes thirty.', 'The diff is in the full terms.', 'What still works on the policy.']);
    });

    it('a control is drawn only when its handler is given (hide, never disable)', () => {
        const { rerender, container } = render(<PlatformNotice notice={NOTICES.maintenance} now={NOW} prefs={UTC} />);
        expect(screen.queryByRole('button')).toBeNull();
        expect(container.querySelector('[data-actions]'), 'nothing to show: no right side at all').toBeNull();
        rerender(<PlatformNotice notice={NOTICES.policy} now={NOW} prefs={UTC} />);
        expect(screen.queryByRole('button', { name: 'Acknowledge' })).toBeNull();
        rerender(<PlatformNotice notice={NOTICES.policy} now={NOW} prefs={UTC} {...everything()} />);
        expect(container.querySelectorAll('button[disabled], [aria-disabled="true"]')).toHaveLength(0);
    });

    it('two policy paragraphs with the same words both render', () => {
        render(<PlatformNotice notice={{ ...NOTICES.policy, content: 'Same words.\n\nSame words.' }} now={NOW} prefs={UTC} />);
        expect(screen.getAllByText('Same words.')).toHaveLength(2);
    });
});

describe('PlatformNotice — the release links only to the reader\'s own briefing', () => {
    it('no briefing: no link, Dismiss only', () => {
        render(<PlatformNotice notice={NOTICES.release} now={NOW} prefs={UTC} onDismiss={() => {}} />);
        expect(screen.queryByText(/See what changed for you/)).toBeNull();
        expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Dismiss']);
    });

    it('with one: "See what changed for you", which opens it', () => {
        const briefing = { onOpen: vi.fn() };
        render(<PlatformNotice notice={NOTICES.release} now={NOW} prefs={UTC} briefing={briefing} onDismiss={() => {}} />);
        const open = screen.getByRole('button', { name: /See what changed for you/ });
        fireEvent.click(open);
        expect(briefing.onOpen).toHaveBeenCalledTimes(1);
    });

    it('a briefing passed to any other kind draws nothing', () => {
        for (const kind of PLATFORM_NOTICE_KINDS.filter((k) => k !== 'release')) {
            const { unmount } = render(<PlatformNotice notice={NOTICES[kind]} now={NOW} prefs={UTC} briefing={{ onOpen: vi.fn() }} />);
            expect(screen.queryByText(/See what changed for you/), kind).toBeNull();
            unmount();
        }
    });
});

describe('PlatformNotice — never an EAM', () => {
    it('Esc does nothing, anywhere; nothing takes focus', () => {
        for (const kind of PLATFORM_NOTICE_KINDS) {
            const handlers = everything();
            const { unmount } = render(<PlatformNotice notice={NOTICES[kind]} now={NOW} prefs={UTC} {...handlers} />);
            expect(document.activeElement, kind).toBe(document.body);
            const band = screen.getByRole('status');
            fireEvent.keyDown(band, { key: 'Escape' });
            fireEvent.keyDown(document, { key: 'Escape' });
            fireEvent.keyDown(window, { key: 'Escape' });
            for (const b of within(band).queryAllByRole('button')) fireEvent.keyDown(b, { key: 'Escape' });
            expect(handlers.onDismiss, kind).not.toHaveBeenCalled();
            expect(handlers.onAcknowledge, kind).not.toHaveBeenCalled();
            expect(handlers.briefing.onOpen, kind).not.toHaveBeenCalled();
            unmount();
        }
    });
});

describe('PlatformNotice — the tape and the kicker', () => {
    it('the moving tape in red, amber and blue on incident, degraded and maintenance; a violet hairline on the rest; decoration only', () => {
        const seen: Record<string, string | null> = {};
        for (const kind of PLATFORM_NOTICE_KINDS) {
            const { container, unmount } = render(<PlatformNotice notice={NOTICES[kind]} now={NOW} prefs={UTC} />);
            const strip = container.querySelector('[data-tape]');
            expect(strip, kind).toHaveAttribute('aria-hidden', 'true');
            seen[kind] = strip?.getAttribute('data-tape') ?? null;
            const tape = KIND_SPEC[kind].tape;
            if (tape !== null) expect(strip, kind).toHaveClass('sf-tape', `sf-tape-${tape}`);
            else expect(strip, kind).toHaveClass('h-px', 'bg-platform-line');
            unmount();
        }
        expect(seen).toEqual({ incident: 'risk', maintenance: 'info', degraded: 'warn', resolved: 'none', release: 'none', policy: 'none', billing: 'none' });
    });

    it('the meta in the reader\'s zone on the 24-hour clock, after the kind; the live pulse on an incident only', () => {
        const metaOf = (kind: PlatformNoticeKind, prefs = UTC) => {
            const { container, unmount } = render(<PlatformNotice notice={NOTICES[kind]} now={NOW} prefs={prefs} />);
            const m = container.querySelector('[data-meta]');
            const out = { text: m?.textContent ?? null, live: container.querySelector('[data-live]') !== null };
            unmount();
            return out;
        };
        expect(metaOf('incident')).toEqual({ text: '·LIVE SINCE 10:40', live: true });
        expect(metaOf('incident', { timezone: 'Asia/Tokyo' })).toEqual({ text: '·LIVE SINCE 19:40', live: true });
        expect(metaOf('maintenance')).toEqual({ text: '·SUN 18:00–18:40 YOUR TIME', live: false });
        expect(metaOf('resolved')).toEqual({ text: '·LASTED 2H 14M', live: false });
        expect(metaOf('policy')).toEqual({ text: '·TAKES EFFECT 14 OCT', live: false });
        expect(metaOf('release').text).toMatch(/^·V\d+\.\d+$/);
        expect(metaOf('degraded')).toEqual({ text: null, live: false });
        expect(metaOf('billing')).toEqual({ text: null, live: false });
    });

    it('the live dot pulses only where motion is welcome', () => {
        const { container } = render(<PlatformNotice notice={NOTICES.incident} now={NOW} prefs={UTC} />);
        expect(container.querySelector('[data-live]')).toHaveClass('motion-safe:animate-pulse-live');
        expect(container.querySelector('[data-live]')).toHaveAttribute('aria-hidden', 'true');
    });
});

describe('PlatformNotice — the shapes (rendered DOM)', () => {
    it('one column on a phone, a row from sm: the right side wraps under the text; the plate and the kind word never split', () => {
        const { container } = render(<PlatformNotice notice={NOTICES.policy} now={NOW} prefs={UTC} {...everything()} />);
        const band = screen.getByRole('status');
        const body = band.children[1];
        expect(body).toHaveClass('flex', 'flex-col', 'sm:flex-row');
        const actions = container.querySelector('[data-actions]');
        expect(actions).toHaveClass('flex-wrap', 'sm:flex-none');
        const kicker = container.querySelector('[data-kind-word]')?.parentElement;
        expect(kicker).toHaveClass('whitespace-nowrap');
        expect(kicker?.querySelector('[data-voice]')).not.toBeNull();
        // every control is a 44px target
        for (const b of within(band).getAllByRole('button')) expect(b).toHaveClass('min-h-11');
        expect(within(band).getByRole('link')).toHaveClass('min-h-11');
    });

    it('card: rounded on the right with the 3px edge; strip: square, a bottom hairline, the same edge', () => {
        const { rerender } = render(<PlatformNotice notice={NOTICES.incident} now={NOW} prefs={UTC} />);
        expect(screen.getByRole('status')).toHaveClass('rounded-r-[10px]', 'border', 'border-l-[3px]', 'border-l-risk');
        rerender(<PlatformNotice notice={NOTICES.incident} now={NOW} prefs={UTC} variant="strip" />);
        const strip = screen.getByRole('status');
        expect(strip).toHaveClass('border-b', 'border-l-[3px]', 'border-l-risk');
        expect(strip).not.toHaveClass('rounded-r-[10px]');
    });

    it('each tone\'s edge: risk, warn, info, ok, and the platform violet for a release and a policy', () => {
        const edges = Object.fromEntries(PLATFORM_NOTICE_KINDS.map((kind) => {
            const { unmount } = render(<PlatformNotice notice={NOTICES[kind]} now={NOW} prefs={UTC} />);
            const edge = [...screen.getByRole('status').classList].find((c) => c.startsWith('border-l-') && c !== 'border-l-[3px]');
            unmount();
            return [kind, edge];
        }));
        expect(edges).toEqual({
            incident: 'border-l-risk', maintenance: 'border-l-info', degraded: 'border-l-warn', resolved: 'border-l-ok',
            release: 'border-l-platform', policy: 'border-l-platform', billing: 'border-l-info',
        });
    });

    it('a loosely typed spread cannot re-role or re-kind the band', () => {
        const loose = { role: 'alert', 'data-platform-notice': 'release' } as unknown as Record<string, never>;
        render(<PlatformNotice notice={NOTICES.incident} now={NOW} prefs={UTC} {...loose} />);
        const band = screen.getByRole('status');
        expect(band).toHaveAttribute('data-platform-notice', 'incident');
    });
});

// The band's quiet words ("· LIVE SINCE 19:40", "UNTIL RESOLVED") on the two washed kinds sit on a tint over whatever is behind the
// band; in the tenant shell that is the console ground; the old navy stays as the lighter bound. Measured from what the band RENDERS
// (its classes) and the token values in styles/surfaces.css, composited the way a browser does (an alpha fill over the backdrop, in
// sRGB), against both backdrops. `dim` read 4.49 / 4.44:1 on incident / resolved.
describe('the quiet words clear 4.5:1 on every kind, over the shell\'s backdrop and the console ground', () => {
    const CSS = readFileSync(join(__dirname, '..', 'styles', 'surfaces.css'), 'utf8').replace(/\r\n/g, '\n');
    /** A token's hex: the first `selector { … }` block that declares it. */
    const token = (selector: string, name: string): string => {
        for (let at = CSS.indexOf(`\n${selector} {`); at >= 0; at = CSS.indexOf(`\n${selector} {`, at + 1)) {
            const block = CSS.slice(at, CSS.indexOf('\n}', at));
            const m = new RegExp(`--sf-${name}:\\s*(#[0-9a-fA-F]{6})\\b`).exec(block);
            if (m) return m[1].toLowerCase();
        }
        throw new Error(`no --sf-${name} under ${selector}`);
    };
    const CONSOLE = "[data-surface='console']";
    const colourOf = (name: string): string => (['ok', 'warn', 'risk', 'info', 'alert'].includes(name) ? token('[data-surface]', name) : token(CONSOLE, name));
    // The shell's and the portal's one ground; slate-900 (the shell's before) kept as a lighter backdrop to hold.
    const BACKDROPS = { 'the old navy (slate-900)': '#0f172b', 'the console ground': token(CONSOLE, 'ground') };
    const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
    const over = (fill: string, alpha: number, backdrop: string): [number, number, number] => {
        const [f, b] = [rgb(fill), rgb(backdrop)];
        return [0, 1, 2].map((i) => Math.round(alpha * f[i] + (1 - alpha) * b[i])) as [number, number, number];
    };
    const lum = (c: [number, number, number]): number => {
        const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: [number, number, number], b: [number, number, number]): number => {
        const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
        return (x + 0.05) / (y + 0.05);
    };
    /** The band's own ground: its `bg-<token>` or `bg-<token>/<percent>` class. */
    const groundOf = (el: Element): { name: string; alpha: number } => {
        const cls = [...el.classList].find((c) => /^bg-[a-z]+(?:-\d)?(?:\/\d+)?$/.test(c));
        const m = /^bg-([a-z]+(?:-\d)?)(?:\/(\d+))?$/.exec(cls ?? '');
        if (!m) throw new Error(`no ground on ${el.className}`);
        return { name: m[1], alpha: m[2] === undefined ? 1 : Number(m[2]) / 100 };
    };
    /** The text tone a quiet word renders in: its `text-<token>` class (not a size such as `text-[9.5px]`). */
    const inkOf = (el: Element): string => {
        const m = [...el.classList].map((c) => /^text-([a-z]+(?:-\d)?)$/.exec(c)).find((x) => x !== null);
        if (!m) throw new Error(`no ink on ${el.className}`);
        return m[1];
    };

    it('reads the tokens it measures with, and can tell the old tone from the new (vacuity anchor)', () => {
        expect(token(CONSOLE, 'mute')).toMatch(/^#[0-9a-f]{6}$/);
        expect(token('[data-surface]', 'risk')).toMatch(/^#[0-9a-f]{6}$/);
        const incidentGround = over(token('[data-surface]', 'risk'), 0.06, '#0f172b');
        expect(ratio(rgb(token(CONSOLE, 'dim')), incidentGround)).toBeLessThan(4.5);
        expect(ratio(rgb(token(CONSOLE, 'mute')), incidentGround)).toBeGreaterThanOrEqual(4.5);
    });

    it.each(PLATFORM_NOTICE_KINDS)('%s: its meta and "Until resolved", on its own ground, over each backdrop', (kind) => {
        const { container } = render(<PlatformNotice notice={NOTICES[kind]} now={NOW} prefs={UTC} variant="strip" />);
        const band = container.querySelector('[data-platform-notice]') as HTMLElement;
        const ground = groundOf(band);
        const quiet = [container.querySelector('[data-meta]'), container.querySelector('[data-until-resolved]')].filter((el): el is Element => el !== null);
        if (kind === 'incident') expect(quiet).toHaveLength(2);
        for (const [backdropName, backdrop] of Object.entries(BACKDROPS)) {
            const bg = over(colourOf(ground.name), ground.alpha, backdrop);
            for (const el of quiet) {
                const r = ratio(rgb(colourOf(inkOf(el))), bg);
                expect(r, `${kind} ${el.textContent?.trim()} on ${ground.name}/${ground.alpha} over ${backdropName}: ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
            }
        }
    });
});
