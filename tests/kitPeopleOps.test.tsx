import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, within, cleanup, act } from '@testing-library/react';

// =============================================================================
// People Ops' kit parts. Each rule is pinned by a behaviour that fails when it is undone.
//   - StageBoard: moving a card IS the action, and one move is ONE write (drag, or the keyboard twin, a "Move to" menu that
//     reaches every column the drag can: back a stage, past one, from the last); a read-only board offers no move at all
//     (hidden, never greyed); focus follows a moved card; a card may carry 1f's square avatar tile; outcomes are counted in
//     the footer, never columns;
//   - the seal band says "Sealed case" and the access list's size in words; its moving tape is decoration (aria-hidden);
//     no count is claimed when none was given;
//   - Withheld's age is a number drawn "day 9" (and carried for the register's sort), and nothing but a number
//     arrives
//   - MemberChip's former state reads "Former member 4821" in every density, never a link, never the old name, never a pip.
// =============================================================================

const h = vi.hoisted(() => ({
    gate: { hasPermission: (_p: string) => true, isClient: false, features: {}, governmentsEnabled: false } as {
        hasPermission: (p: string) => boolean; isClient: boolean; features: Record<string, { enabled?: boolean }>; governmentsEnabled: boolean;
    },
    viewMemberProfile: vi.fn(),
}));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => h.gate }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewMemberProfile: h.viewMemberProfile }) }));

import StageBoard, { type StageCardDef, type StageDef } from '../components/shared/ui/surface/StageBoard';
import SealBand from '../components/shared/ui/surface/SealBand';
import WithheldRow, { type WithheldInfo } from '../components/shared/ui/surface/Withheld';
import MemberChip from '../components/shared/ui/surface/MemberChip';
import PeopleOpsKitPreview from '../components/shared/ui/surface/PeopleOpsKitPreview';
import { MemberChipRosterContext } from '../components/shared/ui/surface/memberChipRoster';
import { readersWords, stageAgeWords, withheldAgeWords } from '../components/shared/ui/surface/peopleOpsMeasure';
import { formerMemberWords } from '../lib/memberChip';
import type { User } from '../types';
import { ChipLinksProvider } from '../components/layout/ChipLinksProvider';

/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;

const STAGES: StageDef[] = [
    { key: 'applied', label: 'Applied', alert: '1 over 7d' },
    { key: 'screening', label: 'Screening', tone: 'info' },
    { key: 'hired', label: 'Hired', tone: 'ok' },
];
const CARDS: StageCardDef[] = [
    { id: 'c1', stage: 'applied', name: 'Applicant one', sub: '@one', ageDays: 9 },
    { id: 'c2', stage: 'applied', name: 'Applicant two' },
    { id: 'c3', stage: 'hired', name: 'Applicant three', ageDays: 0 },
];

const column = (key: string) => document.querySelector(`[data-stage="${key}"]`) as HTMLElement;
const card = (id: string) => document.querySelector(`[data-stage-card="${id}"]`) as HTMLElement;

beforeEach(() => { h.viewMemberProfile.mockReset(); });
afterEach(cleanup);

