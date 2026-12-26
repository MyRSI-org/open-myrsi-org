import { CAPTURE_ATTR, CAPTURE_LABEL_ATTR, CAPTURE_MEMBER_ATTR, type CaptureKind } from './marks.js';
import { FILLER, fillerOf, mergeSpans, netCatches, netSpans, strongestKind, type NameNet, type SpanKind, type TextSpan } from './frameNets.js';
import { frameLayersOf, shapeRootsOf } from './classifiedViews.js';
import { crossingSpans } from './frameRuns.js';

/**
 * The frame's clone. The renderer is never handed the live page: this builds a copy of it, node by node from the live DOM,
 * with the three rules already applied, and the renderer draws the copy.
 *
 * Why our own copy; a canvas or a video is already an image of its pixels by then, and a same-origin iframe's whole
 * document is already cloned in, with the element's `data-capture-label` gone. Its `filter` only drops a node, taking its
 * box with it. Here every decision is made with the live node in hand (its box, its value, whether an image failed), and
 * what the renderer walks never held a marked word. Its last hook (`onCreateForeignObjectSvg`) still runs `sweepFrame` over
 * the finished SVG.
 *
 * - `data-capture="classified"` is a block; on a classified view (classifiedViews.ts) the content area is drawn as
 *   shapes; every box stays, every word, picture and field is a bar. On every view, what is not the page is drawn as
 *   shapes too, and counts under no rule (as a hatch does not): everything in the app outside the content area but the
 *   chrome marked as the app's own words, a portal, a dialog outside the content area, the comms dock, a count
 *   (classifiedViews.ts frameLayersOf). The frame's containers keep their boxes, their own words bars. The classified
 *   net (frameNets.ts) blocks the title or name of a classified record anywhere else, in a text node, a run split over
 *   nodes, an attribute or a field's value: never revealable.
 * - `data-capture="name"` is a block, and the roster net blocks a name anywhere else, a name split over text nodes (a
 *   search highlight) included (frameRuns.ts). A name of the reporter or their crew is kept OUT of the copy, in `slots`,
 *   and put back only by the review's one reveal.
 * - `data-capture="secret"`, every password field and the token net.
 * - A canvas, video, iframe, object or embed, a failed image, and any element with `data-capture-label`: a 45° hatch
 *   named by the label.
 *
 * Text outside text nodes is minded too: the attributes a screen reader or a tooltip reads are dropped, every other value
 * passes the nets or goes, an input's value is the live one through the nets, and ::before/::after words are left to the
 * sweep (they live in the renderer's style sheet, not in the copy).
 */

export interface FrameCounts {
    classified: number;
    names: number;
    secrets: number;
    hatched: number;
}

export interface FrameRegion { x: number; y: number; w: number; h: number }

export interface FrameSnapshot {
    /** The copy of the page, detached, with every rule applied and every revealable name out of it. */
    root: HTMLElement;
    /** The reporter's and their crew's names, held apart until the reveal; keyed by the placeholder's `data-capture-slot`. */
    slots: Map<number, Node>;
    counts: FrameCounts;
    width: number;
    height: number;
    scrollX: number;
    scrollY: number;
    /** The page's own text blocks, in reading order: the brush's keyboard path steps through them. */
    regions: FrameRegion[];
    background: string | null;
    /** The nets it was built with. */
    net: NameNet;
}

export interface SnapshotOptions {
    doc?: Document;
    /** The view key on screen (NavigationContext's activeView). */
    view: string | null;
    names: NameNet;
    /** Never drawn: the report sheet itself. */
    exclude?: string;
    regionsMax?: number;
}

/** The report sheet and its doors are never in their own picture. */
export const NEVER_DRAWN = '[data-report-sheet]';

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'BASE', 'TITLE']);
const MEDIA_TAGS = new Set(['CANVAS', 'VIDEO', 'IFRAME', 'OBJECT', 'EMBED', 'FRAME', 'FRAMESET', 'AUDIO', 'PORTAL']);

