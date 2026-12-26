// What the changelog says to THIS reader. Browser only (it reads the navigation manifest).
//
//   - Affects me: the line's module is on for the org and the reader holds its permission, the two inputs the
//     navigation reads (`consoleModuleOn`, `hasPermission`). A line with neither touches every member.
//   - A deep link is drawn only where the reader can open it: the view through `canOpenView`, a console page through the
//     console's own gate (`consoleAddressPage`), exactly as the app's link opener decides before it navigates.
//   - Since you last read: the version this reader last opened the changelog at, kept in the browser per member.

import { linkTargetView, parseAddress } from '../addressable.js';
import { consoleAddressPage, consoleModuleOn } from '../navManifest.js';
import { canOpenView, type ViewGateContext } from '../viewGates.js';
import { compareVersions } from './compareVersions.js';
import type { ChangelogLink, Release, ReleaseLine } from './releases.js';

export function affectsReader(line: Pick<ReleaseLine, 'module' | 'permission'>, gate: ViewGateContext): boolean {
    if (line.module !== null && !consoleModuleOn(gate)(line.module)) return false;
    return line.permission === null || gate.hasPermission(line.permission);
}

/** True when the reader can open where the link goes (else the line draws no link). */
export function linkOpens(link: ChangelogLink | null, gate: ViewGateContext, selfId: number | null): boolean {
    if (link === null) return false;
    // A console page (?view=admin&page=people.sets): the console's own gate for that page, as the opener asks it.
    if (link.to.startsWith('?')) {
        const address = parseAddress(link.to);
        if (address.view === 'admin' && address.page !== undefined) return consoleAddressPage(address.page, address.pageFallbacks, gate) !== null;
    }
    const view = linkTargetView(link.to, selfId);
    return view !== null && canOpenView(view, gate);
}

/**
 * The version the "since you last read" divider sits above: the newest release at or before the one last read, or null when
 * there is nothing new (never read here, read at the newest, or a version this list cannot place).
 */
export function lastReadRelease(lastRead: string | null, releases: readonly Release[]): string | null {
    if (lastRead === null || releases.length === 0) return null;
    const newest = compareVersions(lastRead, releases[0].version);
    if (newest === null || newest >= 0) return null;
    return releases.find((r) => (compareVersions(r.version, lastRead) ?? 1) <= 0)?.version ?? null;
}

const storeKey = (userId: number): string => `myrsi.changelog.lastRead.${userId}`;

/** The version this member last opened the changelog at in this browser, or null (none, unreadable, or storage refused). */
export function readLastRead(userId: number | null): string | null {
    if (userId === null) return null;
    try {
        const v = window.localStorage.getItem(storeKey(userId));
        return typeof v === 'string' && compareVersions(v, v) === 0 ? v : null;
    } catch {
        return null;
    }
}

export function writeLastRead(userId: number | null, version: string): void {
    if (userId === null) return;
    try {
        window.localStorage.setItem(storeKey(userId), version);
    } catch {
        // A private window or blocked storage: the next visit simply has no divider.
    }
}

// How lines read (the page's Read control): Short, each release by its treatment, or In full, every line whole. Kept per member
// in this browser, as the last read is; a signed-out reader keeps nothing.
export type ReadChoice = 'short' | 'full';
const readKey = (userId: number): string => `myrsi.changelog.read.${userId}`;

/** This member's Read choice in this browser; Short when none is kept, it cannot be read, or storage refused. */
export function readReadChoice(userId: number | null): ReadChoice {
    if (userId === null) return 'short';
    try {
        return window.localStorage.getItem(readKey(userId)) === 'full' ? 'full' : 'short';
    } catch {
        return 'short';
    }
}

export function writeReadChoice(userId: number | null, choice: ReadChoice): void {
    if (userId === null) return;
    try {
        window.localStorage.setItem(readKey(userId), choice);
    } catch {
        // Blocked storage: the choice holds for this visit only.
    }
}
