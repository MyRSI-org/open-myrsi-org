import type { HydratedOperation, OperationTextField, OperationTextLinks } from '../../../types';

/**
 * Merge the per-operation DETAIL bundle onto the row from the operations LIST bundle.
 *
 * WHY THIS IS AN ALLOWLIST AND NOT A SPREAD. The two bundles are not the same shape and
 * `listOp` is not a subset of `fullDetails`: several fields (commsPlan, and anything patched
 * in by a realtime `operation_update` via getOperationById) are FRESHER on the list row, so a
 * blind `{ ...listOp, ...fullDetails }` would stale them. Hence the named keys.
 *
 * WHY IT LIVES HERE, EXTRACTED FROM THE COMPONENT. Because the allowlist is hand-maintained,
 * FORGETTING A KEY IS SILENT — and it has already cost one feature. `shipSlots` was omitted
 * when ORBAT ship seats shipped: the server fetched the slots, the client received them in
 * fullDetails, and this merge dropped them on every render. The panel read
 * `operation.shipSlots || []`, got the `[]` that `toHydratedOperation` plants on every LIST
 * row, and rendered "No ships or seats yet." forever. Adding a ship appeared to do nothing —
 * the write succeeded, the refetch succeeded, and the result was discarded here.
 *
 * TypeScript could not see it: every key on HydratedOperation that this merge might carry is
 * optional, and `...listOp` already supplies them, so an object missing a key is still
 * structurally valid. Only a test can catch it, which is the other reason this is a pure
 * function rather than an inline useMemo body. See tests/operationDetailMerge.test.ts.
 *
 * WHEN YOU ADD A CHILD RESOURCE TO getFullOperationDetails (lib/db/ops.ts), ADD IT HERE TOO,
 * and add it to the fixture in that test. Do NOT instead add an embed to OPS_LIST_SELECT —
 * that re-creates the every-row-loads-every-child amplification the log embed was removed for
 * (see the comment at lib/db/ops.ts around OPS_LIST_SELECT).
 */
export function mergeOperationDetail(
    listOp: HydratedOperation,
    fullDetails: HydratedOperation | null,
): HydratedOperation {
    // No detail read (yet, or it failed): the row alone, which never carries the log (OPS_LIST_SELECT, the realtime by-id row
    // too). Its `[]` is no empty log: the page says the log is unavailable.
    if (!fullDetails) return { ...listOp, logUnavailable: true };
    return {
        ...listOp,
        phases: fullDetails.phases,
        scheduleEntries: fullDetails.scheduleEntries,
        tasks: fullDetails.tasks,
        commandNodes: fullDetails.commandNodes,
        boardElements: fullDetails.boardElements,
        // Read only by the detail, so its value or its absence is the truth (as seatsUnavailable below).
        boardElementsUnavailable: fullDetails.boardElementsUnavailable,
        logistics: fullDetails.logistics,
        aarEntries: fullDetails.aarEntries,
        alliedOrgs: fullDetails.alliedOrgs,
        fromPartners: fullDetails.fromPartners,
        // Child tables fetched ONLY by getFullOperationDetails. Neither OPS_LIST_SELECT nor
        // OPS_SELECT embeds them, and toHydratedOperation degrades a missing embed to `[]`
        // rather than undefined — so `listOp` always carries a real empty array here. A
        // plain assignment is therefore correct and a `?? listOp.x` fallback would be dead
        // code implying a freshness trade-off that does not exist.
        shipSlots: fullDetails.shipSlots,
        additionalLocations: fullDetails.additionalLocations,
        // MUST be merged from fullDetails: the board LIST select deliberately omits the
        // operation_log_entries embed (it was shipping every log line of all 100
        // operations on each load — see OPS_LIST_SELECT in lib/db/ops.ts), and so does the
        // realtime by-id row, so `listOp.log` is always []. Without this line the Comms
        // timeline and the Ledger's transaction list render empty. The detail is the log's
        // only source.
        log: fullDetails.log ?? [],
        logUnavailable: fullDetails.log ? undefined : true,
        // The order's and the debrief's TEXT is the detail's own. The mapper reads an empty column as
        // `undefined` (lib/db/mappers.ts `|| undefined`), so a `?? listOp.x` fallback turned a CLEARED
        // summary, ROE or note back into the list row's old words until the list re-read. The shell
        // re-reads the detail after every write (and on every operation_update), so the detail is never
        // the staler of the two here.
        roe: fullDetails.roe,
        commanderNotes: fullDetails.commanderNotes,
        // commsPlan lives on the operations table itself, and the list re-reads after every
        // updateOperationDetails, so a non-empty listOp value is at least as fresh as the detail.
        // Prefer it so newly-added rows appear without a per-op refetch. Fall back to fullDetails
        // only if listOp is empty.
        commsPlan: listOp.commsPlan?.length ? listOp.commsPlan : fullDetails.commsPlan,
        aarSummary: fullDetails.aarSummary,
        aarLessonsLearned: fullDetails.aarLessonsLearned,
        aarSubmittedAt: fullDetails.aarSubmittedAt,
        aarSubmittedBy: fullDetails.aarSubmittedBy,
        // Read ONLY by the detail (getFullOperationDetails) — the debrief of a Concluded operation (its
        // facts from the seat log, who flew, who never sat, the lock) and the RUN deputies. The list row
        // never carries either, so the detail's value (or its absence) is the truth.
        debrief: fullDetails.debrief,
        runDeputies: fullDetails.runDeputies,
        // The detail could not read the elements or the seats. The list row never carries it, and a
        // successful read leaves it absent, so the detail's value is the truth — without it the seat
        // board drew every seat Open over a failed read.
        seatsUnavailable: fullDetails.seatsUnavailable,
        // The same for the debrief's entries and the RUN deputies: without them the debrief read "nobody has
        // added anything" and the header named the commander alone over a failed read.
        aarEntriesUnavailable: fullDetails.aarEntriesUnavailable,
        runDeputiesUnavailable: fullDetails.runDeputiesUnavailable,
        // The series as the detail's projection gave it to this viewer, with the rev a series edit compares. The list row is older
        // after an edit (a series signal carries no id), and "3 of 8", the detached line and the switch read these.
        series: fullDetails.series,
        seriesSeq: fullDetails.seriesSeq,
        seriesDetachedAt: fullDetails.seriesDetachedAt,
        // The viewer's flags as the DETAIL read decided them (the deputy grant is read there).
        viewer: fullDetails.viewer ?? listOp.viewer,
        // The viewer's answer travels with the roster flag it is read beside (the intent bar reads the two as one answer): a
        // list row read before the detail would say Maybe over a detail that still has the viewer on the roster.
        myIntent: fullDetails.viewer ? fullDetails.myIntent : listOp.myIntent,
        // Everyone's answers (the Maybe and Can't counts, and for the staff the names), or that they could not be read. Only the
        // detail reads them: without these two the roster said it could not read the answers of every operation.
        intents: fullDetails.intents,
        intentsUnavailable: fullDetails.intentsUnavailable,
        // The operation's STATE is the detail's too. OperationsContext moves the list row's status
        // optimistically, and the shell follows the status: a go-live or a close the server then REFUSED
        // flipped the phase (unmounting the button that holds the refusal) and flipped it back with nothing
        // said. The shell re-reads the detail after every move it makes and on every operation_update, so
        // the phase now moves when the server's answer does. The wall's op status is a bare RPC with no
        // list re-read: its new value arrives here, not on the list row. A cleared value (a reopen clears
        // the end and the lock) is the detail's "nothing", never the list's old one.
        status: fullDetails.status ?? listOp.status,
        liveStatus: fullDetails.liveStatus,
        activeStartTime: fullDetails.activeStartTime,
        activeEndTime: fullDetails.activeEndTime,
        debriefLocksAt: fullDetails.debriefLocksAt,
        settleReadyAt: fullDetails.settleReadyAt,
        settledAt: fullDetails.settledAt,
        settledBy: fullDetails.settledBy,
        // The By-time split pairs this with activeEndTime, so both come from the same read.
        closedSpans: fullDetails.closedSpans,
        // What the split is worked out on (the kept basis of a settled op, the live one of a closed op, or the read that
        // failed). Only the detail reads it, so the detail's value or its absence is the truth: without it every closed By
        // role weight row said Unavailable and an allowance never reached the debrief's figures.
        splitBasis: fullDetails.splitBasis,
        // The split model travels with the basis it was worked out for, from the same read (as closedSpans with
        // activeEndTime). A split change re-reads the list and the detail separately: a list row's NEW model over the
        // detail's OLD basis drew confident rows of a split nobody will pay.
        payoutMode: fullDetails.payoutMode,
        // The crew's pay as the server worked it out for a narrowed reader, with the basis and the model it was worked
        // out on. Either read saying withheld keeps it withheld: a list row without it never reopens the figures.
        crewPay: fullDetails.crewPay ?? listOp.crewPay,
        // A text's segments travel with the text they draw, from the same read: the mission line and the
        // situation are the list row's (above), the rules of engagement and the debrief the detail's.
        ...pairedTextLinks(listOp, fullDetails),
    };
}

