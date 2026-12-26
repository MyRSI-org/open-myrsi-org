import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { buildNameNet } from '../lib/capture/frameNets';
import { prepareFrame, takeSnapshot } from '../lib/capture/frameClone';
import { SectionMarks } from '../components/shared/ui/surface/SectionSheet';
import TabStrip from '../components/shared/ui/surface/TabStrip';

// =============================================================================
// WHAT IS NOT THE PAGE IS SHAPES ON EVERY VIEW (lib/capture/classifiedViews.ts layerRootsOf)
// =============================================================================
// A picture's reach class judges the page beneath (the recorded screen is the view key). A layer over or beside it is not the
// page: Jump to's recents (a request the reporter responds to, a walk-in's handle no roster net knows), a kit Modal or a v15
// window left open, a portal, and the shell's own counts (Quartermaster's is the viewer's overdue kit, a Q-Record relation).
// On a UNIFORM screen (Warehouse) those were copied whole and shown to a triager of equal reach who may read none of it.

const ROSTER = [{ id: 7, names: ['Ghostlight'] }];
const WALKIN = 'walkin_zed_42';
const PAGE = 'Warehouse stock: 12 Hammerhead parts';

afterEach(() => { cleanup(); document.body.innerHTML = ''; });

const copyOf = (view: string) => {
    const snap = takeSnapshot({ view, names: buildNameNet(ROSTER, new Set([7])) });
    return { snap, text: prepareFrame(snap, { reveal: false, brush: [] }).textContent ?? '' };
};

function Shell({ children, inPage = null }: { children?: React.ReactNode; inPage?: React.ReactNode }) {
    return (
        <div className="app-root">
            <header><span data-capture-chrome="">Org header</span></header>
            <main data-capture-content=""><p>{PAGE}</p>{inPage}</main>
            {children}
        </div>
    );
}

describe('a layer that is not the page, on a uniform view', () => {
    it('Jump to (a dialog outside the content area) is shapes: its rows are not in the picture, the page is', () => {
        render(<Shell><div role="dialog" aria-modal="true"><ul><li>Medical</li><li>Lorville · {WALKIN}</li></ul></div></Shell>);
        expect(document.body.textContent).toContain(WALKIN);
        const { text } = copyOf('warehouse');
        expect(text).not.toContain(WALKIN);
        expect(text).not.toContain('Medical');
        expect(text).toContain(PAGE);
        expect(text).toContain('Org header');
    });

    it('a kit Modal left open (a native dialog) outside the content area is shapes too', () => {
        render(<Shell><dialog open><p>Blacklight at bay 3</p></dialog></Shell>);
        expect(copyOf('warehouse').text).not.toContain('Blacklight');
    });

    it('a portal (a child of body beside the app) is shapes', () => {
        const portal = document.createElement('div');
        portal.textContent = `Moved by order: ${WALKIN}`;
        render(<Shell />);
        document.body.appendChild(portal);
        expect(copyOf('warehouse').text).not.toContain(WALKIN);
    });

    it('a dialog inside the content area is the page\'s own: it keeps its words, judged by the page\'s class', () => {
        render(<Shell inPage={<div role="dialog"><p>Withdraw 3 Hammerhead parts</p></div>} />);
        expect(copyOf('warehouse').text).toContain('Withdraw 3 Hammerhead parts');
    });

    it('with no content area found, everything is shapes (never less than asked)', () => {
        render(<div><p>Loose page</p><div role="dialog"><p>{WALKIN}</p></div><span data-capture-chrome="">Chrome label</span></div>);
        const { text } = copyOf('warehouse');
        expect(text).not.toContain(WALKIN);
        expect(text).not.toContain('Loose page');
        expect(text).not.toContain('Chrome label');
    });

    it('The layers count under no rule (a hatch does not either)', () => {
        render(<Shell><div role="dialog"><p>{WALKIN}</p></div></Shell>);
        expect(copyOf('warehouse').snap.counts.classified).toBe(0);
    });
});