/**
 * Attributes that carry words no picture needs: a screen reader's, a tooltip's, a link's address. Dropped everywhere.
 * `data-capture-member` is an id, but the picture has no use for it.
 */
export const DROPPED_ATTRS: ReadonlySet<string> = new Set([
    'title', 'alt', 'aria-label', 'aria-labelledby', 'aria-describedby', 'aria-description', 'aria-details', 'aria-valuetext',
    'aria-placeholder', 'aria-roledescription', 'aria-keyshortcuts', 'aria-errormessage', 'action', 'formaction', 'ping',
    'download', 'cite', 'data', 'poster', 'srcdoc', 'label', 'content', 'name', 'for', 'list', 'form', 'accesskey', 'summary',
    'abbr', 'datetime', 'value', CAPTURE_MEMBER_ATTR, 'xlink:title',
]);

/** On a classified view's shapes, only what draws the boxes survives. */
const SHAPE_ATTRS: ReadonlySet<string> = new Set([
    'class', 'style', 'hidden', 'dir', 'role', 'open', 'colspan', 'rowspan', 'width', 'height', 'viewbox', 'd', 'fill',
    'stroke', 'stroke-width', 'x', 'y', 'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'x2', 'y1', 'y2', 'points', 'transform',
    'preserveaspectratio', 'xmlns', CAPTURE_ATTR,
]);

const INLINED = /data:[^\s"')]+/g;

const isSvgElement = (el: Element) => el.namespaceURI === 'http://www.w3.org/2000/svg';

/** A same-document `#id` reference (an SVG sprite's `<use>`), or an image already inlined, is all a link may keep. */
const localRef = (v: string) => v.startsWith('#') || v.startsWith('data:image/');

/** Returns the attributes to remove from `el`. `allowRevealable`: a revealed name passes the roster net. */
export function attrsToDrop(el: Element, net: NameNet, shapes: boolean, allowRevealable = false): string[] {
    const out: string[] = [];
    for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on')) { out.push(attr.name); continue; }
        if (shapes) {
            if (!SHAPE_ATTRS.has(name)) out.push(attr.name);
            continue;
        }
        if (DROPPED_ATTRS.has(name)) { out.push(attr.name); continue; }
        if (name === 'href' || name === 'xlink:href') {
            if (!(isSvgElement(el) && localRef(attr.value))) out.push(attr.name);
            continue;
        }
        // Never drawn as words: an address (the renderer inlines what it draws), and CSS (a class list, an inline style,
        // which may hold an inlined image and a font's name). ::before/::after words are the sweep's.
        if (name === 'src' || name === 'srcset' || name === 'class' || name === 'style') continue;
        if (netCatches(attr.value.replace(INLINED, ''), net, allowRevealable)) out.push(attr.name);
    }
    return out;
}

function stripAttrs(el: Element, net: NameNet, shapes: boolean, allowRevealable = false): void {
    for (const a of attrsToDrop(el, net, shapes, allowRevealable)) el.removeAttribute(a);
}

const BLOCK_DISPLAY = /^(block|flex|grid|table|list-item|flow-root)/;

interface Box { w: number; h: number; block: boolean }

function boxOf(src: Element): Box {
    let w = 0;
    let h = 0;
    try {
        const r = src.getBoundingClientRect();
        w = r.width;
        h = r.height;
    } catch { /* not laid out */ }
    let block = false;
    try {
        const view = src.ownerDocument.defaultView;
        const d = view ? view.getComputedStyle(src).display : '';
        block = BLOCK_DISPLAY.test(d);
    } catch { /* no styles */ }
    return { w, h, block };
}

export interface CloneState {
    doc: Document;
    net: NameNet;
    exclude: string | null;
    counts: FrameCounts;
    slots: Map<number, Node>;
    regions: FrameRegion[];
    regionsMax: number;
    viewport: { w: number; h: number };
    shapeRoots: Element[];
    /** What every view draws as shapes (frameLayersOf): not the page, so not judged by its class. */
    layerRoots: Element[];
    /** The frame's containers (frameLayersOf): walked into, their own text and attributes drawn as shapes. */
    holds: ReadonlySet<Element>;
    /** The pieces of names, classified titles and tokens split across text nodes, by live text node (frameRuns.ts). */
    forced: Map<Text, TextSpan[]>;
}