describe('StageBoard', () => {
    it('draws the org\'s stages as columns, each with its count and its alert, and each card in its own column', () => {
        render(<StageBoard label="Recruitment board" stages={STAGES} cards={CARDS} onMove={vi.fn()} />);
        expect(screen.getByRole('region', { name: 'Recruitment board' })).toBeInTheDocument();
        expect(within(column('applied')).getByRole('heading', { name: /Applied/ })).toBeInTheDocument();
        expect(column('applied').querySelector('[data-stage-count]')?.textContent).toBe('2');
        expect(column('applied').querySelector('[data-stage-alert]')?.textContent).toBe('1 over 7d');
        expect(column('screening').querySelector('[data-stage-count]')?.textContent).toBe('0');
        expect(within(column('screening')).getByText('None here')).toBeInTheDocument();
        expect(within(column('hired')).getByRole('article', { name: 'Applicant three' })).toBeInTheDocument();
        // A card's wait: the stain and the days in words.
        expect(card('c1').querySelector('[data-stage-age]')).toHaveAttribute('data-stage-age', '9');
        expect(within(card('c1')).getByText('9d')).toBeInTheDocument();
        expect(within(card('c3')).getByText('today')).toBeInTheDocument();
    });

    // The twin's menu for a card: open it, and the stages it offers (by their own words).
    const openTwin = (id: string) => {
        const twin = within(card(id)).getByRole('button', { name: new RegExp(`^Move to another stage: `) });
        act(() => { twin.click(); });
        const menu = within(card(id)).getByRole('menu');
        return { twin, menu, offered: within(menu).getAllByRole('menuitem').map((m) => m.textContent) };
    };

    it('the keyboard twin reaches every column the drag can (back a stage, past one, from the last): one pick, one write', () => {
        const onMove = vi.fn();
        render(<StageBoard label="Board" stages={STAGES} cards={CARDS} onMove={onMove} />);
        // In the tab order on every card, the last stage's included (a drag may take a card back from it).
        for (const id of ['c1', 'c2', 'c3']) {
            const twin = within(card(id)).getByRole('button', { name: /^Move to another stage: / });
            expect(twin).toHaveTextContent('Move to');
            expect(twin).not.toHaveAttribute('tabindex', '-1');
        }
        // Past a stage: Applied straight to Hired.
        const first = openTwin('c1');
        expect(first.twin).toHaveAttribute('aria-expanded', 'true');
        expect(first.offered).toEqual(['Screening', 'Hired']);
        act(() => { within(first.menu).getByRole('menuitem', { name: 'Hired' }).click(); });
        expect(onMove).toHaveBeenCalledTimes(1);
        expect(onMove).toHaveBeenLastCalledWith('c1', 'hired');
        // Back from the last stage: every column but its own, the same set a drag may drop on.
        const last = openTwin('c3');
        expect(last.offered).toEqual(STAGES.filter((s) => s.key !== 'hired').map((s) => s.label));
        act(() => { within(last.menu).getByRole('menuitem', { name: 'Applied' }).click(); });
        expect(onMove).toHaveBeenCalledTimes(2);
        expect(onMove).toHaveBeenLastCalledWith('c3', 'applied');
    });

    it('a card carries 1f\'s square avatar tile beside its name when given one, as decoration; none when not', () => {
        render(<StageBoard label="Board" stages={STAGES} cards={[{ ...CARDS[0], avatar: <i className="fa-solid fa-user" /> }, CARDS[1]]} onMove={vi.fn()} />);
        const tile = card('c1').querySelector('[data-stage-avatar]') as HTMLElement;
        expect(tile).not.toBeNull();
        expect(tile).toHaveAttribute('aria-hidden', 'true');
        expect(tile.nextElementSibling).toHaveTextContent('Applicant one');
        expect(card('c2').querySelector('[data-stage-avatar]')).toBeNull();
        expect(within(column('applied')).getByRole('article', { name: 'Applicant one' })).toBeInTheDocument();
    });

    it('a drag onto another column is one move; a drop back onto its own column writes nothing', () => {
        const onMove = vi.fn();
        render(<StageBoard label="Board" stages={STAGES} cards={CARDS} onMove={onMove} />);
        const data = new Map<string, string>();
        const dataTransfer = { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? '', dropEffect: '', effectAllowed: '' };
        expect(card('c2')).toHaveAttribute('draggable', 'true');
        fireEvent.dragStart(card('c2'), { dataTransfer });
        fireEvent.dragOver(column('applied'), { dataTransfer });
        fireEvent.drop(column('applied'), { dataTransfer });
        expect(onMove).not.toHaveBeenCalled();
        fireEvent.dragStart(card('c2'), { dataTransfer });
        fireEvent.dragOver(column('hired'), { dataTransfer });
        expect(column('hired')).toHaveAttribute('data-drop-over');
        fireEvent.drop(column('hired'), { dataTransfer });
        expect(onMove).toHaveBeenCalledTimes(1);
        expect(onMove).toHaveBeenCalledWith('c2', 'hired');
    });

    it('read-only (no onMove): no twin and nothing draggable, hidden rather than greyed', () => {
        render(<StageBoard label="Board" stages={STAGES} cards={CARDS} />);
        expect(screen.queryAllByRole('button')).toHaveLength(0);
        expect(card('c1')).not.toHaveAttribute('draggable');
        expect(document.querySelector('[disabled], [aria-disabled="true"]')).toBeNull();
    });

    it('focus follows a moved card to its new column', () => {
        function Live() {
            const [cards, setCards] = useState(CARDS);
            return <StageBoard label="Board" stages={STAGES} cards={cards} onMove={(id, to) => setCards((cs) => cs.map((c) => (c.id === id ? { ...c, stage: to } : c)))} />;
        }
        render(<Live />);
        const { menu } = openTwin('c1');
        act(() => { within(menu).getByRole('menuitem', { name: 'Screening' }).click(); });
        expect(column('screening').contains(card('c1'))).toBe(true);
        expect(document.activeElement).toBe(card('c1'));
    });

    it('outcomes are counted in the footer, not drawn as columns', () => {
        render(<StageBoard label="Board" stages={STAGES} cards={CARDS} outcomes={[{ key: 'rejected', label: 'Rejected', count: 12, tone: 'risk' }, { key: 'held', label: 'On hold', count: 2 }]} outcomesNote="A decline asks for a reason." />);
        const footer = document.querySelector('[data-stage-outcomes]') as HTMLElement;
        expect(within(footer).getByText('Outcomes, not columns')).toBeInTheDocument();
        expect(within(footer).getByText('Rejected 12')).toBeInTheDocument();
        expect(within(footer).getByText('On hold 2')).toBeInTheDocument();
        expect(document.querySelector('[data-stage="rejected"]')).toBeNull();
    });

    it('the age words: the shortest form, "today" for nothing waited', () => {
        expect(stageAgeWords(0)).toBe('today');
        expect(stageAgeWords(3.7)).toBe('3d');
    });
});

