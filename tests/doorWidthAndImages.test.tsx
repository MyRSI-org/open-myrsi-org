import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { publicWindow, type MaintenanceWindow } from '../lib/maintenanceWindow';
import { AnnouncementType, type MaintenanceBootAnswer } from '../types';
import { normalizeDoorPayload } from '../components/public/doorCopy';
import SignInDoor from '../components/public/SignInDoor';

// =============================================================================
// =============================================================================
// Driven through the real DoorShell / OrgPublicPage in jsdom (no layout engine, so a rule is pinned
// by the classes the rendered element carries, never by reading source)
//         Band's and the footer's bars running full width behind it; 16px gutters at phone
//         width; the banner at the 1600x420 aspect, cover and centred, the wash at its own
//         heights; the root a min-height column on dvh with the footer last (mt-auto), and
//         under the maintenance strip the two share one such column, the shell growing into
//         it; no gradient tile, no ring, contained (whole, transparency kept) on both plates
//         and on the notices card's plate; the shield keeps its tile; the kit's
//         OrgNoticeGroup keeps its tile for every caller that does not ask (additive prop).

const h = vi.hoisted(() => ({ logout: vi.fn(), rpcAction: vi.fn() }));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ logout: h.logout }) }));
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: h.rpcAction }) }));

const DoorShell = (await import('../components/public/DoorShell')).default;
const OrgPublicPage = (await import('../components/public/OrgPublicPage')).default;
const { OrgNoticeGroup, OrgPlate } = await import('../components/shared/ui');

afterEach(cleanup);

const notice = { id: 'n1', title: 'Longer response times during Invictus', body: 'b', type: AnnouncementType.Information, publishDate: '2026-09-20T10:00:00.000Z' };

const payload = (over: Record<string, unknown> = {}) => normalizeDoorPayload({
    enabled: true,
    org: { name: "Jim's Rescue", iconUrl: 'https://cdn.example/icon.png' },
    motto: 'Nobody stays stranded',
    blurb: 'We run crewed medical and recovery flights across Stanton.',
    blurbHtml: '',
    heroImageUrl: 'https://cdn.example/banner.png',
    modules: { stats: false, testimonials: false, services: false, links: false },
    links: [],
    purpose: 'presence',
    tags: [],
    openings: [],
    notices: [notice],
    ...over,
})!;

const classesOf = (el: Element | null | undefined): string[] => (el && typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean) : []);
const CAP = 'max-w-[1180px]';