type Mode = 'normal' | 'shapes' | 'revealed';

/** A bar the size of the live element: no child, no word, only the classes that place it. */
function blockFor(src: Element, kind: CaptureKind | 'shape', state: CloneState): HTMLElement {
    const box = boxOf(src);
    const el = state.doc.createElement(box.block ? 'div' : 'span');
    const cls = src.getAttribute('class');
    if (cls && !netCatches(cls, state.net)) el.setAttribute('class', cls);
    el.classList.add('sf-capture-block');
    el.setAttribute(CAPTURE_ATTR, kind === 'shape' ? 'classified' : kind);
    if (box.w > 0 && box.h > 0) {
        el.style.setProperty('width', `${Math.round(box.w)}px`);
        el.style.setProperty('height', `${Math.round(box.h)}px`);
        el.style.setProperty('min-width', '0');
        if (!box.block) el.style.setProperty('display', 'inline-block');
        el.style.setProperty('vertical-align', 'middle');
    } else {
        // Not laid out (or a test's DOM): the bar keeps the run of the text it stands for, as figure spaces.
        el.textContent = fillerOf(src.textContent ?? '', 120) || FILLER_ONE;
    }
    return el;
}

const FILLER_ONE = FILLER.repeat(4);

function hatchFor(src: Element, label: string | null, state: CloneState): HTMLElement {
    const box = boxOf(src);
    const el = state.doc.createElement('div');
    const cls = src.getAttribute('class');
    if (cls && !netCatches(cls, state.net)) el.setAttribute('class', cls);
    el.classList.add('sf-capture-hatch');
    el.setAttribute('data-capture-hatch', '');
    if (box.w > 0 && box.h > 0) {
        el.style.setProperty('width', `${Math.round(box.w)}px`);
        el.style.setProperty('height', `${Math.round(box.h)}px`);
    }
    // The label is the screen's own name for what it drew (a developer's words, never data); still through the nets.
    const words = label && !netCatches(label, state.net) ? label : null;
    if (words) {
        const tag = state.doc.createElement('span');
        tag.className = 'sf-capture-hatch-label';
        tag.textContent = words;
        el.appendChild(tag);
    }
    return el;
}

/** The count a caught span adds to: rule 3, rule 1 or rule 2. */
const COUNT_OF: Readonly<Record<SpanKind, keyof FrameCounts>> = { secret: 'secrets', classified: 'classified', name: 'names' };

function textBar(text: string, kind: CaptureKind | 'shape', state: CloneState): HTMLElement {
    const el = state.doc.createElement('span');
    el.className = 'sf-capture-block sf-capture-text';
    el.setAttribute(CAPTURE_ATTR, kind === 'shape' ? 'classified' : kind);
    el.textContent = fillerOf(text);
    return el;
}

function slotFor(placeholder: HTMLElement, content: Node, state: CloneState): HTMLElement {
    const n = state.slots.size + 1;
    state.slots.set(n, content);
    placeholder.setAttribute('data-capture-slot', String(n));
    return placeholder;
}

function noteRegion(src: Element, state: CloneState): void {
    if (state.regions.length >= state.regionsMax * 4) return;
    let r: DOMRect;
    try { r = src.getBoundingClientRect(); } catch { return; }
    if (r.width < 6 || r.height < 6) return;
    if (r.right <= 0 || r.bottom <= 0 || r.left >= state.viewport.w || r.top >= state.viewport.h) return;
    const x = Math.max(0, r.left);
    const y = Math.max(0, r.top);
    state.regions.push({ x, y, w: Math.min(r.right, state.viewport.w) - x, h: Math.min(r.bottom, state.viewport.h) - y });
}

