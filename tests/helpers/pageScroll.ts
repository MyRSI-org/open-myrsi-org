import { expect } from 'vitest';

/** A class that makes a box narrower than its parent (a width, a side margin) or frames it (a border, a rounded corner). */
const NARROWS = /^(?:[a-z0-9-]+:)*(?:max-w-(?!none|full)|mx-|ml-|mr-|m-|w-(?!full)|rounded|border(?:-(?!t$|b$)|$))/;

const classes = (el: Element): string[] => Array.from(el.classList);

/**
 * The one element that scrolls round `el` inside `root`, and that it and everything round it spans the page: its bar sits at the
 * window's edge, never down the middle of the page (jsdom lays nothing out, so the classes are what is read).
 */
export function expectPageScrolls(root: Element, el: Element): Element {
    const scrollers: Element[] = [];
    const around: Element[] = [];
    for (let n: Element | null = el; n && n !== root.parentElement; n = n.parentElement) {
        if (classes(n).some((c) => c === 'overflow-y-auto' || c === 'overflow-auto' || c === 'overflow-y-scroll')) scrollers.push(n);
        if (scrollers.length > 0) around.push(n);
    }
    expect(scrollers, 'one scroll element round the page').toHaveLength(1);
    for (const box of around) {
        expect(classes(box).filter((c) => NARROWS.test(c)), `the scroll element and what holds it span the page (${box.className})`).toEqual([]);
    }
    return scrollers[0];
}
