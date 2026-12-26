import React, { ReactNode } from 'react';
import { Chip, MemberChip, MonoLabel } from '../../../shared/ui';
import { DISPUTED_WORD, byJudgmentWords, upheldByJudgmentWords } from '../../../../lib/justice';
import { formatUserDate, type FormatPrefs } from '../../../../lib/time';
import type { PersonnelRecord, RecordEvent } from '../../../../types';
import type { HistoryOpeners } from './HistoryStream';
import RecordSection from './RecordSection';

/** One conduct entry as the record sends it. */
export type ConductEntry = NonNullable<PersonnelRecord['conduct']>[number];

/**
 * A withdrawn entry leaves a dated line, "Conduct entry withdrawn by <officer>", no reason, in this card only (the card is
 * the member's and conduct readers' alone). The lines are the record's `conduct_withdrawn` history lines.
 */
export const CONDUCT_WITHDRAWN_WORDS = 'Conduct entry withdrawn by';

/** The record's court links could not be read (said, never an entry that silently lost its link). */
export const CONDUCT_LINKS_UNREAD = "Couldn't check which entries came from a judgment or are disputed.";


/**
 * Conduct record: never public. The server sends it only to the member themselves and to holders
 * of `user:manage:conduct_record`; for anyone else the key is absent and so is this card. HR owns
 * it, and the card says who reads it (pass [#1d] "YOU + HR ONLY").
 */
interface ConductSectionProps {
    rows: NonNullable<PersonnelRecord['conduct']>;
    prefs: FormatPrefs;
    loading: boolean;
    /** The viewer is the member: the audience line speaks to them. */
    isSelf: boolean;
    enterIndex?: number;
    /** The withdrawn entries' lines (`conduct_withdrawn`), newest first; none drawn when none. */
    withdrawn?: readonly RecordEvent[];
    /** The slot under an entry for what a later module offers on it. Empty until then. */
    entryActions?: (entry: ConductEntry) => ReactNode;
    /**
     * The court's openers, each present only where the viewer may open a Government address (the record mount's
     * `historyOpeners`). The server names a judgment or a dispute only where the viewer may read its case; without the
     * opener the words are text.
     */
    openers?: Pick<HistoryOpeners, 'judgment' | 'courtCase'>;
    /** The court links could not be read. */
    linksUnavailable?: boolean;
}

const LINK = 'font-medium text-accent underline-offset-2 hover:underline focus-visible:underline max-md:min-h-11';

/**
 * "By judgment 2026-04", "Upheld by judgment 2026-04" (a Dispute that kept the entry) and "Disputed" (while it is heard)
 * under an entry: each a link only where its opener exists.
 */
function CourtLines({ entry, openers }: { entry: ConductEntry; openers?: Pick<HistoryOpeners, 'judgment' | 'courtCase'> }) {
    const judgment = entry.judgment;
    const upheld = entry.upheld;
    const dispute = entry.disputed?.state === 'hearing' ? entry.disputed : null;
    if (!judgment && !upheld && !dispute) return null;
    const openJudgment = openers?.judgment;
    const openCase = openers?.courtCase;
    return (
        <p className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-mute" data-conduct-court={entry.id}>
            {judgment && (openJudgment
                ? <button type="button" className={LINK} onClick={() => openJudgment(judgment.id)}>{byJudgmentWords(judgment.ref)}</button>
                : <span>{byJudgmentWords(judgment.ref)}</span>)}
            {upheld && (openJudgment
                ? <button type="button" className={LINK} onClick={() => openJudgment(upheld.id)}>{upheldByJudgmentWords(upheld.ref)}</button>
                : <span>{upheldByJudgmentWords(upheld.ref)}</span>)}
            {dispute && (openCase
                ? <button type="button" className={LINK} onClick={() => openCase(dispute.caseId)} aria-label={`${DISPUTED_WORD}: case ${dispute.ref}`}><Chip size="sm" tone="warn">{DISPUTED_WORD}</Chip></button>
                : <Chip size="sm" tone="warn">{DISPUTED_WORD}</Chip>)}
        </p>
    );
}