function copyText(src: Text, mode: Mode, state: CloneState): Node {
    const data = src.data;
    if (mode === 'shapes') return /\S/.test(data) ? textBar(data, 'shape', state) : state.doc.createTextNode(data);
    const pieces = state.forced.get(src);
    const spans = pieces ? mergeSpans([...netSpans(data, state.net), ...pieces]) : netSpans(data, state.net);
    if (spans.length === 0) return state.doc.createTextNode(data);
    const frag = state.doc.createDocumentFragment();
    let at = 0;
    for (const s of spans) {
        if (s.start > at) frag.appendChild(state.doc.createTextNode(data.slice(at, s.start)));
        const words = data.slice(s.start, s.end);
        if (s.kind === 'name' && s.revealable && mode === 'revealed') {
            frag.appendChild(state.doc.createTextNode(words));
        } else if (s.kind === 'name' && s.revealable) {
            if (!s.cont) state.counts.names += 1;
            frag.appendChild(slotFor(textBar(words, 'name', state), state.doc.createTextNode(words), state));
        } else {
            if (mode !== 'revealed' && !s.cont) state.counts[COUNT_OF[s.kind]] += 1;
            frag.appendChild(textBar(words, s.kind, state));
        }
        at = s.end;
    }
    if (at < data.length) frag.appendChild(state.doc.createTextNode(data.slice(at)));
    return frag;
}

/** A dialog open in the top layer: drawn where the browser drew it. */
function isModal(el: Element): boolean {
    try { return el.matches(':modal'); } catch { return false; }
}

function pageBackground(view: Window | null, body: HTMLElement): string | null {
    try {
        const bg = view?.getComputedStyle(body).backgroundColor ?? '';
        return bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent' ? bg : null;
    } catch {
        return null;
    }
}

const isPassword = (el: Element) => el.tagName === 'INPUT' && (el.getAttribute('type') ?? '').toLowerCase() === 'password';

function failedImage(el: Element): boolean {
    if (el.tagName !== 'IMG') return false;
    const img = el as HTMLImageElement;
    const src = img.getAttribute('src') ?? '';
    if (src === '') return false;
    return img.complete && img.naturalWidth === 0;
}

function copyElement(src: Element, mode: Mode, state: CloneState): Node | null {
    const tag = src.tagName.toUpperCase();
    if (SKIP_TAGS.has(tag)) return null;
    if (state.exclude && src.matches(state.exclude)) return null;
    if (mode === 'normal' && state.shapeRoots.includes(src)) {
        state.counts.classified += 1;
        return copyElement(src, 'shapes', state);
    }
    if (mode === 'normal' && state.layerRoots.includes(src)) return copyElement(src, 'shapes', state);

    const mark = src.getAttribute(CAPTURE_ATTR);
    if (mark !== null) {
        if (mark === 'name') {
            const id = Number(src.getAttribute(CAPTURE_MEMBER_ATTR));
            if (mode === 'revealed') return copyPlain(src, 'revealed', state);
            if (mode === 'normal' && Number.isInteger(id) && state.net.revealIds.has(id)) {
                state.counts.names += 1;
                const content = copyPlain(src, 'revealed', state);
                content.removeAttribute(CAPTURE_ATTR);
                content.setAttribute('data-capture-revealed', '');
                return slotFor(blockFor(src, 'name', state), content, state);
            }
            if (mode === 'normal') state.counts.names += 1;
            return blockFor(src, 'name', state);
        }
        if (mark === 'secret') {
            if (mode === 'normal') state.counts.secrets += 1;
            return blockFor(src, 'secret', state);
        }
        // `classified`, and any word we do not know: a block (never less than asked).
        if (mode === 'normal') state.counts.classified += 1;
        return blockFor(src, 'classified', state);
    }
    if (isPassword(src)) {
        if (mode === 'normal') state.counts.secrets += 1;
        return blockFor(src, 'secret', state);
    }
    const label = src.getAttribute(CAPTURE_LABEL_ATTR);
    if (label !== null || MEDIA_TAGS.has(tag)) {
        state.counts.hatched += 1;
        return hatchFor(src, label ?? src.closest(`[${CAPTURE_LABEL_ATTR}]`)?.getAttribute(CAPTURE_LABEL_ATTR) ?? null, state);
    }
    if (mode === 'shapes' && (tag === 'IMG' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'PICTURE')) {
        return blockFor(src, 'shape', state);
    }
    if (failedImage(src)) {
        state.counts.hatched += 1;
        return hatchFor(src, null, state);
    }
    return copyPlain(src, mode, state);
}

