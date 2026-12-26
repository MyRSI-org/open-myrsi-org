/**
 * Where an editor menu opens (EditorPopup): under the anchor, above it where it fits there and not below (else on the
 * side with more room), kept inside the room it may be drawn in (the screen, or the dialog that clips it) with a 16px
 * gutter, and never taller than the room on its side (`maxHeight`: the menu scrolls inside it). A phone at 390 gets a
 * menu as wide as the room allows. Pure: every figure is in the screen's coordinates.
 */
const GUTTER = 16;
const GAP = 6;

export interface MenuRoom { left: number; top: number; right: number; bottom: number }

export interface MenuPlace { top: number; left: number; width: number; maxHeight: number }

export function placeMenu(rect: DOMRect | null, width: number, height: number, view: { w: number; h: number }, room?: MenuRoom | null): MenuPlace {
    const box: MenuRoom = room
        ? { left: Math.max(0, room.left), top: Math.max(0, room.top), right: Math.min(view.w, room.right), bottom: Math.min(view.h, room.bottom) }
        : { left: 0, top: 0, right: view.w, bottom: view.h };
    const minL = box.left + GUTTER;
    const maxR = box.right - GUTTER;
    const w = Math.max(0, Math.min(width, maxR - minL));
    const r = rect ?? new DOMRect(minL, box.top + GUTTER, 0, 0);
    const left = Math.max(minL, Math.min(r.left, maxR - w));
    const below = r.bottom + GAP;
    const roomBelow = Math.max(0, box.bottom - GUTTER - below);
    const roomAbove = Math.max(0, r.top - GAP - (box.top + GUTTER));
    const under = height <= roomBelow ? true : height <= roomAbove ? false : roomBelow >= roomAbove;
    if (under) return { top: below, left, width: w, maxHeight: roomBelow };
    return { top: r.top - GAP - Math.min(height, roomAbove), left, width: w, maxHeight: roomAbove };
}
