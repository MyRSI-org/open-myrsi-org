import { CAPTURE_CHROME_ATTR, CAPTURE_CONTENT_ATTR, CAPTURE_SHAPES_ATTR, CAPTURE_VIEW_ATTR } from './marks.js';

/**
 * The views the report's picture draws as shapes, the whole content area, crumbs included.
 *
 * Two ways a view is classified, either is enough:
 * - its view key: every Intelligence view (`intel`, and `warrants`, the old address it answers to) and the v15 case file;
 * - a record on screen that says so with `data-capture-view="classified"`: the People Ops case file, Justice's case and
 *   judgment, a wiki page with a classification or a marker. A record can sit in a view that is not classified (the case
 *   file inside People Ops, a judgment inside Government), so the record carries its own mark.
 */
export const CLASSIFIED_VIEW_KEYS: ReadonlySet<string> = new Set(['intel', 'warrants', 'case-file-detail', 'security-vetting']);

const CLASSIFIED_RECORD = `[${CAPTURE_VIEW_ATTR}="classified"]`;

export function isClassifiedView(view: string | null | undefined, root: ParentNode): boolean {
    if (typeof view === 'string' && CLASSIFIED_VIEW_KEYS.has(view)) return true;
    return root.querySelector(CLASSIFIED_RECORD) !== null;
}

/** A layer drawn over the page: a window, a dialog, a modal. */
const OVERLAY = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog';

/**
 * What a classified view draws as shapes: the content area, and everything drawn over or beside it that is not the app's own
 * chrome: every child of <body> but the app (a portal: a v15 window, a menu, a toast), every dialog, and every classified
 * record outside the content area. A window opened over a classified record belongs to it,
 * marked or not. With no content area found, the whole page is shapes: never less than asked.
 */
export function shapeRootsOf(view: string | null | undefined, root: Element): Element[] {
    if (!isClassifiedView(view, root)) return [];
    const content = contentAreaOf(root);
    if (!content) return [root];
    const out: Element[] = [content];
    const take = (el: Element) => {
        if (el.contains(content) || content.contains(el) || out.some((o) => o.contains(el))) return;
        out.push(el);
    };
    // The app is the one child of <body> holding the content area; every other child is a portal. A page whose content area
    // sits loose in <body> has no app root to tell its chrome from a portal: there only dialogs and records count.
    const app = Array.from(root.children).find((c) => c.contains(content));
    if (app && app !== content) for (const child of Array.from(root.children)) take(child);
    for (const el of Array.from(root.querySelectorAll(`${CLASSIFIED_RECORD}, ${OVERLAY}`))) take(el);
    return out;
}

/** The content area: the shell's main, marked; an unmarked `main` where none is. */
export function contentAreaOf(root: ParentNode): Element | null {
    return root.querySelector(`[${CAPTURE_CONTENT_ATTR}]`) ?? root.querySelector('main');
}

const CHROME_WORDS = `[${CAPTURE_CHROME_ATTR}]`;

export interface FrameLayers {
    /** Drawn as shapes, each with everything under it. */
    roots: Element[];
    /**
     * The frame's containers (the root, the app, and every element outside the content area holding it or a chrome mark):
     * walked into, so the content area and the chrome keep their words, while their own text and attributes are shapes.
     */
    holds: Set<Element>;
}

/**
 * What EVERY view draws as shapes, the page beneath judged by its own reach class (lib/support/screenReach.ts): whatever is
 * not the page. The default is inverted: inside the app (the one child of <body> holding the content area), every element
 * outside the content area is shapes unless it, or an ancestor below the app, carries `data-capture-chrome`
 * (CHROME_WORDS_MARK: the app's own words, the same for every member who can open the screen). So the next header widget or
 * overlay fails closed. On top of that, wherever they sit outside the content area: every child of <body> but the app (a
 * portal), every dialog (Jump to, a v15 window, a kit Modal, an alert: chrome-marked or not), and every element marked
 * `data-capture-shapes` (the comms dock, a count), inside the content area too. A dialog inside the content area is the
 * page's own and keeps its words. A content area loose in <body> has no app: everything beside it is shapes. With no content
 * area found, everything is shapes: never less than asked.
 */
export function frameLayersOf(root: Element): FrameLayers {
    const content = contentAreaOf(root);
    const out: Element[] = [];
    const holds = new Set<Element>([root]);
    const take = (el: Element) => {
        if (el === root || out.some((o) => o.contains(el))) return;
        for (let i = out.length - 1; i >= 0; i -= 1) if (el.contains(out[i])) out.splice(i, 1);
        out.push(el);
    };
    if (!content) {
        for (const child of Array.from(root.children)) take(child);
        return { roots: out, holds };
    }
    // A chrome mark counts only below the app, and never on an element holding the content area.
    const holdsChrome = (el: Element) => Array.from(el.querySelectorAll(CHROME_WORDS)).some((c) => !c.contains(content));
    const walk = (parent: Element, inApp: boolean) => {
        for (const child of Array.from(parent.children)) {
            if (child === content) continue;
            if (child.contains(content)) { holds.add(child); walk(child, true); continue; }
            if (!inApp) { take(child); continue; }
            if (child.hasAttribute(CAPTURE_CHROME_ATTR)) continue;
            if (holdsChrome(child)) { holds.add(child); walk(child, true); continue; }
            take(child);
        }
    };
    walk(root, false);
    for (const el of Array.from(root.querySelectorAll(OVERLAY))) {
        if (el.contains(content) || content.contains(el)) continue;
        take(el);
    }
    for (const el of Array.from(root.querySelectorAll(`[${CAPTURE_SHAPES_ATTR}]`))) take(el);
    return { roots: out, holds };
}

/** The roots of frameLayersOf: what every view draws as shapes. */
export function layerRootsOf(root: Element): Element[] {
    return frameLayersOf(root).roots;
}