/** The element itself, its attributes through the policy, its live value through the nets, its children copied. */
function copyPlain(src: Element, mode: Mode, state: CloneState): HTMLElement {
    const el = src.cloneNode(false) as HTMLElement;
    // A frame container outside the content area: its children are judged one by one, its own words are shapes.
    const hold = mode === 'normal' && state.holds.has(src);
    stripAttrs(el, state.net, mode === 'shapes' || hold, mode === 'revealed');
    const tag = src.tagName.toUpperCase();
    if (tag === 'INPUT') {
        const input = src as HTMLInputElement;
        const type = (input.getAttribute('type') ?? 'text').toLowerCase();
        if (type === 'checkbox' || type === 'radio') {
            if (input.checked) el.setAttribute('checked', ''); else el.removeAttribute('checked');
        } else if (type !== 'file' && type !== 'hidden') {
            const value = input.value ?? '';
            if (value !== '' && netCatches(value, state.net, mode === 'revealed')) {
                // A field holding a name, a classified title or a token is a bar as a whole: a value is one line, never split.
                const kind = strongestKind(netSpans(value, state.net));
                if (mode === 'normal') state.counts[COUNT_OF[kind]] += 1;
                return blockFor(src, kind, state);
            }
            if (value !== '') el.setAttribute('value', value);
        }
    }
    if (tag === 'TEXTAREA') {
        const value = (src as HTMLTextAreaElement).value ?? '';
        el.appendChild(copyText(state.doc.createTextNode(value), mode, state));
        return el;
    }
    if (tag === 'OPTION' && (src as HTMLOptionElement).selected) el.setAttribute('selected', '');
    if (tag === 'DIALOG' && src.hasAttribute('open')) {
        if (isModal(src)) el.style.cssText += ';position:fixed;inset:0;margin:auto;z-index:2147483000';
    }
    const top = (src as HTMLElement).scrollTop || 0;
    const left = (src as HTMLElement).scrollLeft || 0;
    if (top || left) el.setAttribute('data-capture-scroll', `${Math.round(top)},${Math.round(left)}`);

    let hasText = false;
    for (let child = src.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3) {
            if (/\S/.test((child as Text).data)) hasText = true;
            el.appendChild(copyText(child as Text, hold ? 'shapes' : mode, state));
        } else if (child.nodeType === 1) {
            const copied = copyElement(child as Element, mode, state);
            if (copied) el.appendChild(copied);
        }
    }
    if (hasText && mode === 'normal' && !hold) noteRegion(src, state);
    return el;
}

function readingOrder(regions: FrameRegion[], max: number): FrameRegion[] {
    const seen = new Set<string>();
    const out: FrameRegion[] = [];
    for (const r of [...regions].sort((a, b) => (Math.round(a.y / 8) - Math.round(b.y / 8)) || (a.x - b.x))) {
        const key = `${Math.round(r.x)}:${Math.round(r.y)}:${Math.round(r.w)}:${Math.round(r.h)}`;
        if (seen.has(key)) continue;
        // A block inside one already listed adds nothing to the keyboard path.
        if (out.some((o) => r.x >= o.x && r.y >= o.y && r.x + r.w <= o.x + o.w && r.y + r.h <= o.y + o.h)) continue;
        seen.add(key);
        out.push(r);
        if (out.length >= max) break;
    }
    return out;
}

