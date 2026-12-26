// `help_house_rules`, the pages pinned to a screen. Through the Wiki's read rule IN the query, so a page the reader may
// not read is not in the answer, uncounted, and the cap never rests on one. Strict: a failed read throws (the panel says
// it could not load them), never an empty answer. api/query.ts gates it on wiki:view and the Wiki's switch and refuses it
// to the system Client ROLE ID.
import { gateWikiPages, WIKI_UNHELD_EMBED, type WikiViewerCtx } from '../wikiGate.js';
import { selectFrom, rowsOf } from '../intel/reads/common.js';
import { isHelpAnswerId } from '../../help/answerIds.js';
import { HOUSE_RULES_MAX, isHelpScreenKey, type HouseRule, type HouseRulesAnswer } from '../../help/houseRules.js';

/** What a house rule shows, with its marking (a level or a caveat), and the caveat gate's embed. */
const HOUSE_RULE_COLS = `id, title, summary, excerpt, help_answers, classification_level, wiki_page_limiting_markers(marker_id), ${WIKI_UNHELD_EMBED}`;

type Row = {
    id: string; title: string; summary: string | null; excerpt: string | null; help_answers: string[] | null;
    classification_level: number | null; wiki_page_limiting_markers?: Array<{ marker_id?: number | null } | null> | null;
};

const BLURB_MAX = 280;

export async function readHelpHouseRules(organizationId: string, viewer: WikiViewerCtx | null | undefined, screen: string): Promise<HouseRulesAnswer> {
    if (!organizationId) throw new Error('readHelpHouseRules: organizationId is required');
    if (!isHelpScreenKey(screen)) throw new Error('readHelpHouseRules: a screen key is required');
    const query = gateWikiPages(
        selectFrom('wiki_pages', HOUSE_RULE_COLS).eq('organization_id', organizationId).eq('show_in_help', true).eq('help_screen', screen),
        viewer,
    ).order('updated_at', { ascending: false }).order('id', { ascending: true }).limit(HOUSE_RULES_MAX);
    const rows = rowsOf<Row>(await query, 'the house rules');
    return {
        rules: rows.map((r): HouseRule => {
            const blurb = (r.summary && r.summary.trim() ? r.summary : r.excerpt ?? '').slice(0, BLURB_MAX);
            const classified = (Number(r.classification_level) || 0) > 0 || (r.wiki_page_limiting_markers ?? []).some((m) => m !== null);
            return {
                id: r.id, title: r.title, blurb, answers: (r.help_answers ?? []).filter(isHelpAnswerId),
                ...(classified ? { classified: true as const } : {}),
            };
        }),
    };
}
