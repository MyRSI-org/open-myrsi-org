// External Tools' audience. `external_tools.audience` held tier words and now holds one value, `everyone` or a catalogue permission
// (lib/toolAudience.ts). This step maps each link once, through the tier map. Registered last (the registry is append-only).
// `owedSources: []` and NO notice: the move is said by the 16.0 changelog line (ChangeLogView, data-release-line="external-tools"). A
// link lands on the nearest one value, not on the same people: one value cannot always hold what tier words named, so Member widens to
// every non-Client and Dispatcher with Admin narrows to `request:dispatch`. The map is TOOL_TIER_AUDIENCE, and the report counts
// landings, so it does not show who moved.
//
//   plan()   counts, never titles: how many links each value would land on, how many are clean, how many it cannot read.
//   apply()  writes the links that still hold tier words, or nothing, and only those. A clean link is not written, so a second run
//            writes nothing. A link holding no tier and no clean value is left: it reads as editors only until someone sets it,
//            and the report lists its id. A step reads and writes through the guarded handle only.

import { toolAudienceFromTiers } from '../../../toolAudience.js';
import { readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep, UpliftWriteCtx } from '../types.js';
import { UNMATCHED_IDS_CAP, UpliftStepError } from '../types.js';

export const TOOLS_V16_RULE = 'D-924';
/** The step's release line for ever (registry.ts). */
export const TOOLS_V16_RELEASE = '16.0';
/** The module tag (lib/releaseNotices.ts, the externalTools switch): the step writes no notice under it. */
export const TOOLS_V16_MODULE = 'external_tools';

const ORG_TOOL_CAP = 5000;

interface ToolRow { id: number; audience: unknown }

export interface ToolsV16Census {
    /** Links to write, each with the one value it lands on. */
    writes: Array<{ id: number; audience: string }>;
    clean: number;
    /** Links holding no tier and no clean value. */
    unread: number[];
}

export async function toolsV16Census(db: UpliftDb, organizationId: string): Promise<ToolsV16Census> {
    if (!organizationId) throw new Error('toolsV16Census: organizationId is required');
    const rows = await readExactly<ToolRow>("the org's links", ORG_TOOL_CAP,
        () => db.from('external_tools').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('external_tools').select('id, audience').eq('organization_id', organizationId).order('id', { ascending: true }).range(from, to));
    const census: ToolsV16Census = { writes: [], clean: 0, unread: [] };
    for (const row of rows) {
        const mapped = toolAudienceFromTiers(row.audience);
        if (mapped.kind === 'clean') census.clean += 1;
        else if (mapped.kind === 'unread') census.unread.push(row.id);
        else census.writes.push({ id: row.id, audience: mapped.audience });
    }
    return census;
}

const plural = (n: number): string => (n === 1 ? '1 link' : `${n} links`);

/** What the operator reads for this org: counts and ids, never a title or an address. */
function outcome(c: ToolsV16Census, verb: 'to go' | 'went'): StepOutcome {
    const landed = new Map<string, number>();
    for (const w of c.writes) landed.set(w.audience, (landed.get(w.audience) ?? 0) + 1);
    return {
        notices: [],
        carried: c.clean,
        defaulted: [...landed.entries()].sort(([a], [b]) => a.localeCompare(b))
            .map(([audience, n]) => ({ what: `${plural(n)} ${verb} to ${audience}`, rule: TOOLS_V16_RULE })),
        unmatched: { count: c.unread.length, ids: c.unread.slice(0, UNMATCHED_IDS_CAP).map(String) },
    };
}

export const toolsV16Step: UpliftStep = Object.freeze({
    id: 'tools.v16',
    // The v16.0 step, for ever: a 16.1 run never re-runs it (registry.ts).
    release: TOOLS_V16_RELEASE,
    module: TOOLS_V16_MODULE,
    rule: TOOLS_V16_RULE,
    owedSources: Object.freeze([]),
    async plan(ctx: UpliftReadCtx): Promise<StepOutcome> {
        if (!ctx.org.id) throw new Error('tools.v16 plan: organizationId is required');
        return outcome(await toolsV16Census(ctx.db, ctx.org.id), 'to go');
    },
    async apply(ctx: UpliftWriteCtx): Promise<StepOutcome> {
        if (!ctx.org.id) throw new Error('tools.v16 apply: organizationId is required');
        const c = await toolsV16Census(ctx.db, ctx.org.id);
        for (const w of c.writes) {
            const { error } = await ctx.write.from('external_tools').update({ audience: [w.audience] })
                .eq('id', w.id).eq('organization_id', ctx.org.id);
            // Links already written stay written: the re-run finds them clean and finishes the rest.
            if (error) throw new UpliftStepError("could not write a link's audience; a re-run finishes this", { cause: error });
        }
        return outcome(c, 'went');
    },
});
