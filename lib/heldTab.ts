// The tab that watches an import stays where it is. The import closes the site, signs everybody out and starts the server again, and each
// of these takes an open tab somewhere else: to the closed page, or to an address nobody answers for the moment.
let holders = 0;

/** Holds the tab until the answer is called. */
export function holdTab(): () => void {
    holders += 1;
    let over = false;
    return () => { if (!over) holders -= 1; over = true; };
}
export const tabIsHeld = (): boolean => holders > 0;
