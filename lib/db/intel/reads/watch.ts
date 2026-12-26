// The watch board: the subjects the reader watches, each with its one word, and the officer's "needs you" column (the queue
// for intel:verify, our own advisories due for review for warrant:manage), never drawn for anyone else. A watched subject
// the reader can no longer see anything about is left off, with no count (it is a list of their own pins, not a register of
// what is withheld). For the same reason the list carries no meta: rows are left off after the read, so a cap or a count
// would speak of them. It says only whether the reader has more pins than the page read (`pinsCut`), so a cut list never
// reads as all of them, and where the next page starts, so every pin is reachable. A later page (`before`) is the reader's
// older pins alone: the officer's column is page 1's.
import { permissionSatisfied } from '../../../permissionImplications.js';
import { shownWordOf } from '../../../intelAssessment.js';
import type { IntelReader } from '../../../intelReader.js';
import { encodeKeyset, type IntelIndexRowLite, type IntelKeyset, type IntelWatchBoard } from '../../../intelReads.js';
import {
    applyTrees, clearedLegs, legSelect, log, narrowToLeg, quotedInstant, readBlockedSources, RECORDS, recordsBlockedTree, requireOrg,
    rowsOf, selectFrom, type BlockedSources,
} from './common.js';
import { countClearedAdvisories } from './advisories.js';
import { readQueueCount } from './records.js';
import { readSubjectSight, STANDING_COLS, toStoredStanding, type StandingRaw } from './subject.js';

export const WATCH_SHOWN = 25;
const VISIBILITY_SCAN = 1000;

/** Which of these subjects the reader clears a record on, proven by one gated scan per leg (the rest asked one by one). */
async function subjectsWithClearedRecords(organizationId: string, reader: IntelReader, blocked: BlockedSources, ids: readonly string[]): Promise<Set<string>> {
    const seen = new Set<string>();
    const blockedTree = recordsBlockedTree(blocked);
    for (const leg of clearedLegs(reader)) {
        const base = selectFrom('intel_reports', legSelect('subject_id', leg, RECORDS))
            .eq('organization_id', organizationId).in('subject_id', [...ids]).neq('record_kind', 'decision');
        const rows = rowsOf<{ subject_id: string | null }>(await narrowToLeg(base, leg, RECORDS, reader, blockedTree ? [blockedTree] : [])
            .order('subject_id', { ascending: true }).limit(VISIBILITY_SCAN), 'the watched subjects');
        for (const r of rows) if (r.subject_id) seen.add(r.subject_id);
    }
    return seen;
}

/** "Before this pin", newest first over (created_at, subject_id), as one logic tree (the instant quoted). */
const pinsBeforeTree = (k: IntelKeyset): string => {
    const at = quotedInstant(k.at);
    return `or(created_at.lt.${at},and(created_at.eq.${at},subject_id.lt.${k.id}))`;
};

export async function readWatchBoard(organizationId: string, reader: IntelReader, permissions: readonly string[], now: string, before: IntelKeyset | null = null): Promise<IntelWatchBoard> {
    requireOrg(organizationId, 'readWatchBoard');
    const pins = reader.id === null ? [] : rowsOf<{ subject_id: string; created_at: string }>(await applyTrees(selectFrom('intel_watch', 'subject_id, created_at')
        .eq('organization_id', organizationId)
        .eq('user_id', reader.id), before ? [pinsBeforeTree(before)] : [])
        .order('created_at', { ascending: false })
        .order('subject_id', { ascending: false })
        .limit(WATCH_SHOWN + 1), 'what you watch');
    // One more than shown is read to say whether the reader has older pins.
    const pinsCut = pins.length > WATCH_SHOWN;
    const oldest = pins[WATCH_SHOWN - 1];
    const next = pinsCut && oldest ? encodeKeyset({ at: oldest.created_at, id: oldest.subject_id }) : null;
    const ids = pins.slice(0, WATCH_SHOWN).map((p) => p.subject_id);
    const watching: IntelIndexRowLite[] = [];
    if (ids.length > 0) {
        const blocked = await readBlockedSources(organizationId);
        const proven = await subjectsWithClearedRecords(organizationId, reader, blocked, ids);
        const visible: string[] = [];
        for (const id of ids) {
            if (proven.has(id) || (await readSubjectSight(organizationId, reader, blocked, id)).listing > 0) visible.push(id);
        }
        if (visible.length > 0) {
            const [subjects, standings] = await Promise.all([
                rowsOf<{ id: string; kind: string; handle: string }>(await applyTrees(selectFrom('intel_subjects', 'id, kind, handle')
                    .eq('organization_id', organizationId).in('id', visible), []).order('id', { ascending: true }).limit(visible.length), 'the watched subjects'),
                rowsOf<StandingRaw>(await selectFrom('intel_standings', STANDING_COLS)
                    .eq('organization_id', organizationId).in('subject_id', visible).order('subject_id', { ascending: true }).limit(visible.length), 'their assessments'),
            ]);
            const byId = new Map(subjects.map((s) => [s.id, s]));
            const rows = new Map(standings.map((r) => [r.subject_id, toStoredStanding(r)]));
            for (const id of visible) {
                const s = byId.get(id);
                if (!s) continue;
                watching.push({ id: s.id, kind: s.kind === 'org' ? 'org' : 'person', handle: s.handle, word: shownWordOf(rows.get(id) ?? null, reader, now) });
            }
        }
    }

    const verifier = permissionSatisfied(permissions, 'intel:verify');
    const reviewer = permissionSatisfied(permissions, 'warrant:manage');
    let needsYou: IntelWatchBoard['needsYou'] = null;
    if (before === null && (verifier || reviewer)) {
        let reviewsDue: number | null = null;
        if (reviewer) {
            try {
                reviewsDue = await countClearedAdvisories(organizationId, reader, await readBlockedSources(organizationId), { state: 'open', reviewDueBy: now });
            } catch (err) {
                log.warn('reviews due unavailable', { organizationId, err });
            }
        }
        needsYou = { awaiting: verifier ? await readQueueCount(organizationId, reader) : null, reviewsDue };
    }
    return { watching, pinsCut, next, needsYou };
}