// Microlabels (uppercased by MonoLabel), so no full stop.
export const CONDUCT_AUDIENCE_SELF = 'You and People Ops only';
export const CONDUCT_AUDIENCE_OTHER = 'The member and People Ops only';

export type ConductBodyProps = Pick<ConductSectionProps, 'rows' | 'prefs' | 'withdrawn' | 'entryActions' | 'openers' | 'linksUnavailable'>;

/** The conduct entries, their court lines and the withdrawn lines: the card's body, and the Private card's fold (w6). */
export function ConductBody({ rows, prefs, withdrawn = [], entryActions, openers, linksUnavailable = false }: ConductBodyProps) {
    const sorted = [...rows].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    return (
        <>
            {sorted.length === 0 ? (
                // A clean sheet reads as a sentence (pass [#1d]), with the OK mark beside it.
                <p className="flex items-center gap-2.5 text-[13px] text-ink-2">
                    <i aria-hidden="true" className="fa-solid fa-circle-check text-ok text-[14px]" />
                    <span>Nothing on record.</span>
                </p>
            ) : (
                <ul className="divide-y divide-line-2">
                    {sorted.map((c) => (
                        <li key={c.id} className="py-2.5 first:pt-0 last:pb-0 grid grid-cols-[auto_1fr] gap-x-3 min-w-0">
                            <div className="flex flex-col gap-1">
                                <MonoLabel size="sm" tone="ink" weight="semibold">{c.type}</MonoLabel>
                                <span className="font-mono text-[11px] text-faint tabular-nums">{formatUserDate(c.createdAt, prefs)}</span>
                            </div>
                            <div className="min-w-0">
                                <p className="text-[13px] text-ink-2 wrap-break-word">{c.reason}</p>
                                {c.enteredBy && <p className="mt-0.5 text-[11.5px] text-mute">by <MemberChip person={c.enteredBy} density="inline" /></p>}
                                <CourtLines entry={c} openers={openers} />
                                {entryActions && <div className="mt-1.5 empty:hidden" data-conduct-entry-slot={c.id}>{entryActions(c)}</div>}
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {linksUnavailable && sorted.length > 0 && <p role="status" className="mt-3 text-[12px] text-warn" data-testid="conduct-links-unread">{CONDUCT_LINKS_UNREAD}</p>}
            {withdrawn.length > 0 && (
                <ul className="mt-3 flex flex-col gap-1.5 border-t border-line-2 pt-3" data-testid="conduct-withdrawn">
                    {withdrawn.map((e) => (
                        <li key={e.id} className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-mute min-w-0">
                            <i aria-hidden="true" className="fa-solid fa-rotate-left text-[10px] text-faint" />
                            <span>{CONDUCT_WITHDRAWN_WORDS}</span>
                            {e.by ? <MemberChip person={e.by} density="inline" /> : <span>an officer</span>}
                            <span className="font-mono text-[11px] text-faint tabular-nums">{`· ${formatUserDate(e.at, prefs)}`}</span>
                        </li>
                    ))}
                </ul>
            )}
        </>
    );
}

export default function ConductSection({ rows, prefs, loading, isSelf, enterIndex, withdrawn = [], entryActions, openers, linksUnavailable = false }: ConductSectionProps) {
    return (
        <RecordSection
            id="record-conduct"
            title="Conduct record"
            owner="hr"
            audience={isSelf ? CONDUCT_AUDIENCE_SELF : CONDUCT_AUDIENCE_OTHER}
            count={rows.length}
            state={loading ? 'loading' : 'ok'}
            enterIndex={enterIndex}
        >
            <ConductBody rows={rows} prefs={prefs} withdrawn={withdrawn} entryActions={entryActions} openers={openers} linksUnavailable={linksUnavailable} />
        </RecordSection>
    );
}