describe('The page in one column, the bars full width', () => {
    it('every row (band, hero, plate row, body, footer) is the one centred 1,180px column; the band and footer bars are not', () => {
        render(<DoorShell payload={payload()} slug="lyra" />);
        const header = document.querySelector('header')!;
        const footer = document.querySelector('footer')!;
        for (const id of ['door-band-row', 'door-hero', 'door-plate-row', 'door-body', 'door-footer-row']) {
            const cls = classesOf(screen.getByTestId(id));
            expect(cls, id).toContain(CAP);
            expect(cls, id).toContain('mx-auto');
            expect(cls, id).toContain('w-full');
        }
        expect(header).toContainElement(screen.getByTestId('door-band-row'));
        expect(footer).toContainElement(screen.getByTestId('door-footer-row'));
        // The bars carry the chrome edge to edge: no cap of their own.
        expect(classesOf(header).some((c) => c.startsWith('max-w-'))).toBe(false);
        expect(classesOf(footer).some((c) => c.startsWith('max-w-'))).toBe(false);
        expect(classesOf(screen.getByTestId('door-shell')).some((c) => c.startsWith('max-w-'))).toBe(false);
    });

    it('phone width: 16px gutters on every text row, the banner edge to edge, nothing wider than the window', () => {
        render(<DoorShell payload={payload()} slug="lyra" />);
        for (const id of ['door-band-row', 'door-plate-row', 'door-body', 'door-footer-row']) {
            expect(classesOf(screen.getByTestId(id)), id).toContain('px-4');
        }
        expect(classesOf(screen.getByTestId('door-hero')).some((c) => /^px-/.test(c))).toBe(false);
        expect(classesOf(screen.getByTestId('door-shell'))).toContain('overflow-x-clip');
    });

    it('the banner: the 1600x420 aspect, cover and centred, framed only past the column; no fixed height', () => {
        render(<DoorShell payload={payload()} slug="lyra" />);
        const hero = screen.getByTestId('door-hero');
        expect(hero).toHaveAttribute('data-hero', 'banner');
        const cls = classesOf(hero);
        expect(cls).toContain('aspect-[1600/420]');
        expect(cls.some((c) => /(^|:)h-\[/.test(c))).toBe(false);
        expect(cls).toContain('@min-[76rem]:rounded-[14px]');
        expect(cls).not.toContain('rounded-[14px]');
        const img = hero.querySelector('img')!;
        expect(classesOf(img)).toEqual(expect.arrayContaining(['object-cover', 'object-center', 'size-full', 'absolute', 'inset-0']));
    });

    it('no banner (or one that will not load): the wash at the canvas heights, with no aspect to keep', () => {
        render(<DoorShell payload={payload({ heroImageUrl: '' })} slug="lyra" />);
        const wash = screen.getByTestId('door-hero');
        expect(wash).toHaveAttribute('data-hero', 'wash');
        expect(classesOf(wash)).toEqual(expect.arrayContaining(['h-[120px]', '@min-[40rem]:h-[214px]']));
        expect(classesOf(wash)).not.toContain('aspect-[1600/420]');
        cleanup();

        render(<DoorShell payload={payload()} slug="lyra" />);
        fireEvent.error(screen.getByTestId('door-hero').querySelector('img')!);
        expect(screen.getByTestId('door-hero')).toHaveAttribute('data-hero', 'wash');
        expect(classesOf(screen.getByTestId('door-hero'))).not.toContain('aspect-[1600/420]');
    });

    it('the footer is last and sits at the foot: the root a min-height column on dvh, the footer pushed down', () => {
        render(<DoorShell payload={payload({ enabled: false })} slug="lyra" />);
        const root = screen.getByTestId('door-shell');
        expect(classesOf(root)).toEqual(expect.arrayContaining(['flex', 'flex-col', 'min-h-dvh']));
        const footer = document.querySelector('footer')!;
        expect(root.lastElementChild).toBe(footer);
        expect(classesOf(footer)).toContain('mt-auto');
    });

    it('the preview stays a card: a column, never the window height', () => {
        render(<DoorShell payload={payload()} slug="lyra" preview />);
        const cls = classesOf(screen.getByTestId('door-shell'));
        expect(cls).toContain('flex-col');
        expect(cls).not.toContain('min-h-dvh');
        expect(cls).not.toContain('flex-1');
    });

    it('the sign-in door (the page off, the shortest door) keeps its footer at the foot: a min-height column on dvh, main growing, the footer last and pushed down', () => {
        const win = window as unknown as { __PUBLIC_PAGE__?: unknown };
        win.__PUBLIC_PAGE__ = payload({ enabled: false });
        try {
            render(<OrgPublicPage onLoginClick={() => {}} branding={{ name: 'Boot Org', iconUrl: '' }} />);
            const root = screen.getByTestId('door-shell');
            expect(root).toHaveAttribute('data-door-face', 'sign-in');
            expect(classesOf(root)).toEqual(expect.arrayContaining(['flex', 'flex-col', 'min-h-dvh']));
            const main = root.querySelector('main')!;
            expect(main.parentElement).toBe(root);
            expect(classesOf(main)).toContain('flex-1');
            const footer = document.querySelector('footer')!;
            expect(root.lastElementChild).toBe(footer);
            expect(classesOf(footer)).toContain('mt-auto');
        } finally {
            delete win.__PUBLIC_PAGE__;
        }
    });
});

describe('Under the maintenance strip the page still fills the window, not one strip more', () => {
    const T_CLOSE = Date.parse('2026-11-17T02:00:00.000Z');
    const stored = (): MaintenanceWindow => ({
        v: 1, id: 'w-1', rev: 1, notice_id: 'n-1', scope: 'platform_wide',
        pause_at: '2026-11-17T01:30:00.000Z', close_at: '2026-11-17T02:00:00.000Z',
        expected_end: '2026-11-17T04:00:00.000Z', first_expected_end: '2026-11-17T04:00:00.000Z',
        paused_at: null, closed_at: null, title: 'The database moves tonight', still_works: 'Requests you file before then are safe.',
        update: null, created_at: null, created_by: 'operator-uid',
    });
    const boot = (nowMs: number): MaintenanceBootAnswer => {
        const w = publicWindow({ maintenance_window: stored() }, nowMs);
        return { on: false, bypass: false, phase: w?.phase ?? 'none', window: w };
    };
    const branding = { name: 'Jim’s Rescue', iconUrl: '' };

    it('the strip and the shell share one min-height column; the shell grows into it instead of claiming the window', () => {
        const now = T_CLOSE - 6 * 3_600_000;
        render(<OrgPublicPage onLoginClick={() => {}} branding={branding} refusal={{ kind: 'org_offline' }} maintenance={boot(now)} now={now} />);
        const column = screen.getByTestId('door-column');
        expect(classesOf(column)).toEqual(expect.arrayContaining(['flex', 'flex-col', 'min-h-dvh']));
        expect(column.firstElementChild).toHaveAttribute('data-maintenance-strip', 'heads-up');
        const shell = screen.getByTestId('door-shell');
        expect(column).toContainElement(shell);
        expect(classesOf(shell)).toContain('flex-1');
        expect(classesOf(shell)).not.toContain('min-h-dvh');
        // The sign-in door it grows is a column of its own with the footer last and pushed down.
        expect(shell).toHaveAttribute('data-door-face', 'sign-in');
        expect(classesOf(shell)).toEqual(expect.arrayContaining(['flex', 'flex-col']));
        expect(shell.lastElementChild).toBe(document.querySelector('footer'));
        expect(classesOf(document.querySelector('footer'))).toContain('mt-auto');
    });

    it('a PUBLISHED page under the strip grows into the same column: the page itself, not the sign-in door, never claims the window', () => {
        const win = window as unknown as { __PUBLIC_PAGE__?: unknown };
        win.__PUBLIC_PAGE__ = payload();
        try {
            const now = T_CLOSE - 6 * 3_600_000;
            render(<OrgPublicPage onLoginClick={() => {}} branding={branding} maintenance={boot(now)} now={now} />);
            const column = screen.getByTestId('door-column');
            expect(classesOf(column)).toEqual(expect.arrayContaining(['flex', 'flex-col', 'min-h-dvh']));
            expect(column.firstElementChild).toHaveAttribute('data-maintenance-strip', 'heads-up');
            const shell = screen.getByTestId('door-shell');
            expect(shell).toHaveAttribute('data-door-mode', 'on');
            expect(shell).not.toHaveAttribute('data-door-face');
            expect(column).toContainElement(shell);
            expect(classesOf(shell)).toContain('flex-1');
            expect(classesOf(shell)).not.toContain('min-h-dvh');
        } finally {
            delete win.__PUBLIC_PAGE__;
        }
    });

    it('no window: no column, the shell owns the window height', () => {
        render(<OrgPublicPage onLoginClick={() => {}} branding={branding} refusal={{ kind: 'org_offline' }} maintenance={null} />);
        expect(screen.queryByTestId('door-column')).toBeNull();
        expect(classesOf(screen.getByTestId('door-shell'))).toContain('min-h-dvh');
        expect(classesOf(screen.getByTestId('door-shell'))).not.toContain('flex-1');
    });
});

describe('the phone\'s clock in an installed app', () => {
    const STRIP = ['before:sticky', 'before:top-0', 'before:h-(--shell-inset-top)', 'before:bg-chrome'];
    const hasStrip = (el: Element) => STRIP.every((c) => classesOf(el).includes(c));

    it('the page keeps the clock\'s room at its top and the band sticks below it; the preview, a card in a screen, does neither', () => {
        const live = render(<DoorShell payload={payload()} slug="lyra" />);
        expect(hasStrip(screen.getByTestId('door-shell'))).toBe(true);
        expect(classesOf(document.querySelector('header'))).toEqual(expect.arrayContaining(['sticky', 'top-(--shell-inset-top)']));
        live.unmount();
        render(<DoorShell payload={payload()} slug="lyra" preview />);
        expect(hasStrip(screen.getByTestId('door-shell'))).toBe(false);
        expect(classesOf(document.querySelector('header'))).toEqual(expect.arrayContaining(['sticky', 'top-0']));
    });

    it('the sign-in door keeps it too; a page grown into a column leaves it to the column', () => {
        const door = render(<SignInDoor payload={payload()} />);
        expect(hasStrip(screen.getByTestId('door-shell'))).toBe(true);
        door.unmount();
        render(<SignInDoor payload={payload()} grow />);
        expect(hasStrip(screen.getByTestId('door-shell'))).toBe(false);
    });
});

describe('The org\'s own images keep their transparency', () => {
    const TILE = /^(bg-linear|from-|to-|via-|bg-(?!transparent))|^border-ground$|^shadow-/;

    it('both plates draw the logo bare and whole: no gradient, no ring, contained', () => {
        render(<DoorShell payload={payload()} slug="lyra" />);
        for (const size of ['band', 'hero']) {
            const plate = screen.getByTestId(`door-plate-${size}`);
            expect(plate, size).toHaveAttribute('data-plate', 'image');
            expect(classesOf(plate).filter((c) => TILE.test(c)), size).toEqual([]);
            const img = plate.querySelector('img')!;
            expect(classesOf(img), size).toContain('object-contain');
            expect(classesOf(img), size).not.toContain('object-cover');
        }
        // The plate is the logo.
        expect(screen.getByTestId('door-plate-hero').querySelector('img')).toHaveAttribute('src', 'https://cdn.example/icon.png');
    });

    it('a logo that will not load falls back to the shield on the brand tile', () => {
        render(<DoorShell payload={payload()} slug="lyra" />);
        const plate = screen.getByTestId('door-plate-hero');
        fireEvent.error(plate.querySelector('img')!);
        expect(plate).toHaveAttribute('data-plate', 'glyph');
        expect(classesOf(plate)).toEqual(expect.arrayContaining(['from-brand', 'to-brand-deep', 'border-ground']));
        expect(classesOf(plate.querySelector('i'))).toContain('text-on-brand');
    });

    it('the notices card on the door draws the org\'s icon bare too', () => {
        render(<DoorShell payload={payload()} slug="lyra" />);
        const img = screen.getByTestId('door-notices').querySelector('img')!;
        expect(img).toHaveAttribute('src', 'https://cdn.example/icon.png');
        const plate = img.parentElement!;
        expect(classesOf(plate).filter((c) => TILE.test(c))).toEqual([]);
        expect(classesOf(img)).toContain('object-contain');
    });

    it('the kit default is unchanged: a caller that does not ask keeps the accent tile; the shield keeps it when bare', () => {
        const { container, unmount } = render(<OrgNoticeGroup notices={[notice]} orgName="Jim's Rescue" orgIconUrl="https://cdn.example/icon.png" now={0} />);
        const img = container.querySelector('img')!;
        expect(classesOf(img.parentElement)).toEqual(expect.arrayContaining(['from-accent-2', 'to-accent-deep']));
        expect(classesOf(img)).toContain('object-cover');
        unmount();

        const bare = render(<OrgNoticeGroup notices={[notice]} orgName="Jim's Rescue" bareIcon now={0} />);
        const glyph = bare.container.querySelector('i.fa-shield-halved')!;
        expect(classesOf(glyph.parentElement)).toEqual(expect.arrayContaining(['from-accent-2', 'to-accent-deep']));
        bare.unmount();

        // OrgPlate's own callers (the notice composer, Notices now) likewise keep the tile unless they ask.
        const plate = render(<OrgPlate iconUrl="https://cdn.example/icon.png" />);
        expect(classesOf(plate.container.querySelector('img')!.parentElement)).toEqual(expect.arrayContaining(['from-accent-2', 'to-accent-deep']));
    });
});
