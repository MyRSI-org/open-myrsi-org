// What v16 did to the Wiki. Registered last (the registry is append-only). FYI only (`owedSources: []`) and no `apply()`:
// nothing is carried and nothing is owed.
//
// ONE RELEASE NOTICE (tag `wiki`, module reach: dropped while the Wiki is off; written only for an org with the Wiki on):
// wiki_marks wiki:view "Your N pages look as they did." where every page is open, else "Every page looks as it did."
//               (no page changed appearance on upgrade day; the two taps ship with the templates, and the
//               title says so), plus "Clients no longer read the Wiki." only where the org's system Client
//               role held wiki:view. Written when the org holds a page or the Clients line has something to
//               say.
//
// A NUMBER ONLY WHEN IT IS THE WHOLE WIKI. The row is frozen once for the whole org and read by every wiki:view holder,
// whatever their clearance, so it never counts a page some reader may not read, and never a part of the wiki as if it were
// all of it: N is said only when every page is at level 0 with no caveat (the Wiki's gate for a reader with no clearance and
// no caveat held, lib/db/wikiGate.ts); an org with any classified or caveated page reads the sentence with no number. The
// count of all pages is the notice's condition alone. Every read is exact (../reads.ts): a cap or rows changing mid-read
// fail the step.

import { grantsSatisfying } from '../../../permissionHolders.js';
import { moduleOn } from '../../../modules.js';
import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import { countExactly, readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep } from '../types.js';
import { UpliftStepError } from '../types.js';
import { requireSystemClientRoleId, type RoleRow } from './roles.js';

/** No existing page changes appearance on upgrade day (every page lands on the plain template). */
export const WIKI_V16_RULE = 'D-88';
/** The tag (lib/modules.ts `wiki`, module reach). */
export const WIKI_NOTICE_MODULE = 'wiki';
export const WIKI_MARKS_KEY = 'wiki_marks';
/** Every reader: the taps are theirs. */
export const WIKI_MARKS_AUDIENCE = 'wiki:view';
/** The permission a Client role held to read the v15 Wiki. */
export const WIKI_READ_PERMISSION = 'wiki:view';
export const WIKI_MARKS_PRIORITY = 60;
export const WIKI_LINK = 'wiki';
export const WIKI_LINK_LABEL = 'Open the Wiki →';

const ORG_ROLE_CAP = 500;
const PERMISSION_ROW_CAP = 50;
/** An org's pages, at most (a wiki past this fails the step in the report rather than undercounting). */
const PAGE_ROW_CAP = 20_000;
/** Page ids one caveat read takes. */
const ID_CHUNK = 100;
/** Caveat links one chunk of pages may carry, at most. */
const CAVEAT_ROW_CAP = 5_000;

export interface WikiCensus {
    /** The Wiki switch (lib/modules.ts moduleOn). */
    on: boolean;
    /** The org's pages, all of them (the notice's condition only, never a figure on its own). */
    pages: number;
    /** The org's pages every reader may read: level 0 (or none) and no caveat. */
    openPages: number;
    /** The org's system Client role held wiki:view (any grant that satisfies it). */
    clientsRead: boolean;
}

async function wikiOn(db: UpliftDb, organizationId: string): Promise<boolean> {
    const { data, error } = await db.from('organizations').select('features').eq('id', organizationId).maybeSingle();
    if (error) throw new UpliftStepError("could not read the org's module switches", { cause: error });
    if (!data) throw new UpliftStepError('the organisation row was not found');
    const raw = (data as { features?: unknown }).features;
    const features = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, { enabled?: boolean } | undefined> : {};
    return moduleOn(features, 'wiki');
}

/**
 * The org's pages, and those of them a reader with no clearance and no caveat may read, both from ONE exact read of the
 * pages (so the two agree). Org-scoped: throws without an org.
 */
export async function countWikiPages(db: UpliftDb, organizationId: string): Promise<{ pages: number; openPages: number }> {
    if (!organizationId) throw new Error('countWikiPages: organizationId is required');
    const pages = await readExactly<{ id: string; classification_level: number | null }>("the org's wiki pages", PAGE_ROW_CAP,
        () => db.from('wiki_pages').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('wiki_pages').select('id, classification_level').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    const ids = pages.filter((p) => (p.classification_level ?? 0) <= 0).map((p) => p.id);
    const caveated = new Set<string>();
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const chunk = ids.slice(i, i + ID_CHUNK);
        const links = await readExactly<{ page_id: string }>("the open-level pages' caveats", CAVEAT_ROW_CAP,
            () => db.from('wiki_page_limiting_markers').select('page_id', { count: 'exact', head: true }).in('page_id', chunk),
            (from, to) => db.from('wiki_page_limiting_markers').select('page_id, marker_id').in('page_id', chunk)
                .order('page_id', { ascending: true }).order('marker_id', { ascending: true }).range(from, to));
        for (const l of links) caveated.add(l.page_id);
    }
    return { pages: pages.length, openPages: ids.filter((id) => !caveated.has(id)).length };
}

