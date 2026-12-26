import React from 'react';
import { createPortal } from 'react-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent, within, screen } from '@testing-library/react';
import StageBoard, { type StageCardDef, type StageDef } from '../components/shared/ui/surface/StageBoard';
import RecruitmentPage, { type RecruitmentPageProps } from '../components/views/peopleOps/recruitment/RecruitmentPage';
import type { RecruitmentRead, RecruitmentRowView } from '../components/views/peopleOps/peopleOpsClient';

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

// =============================================================================
// A board card opens its record on a press. The kit StageBoard takes `onOpen`: a press anywhere on a card that is not on one
// of its own controls (a button, a link, a field, a menu and its items) opens it; a press that React bubbles to the card
// from something portalled out of it (a menu or dialog drawn elsewhere in the page) never does; a drag moves and never
// opens. Without `onOpen` a press does nothing and the card is not drawn as pressable. The name stays the keyboard's way in
// (the card itself takes no tab stop). Recruitment passes its Open, so a card press opens the case.
// =============================================================================

const STAGES: StageDef[] = [{ key: 'a', label: 'Applied' }, { key: 'b', label: 'Screening' }];

/** Draws a plain span into document.body: outside the card's DOM, inside its React tree. */
function Portalled() {
    return createPortal(<span data-portalled="">Drawn elsewhere</span>, document.body);
}
function PortalledItem() {
    return createPortal(<div role="menuitem" tabIndex={-1} data-portalled-item="">Hold</div>, document.body);
}

const testCard = (over: Partial<StageCardDef> = {}): StageCardDef => ({
    id: 'card-1', stage: 'a', name: 'Wren Castell', sub: <span data-sub="">@wren</span>, ageDays: 3,
    body: (
        <div data-body="">
            <span data-line="">Came from Discord</span>
            <button type="button" data-own-button="">Hold</button>
            <a href="#record" data-own-link="">Their record</a>
            <input aria-label="A field" data-own-field="" />
            <div role="menu" aria-label="A menu" data-own-menu=""><div role="menuitem" tabIndex={-1} data-own-item=""><span data-item-words="">Decline</span></div></div>
            <Portalled />
            <PortalledItem />
        </div>
    ),
    ...over,
});

function board(o: { onOpen?: (id: string) => void; onMove?: (id: string, to: string) => void; cards?: StageCardDef[] } = {}) {
    return render(<StageBoard label="Test board" stages={STAGES} cards={o.cards ?? [testCard()]} onMove={o.onMove} onOpen={o.onOpen} />);
}
const cardEl = () => document.querySelector('[data-stage-card="card-1"]') as HTMLElement;

beforeEach(() => cleanup());

