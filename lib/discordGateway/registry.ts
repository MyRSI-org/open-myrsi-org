// The one seam between Turn on and off (lib/commsBot/link.ts) and the running worker (supervisor.ts), so neither imports the other.
// Import-free. A process with no supervisor running closes nothing; the lease holder lists the links again within LINK_RELIST_MS,
// and at its next tick when this process's own writes poke it.

let closer: ((organizationId: string) => void) | null = null;

/** The supervisor registers how to close one org's socket in this process. */
export function setGatewayCloser(fn: ((organizationId: string) => void) | null): void {
    closer = fn;
}

/** Turn off: this org's socket in this process closes now. Never throws. */
export function closeGatewayFor(organizationId: string): void {
    try {
        closer?.(organizationId);
    } catch {
        // The supervisor's next tick closes it.
    }
}

let poker: (() => void) | null = null;

/** The supervisor registers how it is told a link row changed. */
export function setGatewayLinksPoker(fn: (() => void) | null): void {
    poker = fn;
}

/**
 * This server wrote a link row (Turn on, Check again, Turn off, a setting on the row, an org deleted): the running worker lists the links
 * again at its next tick, rather than up to LINK_RELIST_MS later. Never throws.
 */
export function pokeGatewayLinks(): void {
    try {
        poker?.();
    } catch {
        // The worker lists them again within LINK_RELIST_MS whatever.
    }
}
