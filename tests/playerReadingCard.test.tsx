import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, fireEvent } from '@testing-library/react';

// =============================================================================
// The player's Required reading card and a lesson's inline links. The lesson body arrives projected for its reader
// (lib/db/wikiReading.ts projectLessonContents) and the player draws it through the one editor, read-only, with the
// reader's link drawings.
//   - a live card names its page as it is now (title, template, doctrine status, minutes, the flagged dot; never an owner)
//     with Open to the page's address, and says it is not a copy;
//   - a card or a link whose page the reader may not read is the ONE uniform redaction: no title, id or nid in the DOM,
//     two different withheld targets drawn byte for byte the same;
//   - an inline page link is a link in the accent to its page.
// =============================================================================

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at(${iso})`, { date: (iso: string) => `d(${iso.slice(0, 10)})`, time: (iso: string) => iso.slice(11, 16), prefs: { timezone: 'UTC' } }),
    enrolment: null as unknown,
    openWiki: vi.fn(),
}));
vi.mock('../services/apiService', () => ({
    default: { getStateSubset: async () => structuredClone({ academyEnrolment: h.enrolment }), getWikiLinkTargets: vi.fn(), uploadMedia: vi.fn(), uploadOrgMedia: vi.fn() },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: vi.fn(), openWiki: h.openWiki }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn(async () => ({})) }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => h.fmt, useAuth: () => ({ currentUser: { id: 55 } }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-testid="member-chip">{person?.name}</span>,
    MemberAvatar: () => null,
}));

import EnrolmentPlayer from '../components/views/academy/player/EnrolmentPlayer';

for (const proto of [Element.prototype, Range.prototype] as Array<{ getClientRects?: unknown; getBoundingClientRect?: unknown }>) {
    if (typeof proto.getClientRects !== 'function') proto.getClientRects = () => [];
    if (typeof proto.getBoundingClientRect !== 'function') proto.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}

const E = '00000000-0000-4000-8000-0000000000e1';
const SOP = '5a000000-0000-4000-8000-0000000000a1';
const LOADOUT = '5a000000-0000-4000-8000-0000000000a2';
// What the server sent this reader: a live card (its page read live), two withheld cards and a withheld inline link (the
// uniform `{ kind, nid }`), a live inline link.
const BODY = {
    type: 'doc',
    content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Rescue calls arrive in three ways.' }] },
        { type: 'wikireading', attrs: { kind: 'page', id: SOP, nid: 'nidSop00001', title: 'Search and Rescue standing procedure', meta: null, template: 'doctrine', status: 'current', minutes: 4, flagged: true } },
        { type: 'wikireading', attrs: { kind: 'page', nid: 'nidHidden01' } },
        { type: 'wikireading', attrs: { kind: 'page', nid: 'nidHidden02' } },
        {
            type: 'paragraph',
            content: [
                { type: 'text', text: 'Also worth reading: ' },
                { type: 'wikilink', attrs: { kind: 'page', id: LOADOUT, nid: 'nidLoad0001', title: 'Rescue loadout', meta: null } },
                { type: 'text', text: ' and ' },
                { type: 'wikilink', attrs: { kind: 'page', nid: 'nidHidden03' } },
            ],
        },
    ],
};

function enrolment(content: unknown) {
    return {
        id: E, status: 'in_progress', source: 'self', enrolledAt: '2026-09-12T09:02:00.000Z',
        learner: { id: 55, name: 'Mira Sovik', avatarUrl: null },
        course: { id: '00000000-0000-4000-8000-0000000000c1', title: 'Rescue Basics', delivery: 'self_paced', certificate: null },
        run: { id: '00000000-0000-4000-8000-000000000051', title: 'Self-paced', status: 'in_progress', isImplicit: true, startsAt: null, endsAt: null },
        answer: null, attendance: null, presentMinutes: null,
        lessons: [{ moduleId: 1, moduleTitle: 'Calls', id: 3, title: 'Taking a rescue call', minutes: 8, requiredMinutes: 4, tickedAt: null, content: JSON.stringify(content), videoUrl: null }],
        competencies: [], recommended: null, completed: null, awarded: null, notAwarded: null,
        mine: { notes: [], told: [], toldMeta: { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null } },
    };
}

const mount = async () => {
    render(<EnrolmentPlayer id={E} />);
    await waitFor(() => expect(screen.getByTestId('player-lesson-pane')).toBeInTheDocument());
    return screen.getByTestId('player-lesson-pane');
};
const cards = (pane: HTMLElement) => [...pane.querySelectorAll<HTMLElement>('[data-wiki-reading-card]')];

beforeEach(() => {
    h.enrolment = enrolment(BODY);
    h.openWiki.mockReset();
});

describe("the lesson's time counts its required reading (1q)", () => {
    it("the header and the rail: the author's 8 and the card's 4 are a 12m lesson", async () => {
        const pane = await mount();
        expect(within(pane).getByText(/^Module 1 · Lesson 1 · /).textContent).toBe('Module 1 · Lesson 1 · 12m lesson');
        expect(screen.getByTestId('player-lesson').textContent).toBe('Taking a rescue call12m');
    });

    it('a lesson that gives no time but whose reading does is a floor, never "No time given"', async () => {
        const e = enrolment(BODY);
        h.enrolment = { ...e, lessons: [{ ...e.lessons[0], minutes: null }] };
        const pane = await mount();
        expect(within(pane).getByText(/^Module 1 · Lesson 1 · /).textContent).toBe('Module 1 · Lesson 1 · At least 4m lesson');
        expect(screen.getByTestId('player-lesson').textContent).toBe('Taking a rescue callAt least 4m');
    });
});

describe('the Required reading card', () => {
    it('a live card names its page as it is now: title, template, status, minutes, flagged; Open goes to the page', async () => {
        const pane = await mount();
        await waitFor(() => expect(cards(pane)).toHaveLength(3));
        const live = cards(pane).find((c) => c.getAttribute('data-wiki-reading-card') === 'live') as HTMLElement;
        expect(within(live).getByRole('heading', { name: 'Required reading' })).toBeInTheDocument();
        expect(within(live).getByText('Search and Rescue standing procedure')).toBeInTheDocument();
        expect(live.querySelector('[data-wiki-reading-meta]')?.textContent).toBe('Doctrine·Current·4 min·Flagged out of date');
        expect(within(live).getByText(/^Not copied\./)).toBeInTheDocument();
        const open = within(live).getByRole('link', { name: /^Open/ });
        expect(open.getAttribute('href')).toBe(`?view=wiki&page=${SOP}`);
        fireEvent.click(open);
        expect(h.openWiki).toHaveBeenCalledWith('home', { page: SOP });
        expect(live.textContent).not.toMatch(/owner/i);
    });

    it('a card the reader may not read is the one uniform redaction: no title, id or nid, two of them identical', async () => {
        const pane = await mount();
        await waitFor(() => expect(cards(pane)).toHaveLength(3));
        const withheld = cards(pane).filter((c) => c.getAttribute('data-wiki-reading-card') === 'withheld');
        expect(withheld).toHaveLength(2);
        // React's own ids aside (each popover's), byte for byte the same.
        const bytes = (el: HTMLElement) => el.outerHTML.replace(/_r_[a-z0-9]+_/g, 'ID');
        expect(bytes(withheld[0])).toBe(bytes(withheld[1]));
        expect(within(withheld[0]).getByText('Wiki page · not available to you')).toBeInTheDocument();
        expect(within(withheld[0]).queryByRole('link', { name: /^Open/ })).toBeNull();
        // It shows no live facts, so it says nothing of them.
        for (const c of withheld) expect(within(c).queryByText(/^Not copied\./)).toBeNull();
        for (const c of withheld) expect(c.outerHTML).not.toMatch(/nidHidden|5a000000/);
        expect(pane.innerHTML).not.toMatch(/nidHidden/);
    });

    it('inline links: a live page link in the accent to its page; a withheld one the same uniform words', async () => {
        const pane = await mount();
        const link = await within(pane).findByRole('link', { name: 'Rescue loadout' });
        expect(link.getAttribute('href')).toBe(`?view=wiki&page=${LOADOUT}`);
        expect(link.className).toMatch(/\btext-accent\b/);
        fireEvent.click(link);
        expect(h.openWiki).toHaveBeenCalledWith('home', { page: LOADOUT });
        const chips = [...pane.querySelectorAll('[data-wiki-chip="withheld"]')];
        expect(chips.map((c) => c.textContent)).toContain('Wiki page · not available to you');
    });

    it('a lesson of a card alone still draws its card (a body is not empty for holding only a link)', async () => {
        h.enrolment = enrolment({ type: 'doc', content: [BODY.content[1]] });
        const pane = await mount();
        await waitFor(() => expect(cards(pane)).toHaveLength(1));
        expect(within(pane).queryByText('This lesson has no text yet.')).toBeNull();
    });
});