describe('StageBoard: a press on a card opens it, never through its own controls', () => {
    it('a press on the card, its name line, its sub line or a plain line in its body opens that card, once each', () => {
        const onOpen = vi.fn();
        board({ onOpen });
        for (const el of [cardEl(), within(cardEl()).getByText('Wren Castell'), cardEl().querySelector('[data-sub]'), cardEl().querySelector('[data-line]'), cardEl().querySelector('[data-item-words]')?.closest('[data-body]')]) {
            onOpen.mockClear();
            fireEvent.click(el as HTMLElement);
            expect(onOpen).toHaveBeenCalledTimes(1);
            expect(onOpen).toHaveBeenCalledWith('card-1');
        }
    });

    it('a press on a button, a link, a field, a menu or a menu item inside the card is that control\'s own: the card does not open', () => {
        const onOpen = vi.fn();
        board({ onOpen });
        for (const sel of ['[data-own-button]', '[data-own-link]', '[data-own-field]', '[data-own-menu]', '[data-own-item]', '[data-item-words]']) {
            fireEvent.click(cardEl().querySelector(sel) as HTMLElement);
            expect(onOpen, sel).not.toHaveBeenCalled();
        }
    });

    it('the kit\'s own "Move to" menu (its trigger and its items) moves, and never opens', () => {
        const onOpen = vi.fn();
        const onMove = vi.fn();
        board({ onOpen, onMove });
        fireEvent.click(cardEl().querySelector('[data-stage-move]') as HTMLElement);
        fireEvent.click(cardEl().querySelector('[data-stage-target="b"]') as HTMLElement);
        expect(onMove).toHaveBeenCalledWith('card-1', 'b');
        expect(onOpen).not.toHaveBeenCalled();
    });

    it('a press begun while the card\'s own menu is open only closes the menu; the next press opens the card', async () => {
        const onOpen = vi.fn();
        board({ onOpen, onMove: vi.fn() });
        const trigger = cardEl().querySelector('[data-stage-move]') as HTMLElement;
        fireEvent.click(trigger);
        expect(trigger).toHaveAttribute('aria-expanded', 'true');
        // The press as a pointer makes it: down (the menu still open), the menu's own dismissal, then the click.
        const line = cardEl().querySelector('[data-line]') as HTMLElement;
        fireEvent.pointerDown(line);
        fireEvent.mouseDown(line);
        fireEvent.click(line);
        expect(onOpen).not.toHaveBeenCalled();
        await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
        // The menu closed: the same press opens the card now, once.
        fireEvent.pointerDown(line);
        fireEvent.mouseDown(line);
        fireEvent.click(line);
        expect(onOpen).toHaveBeenCalledTimes(1);
        expect(onOpen).toHaveBeenCalledWith('card-1');
    });

    it('another card\'s open menu does not stop this card opening; a press inside the open menu itself leaves no spent press behind', async () => {
        const onOpen = vi.fn();
        board({ onOpen, onMove: vi.fn(), cards: [testCard(), testCard({ id: 'card-2', name: 'Ada Kerr' })] });
        const other = document.querySelector('[data-stage-card="card-2"]') as HTMLElement;
        fireEvent.click(other.querySelector('[data-stage-move]') as HTMLElement);
        expect(other.querySelector('[data-stage-move]')).toHaveAttribute('aria-expanded', 'true');
        fireEvent.pointerDown(cardEl());
        fireEvent.click(cardEl());
        expect(onOpen).toHaveBeenCalledWith('card-1');
        onOpen.mockClear();
        // This card's menu open, a press on one of its items: it moves, nothing opens, and no press is left swallowed after it.
        const trigger = cardEl().querySelector('[data-stage-move]') as HTMLElement;
        fireEvent.click(trigger);
        const item = cardEl().querySelector('[data-stage-target="b"]') as HTMLElement;
        fireEvent.pointerDown(item);
        fireEvent.click(item);
        expect(onOpen).not.toHaveBeenCalled();
        await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
        fireEvent.pointerDown(cardEl());
        fireEvent.click(cardEl());
        expect(onOpen).toHaveBeenCalledWith('card-1');
    });

    it('a press on something portalled out of the card (React bubbles it to the card) never opens it', () => {
        const onOpen = vi.fn();
        board({ onOpen });
        const outside = document.querySelector('[data-portalled]') as HTMLElement;
        const item = document.querySelector('[data-portalled-item]') as HTMLElement;
        expect(cardEl().contains(outside)).toBe(false);
        expect(cardEl().contains(item)).toBe(false);
        // The bubbling is real: a listener on the card's React tree hears the portalled press.
        const heard = vi.fn();
        cleanup();
        render(<div onClick={heard}><StageBoard label="Test board" stages={STAGES} cards={[testCard()]} onOpen={onOpen} /></div>);
        fireEvent.click(document.querySelector('[data-portalled]') as HTMLElement);
        expect(heard).toHaveBeenCalledTimes(1);
        fireEvent.click(document.querySelector('[data-portalled-item]') as HTMLElement);
        expect(heard).toHaveBeenCalledTimes(2);
        expect(onOpen).not.toHaveBeenCalled();
    });

    it('a drag moves the card and never opens it', () => {
        const onOpen = vi.fn();
        const onMove = vi.fn();
        board({ onOpen, onMove });
        const data = new Map<string, string>();
        const dataTransfer = { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? '', effectAllowed: '', dropEffect: '' };
        fireEvent.dragStart(cardEl(), { dataTransfer });
        const target = document.querySelector('[data-stage="b"]') as HTMLElement;
        fireEvent.dragOver(target, { dataTransfer });
        fireEvent.drop(target, { dataTransfer });
        fireEvent.dragEnd(cardEl(), { dataTransfer });
        expect(onMove).toHaveBeenCalledWith('card-1', 'b');
        expect(onOpen).not.toHaveBeenCalled();
    });

    it('drawn as pressable only with onOpen; without it a press does nothing', () => {
        board({ onOpen: vi.fn() });
        expect(cardEl()).toHaveAttribute('data-stage-card-opens');
        expect(cardEl().className).toMatch(/\bcursor-pointer\b/);
        cleanup();
        const onMove = vi.fn();
        board({ onMove });
        expect(cardEl()).not.toHaveAttribute('data-stage-card-opens');
        expect(cardEl().className).not.toMatch(/\bcursor-pointer\b/);
        expect(cardEl().className).toMatch(/\bcursor-grab\b/);
        fireEvent.click(cardEl());
        expect(onMove).not.toHaveBeenCalled();
    });

    it('the card takes no tab stop and no button role: the name, the caller\'s control, is the keyboard\'s way in', () => {
        const onOpen = vi.fn();
        board({ onOpen, cards: [testCard({ title: <button type="button" data-name-open="" onClick={() => onOpen('card-1')}>Wren Castell</button> })] });
        expect(cardEl().tabIndex).toBe(-1);
        expect(cardEl().getAttribute('role')).toBeNull();
        const name = cardEl().querySelector('[data-name-open]') as HTMLButtonElement;
        name.focus();
        expect(document.activeElement).toBe(name);
        fireEvent.click(name);
        // The name's own press opens it, once: the card does not open it a second time.
        expect(onOpen).toHaveBeenCalledTimes(1);
    });
});

// ── Recruitment's board passes its Open. ──

