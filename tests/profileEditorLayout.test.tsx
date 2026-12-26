import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { OwnMemberProfile, User } from '../types';
import { projectProfile, type MemberProfileRow } from '../lib/memberProfile';
import { gridTracksAt, resolveUtility, trackWidths, type LayoutEnv } from './fixtures/containerLayout';

// =============================================================================
// The profile editor lays out by its OWN width, never the viewport's
// =============================================================================
// The editor split SET BY THE ORG | SET BY YOU at the `lg` VIEWPORT and SET BY YOU's cards in two
// at `md`. The me surface sits beside the 288 px sidebar, so at a 1024 viewport the tab is 688 px:
// the org's 320 px column left SET BY YOU 354 px, cut into two 170 px cards (138 px inside), the
// "Show on my profile" switches (min-width 180 px) spilled past the card, the one-line intro got a
// 138 px input and the seven day buttons ~17 px each.
//
// The real editor is rendered and its classes are resolved by tests/fixtures/containerLayout.ts
// at every width a member meets: phone and tablet (the sidebar is a drawer below 1024, a 16 px
// gutter each side) and desktop (the static 288 px sidebar and 24 px gutters). At every one, no
// SET BY YOU card is narrower than what it holds: a switch row beside a Save button, and seven day
// buttons of at least 30 px with their 3 px gaps, inside 16 px of padding each side.

const h = vi.hoisted(() => ({
    fmt: Object.assign(() => '', { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    rpcAction: vi.fn(async () => ({})),
    currentUser: null as unknown,
}));

vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: h.rpcAction }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ allUsers: [], dutyMode: 'availability', shiftFor: () => null, myShift: null }),
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } | null }) => <span>{person?.name ?? ''}</span>,
    MemberAvatar: () => <span />,
}));

const ProfileTab = (await import('../components/views/personnel/profile/ProfileTab')).default;

const NOW = new Date('2026-09-14T12:00:00Z');
const OWN: OwnMemberProfile = projectProfile(
    { callsign: 'Magpie', intro: 'Salvage and recovery.', intro_shown: true, week_days: 5, week_note: null, week_shown: true, tz_shown: false } as MemberProfileRow,
    { self: true, timezone: 'Europe/London', now: NOW },
);
const ME = {
    id: 7, name: 'Mira Vaunt', avatarUrl: '', rsiHandle: 'MiraVaunt', role: 'Member', roleId: 3, isDuty: false, permissions: [],
    createdAt: '2025-03-01T00:00:00Z', timezone: 'Europe/London',
    rank: { id: 1, name: 'Chief Petty Officer', iconUrl: '', sortOrder: 1 }, unit: { id: 4, name: '2nd Recovery Wing' },
} as unknown as User;

/** 7 day buttons × 30 px + 6 × 3 px gaps + 2 × 16 px card padding. */
const MIN_CARD_PX = 7 * 30 + 6 * 3 + 2 * 16;
const SIDEBAR_PX = 288;
const DESKTOP_GUTTERS_PX = 48;
const PHONE_GUTTERS_PX = 32;

const gapOf = (el: Element, env: LayoutEnv): number => {
    const g = resolveUtility(el, env, (u) => /^gap-\[\d+px\]$/.test(u) || /^gap-\d+(\.\d+)?$/.test(u));
    if (g === null) return 0;
    const px = /^gap-\[(\d+)px\]$/.exec(g);
    return px ? Number(px[1]) : Number(g.slice(4)) * 4;
};

/** The narrowest SET BY YOU card when the editor is `editorPx` wide in a `viewport` px window. */
function narrowestCard(viewport: number, editorPx: number): { width: number; columns: number } {
    const editor = screen.getByTestId('profile-editor');
    const halves = editor.querySelector(':scope > .grid');
    const you = screen.getByRole('region', { name: 'Set by you' });
    const cards = you.querySelector(':scope > .grid');
    if (!halves || !cards) throw new Error('the editor lost its two grids');
    const outer: LayoutEnv = { viewport, containers: { editor: editorPx } };
    const halfTracks = gridTracksAt(halves, outer);
    // SET BY YOU is the second half when the halves sit side by side (the org's block is drawn).
    const youPx = halfTracks.length === 1 ? editorPx : trackWidths(halfTracks, editorPx, gapOf(halves, outer))[1];
    const inner: LayoutEnv = { viewport, containers: { editor: editorPx, you: youPx } };
    const cardTracks = gridTracksAt(cards, inner);
    const widths = trackWidths(cardTracks, youPx, gapOf(cards, inner));
    return { width: Math.min(...widths), columns: cardTracks.length };
}

beforeEach(() => { h.currentUser = ME; });
afterEach(cleanup);