/**
 * The page as the picture will show it, built now from the live DOM. Synchronous: the page cannot change under it.
 * The root stands for <body>: its classes, and the body's own background.
 */
export function takeSnapshot(opts: SnapshotOptions): FrameSnapshot {
    const doc = opts.doc ?? document;
    const body = doc.body;
    const view = doc.defaultView;
    const width = Math.max(1, Math.round(view?.innerWidth || doc.documentElement.clientWidth || 1280));
    const height = Math.max(1, Math.round(view?.innerHeight || doc.documentElement.clientHeight || 800));
    const layers = frameLayersOf(body);
    const state: CloneState = {
        doc,
        net: opts.names,
        exclude: opts.exclude ?? NEVER_DRAWN,
        counts: { classified: 0, names: 0, secrets: 0, hatched: 0 },
        slots: new Map(),
        regions: [],
        regionsMax: opts.regionsMax ?? 48,
        viewport: { w: width, h: height },
        shapeRoots: shapeRootsOf(opts.view, body),
        layerRoots: layers.roots,
        holds: layers.holds,
        forced: crossingSpans(body, opts.names),
    };
    const root = doc.createElement('div');
    root.setAttribute('data-capture-root', '');
    const cls = body.getAttribute('class');
    if (cls) root.setAttribute('class', cls);
    if (state.shapeRoots.includes(body)) {
        state.counts.classified += 1;
        for (let child = body.firstChild; child; child = child.nextSibling) {
            const copied = child.nodeType === 1 ? copyElement(child as Element, 'shapes', state)
                : child.nodeType === 3 ? copyText(child as Text, 'shapes', state) : null;
            if (copied) root.appendChild(copied);
        }
    } else {
        for (let child = body.firstChild; child; child = child.nextSibling) {
            // <body>'s own text is a frame container's: shapes.
            const copied = child.nodeType === 1 ? copyElement(child as Element, 'normal', state)
                : child.nodeType === 3 ? copyText(child as Text, 'shapes', state) : null;
            if (copied) root.appendChild(copied);
        }
    }
    const background = pageBackground(view, body);
    return {
        root,
        slots: state.slots,
        counts: state.counts,
        width,
        height,
        scrollX: Math.round(view?.scrollX ?? 0),
        scrollY: Math.round(view?.scrollY ?? 0),
        regions: readingOrder(state.regions, state.regionsMax),
        background,
        net: opts.names,
    };
}

export interface FrameBrushRect { x: number; y: number; w: number; h: number }

export interface PrepareOptions {
    /** The review's one reveal: the reporter's and their crew's names. */
    reveal: boolean;
    /** The brush's strokes, in the page's own pixels. */
    brush: readonly FrameBrushRect[];
}

/**
 * A fresh copy of the snapshot as one picture will draw it: the revealable names back only when revealed, the brush's
 * strokes as solid bars over everything. The snapshot itself never changes.
 */
export function prepareFrame(snapshot: FrameSnapshot, opts: PrepareOptions): HTMLElement {
    const root = snapshot.root.cloneNode(true) as HTMLElement;
    for (const ph of Array.from(root.querySelectorAll('[data-capture-slot]'))) {
        if (!opts.reveal) continue;
        const content = snapshot.slots.get(Number(ph.getAttribute('data-capture-slot')));
        if (content) ph.replaceWith(content.cloneNode(true));
    }
    if (opts.brush.length > 0) {
        const doc = root.ownerDocument;
        const layer = doc.createElement('div');
        layer.setAttribute('data-capture-brush', '');
        layer.style.cssText = 'position:absolute;inset:0;z-index:2147483646;pointer-events:none';
        for (const r of opts.brush) {
            const bar = doc.createElement('div');
            bar.className = 'sf-capture-brush';
            bar.style.cssText = `position:absolute;left:${Math.round(r.x)}px;top:${Math.round(r.y)}px;width:${Math.round(r.w)}px;height:${Math.round(r.h)}px`;
            layer.appendChild(bar);
        }
        root.appendChild(layer);
    }
    return root;
}