const S = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const C = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const RSTAGES = [
    { id: S(1), name: 'Applied', stageType: 'review', position: 0, dueDays: 7 },
    { id: S(2), name: 'Screening', stageType: 'screening', position: 1, dueDays: null },
    { id: S(3), name: 'Interviewing', stageType: 'conversation', position: 2, dueDays: null },
    { id: S(4), name: 'Decision', stageType: 'decision', position: 3, dueDays: null },
];
const DAY = 86_400_000;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const row = (n: number, stage: number, over: Partial<RecruitmentRowView> = {}): RecruitmentRowView => ({
    id: C(n), withheld: false, level: 'full', canWrite: true, kind: 'application', tier: 'routine',
    subject: { userId: null, name: `Applicant ${n}`, handle: `applicant_${n}` }, ladderStage: null, stageId: S(stage), ownerId: null,
    outcome: null, createdAt: new Date(NOW - 3 * DAY).toISOString(), stageDueAt: null, overdue: false,
    card: { source: 'discord' as never, vacancyId: null, matchMet: 3, matchTotal: 4, sponsorship: 'none', stageEnteredAt: new Date(NOW - 9 * DAY).toISOString(), priorBan: null },
    ...over,
});

describe('Recruitment\'s board: a card press opens the case', () => {
    let read: RecruitmentRead;
    const act = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({}));
    const page = (onOpen: (id: string) => void) => {
        const props: RecruitmentPageProps = {
            load: vi.fn(async () => read), act, now: NOW, timeZone: 'UTC', can: (p) => p === 'hr:recruiter', openings: [], positionsOf: () => [],
            memberCount: 10, memberLimit: 20, cooldownDays: 14, onOpen, onToast: vi.fn(),
        };
        return render(<RecruitmentPage {...props} />);
    };
    const rcard = (c: HTMLElement, n: number) => c.querySelector(`[data-stage-card="${C(n)}"]`) as HTMLElement;

    beforeEach(() => {
        act.mockReset();
        act.mockImplementation(async () => ({}));
        read = { rows: [row(1, 1), row(2, 2, { canWrite: false, level: 'row', card: null })], next: null, stages: RSTAGES };
    });

    it('a press on the card\'s body (its match, its age) opens that case; the name opens it once; its verbs keep their own acts', async () => {
        const onOpen = vi.fn();
        const { container } = page(onOpen);
        await waitFor(() => expect(rcard(container, 1)).not.toBeNull());
        const c1 = rcard(container, 1);
        expect(c1).toHaveAttribute('data-stage-card-opens');
        fireEvent.click(c1.querySelector('[data-card-match]') as HTMLElement);
        expect(onOpen).toHaveBeenLastCalledWith(C(1));
        fireEvent.click(c1.querySelector('[data-stage-age]') as HTMLElement);
        expect(onOpen).toHaveBeenCalledTimes(2);
        onOpen.mockClear();
        fireEvent.click(c1.querySelector('[data-card-open]') as HTMLElement);
        expect(onOpen).toHaveBeenCalledTimes(1);
        expect(onOpen).toHaveBeenCalledWith(C(1));
        onOpen.mockClear();
        fireEvent.click(within(c1).getByRole('button', { name: 'More for Applicant 1' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Hold' }));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:hold', { caseId: C(1) }));
        expect(onOpen).not.toHaveBeenCalled();
    });

    it('a press that dismisses the card\'s own More menu does not open the case', async () => {
        const onOpen = vi.fn();
        const { container } = page(onOpen);
        await waitFor(() => expect(rcard(container, 1)).not.toBeNull());
        const c1 = rcard(container, 1);
        const more = within(c1).getByRole('button', { name: 'More for Applicant 1' });
        fireEvent.click(more);
        await screen.findByRole('menuitem', { name: 'Hold' });
        const age = c1.querySelector('[data-stage-age]') as HTMLElement;
        fireEvent.pointerDown(age);
        fireEvent.mouseDown(age);
        fireEvent.click(age);
        expect(onOpen).not.toHaveBeenCalled();
        await waitFor(() => expect(more).toHaveAttribute('aria-expanded', 'false'));
        expect(act).not.toHaveBeenCalled();
        // Closed, a press opens it.
        fireEvent.pointerDown(age);
        fireEvent.click(age);
        expect(onOpen).toHaveBeenCalledWith(C(1));
    });

    it('the card\'s forward move is its own act: it moves, and never opens', async () => {
        const onOpen = vi.fn();
        const { container } = page(onOpen);
        await waitFor(() => expect(rcard(container, 1)).not.toBeNull());
        fireEvent.click(within(rcard(container, 1)).getByRole('button', { name: /to next stage/ }));
        expect(act).toHaveBeenCalledWith('hr:move_stage', expect.objectContaining({ caseId: C(1) }));
        expect(onOpen).not.toHaveBeenCalled();
    });

    it('a card the viewer may not move (read as its row) still opens on a press', async () => {
        const onOpen = vi.fn();
        const { container } = page(onOpen);
        await waitFor(() => expect(rcard(container, 2)).not.toBeNull());
        expect(rcard(container, 2).getAttribute('draggable')).toBeNull();
        fireEvent.click(rcard(container, 2));
        expect(onOpen).toHaveBeenCalledWith(C(2));
    });
});