function pairedTextLinks(listOp: HydratedOperation, fullDetails: HydratedOperation): Pick<HydratedOperation, 'textLinks' | 'textLinksUnavailable'> {
    const textLinks: OperationTextLinks = {};
    const take = (field: OperationTextField, from: HydratedOperation) => {
        const segments = from.textLinks?.[field];
        if (segments) textLinks[field] = segments;
    };
    take('description', listOp);
    take('situation', listOp);
    take('roe', fullDetails);
    take('aarSummary', fullDetails);
    const unavailable = listOp.textLinksUnavailable === true || fullDetails.textLinksUnavailable === true;
    return {
        textLinks: Object.keys(textLinks).length > 0 ? textLinks : undefined,
        textLinksUnavailable: unavailable ? true : undefined,
    };
}

/**
 * The keys `mergeOperationDetail` is responsible for carrying over from the detail bundle.
 * Exported so the test can assert the merge actually carries each one, rather than scanning
 * the source for their names — a grep-the-source test would pass on a merge that listed the
 * key and then dropped it, which is close to the bug this exists to prevent.
 */
export const DETAIL_MERGED_KEYS = [
    'phases', 'scheduleEntries', 'tasks', 'commandNodes', 'boardElements', 'boardElementsUnavailable', 'logistics',
    'aarEntries', 'alliedOrgs', 'fromPartners', 'shipSlots', 'additionalLocations', 'log', 'roe',
    'commanderNotes', 'commsPlan', 'aarSummary', 'aarLessonsLearned', 'aarSubmittedAt',
    'aarSubmittedBy', 'debrief', 'runDeputies', 'seatsUnavailable', 'aarEntriesUnavailable', 'runDeputiesUnavailable', 'viewer', 'myIntent', 'intents', 'intentsUnavailable',
    'status', 'liveStatus', 'activeStartTime', 'activeEndTime', 'debriefLocksAt', 'settleReadyAt', 'settledAt', 'settledBy',
    'closedSpans', 'splitBasis', 'payoutMode', 'series', 'seriesSeq', 'seriesDetachedAt',
] as const;
