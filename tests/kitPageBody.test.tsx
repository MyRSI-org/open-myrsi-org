import React from 'react';
import { describe, expect, it, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import PageBody from '../components/shared/ui/surface/PageBody';
import { PAGE_GUTTER, PAGE_WIDTH, pageBodyClass } from '../components/shared/ui/surface/pageFrame';
import ModuleHeader from '../components/shared/ui/surface/ModuleHeader';
import PageBar from '../components/shared/ui/surface/PageBar';

// One page frame. A module page's body is the kit PageBody: the one wide cap of 1480px, full bleed for the boards, a reading
// width for reading pages; its gutter is ModuleHeader's title inset, one scale.

const classesOf = (el: Element): string[] => el.className.split(/\s+/).filter(Boolean);
const maxWidths = (el: Element): string[] => classesOf(el).filter((c) => /^(?:[a-z0-9-]+:)*max-w-/.test(c));

afterEach(() => { cleanup(); });

describe('PageBody', () => {
    it('defaults to the 1480 cap, centred, full width beneath it', () => {
        render(<PageBody data-testid="body">x</PageBody>);
        const body = screen.getByTestId('body');
        expect(body).toHaveAttribute('data-page-body', 'default');
        expect(maxWidths(body)).toEqual(['max-w-[1480px]']);
        expect(body).toHaveClass('mx-auto', 'w-full');
    });

    it('a reading page is 820px wide, centred', () => {
        render(<PageBody width="read" data-testid="body">x</PageBody>);
        const body = screen.getByTestId('body');
        expect(body).toHaveAttribute('data-page-body', 'read');
        expect(maxWidths(body)).toEqual(['max-w-[820px]']);
        expect(body).toHaveClass('mx-auto');
    });

    it('a reading page with its list beside it is 1080px wide, centred', () => {
        render(<PageBody width="split" data-testid="body">x</PageBody>);
        const body = screen.getByTestId('body');
        expect(body).toHaveAttribute('data-page-body', 'split');
        expect(maxWidths(body)).toEqual(['max-w-[1080px]']);
        expect(body).toHaveClass('mx-auto');
    });

    it('a board bleeds: no cap at all', () => {
        render(<PageBody width="bleed" data-testid="body">x</PageBody>);
        const body = screen.getByTestId('body');
        expect(body).toHaveAttribute('data-page-body', 'bleed');
        expect(maxWidths(body)).toEqual([]);
        expect(body).toHaveClass('w-full');
    });

    it('every width stands on the house gutter, 16px on a phone and 32px from md, and no other side padding', () => {
        for (const width of ['default', 'read', 'split', 'bleed'] as const) {
            const { unmount } = render(<PageBody width={width} data-testid="body">x</PageBody>);
            const sides = classesOf(screen.getByTestId('body')).filter((c) => /^(?:[a-z]+:)?(?:px|pl|pr)-/.test(c));
            expect(sides, width).toEqual(['px-4', 'md:px-8']);
            unmount();
        }
    });

    it('the gutter is ModuleHeader\'s title inset, so a page\'s content starts under its header\'s title', () => {
        render(<ModuleHeader icon="fa-book" title="Wiki" sections={[]} sectionsLabel="Wiki" />);
        const titleRow = screen.getByRole('heading', { name: 'Wiki' }).parentElement as HTMLElement;
        const inset = classesOf(titleRow).filter((c) => /^(?:[a-z]+:)?pl-/.test(c)).map((c) => c.replace('pl-', 'px-'));
        expect(inset).toEqual(PAGE_GUTTER.split(' '));
    });

    it('gutter={false} leaves the sides to the pane round it; the page\'s own layout rides in className after the frame', () => {
        render(<PageBody gutter={false} as="section" className="grid gap-4 py-5" data-testid="body">x</PageBody>);
        const body = screen.getByTestId('body');
        expect(body.tagName).toBe('SECTION');
        expect(classesOf(body)).toEqual(['mx-auto', 'w-full', 'max-w-[1480px]', 'grid', 'gap-4', 'py-5']);
    });

    it('the pure frame names the same classes for a module\'s page rules (FLEET_BODY and its siblings)', () => {
        expect(pageBodyClass()).toBe(`mx-auto w-full ${PAGE_WIDTH.default} ${PAGE_GUTTER}`);
        expect(pageBodyClass('read', false)).toBe(`mx-auto w-full ${PAGE_WIDTH.read}`);
        expect(pageBodyClass('bleed')).toBe(`mx-auto w-full ${PAGE_GUTTER}`);
    });
});

describe('PageBar over a PageBody', () => {
    const sides = (el: Element): string[] => classesOf(el).filter((c) => /^(?:md:)?px-/.test(c));

    it('pageGutter sets the crumbs bar on the house gutter, so its crumbs line up with the PageBody below', () => {
        const { container } = render(
            <>
                <PageBar pageGutter crumbs={[{ label: 'Alliances', onClick: () => undefined }, { label: 'Hurston Dynamics' }]} />
                <PageBody data-testid="body">x</PageBody>
            </>,
        );
        const bar = container.querySelector('[data-page-bar]') as HTMLElement;
        expect(sides(bar)).toEqual(PAGE_GUTTER.split(' '));
        expect(sides(bar)).toEqual(sides(screen.getByTestId('body')));
    });

    it('without it the record bar keeps its own gutter (no change for an existing caller)', () => {
        const { container } = render(<PageBar crumbs={[{ label: 'Fleet', onClick: () => undefined }, { label: 'Cutlass Black' }]} />);
        expect(sides(container.querySelector('[data-page-bar]') as HTMLElement)).toEqual(['px-4', 'md:px-6']);
    });
});
