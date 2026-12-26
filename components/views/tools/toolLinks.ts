import { TOOL_AUDIENCE_EVERYONE, TOOL_AUDIENCE_EVERYONE_WORDS, toolReaches } from '../../../lib/toolAudience';
import type { ExternalTool } from '../../../types';

/**
 * What a member's Home and the long list draw from the org's links: the links whose audience reaches this member (an
 * editor's read carries every link, for Console › Links; Home stays curated), UEX first, by category.
 */
export const GENERAL_CATEGORY = 'General';

/** A member's line when the server could not tell who may read the links: what is drawn is not a confident list. */
export const TOOL_LINKS_UNREAD_WORDS = "Your org's links could not be read just now, so this list may be missing some.";

/** The app's own tile (27g): the platform's trade data comes from UEX, so every org has it. Not a row, so not in the editor. */
export const UEX_LINK: ExternalTool = Object.freeze({
    id: -1,
    title: 'UEX',
    description: 'Commodity prices and trade routes across the verse.',
    url: 'https://uexcorp.space',
    icon: 'fa-solid fa-chart-line',
    audience: Object.freeze([TOOL_AUDIENCE_EVERYONE]) as string[],
    audienceWords: TOOL_AUDIENCE_EVERYONE_WORDS,
});

function isUexAddress(url: string): boolean {
    try {
        const host = new URL(url).hostname.toLowerCase();
        return host === 'uexcorp.space' || host.endsWith('.uexcorp.space');
    } catch {
        return false;
    }
}

/** This member's links: UEX, unless the org files its own (one tile, the org's), then the rest in the server's order. */
export function memberToolLinks(tools: readonly ExternalTool[], permissions: readonly string[] | null | undefined): ExternalTool[] {
    const mine = tools.filter((t) => toolReaches(t.audience, permissions));
    return mine.some((t) => isUexAddress(t.url)) ? mine : [UEX_LINK, ...mine];
}

export interface ToolGroup {
    /** The category's name; null draws no heading. */
    key: string | null;
    tools: ExternalTool[];
}

const byOrder = (a: ExternalTool, b: ExternalTool): number => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.title.localeCompare(b.title);

/**
 * Categories A to Z, General last, each by its order then its title: the order the list has always been read in. A link
 * filed under "General" and one under no category are one group. When nothing is categorised no heading is drawn. UEX
 * files under none of them and leads.
 */
export function groupToolLinks(links: readonly ExternalTool[]): ToolGroup[] {
    const lead = links.filter((t) => t === UEX_LINK);
    const buckets = new Map<string, ExternalTool[]>();
    for (const t of links) {
        if (t === UEX_LINK) continue;
        const key = t.category?.trim() || GENERAL_CATEGORY;
        buckets.set(key, [...(buckets.get(key) ?? []), t]);
    }
    const keys = [...buckets.keys()].sort((a, b) => (a === GENERAL_CATEGORY ? 1 : b === GENERAL_CATEGORY ? -1 : a.localeCompare(b)));
    if (keys.every((k) => k === GENERAL_CATEGORY)) return [{ key: null, tools: [...lead, ...(buckets.get(GENERAL_CATEGORY) ?? []).sort(byOrder)] }];
    return [
        ...(lead.length > 0 ? [{ key: null, tools: lead }] : []),
        ...keys.map((key) => ({ key, tools: (buckets.get(key) ?? []).sort(byOrder) })),
    ];
}

/** The groups cut to the first `cap` links in that order, a group left with none dropped. */
export function capToolGroups(groups: readonly ToolGroup[], cap: number): ToolGroup[] {
    let left = cap;
    const out: ToolGroup[] = [];
    for (const g of groups) {
        if (left <= 0) break;
        const tools = g.tools.slice(0, left);
        left -= tools.length;
        if (tools.length > 0) out.push({ key: g.key, tools });
    }
    return out;
}
