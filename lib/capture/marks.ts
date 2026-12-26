/**
 * The marks a screen puts on what the report's picture must leave out. The frame (drawFrame.ts, a lazy chunk) reads them;
 * this file is the only part of the capture in the main bundle, so it holds names and nothing else.
 *
 * - `data-capture="classified"`: rule 1, drawn as a block, never revealable.
 * - `data-capture="name"` (with `data-capture-member` when it is a member of this org): rule 2, a block the reporter may reveal
 *   for themselves and their crew, one switch in the review.
 * - `data-capture="secret"`: rule 3, a block, never revealable. Every password input is one without the mark.
 * - `data-capture-label="Fleet chart"`: the element is drawn as a hatch with these words (a canvas, a video, a frame).
 * - `data-capture-view="classified"`: the record on screen is classified, so the whole content area is drawn as shapes.
 * - `data-capture-content`: the content area (the shell's main).
 * - `data-capture-shapes`: drawn as shapes on EVERY view, its boxes kept and every word a bar: what reached the viewer by a
 *   relation of their own on a layer every screen shows (the comms dock, a section's count). A picture's reach class judges
 *   the page beneath, never these.
 * - `data-capture-chrome`: the app's own words outside the content area, the same for every member who can open the screen
 *   (a nav item's label, the view's name, the org's name and logo, a static label). Everything else in the app outside the
 *   content area is shapes on every view, marked or not (classifiedViews.ts frameLayersOf): a new widget fails closed. Never on
 *   a count, a member, a duty line, a net, a notice, a toast, an alert or a window; a portal or a dialog stays shapes with it,
 *   and on an element holding the content area it counts for nothing.
 */
export type CaptureKind = 'classified' | 'name' | 'secret';

export const CAPTURE_ATTR = 'data-capture';
export const CAPTURE_MEMBER_ATTR = 'data-capture-member';
export const CAPTURE_LABEL_ATTR = 'data-capture-label';
export const CAPTURE_VIEW_ATTR = 'data-capture-view';
export const CAPTURE_CONTENT_ATTR = 'data-capture-content';
export const CAPTURE_SHAPES_ATTR = 'data-capture-shapes';
export const CAPTURE_CHROME_ATTR = 'data-capture-chrome';

/** A person's name on screen: the five chips put this on their root. `memberId` only for a member of this org. */
export function nameMark(memberId?: number | null): { 'data-capture': 'name'; 'data-capture-member'?: string } {
    return typeof memberId === 'number' && Number.isInteger(memberId) && memberId > 0
        ? { 'data-capture': 'name', 'data-capture-member': String(memberId) }
        : { 'data-capture': 'name' };
}

export const SECRET_MARK = { 'data-capture': 'secret' } as const;
export const CLASSIFIED_MARK = { 'data-capture': 'classified' } as const;
export const SHAPES_MARK = { 'data-capture-shapes': '' } as const;
export const CHROME_WORDS_MARK = { 'data-capture-chrome': '' } as const;
