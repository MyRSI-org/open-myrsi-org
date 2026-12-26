// "Open Arrange on the member home, once" (`?view=dashboard&arrange=1`, lib/accessAsks.ts MY_ASKS_LINK: the answer to an ask
// is read on the tray's row). The address parser reads the word (lib/addressable.ts `arrange`) and never writes it back, so
// the bar shows `?view=dashboard` and a reload does not open it again. Whoever follows the link (the boot read, the bell)
// asks here; the home takes the ask when it mounts, or at once if it is already up. A local window event: nothing leaves the
// browser. Import-free, so the opener and the home share it without pulling each other in.

export const HOME_ARRANGE_EVENT = 'app:home:arrange';

let pending = false;

/** Open Arrange on the member home once: now if it is on screen, else when it next mounts. */
export function requestHomeArrange(): void {
    pending = true;
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(HOME_ARRANGE_EVENT));
}

/** True once per request: the home opens Arrange and the request is spent. */
export function takeHomeArrange(): boolean {
    const was = pending;
    pending = false;
    return was;
}
