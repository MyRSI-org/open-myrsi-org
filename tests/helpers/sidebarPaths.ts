import { NAV_GROUPS } from '../../lib/navManifest';

/**
 * Directions on screen ("Find it in Org › Broadcasts.") name a sidebar row by the group it sits in. This reads every
 * "Group › Row" in some words whose row is one of the manifest's group rows and answers each that names another group,
 * as written ("Operate › Broadcasts"), so a move in the sidebar cannot leave a direction pointing at a group that no
 * longer holds the row. A path inside another path ("Admin console › People › Bans") is the console's, never the
 * sidebar's, and is left alone.
 */
export function misplacedSidebarPaths(text: string): string[] {
    const groupOf = new Map<string, string>();
    for (const g of NAV_GROUPS) for (const i of g.items) groupOf.set(i.label, g.label);
    const labels = [...groupOf.keys()].sort((a, b) => b.length - a.length);
    const out: string[] = [];
    for (const m of text.matchAll(/(?<!› )\b([A-Z][A-Za-z]*) › ([A-Z][A-Za-z&' ]*)/g)) {
        const named = m[1] as string;
        const rest = m[2] as string;
        const row = labels.find((l) => rest === l || rest.startsWith(`${l} `));
        if (row !== undefined && groupOf.get(row) !== named) out.push(`${named} › ${row}`);
    }
    return out;
}
