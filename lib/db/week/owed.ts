// =============================================================================
// The week's owed tag: Mine only, asked as its own part (`also: ['owed']`) so the member's notification relay can
// re-read it alone.
// =============================================================================
// The viewer's own open action rows through the strict reader (lib/db/notifications.ts readOpenActionsStrict, read at 101):
// over 100, or failed, the answer is null and no row carries a tag; nothing says "nothing owed". Only `{ link, verb }` for rows
// whose link names a record of a kind the week reads (lib/addressable.ts parseAddress), the verb by source and type (a
// Government row is "Vote" only for an owed vote, lib/week/kinds.ts WEEK_OWED_VOTE_TYPES).

import { readOpenActionsStrict, OPEN_ACTIONS_STRICT_MAX } from '../notifications.js';
import { isNotificationLink } from '../../notificationSpine.js';
import { parseAddress } from '../../addressable.js';
import { weekGovOwedKey, weekOwedVerbOf, type WeekOwed } from '../../week/kinds.js';

/**
 * The record an owed row's link names, as the week keys it: an ENTITY_VIEWS kind (`operation`), or a Government record
 * (`government:bill`, lib/week/kinds.ts weekGovOwedKey: its links are `?view=government&page=…&bill=<id>`, not an entity).
 */
export function owedRecordKeyOf(link: string): string | undefined {
    const address = parseAddress(link);
    if (address.entity) return address.entity.kind;
    if (address.view === 'government' && address.govRecord) return weekGovOwedKey(address.govRecord.kind);
    return undefined;
}

/**
 * The owed rows the page may match to a week row, or null when the read cannot prove it saw them all (past its cap). A failed
 * read throws (run.ts answers null). `entities`: the record kinds the kinds read link to (lib/week/kinds.ts `entity`, and
 * the Government records as weekGovOwedKey names them when `government` is read).
 */
export async function readWeekOwed(organizationId: string, viewerId: number, entities: ReadonlySet<string>): Promise<WeekOwed[] | null> {
    if (!organizationId) throw new Error('readWeekOwed: organizationId is required');
    const rows = await readOpenActionsStrict(organizationId, viewerId);
    if (rows.length > OPEN_ACTIONS_STRICT_MAX) return null;
    const seen = new Set<string>();
    const out: WeekOwed[] = [];
    for (const r of rows) {
        if (!isNotificationLink(r.link) || !r.link.startsWith('?')) continue;
        const kind = owedRecordKeyOf(r.link);
        if (kind === undefined || !entities.has(kind)) continue;
        const verb = weekOwedVerbOf(r.source, r.type);
        const key = `${r.link} ${verb}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ link: r.link, verb });
    }
    return out;
}