describe('the seal band', () => {
    it('says it is a sealed case and how many may open it; the moving tape is decoration', () => {
        const { container } = render(<SealBand readers={3} />);
        expect(container.textContent).toBe('Sealed case· 3 people');
        const tape = container.querySelector('[data-seal-tape]') as HTMLElement;
        expect(tape.className).toContain('sf-seal');
        expect(tape).toHaveAttribute('aria-hidden', 'true');
        expect(container.querySelector('.fa-lock')).toHaveAttribute('aria-hidden', 'true');
    });

    it('claims no count it was not given, and names one reader in the singular', () => {
        const none = render(<SealBand />);
        expect(none.container.textContent).toBe('Sealed case');
        none.unmount();
        const one = render(<SealBand readers={1} />);
        expect(one.container.textContent).toBe('Sealed case· 1 person');
        expect(readersWords(1200)).toBe('1,200 people');
    });

    it('along a sealed row it is the strip alone, hidden from assistive tech (the row\'s access column says Sealed)', () => {
        const { container } = render(<SealBand variant="edge" />);
        const strip = container.firstElementChild as HTMLElement;
        expect(strip).toHaveAttribute('data-seal-band', 'edge');
        expect(strip).toHaveAttribute('aria-hidden', 'true');
        expect(strip.className).toContain('sf-seal');
        expect(container.textContent).toBe('');
    });
});

describe('Withheld\'s age', () => {
    it('draws the age in days as "day 9" and carries it for the register\'s sort; today is "today"', () => {
        const { container } = render(<WithheldRow info={{ reason: 'Sealed to named readers', ageDays: 9 }} />);
        expect(screen.getByText('day 9')).toBeInTheDocument();
        expect(container.firstElementChild).toHaveAttribute('data-age-days', '9');
        cleanup();
        render(<WithheldRow info={{ reason: 'Sealed to named readers', ageDays: 0 }} />);
        expect(screen.getByText('today')).toBeInTheDocument();
    });

    it('"A case exists · sealed · day 9", a lock, no chip and no hatch', () => {
        const { container } = render(<WithheldRow variant="case" info={{ reason: 'Sealed', ageDays: 9 }} />);
        const row = container.firstElementChild as HTMLElement;
        expect(row).toHaveTextContent(/^A case exists · sealed · day 9$/);
        expect(row).toHaveAttribute('data-withheld-variant', 'case');
        expect(row).toHaveAttribute('data-age-days', '9');
        expect(row).toHaveAttribute('aria-label', 'Withheld · Sealed');
        expect(row.querySelector('.fa-lock')).toHaveAttribute('aria-hidden', 'true');
        expect(row.className).not.toMatch(/sf-hatch|min-h-14/);
        expect(within(row).queryByText('Withheld')).toBeNull();
        cleanup();
        render(<WithheldRow variant="case" info={{ reason: 'Restricted', ageDays: 0 }} />);
        expect(screen.getByText('A case exists · restricted · today')).toBeInTheDocument();
    });

    it('the slim row reads the reason and the age by name: a stray subject never renders, a bad age draws none', () => {
        for (const bad of ['Cmdr. Real Name', -2, Number.NaN, undefined]) {
            const info = { reason: 'Sealed', ageDays: bad, subject: 'Cmdr. Real Name', title: 'Conduct: Real Name' } as unknown as WithheldInfo;
            const { container, unmount } = render(<WithheldRow variant="case" info={info} {...({ title: 'Real Name' } as object)} />);
            expect(container.textContent, String(bad)).toBe('A case exists · sealed');
            expect(container.firstElementChild).not.toHaveAttribute('data-age-days');
            expect(container.firstElementChild).not.toHaveAttribute('title');
            unmount();
        }
    });

    it('nothing but a count of days arrives: words, a negative or no number draw no age at all', () => {
        for (const bad of ['Cmdr. Real Name', -2, Number.NaN, undefined]) {
            const info = { reason: 'Sealed to named readers', ageDays: bad } as unknown as WithheldInfo;
            const { container, unmount } = render(<WithheldRow info={info} />);
            expect(container.textContent, String(bad)).toBe('WithheldSealed to named readers');
            expect(container.firstElementChild).not.toHaveAttribute('data-age-days');
            unmount();
        }
        expect(withheldAgeWords(9.9)).toBe('day 9');
    });
});

