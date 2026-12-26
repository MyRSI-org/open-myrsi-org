import React from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import FigureCard from '../components/shared/ui/surface/FigureCard';
import Panel from '../components/shared/ui/surface/Panel';
import DivisionGrid from '../components/shared/ui/surface/DivisionGrid';
import StandingWord from '../components/shared/ui/surface/StandingWord';
import StatementRow from '../components/shared/ui/surface/StatementRow';
import { EraConfirm } from '../components/shared/ui/surface/Era';
import ActionButton from '../components/shared/ui/surface/ActionButton';
import Modal from '../components/shared/ui/surface/Modal';
import { INPUT_CLASS } from '../components/shared/ui/surface/Field';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 *   - The kit's two cards, Panel and FigureCard, wear one corner, the `card` radius; the kit's buttons, field and
 *     dialog draw only corners the radius ladder names (control 9, dialog 14 among them).
 *   - A mono caps line in FigureCard and DivisionGrid is tracked at one of MonoLabel's three.
 *   - StandingWord, StatementRow and Era draw no prose under the 12px floor (a mono caps label may go to 9.5px).
 */

const classesOf = (el: Element): string[] => (typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean) : []);
const all = (root: Element): Element[] => [root, ...Array.from(root.querySelectorAll('*'))];
const BASE_ROUNDED = /^rounded(?:-[a-z0-9]+|-\[[^\]]+\])?$/;
const BASE_TRACKING = /^-?tracking-(?:tighter|tight|normal|wide|wider|widest|\[[^\]\s]+\]|\([^)\s]+\))$/;
const PX = /^text-\[(\d+(?:\.\d+)?)px\]$/;

const SEATS = [
    { key: 'a', office: 'Quartermaster-General', holder: 'CPO Okonkwo', vote: 'for' as const },
    { key: 'b', office: 'Assembly seat 4', holder: 'T. Vance', vote: 'against' as const },
    { key: 'c', office: 'Director', holder: 'Cdr Vale', vote: null },
    { key: 'd', office: 'Assembly seat 6', holder: null },
];

describe('the card corner', () => {
    it('Panel and FigureCard, in every form, wear the card radius and no other corner on the frame', () => {
        const frames: Element[] = [];
        const push = (node: React.ReactElement) => {
            const { container } = render(node);
            frames.push(container.firstElementChild as Element);
        };
        push(<Panel>Body</Panel>);
        push(<Panel clip={false} tone="danger">Body</Panel>);
        push(<FigureCard label="Owed to me" figure={<span>12,000</span>} />);
        push(<FigureCard label="Ready" count={4} tone="ok" focal />);
        push(<FigureCard label="Ready" count={null} onSelect={() => undefined} />);
        for (const frame of frames) {
            expect(classesOf(frame).filter((t) => BASE_ROUNDED.test(t)), frame.outerHTML.slice(0, 80)).toEqual(['rounded-card']);
        }
    });

    it('every corner the kit\'s buttons, field and dialog draw is a step of the radius ladder in styles/surfaces.css', () => {
        // The ladder's steps in px, read from its own @theme declarations (their built values: tests/typeRampTokens.test.ts).
        const css = readFileSync(join(__dirname, '..', 'styles', 'surfaces.css'), 'utf8');
        const ladder = new Map<string, number>();
        for (const m of css.matchAll(/--radius-([a-z]+):\s*([\d.]+)(rem|px);/g)) ladder.set(m[1], Number(m[2]) * (m[3] === 'rem' ? 16 : 1));
        const cornerPx = (cls: string): number | undefined => {
            const arbitrary = /^rounded-\[(\d+(?:\.\d+)?)px\]$/.exec(cls);
            return arbitrary ? Number(arbitrary[1]) : ladder.get(cls.replace(/^rounded-/, ''));
        };
        const steps = new Set(ladder.values());
        const els: Element[] = [];
        for (const node of [
            <ActionButton key="s" size="sm" onClick={() => undefined}>Save</ActionButton>,
            <ActionButton key="m" size="md" onClick={() => undefined}>Save</ActionButton>,
            <input key="i" className={INPUT_CLASS} aria-label="Name" />,
        ]) els.push(render(node).container.firstElementChild as Element);
        render(<Modal open onClose={() => undefined} title="Rename">Body</Modal>);
        els.push(document.querySelector('dialog') as Element);
        expect(els.every(Boolean)).toBe(true);
        const corners = els.flatMap((el) => classesOf(el).filter((t) => BASE_ROUNDED.test(t)).map((t) => `${el.tagName.toLowerCase()} ${t}`));
        expect(corners.length).toBeGreaterThanOrEqual(4);
        const off = corners.filter((c) => { const px = cornerPx(c.split(' ')[1]); return px === undefined || !steps.has(px); });
        expect(off).toEqual([]);
    });
});

