// House rules, the org's own help as wiki pages tagged for a screen. Import-free: the browser (the help panel, the wiki page
// settings) and the server (lib/db/support/houseRules.ts, api/query.ts `help_house_rules`).

/** The most house rules one screen's panel draws (the newest first). */
export const HOUSE_RULES_MAX = 5;
/** The most answers one page sits under (046's CHECK: cardinality(help_answers) <= 5). */
export const HOUSE_RULE_ANSWERS_MAX = 5;

/** One house rule as the panel draws it: the page, its one line, the answers it sits under. */
export interface HouseRule {
    id: string;
    title: string;
    /** The page's summary, else its excerpt. */
    blurb: string;
    /** Answer ids on this screen it sits under; empty: under the screen's answers as a whole. */
    answers: string[];
    /** A page with a level or a caveat: drawn out of a report's picture. */
    classified?: true;
}

export interface HouseRulesAnswer {
    rules: HouseRule[];
}

/** A view key as a page stores it (046's CHECK: 1 to 60 characters). */
export const isHelpScreenKey = (v: unknown): v is string => typeof v === 'string' && /^[a-z][a-z0-9-]{0,59}$/.test(v);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The browser's landing of `help_house_rules`: an answer of another shape is a failed read, never an empty one. */
export function landHouseRules(raw: unknown): HouseRulesAnswer | null {
    if (!isObj(raw) || !Array.isArray(raw.rules)) return null;
    const rules: HouseRule[] = [];
    for (const r of raw.rules) {
        if (!isObj(r) || typeof r.id !== 'string' || typeof r.title !== 'string' || typeof r.blurb !== 'string' || !Array.isArray(r.answers)) return null;
        rules.push({
            id: r.id, title: r.title, blurb: r.blurb, answers: r.answers.filter((a): a is string => typeof a === 'string'),
            ...(r.classified === true ? { classified: true as const } : {}),
        });
    }
    return { rules };
}

/**
 * Where each rule sits on the panel: under each shown answer it names (the platform's answer first, the org's rule under it),
 * else after the screen's answers. A rule naming only answers the reader is not shown sits after them too.
 */
export function placeHouseRules(rules: readonly HouseRule[], shownAnswerIds: readonly string[]): { under: Map<string, HouseRule[]>; after: HouseRule[] } {
    const shown = new Set(shownAnswerIds);
    const under = new Map<string, HouseRule[]>();
    const after: HouseRule[] = [];
    for (const rule of rules) {
        const here = rule.answers.filter((a) => shown.has(a));
        if (here.length === 0) { after.push(rule); continue; }
        for (const a of here) under.set(a, [...(under.get(a) ?? []), rule]);
    }
    return { under, after };
}