describe('MemberChip: the former member state', () => {
    const real = { id: 7, name: 'Real Name', avatarUrl: 'https://example.invalid/a.png', callsign: 'Hawk', rank: { name: 'Captain' }, unit: { id: 2, name: 'Second' } } as unknown as User;
    const roster = { byId: new Map<number, User>([[7, real]]), shiftFor: () => null, shiftsVisible: true, clientRoleId: null, prefs: {} };

    it.each([['inline'], ['row'], ['card']] as const)('%s: "Former member 4821", never a link, never the old name, never a face', (density) => {
        const { container } = render(
            <MemberChipRosterContext value={roster}>
                <MemberChip userId={7} former={4821} density={density} meta={density === 'inline' ? undefined : 'Flight lead · 147 operations'} />
            </MemberChipRosterContext>,
        );
        const chip = container.querySelector('[data-member-chip]') as HTMLElement;
        expect(chip).toHaveAttribute('data-former');
        expect(chip).toHaveTextContent('Former member 4821');
        expect(container.textContent).not.toMatch(/Real Name|Hawk|Captain|Second/);
        expect(container.querySelector('a, button')).toBeNull();
        expect(container.querySelector('img')).toBeNull();
        expect(container.querySelector('[data-former-avatar]')).not.toBeNull();
        expect(container.querySelector('[data-pip]')).toBeNull();
        if (density !== 'inline') expect(chip).toHaveTextContent('Flight lead · 147 operations');
    });

    it('vacuity: the same member without the state is their linked chip', () => {
        render(
            <MemberChipRosterContext value={roster}>
                <MemberChip userId={7} density="row" />
            </MemberChipRosterContext>,
        );
        expect(screen.getByText('Real Name')).toBeInTheDocument();
        expect(document.querySelector('[data-former]')).toBeNull();
    });

    it('only a positive whole number is a former member\'s number; anything else is the ordinary chip', () => {
        expect(formerMemberWords(4821)).toBe('Former member 4821');
        for (const bad of [0, -1, 1.5, '4821', null, undefined, Number.NaN]) expect(formerMemberWords(bad), String(bad)).toBeNull();
        render(<MemberChip person={{ id: 9, name: 'Someone' }} former={0} density="inline" />);
        expect(screen.getByText('Someone')).toBeInTheDocument();
        expect(document.querySelector('[data-former]')).toBeNull();
    });
});

describe('the kit preview', () => {
    it('shows every part on example data, and a move on its board is one write', () => {
        render(<PeopleOpsKitPreview />);
        const preview = screen.getByTestId('people-ops-kit');
        expect(within(preview).getAllByRole('region').length).toBeGreaterThanOrEqual(2);
        expect(within(preview).getAllByText('Sealed case')).toHaveLength(2);
        expect(within(preview).getByText('A case exists · sealed · day 9')).toBeInTheDocument();
        expect(preview.querySelectorAll('[data-stage-avatar]').length).toBeGreaterThan(0);
        expect(within(preview).getAllByText('Former member 4821')).toHaveLength(3);
        expect(screen.getByTestId('people-ops-kit-moves')).toHaveTextContent('0 moves written');
        act(() => { within(preview).getAllByRole('button', { name: /^Move to another stage: / })[0].click(); });
        act(() => { within(preview).getAllByRole('menuitem')[0].click(); });
        expect(screen.getByTestId('people-ops-kit-moves')).toHaveTextContent('1 move written');
    });
});