describe('the kit\'s mono caps lines', () => {
    /** MonoLabel's three (its `tracking` prop: narrow, base, wide). */
    const TRACKINGS = ['tracking-[0.14em]', 'tracking-[0.16em]', 'tracking-[0.2em]'];
    const monoCaps = (root: Element) => all(root).filter((el) => classesOf(el).includes('font-mono') && classesOf(el).includes('uppercase'));

    it('FigureCard and DivisionGrid track every mono caps line at narrow, base or wide, once', () => {
        const lines: Element[] = [];
        for (const node of [
            <FigureCard key="f" label="I've paid in" figure={<span>300</span>} sub="1 payout · since 11 Sep" dot="ok" tone="ok" />,
            <DivisionGrid key="g" label="The division" seats={SEATS} />,
            <DivisionGrid key="m" label="The division" seats={SEATS} density="marks" />,
        ]) {
            const { container, unmount } = render(node);
            lines.push(...monoCaps(container).map((el) => el.cloneNode(false) as Element));
            unmount();
        }
        // The card's label and sub-line, the grid's summary, each seat's holder and word.
        expect(lines.length).toBeGreaterThanOrEqual(10);
        for (const el of lines) {
            const tracking = classesOf(el).filter((t) => BASE_TRACKING.test(t));
            expect(tracking, el.className).toHaveLength(1);
            expect(TRACKINGS, el.className).toContain(tracking[0]);
        }
    });
});

describe('the prose floor in the kit', () => {
    /** Every sans line that is not a caps label and is sized under 12px. A glyph is not text; a button's label is a control's (control-sm). */
    const underFloor = (root: Element): string[] => all(root).flatMap((el) => {
        const cls = classesOf(el);
        if (el.tagName === 'I' || el.closest('button') || cls.includes('font-mono') || cls.includes('uppercase')) return [];
        return cls.flatMap((t) => {
            const px = PX.exec(t)?.[1];
            return px !== undefined && Number(px) < 12 ? [`${el.textContent ?? ''} at ${px}px`] : [];
        });
    });

    it('StandingWord\'s reading, its words and its "not set", StatementRow\'s awaiting line and Era\'s holder line are 12px or more', () => {
        const found: string[] = [];
        let prose = 0;
        for (const node of [
            <StandingWord key="r" reading="working_well" says />,
            <StandingWord key="n" reading={null} />,
            <ol key="s"><StatementRow awaiting="the member's answer" /></ol>,
            <EraConfirm key="e" next={4} phrase="START ERA 4" rows={[{ tone: 'risk', icon: 'fa-arrow-down-long', title: '142 kit lines to zero' }]} onStart={() => undefined} holders="Quartermasters can start or undo an era." />,
        ]) {
            const { container, unmount } = render(node);
            found.push(...underFloor(container));
            prose += all(container).filter((el) => classesOf(el).includes('text-note')).length;
            unmount();
        }
        expect(found).toEqual([]);
        // The lifted lines are the floor's own role, not a hand-set 12px.
        expect(prose).toBeGreaterThanOrEqual(5);
    });
});