describe('a module section\'s count is shapes on every view (the Logistics header on every Warehouse page)', () => {
    it('Quartermaster 2 overdue: the viewer\'s own kit by their Q-Record never reaches the picture; the section\'s name does', () => {
        render(<Shell inPage={<nav><span>Quartermaster<SectionMarks section={{ count: 2, countWord: 'overdue', countTone: 'risk' }} /></span><span>Blueprints<SectionMarks section={{ count: 4, countWord: 'on your bench', urgent: true }} /></span></nav>} />);
        expect(document.body.textContent).toContain('2 overdue');
        const { text } = copyOf('warehouse');
        expect(text).not.toContain('overdue');
        expect(text).not.toContain('on your bench');
        expect(text).toContain('Quartermaster');
        expect(text).toContain('Blueprints');
    });
});

// =============================================================================
// THE FRAME OUTSIDE THE PAGE IS SHAPES UNLESS MARKED AS CHROME (classifiedViews.ts frameLayersOf)
// =============================================================================
// Each a new element outside the content area that no rule named. The default is inverted: only an element marked
// CHROME_WORDS_MARK (the app's own words, the same for every member) keeps its words there.
describe('the frame outside the content area', () => {
    it('an unmarked new element outside main is shapes: the next header widget fails closed', () => {
        render(<Shell><div className="new-widget">Hot net Kareah strike</div><span>Loose shell words</span></Shell>);
        const { text } = copyOf('warehouse');
        expect(document.body.textContent).toContain('Kareah strike');
        expect(text).not.toContain('Kareah strike');
        expect(text).not.toContain('Loose shell words');
        expect(text).toContain(PAGE);
        // Its box is kept, as a bar.
        expect(copyOf('warehouse').snap.root.querySelector('.new-widget')).not.toBeNull();
    });

    it('a chrome-marked label keeps its words, the unmarked words beside it in the same container do not', () => {
        render(
            <div>
                <nav>Beside the label: 3 waiting <span data-capture-chrome="">Logistics</span><em>4 on your bench</em></nav>
                <main data-capture-content=""><p>{PAGE}</p></main>
            </div>,
        );
        const { text } = copyOf('warehouse');
        expect(text).toContain('Logistics');
        expect(text).not.toContain('3 waiting');
        expect(text).not.toContain('on your bench');
    });

    it('a chrome mark on an element holding the content area counts for nothing: the frame stays shapes', () => {
        render(
            <div data-capture-chrome="">
                <header data-capture-chrome=""><span>Org header</span></header>
                <aside><span>Duty: Medic 2h left</span></aside>
                <main data-capture-content=""><p>{PAGE}</p></main>
            </div>,
        );
        const { text } = copyOf('warehouse');
        expect(text).toContain('Org header');
        expect(text).not.toContain('Medic');
        expect(text).toContain(PAGE);
    });

    it('a dialog stays shapes with a chrome mark on it or above it', () => {
        render(<Shell><span data-capture-chrome=""><div role="alertdialog">Rendezvous at Kareah</div></span><div role="dialog" data-capture-chrome="">Window words</div></Shell>);
        const { text } = copyOf('warehouse');
        expect(text).not.toContain('Rendezvous');
        expect(text).not.toContain('Window words');
    });

    it('a content area loose in <body> has no app: everything beside it is shapes, chrome marks too', () => {
        const side = document.createElement('div');
        side.innerHTML = '<span data-capture-chrome="">Beside label</span><span>Beside words</span>';
        const main = document.createElement('main');
        main.setAttribute('data-capture-content', '');
        main.textContent = PAGE;
        document.body.append(side, main);
        const { text } = copyOf('warehouse');
        expect(text).toContain(PAGE);
        expect(text).not.toContain('Beside');
    });

    it("a tab's number badge is shapes on every view, its label words (TabStrip, the Requests tab's bench count)", () => {
        render(<Shell inPage={<TabStrip items={[{ key: 'offers', label: 'Offers' }, { key: 'requests', label: 'Requests', badge: 47, tone: 'warn' }, { key: 'mine', label: 'Mine', badge: 3, badgeWord: 'overdue' }]} value="offers" onChange={() => undefined} />} />);
        expect(document.body.textContent).toContain('47');
        const { text } = copyOf('blueprints-registry');
        expect(text).toContain('Requests');
        expect(text).toContain('Mine');
        expect(text).not.toContain('47');
        expect(text).not.toContain('overdue');
    });
});
