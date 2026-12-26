import { domToBlob, domToForeignObjectSvg, type Options } from 'modern-screenshot';
import { prepareFrame, takeSnapshot, type FrameSnapshot, type PrepareOptions, type SnapshotOptions } from './frameClone.js';
import { sweepFrame } from './frameSweep.js';
import { buildNameNet, type RosterPerson } from './frameNets.js';

/**
 * The report's picture. A lazy chunk: the sheet loads it with `import()` when it opens, so neither this file nor
 * modern-screenshot is in the main bundle.
 *
 * 1. `takeSnapshot` (frameClone.ts) copies the live page with the three rules applied. The live DOM is never handed on.
 * 2. `renderFrame` mounts a fresh copy (`prepareFrame`: the reveal and the brush) off screen, the size of the window, and
 *    modern-screenshot draws it (a foreignObject renderer: html2canvas cannot read the oklch colours Tailwind 4 writes).
 *    Its last hook runs `sweepFrame` over the SVG it is about to serialise. Out comes a raster: no text survives in it.
 * 3. The mount is gone before the promise settles, drawn or not.
 */
export { takeSnapshot, prepareFrame };
export type { FrameSnapshot, PrepareOptions, SnapshotOptions };

export interface PageOptions {
    view: string | null;
    /** Every person the browser holds by name (the roster net). */
    roster: readonly RosterPerson[];
    /** The reporter and their crew: the names the one reveal may show. */
    revealIds: readonly number[];
    /** Every classified title and name the browser holds (the classified net, classifiedTitles.ts). */
    classified?: readonly string[];
    doc?: Document;
}

/** The sheet's door into the chunk: the nets built here, so neither they nor the rules ride in the main bundle. */
export function snapshotPage(o: PageOptions): FrameSnapshot {
    return takeSnapshot({ doc: o.doc, view: o.view, names: buildNameNet(o.roster, new Set(o.revealIds), o.classified ?? []) });
}

export interface RenderOptions extends PrepareOptions {
    snapshot: FrameSnapshot;
    doc?: Document;
}

/** An image the renderer could not fetch (a cross-origin picture with no CORS): the hatch, as an SVG it can inline. */
export const HATCH_IMAGE = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#101a2c"/>'
    + '<path d="M-4 4l8-8M0 16L16 0M12 20l8-8" stroke="#2a3d5c" stroke-width="2"/></svg>',
)}`;

const MEDIA = 'iframe,canvas,video,object,embed,audio';

/** The mount: the window's size, off screen by a transform (which also holds fixed descendants inside it), inert. */
function mount(doc: Document, snapshot: FrameSnapshot, content: HTMLElement): HTMLElement {
    const host = doc.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.setAttribute('data-capture-host', '');
    host.inert = true;
    host.style.cssText = [
        'position:fixed', 'left:0', 'top:0', `width:${snapshot.width}px`, `height:${snapshot.height}px`, 'overflow:hidden',
        `transform:translate(${-(snapshot.width + 200)}px,0)`, 'contain:layout paint size', 'pointer-events:none', 'z-index:-1',
    ].join(';');
    content.style.setProperty('min-height', `${snapshot.height}px`);
    content.style.setProperty('position', 'relative');
    host.appendChild(content);
    doc.body.appendChild(host);
    if (snapshot.scrollX || snapshot.scrollY) {
        host.scrollTop = snapshot.scrollY;
        host.scrollLeft = snapshot.scrollX;
    }
    for (const el of Array.from(host.querySelectorAll<HTMLElement>('[data-capture-scroll]'))) {
        const [top, left] = (el.getAttribute('data-capture-scroll') ?? '0,0').split(',').map(Number);
        el.scrollTop = top || 0;
        el.scrollLeft = left || 0;
        el.removeAttribute('data-capture-scroll');
    }
    return host;
}

/** Exported for the tests, which cannot paint. */
export function rendererOptions(o: RenderOptions, extra: Partial<Options> = {}): Options {
    return {
        width: o.snapshot.width,
        height: o.snapshot.height,
        scale: 1,
        type: 'image/webp',
        quality: 0.82,
        backgroundColor: o.snapshot.background,
        // The mount's own offset is not the picture's.
        style: { transform: 'none', left: '0px', top: '0px' },
        features: { restoreScrollPosition: true },
        timeout: 8000,
        fetch: { placeholderImage: HATCH_IMAGE },
        // Nothing the copy hatched can come back: defence in depth, the copy holds none.
        filter: (node: Node) => !(node.nodeType === 1 && (node as Element).matches(MEDIA)),
        onCreateForeignObjectSvg: (svg: SVGSVGElement) => { sweepFrame(svg, { net: o.snapshot.net, reveal: o.reveal }); },
        ...extra,
    };
}

/** The SVG the serialiser is handed (for the tests: jsdom cannot paint, so this is what they read). */
export async function frameSvg(o: RenderOptions, extra: Partial<Options> = {}): Promise<SVGElement> {
    const doc = o.doc ?? document;
    const host = mount(doc, o.snapshot, prepareFrame(o.snapshot, o));
    try {
        return await domToForeignObjectSvg(host, rendererOptions(o, extra));
    } finally {
        host.remove();
    }
}

export async function renderFrame(o: RenderOptions): Promise<Blob> {
    const doc = o.doc ?? document;
    const host = mount(doc, o.snapshot, prepareFrame(o.snapshot, o));
    try {
        return await domToBlob(host, rendererOptions(o));
    } finally {
        host.remove();
    }
}
