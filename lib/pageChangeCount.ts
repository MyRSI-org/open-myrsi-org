// The page changes this tab has asked for and the ones that have landed (a view transition runs its update later than it is asked).
// The address layer (components/layout/AddressableRecords.tsx) reads the two to tell a member's press made before the boot paint
// committed from the boot's own changes: one that landed past the boot's is the member's, and the paint pushes it rather than
// folding it into the entry they arrived on. Counts only, in this tab alone; imports nothing.

let asked = 0;
let landed = 0;

/** Counts a page change as asked now, and hands back its update, which counts it as landed when it runs. */
export function countPageChange(update: () => void): () => void {
    asked += 1;
    return () => {
        landed += 1;
        update();
    };
}

/** How many page changes this tab has asked for. */
export const pageChangesAsked = (): number => asked;

/** How many of them have landed (their update has run). */
export const pageChangesLanded = (): number => landed;