/**
 * Did the org's system Client role hold wiki:view (any grant that satisfies it)? Exact reads; throws on a failure, and
 * refuses the org when it has roles and its Client role cannot be placed among them (requireSystemClientRoleId), never
 * "Clients did not read it"; an org with no roles has no Client, so none read it.
 */
export async function clientRoleReadWiki(db: UpliftDb, organizationId: string): Promise<boolean> {
    if (!organizationId) throw new Error('clientRoleReadWiki: organizationId is required');
    const roles = await readExactly<RoleRow>("the org's roles", ORG_ROLE_CAP,
        () => db.from('roles').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('roles').select('id, name, is_system').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    // An org with no roles has no Client to have read it; roles of which none can be told for the Client refuse the org.
    if (roles.length === 0) return false;
    const clientId = requireSystemClientRoleId(roles);
    const names = grantsSatisfying(WIKI_READ_PERMISSION);
    const perms = await readExactly<{ id: number }>(`the ${WIKI_READ_PERMISSION} permission`, PERMISSION_ROW_CAP,
        () => db.from('permissions').select('id', { count: 'exact', head: true }).in('name', names),
        (from, to) => db.from('permissions').select('id').in('name', names).order('id', { ascending: true }).range(from, to));
    if (perms.length === 0) return false;
    const held = await countExactly("the Client role's grants of the Wiki", () => db.from('role_permissions')
        .select('role_id', { count: 'exact', head: true })
        .eq('role_id', clientId)
        .in('permission_id', perms.map((p) => p.id)));
    return held > 0;
}

/** The org's Wiki as v16 finds it. Org-scoped: throws without an org. */
export async function wikiCensus(db: UpliftDb, organizationId: string): Promise<WikiCensus> {
    if (!organizationId) throw new Error('wikiCensus: organizationId is required');
    const on = await wikiOn(db, organizationId);
    if (!on) return { on, pages: 0, openPages: 0, clientsRead: false };
    const { pages, openPages } = await countWikiPages(db, organizationId);
    const clientsRead = await clientRoleReadWiki(db, organizationId);
    return { on, pages, openPages, clientsRead };
}

export const WIKI_MARKS_TITLE = 'Readers can mark a page helpful or out of date';
export const WIKI_CLIENTS_LINE = 'Clients no longer read the Wiki.';
/** The pages' line where some page is classified or caveated: true of every page, with no number (a part is never the whole). */
export const WIKI_EVERY_PAGE_LINE = 'Every page looks as it did.';

/**
 * The plan's words: the pages (counted only when every page is open, numberless otherwise, absent with none) and the
 * Clients line only where it applies. The taps are the title's alone.
 */
export function wikiMarksBody(c: Pick<WikiCensus, 'pages' | 'openPages' | 'clientsRead'>): string {
    const line = c.pages <= 0 ? null
        : c.openPages === c.pages
            ? `Your ${c.pages.toLocaleString('en-GB')} ${c.pages === 1 ? 'page looks as it did' : 'pages look as they did'}.`
            : WIKI_EVERY_PAGE_LINE;
    return [line ? `**${line}**` : null, c.clientsRead ? WIKI_CLIENTS_LINE : null].filter((s) => s !== null).join(' ');
}

/** The step's notices for a census (pure, so the tests read the words the run writes). */
export function wikiV16Notices(c: WikiCensus): ReleaseNoticeDraft[] {
    if (!c.on || (c.pages <= 0 && !c.clientsRead)) return [];
    return [{
        module: WIKI_NOTICE_MODULE, key: WIKI_MARKS_KEY, priority: WIKI_MARKS_PRIORITY, audiencePermission: WIKI_MARKS_AUDIENCE,
        title: WIKI_MARKS_TITLE, body: wikiMarksBody(c), link: WIKI_LINK, linkLabel: WIKI_LINK_LABEL,
    }];
}

export const wikiV16Step: UpliftStep = Object.freeze({
    id: 'wiki.v16',
    // The v16.0 step, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: WIKI_NOTICE_MODULE,
    rule: WIKI_V16_RULE,
    owedSources: Object.freeze([]),
    async plan(ctx: UpliftReadCtx): Promise<StepOutcome> {
        if (!ctx.org.id) throw new Error('wiki.v16 plan: organizationId is required');
        const notices = wikiV16Notices(await wikiCensus(ctx.db, ctx.org.id));
        return { notices, carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } };
    },
});