describe('SET BY YOU keeps every card as wide as what it holds', () => {
    beforeEach(() => { render(<ProfileTab userId={7} isSelf profile={OWN} onSaved={() => {}} />); });

    it('at a 1024 window with the sidebar open (the tab is 688 px): two cards, each wider than its content', () => {
        const at1024 = narrowestCard(1024, 1024 - SIDEBAR_PX - DESKTOP_GUTTERS_PX);
        expect(at1024.width).toBeGreaterThanOrEqual(MIN_CARD_PX);
    });

    it('on phones and tablets (the sidebar is a drawer): never a card under its content', () => {
        const narrow: string[] = [];
        for (let vp = 360; vp < 1024; vp += 8) {
            const { width } = narrowestCard(vp, vp - PHONE_GUTTERS_PX);
            if (width < MIN_CARD_PX) narrow.push(`${vp}px → ${Math.round(width)}px`);
        }
        expect(narrow).toEqual([]);
    });

    it('on desktops beside the sidebar: never a card under its content', () => {
        const narrow: string[] = [];
        for (let vp = 1024; vp <= 1920; vp += 8) {
            const { width } = narrowestCard(vp, vp - SIDEBAR_PX - DESKTOP_GUTTERS_PX);
            if (width < MIN_CARD_PX) narrow.push(`${vp}px → ${Math.round(width)}px`);
        }
        expect(narrow).toEqual([]);
    });

    it('still splits into two cards where there is room for them (1280 and 1440)', () => {
        expect(narrowestCard(1280, 1280 - SIDEBAR_PX - DESKTOP_GUTTERS_PX).columns).toBe(2);
        expect(narrowestCard(1440, 1440 - SIDEBAR_PX - DESKTOP_GUTTERS_PX).columns).toBe(2);
        expect(narrowestCard(390, 390 - PHONE_GUTTERS_PX).columns).toBe(1);
    });

    it('no "Show on my profile" switch row demands a width of its own: the row wraps inside its card', () => {
        const switches = screen.getAllByRole('switch');
        expect(switches.length).toBeGreaterThanOrEqual(3);
        for (const s of switches) {
            const row = s.closest('label');
            if (!row) throw new Error('a switch outside its label row');
            const floors = (row.getAttribute('class') ?? '').split(/\s+/).filter((t) => /^min-w-\[\d+px\]$/.test(t));
            expect(floors).toEqual([]);
        }
    });
});

it("the org's Rank row wears the rank's insignia beside its name", () => {
    const iconUrl = 'https://pics.example.test/cpo.webp';
    h.currentUser = { ...ME, rank: { ...ME.rank, iconUrl } };
    render(<ProfileTab userId={7} isSelf profile={OWN} onSaved={() => {}} />);
    const worn = screen.getByTestId('profile-editor').querySelector('[data-rank-insignia] img');
    expect(worn).toHaveAttribute('src', iconUrl);
    expect(worn?.closest('[data-rank-insignia]')?.parentElement).toHaveTextContent('Chief Petty Officer');
});

// The same shape in the VIEWER (MemberProfile: "See it as others do", and another member's Profile
// tab inside the record): its blocks split in two at the md VIEWPORT, so inside the record's main
// column in the HR / Admin mounts (viewport − 288 sidebar − 240 inner nav − 48 gutters − 324 rail)
// a 1280 window drew two 183 px blocks. It now splits by its own width.
describe('the profile viewer keeps every block as wide as what it holds', () => {
    const PEER = projectProfile(
        { callsign: 'Magpie', intro: 'Salvage and recovery.', intro_shown: true, week_days: 5, week_note: 'Evenings', week_shown: true, tz_shown: false } as MemberProfileRow,
        { self: false, timezone: 'Europe/London', now: NOW },
    );
    /** The narrowest block when the viewer is `px` wide in a `viewport` px window. */
    function narrowestBlock(viewport: number, px: number): { width: number; columns: number } {
        const article = screen.getByTestId('member-profile');
        const grid = article.querySelector(':scope > .grid');
        if (!grid) throw new Error('the viewer drew no blocks');
        const env: LayoutEnv = { viewport, containers: { profile: px } };
        const tracks = gridTracksAt(grid, env);
        return { width: Math.min(...trackWidths(tracks, px, gapOf(grid, env))), columns: tracks.length };
    }
    beforeEach(() => { render(<ProfileTab userId={8} isSelf={false} profile={PEER} onSaved={() => {}} />); });

    it('draws its blocks (About and Usual week) to measure', () => {
        expect(screen.getByTestId('member-profile').querySelector(':scope > .grid')?.children.length).toBe(2);
    });

    it('in the record inside HR / Admin (the inner nav and the rail beside it): never split into blocks under their content', () => {
        const narrow: string[] = [];
        for (let vp = 1024; vp <= 1920; vp += 8) {
            const px = vp - SIDEBAR_PX - 240 - DESKTOP_GUTTERS_PX - 324;
            if (px < 200) continue;
            // One column is the whole width there is; two must each fit.
            const { width, columns } = narrowestBlock(vp, px);
            if (columns > 1 && width < MIN_CARD_PX) narrow.push(`${vp}px → ${Math.round(width)}px`);
        }
        expect(narrow).toEqual([]);
    });

    it('on the me surface and on phones: never a block under its content, and two blocks where they fit', () => {
        const narrow: string[] = [];
        for (let vp = 360; vp <= 1920; vp += 8) {
            const px = vp < 1024 ? vp - PHONE_GUTTERS_PX : vp - SIDEBAR_PX - DESKTOP_GUTTERS_PX;
            const { width } = narrowestBlock(vp, px);
            if (width < MIN_CARD_PX) narrow.push(`${vp}px → ${Math.round(width)}px`);
        }
        expect(narrow).toEqual([]);
        expect(narrowestBlock(1440, 1440 - SIDEBAR_PX - DESKTOP_GUTTERS_PX).columns).toBe(2);
    });
});
