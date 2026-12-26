import { createElement, useSyncExternalStore } from 'react';

// =============================================================================
// The shell's full-width top stack: the org's EAM bands first, then MyRSI's notices, then the shell's own strips
// (DashboardApp). Nothing may float OVER it. One instance, one poller.
// =============================================================================

let slotNode: HTMLElement | null = null;
const listeners = new Set<() => void>();

function publish(node: HTMLElement | null): void {
    if (slotNode === node) return;
    slotNode = node;
    for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

const readSlot = (): HTMLElement | null => slotNode;
const readServerSlot = (): HTMLElement | null => null;

/** The shell renders this inside its top stack, where a floater should land. Empty until one portals in. */
export function ShellTopStackSlot() {
    return createElement('div', { ref: publish, 'data-shell-top-slot': '' });
}

/** The slot's element while the shell's top stack is mounted; null on every other screen (and on the server). */
export function useShellTopStackSlot(): HTMLElement | null {
    return useSyncExternalStore(subscribe, readSlot, readServerSlot);
}
