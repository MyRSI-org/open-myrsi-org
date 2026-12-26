import { fromLocalDatetimeValue, toLocalDatetimeValue } from '../../../../lib/time';
import type { IntelRecordRow } from '../../../../lib/intelReads';
import type { SurenessChoice } from '../flowsModel';
import { filePlaceOf, samePlace, type FilePlace } from './subjectPick';

/**
 * Who may edit a record, as `intel:update_report` judges it (lib/db/intelRecords.ts updateReport): a report or an
 * encounter only; its filer while it is still unverified, or `intel:manage` at any time. Anyone else is not offered it. The dispatcher asks
 * `intel:create` of both, so a door offers it to a holder alone.
 */
export const canEditRecord = (r: Pick<IntelRecordRow, 'kind' | 'own' | 'state'>, manage: boolean): boolean =>
    (r.kind === 'report' || r.kind === 'encounter') && (manage || (r.own && r.state === 'unverified'));

export const placeOf = (r: IntelRecordRow): FilePlace => filePlaceOf(r.place);
const listOf = (s: string, by: RegExp): string[] => [...new Set(s.split(by).map((t) => t.trim()).filter((t) => t !== ''))];
const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** The officer's two lists as their fields open on them. */
export const openedTags = (r: Pick<IntelRecordRow, 'tags'>): string => r.tags.join(', ');
export const openedEvidence = (r: Pick<IntelRecordRow, 'evidenceUrls'>): string => r.evidenceUrls.join('\n');

/**
 * The change a record's edit sends: only the fields that moved, beside `reportId` (a field left as it opened is never sent,
 * however the record spells it). A place is a catalogue key or the words typed, never both (a key cleared when words replace
 * it). Tags and evidence links are an officer's (manage) only. `level` is null where the form did not offer it; the server
 * takes it as `suggestedLevel` in every state, and the record's caveats stand.
 */
export function editPayload(
    r: IntelRecordRow,
    next: { what: string; place: FilePlace; when: string; sureness: SurenessChoice | null; tags: string; evidence: string; affiliatedOrg: string; level?: number | null },
    manage: boolean,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const what = next.what.trim();
    if (what !== r.summary.trim()) out.what = what;
    if (!samePlace(next.place, placeOf(r))) {
        if (next.place && 'key' in next.place) out.placeKey = next.place.key;
        else { out.placeKey = null; out.placeText = next.place ? next.place.text : null; }
    }
    if (next.when !== toLocalDatetimeValue(r.occurredAt)) out.occurredAt = fromLocalDatetimeValue(next.when);
    if (next.sureness !== null && next.sureness !== r.sureness) out.sureness = next.sureness;
    const org = next.affiliatedOrg.trim();
    if (org !== (r.affiliatedOrg ?? '')) out.affiliatedOrg = org === '' ? null : org;
    if (next.level != null && next.level !== r.level) out.suggestedLevel = next.level;
    if (manage) {
        const tags = listOf(next.tags, /,/);
        if (next.tags !== openedTags(r) && !sameList(tags, r.tags)) out.tags = tags;
        const evidence = listOf(next.evidence, /\s+/);
        if (next.evidence !== openedEvidence(r) && !sameList(evidence, r.evidenceUrls)) out.evidenceUrls = evidence;
    }
    return Object.keys(out).length === 0 ? {} : { reportId: r.id, ...out };
}
