// The CSV of each Records band, through the shared writer that defuses formulas (lib/csv.ts csvDocument: every cell
// through csvCell, no opt-out). No per-member rate column: a member appears only as a name on the band that lists them,
// never beside an attendance or pass rate. Pure; both programs compile it.
import { csvDocument } from './csv.js';
import type { AcademyRecords } from './academyReads.js';

type Ok<B> = B extends { state: 'ok'; data: infer D } ? D : never;

/** Band 1: each certificate and its live holders of the members. */
export function holdersCsv(band: Ok<AcademyRecords['holders']>): string {
    return csvDocument(['Certificate', 'Holders', 'Of members'], band.rows.map((r) => [r.certificate.name, r.holders, band.of]));
}

/** Band 1: one page of who lacks a certificate. */
export function lackingCsv(band: Ok<NonNullable<AcademyRecords['lacking']>>, certificateName: string): string {
    return csvDocument(['Certificate', 'Member', 'Meets the course', 'Holds a position that asks for it'], band.rows.map((r) => [
        certificateName, r.member.name, r.meets ? `${r.meets.met} of ${r.meets.of}` : '', r.asksPosition ? 'Yes' : 'No',
    ]));
}

/** Band 1: the pages read of who holds a certificate, with when and by whom (v15's Certification Holders). */
export function holdingCsv(rows: ReadonlyArray<NonNullable<Ok<NonNullable<AcademyRecords['holding']>>>['rows'][number]>, certificateName: string): string {
    return csvDocument(['Certificate', 'Member', 'Awarded', 'Awarded by'], rows.map((r) => [
        certificateName, r.member.name, r.awardedAt ?? '', r.awardedBy?.name ?? '',
    ]));
}

/** Band 2: each certificate with a refresh interval. */
export function currencyCsv(band: Ok<AcademyRecords['currency']>): string {
    return csvDocument(['Certificate', 'Refresh (months)', 'Holders', 'Due within 90 days', 'Lapsed', 'Earliest due'], band.map((r) => [
        r.certificate.name, r.refreshMonths, r.holders, r.dueSoon, r.lapsed, r.earliestDue ?? '',
    ]));
}

/** Band 2: one page of a certificate's holders by due date. */
export function dueCsv(band: Ok<NonNullable<AcademyRecords['due']>>, certificateName: string): string {
    return csvDocument(['Certificate', 'Member', 'Awarded', 'Reviewed', 'Due', 'Lapsed'], band.rows.map((r) => [
        certificateName, r.member.name, r.awardedAt, r.reviewedAt ?? '', r.dueAt, r.lapsed ? 'Yes' : 'No',
    ]));
}

/** Band 3: is the Academy working (the org's counts, never a member's). */
export function workingCsv(band: Ok<AcademyRecords['working']>): string {
    return csvDocument(['Measure', 'Value'], [
        ['Signed off in the last 90 days', band.completedLast90],
        ['Signed off in the 90 days before', band.completedPrior90],
        ['Finished every lesson, not signed off', band.finishedNotSignedOff],
        ['Oldest of those finished', band.finishedOldestAt ?? ''],
        ['Learners marked on finished runs (90 days)', band.showMarked],
        ['Of those, present or late', band.showPresentOrLate],
        ['Published courses with no run in 90 days', band.quietCourses],
    ]);
}
