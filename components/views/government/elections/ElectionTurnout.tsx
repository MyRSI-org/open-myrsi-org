import React, { useState } from 'react';
import apiService from '../../../../services/apiService';
import { ActionButton, LevelBar, MonoLabel } from '../../../shared/ui';
import {
    GOV_PROJECTION_RATE_LIMITED, type GovBlock, type GovElectionCandidate, type GovElectionProjection, type GovTurnout,
} from '../../../../lib/governmentReads';
import { projectionSentence, turnoutView } from './electionRecordModel';

/**
 * The console's turnout band: turnout and the quorum line for every gov:view holder (they reveal no choice), the
 * percentage only when both counts are known (a saturated or failed count says so in words, never a guessed figure), and
 * beside it, ONLY for an officer the server says may read it (`me.mayProject`), "If it closed now" behind an explicit
 * reveal that says what reading it does: it seals the officer's own ballot. The projection is its own read, rate-bounded
 * on the server; a 429 and a 404 are said in words.
 */
export interface ElectionTurnoutProps {
    electionId: number;
    turnout: GovBlock<GovTurnout>;
    /** The record's `me.mayProject` (the server's rule; nothing here decides it). */
    mayProject: boolean;
    /** Whether the officer has voted (reading the count seals that ballot). */
    hasVoted: boolean;
    /** Whether that ballot is already sealed (they read the count before): nothing more to warn of. */
    sealed: boolean;
    candidates: readonly GovElectionCandidate[];
    thresholdPct: number | null;
    /** The projection landed (its results ride the ballot's bars) or was dropped. */
    onProjection: (p: GovElectionProjection | null) => void;
    /** After a reveal: the record is read again (the ballot is now sealed). */
    onSealed: () => void;
    /** "18:40" in the reader's zone. */
    clock: (iso: string) => string;
}

type Reveal =
    | { state: 'hidden' }
    | { state: 'reading' }
    | { state: 'shown'; projection: GovElectionProjection }
    | { state: 'refused'; words: string };

// Whoever reads the running count no longer decides the election (COUNT_SEEN,
// lib/db/government/elections.ts): the reveal says so in its words and on its button.
const PROJECTION_DECIDE_WARNING = 'Reading the running count means you can no longer close, reschedule, cancel, void or certify this election. Another electoral officer or a government administrator will have to.';
const PROJECTION_REVEAL_LABEL = 'Read it and stop deciding this election';
const PROJECTION_REVEAL_SEAL_LABEL = 'Seal my ballot, read it and stop deciding';

const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

/** A projection, landed only in its own shape (anything else is a failed read). */
function landProjection(raw: unknown, id: number): GovElectionProjection | null {
    if (!raw || typeof raw !== 'object') return null;
    const p = raw as Partial<GovElectionProjection>;
    if (p.electionId !== id || typeof p.voters !== 'number' || !Array.isArray(p.results) || !Array.isArray(p.winners) || !Array.isArray(p.runoffSeeds)) return null;
    return p as GovElectionProjection;
}

export default function ElectionTurnout({
    electionId, turnout, mayProject, hasVoted, sealed, candidates, thresholdPct, onProjection, onSealed, clock,
}: ElectionTurnoutProps) {
    const [reveal, setReveal] = useState<Reveal>({ state: 'hidden' });
    // Reading it seals a cast ballot that is not sealed yet. The server seals BEFORE it reads the ballots, so even a read
    // that failed (a 5xx, a body of the wrong shape) may have sealed it: the record is read again after EVERY attempt, so
    // Change never stays on screen for a ballot the server will refuse to change.
    const willSeal = hasVoted && !sealed;

    const read = async () => {
        setReveal({ state: 'reading' });
        let sealedNow = false;
        try {
            const p = landProjection(await apiService.getStateSubset(`gov_election_projection&id=${electionId}`), electionId);
            if (!p) {
                setReveal({ state: 'refused', words: "Couldn't read the running count. Try again." });
                return;
            }
            sealedNow = p.sealed;
            setReveal({ state: 'shown', projection: p });
            onProjection(p);
        } catch (err) {
            const status = statusOf(err);
            setReveal({
                state: 'refused',
                words: status === 429 ? GOV_PROJECTION_RATE_LIMITED
                    : status === 404 ? "The running count isn't open to you now. It shows only while the polls are open, to an electoral officer who is not standing."
                        : "Couldn't read the running count. Try again.",
            });
            onProjection(null);
        } finally {
            if (sealedNow || willSeal) onSealed();
        }
    };

    const t = turnout.state === 'ok' ? turnoutView(turnout.data) : null;

    return (
        <section aria-label="Turnout" className="grid gap-5 border-b border-line-2 px-4 py-5 sm:px-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:gap-8" data-testid="election-turnout">
            <div className="min-w-0">
                {!t && (
                    <p className="text-[13px] text-mute" data-testid="turnout-unavailable">
                        <i className="fa-solid fa-circle-exclamation mr-1.5 text-warn" aria-hidden="true" />
                        {"Couldn't check the turnout."}
                    </p>
                )}
                {t && (
                    <>
                        <p className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                            {t.percent !== null && <span className="text-[30px] font-bold leading-none tracking-[-0.02em] text-ink tabular-nums" data-testid="turnout-percent">{t.percent}</span>}
                            <MonoLabel size="sm" tone="mute" data-testid="turnout-line">{t.percent !== null ? `Turnout · ${t.line}` : 'Turnout'}</MonoLabel>
                        </p>
                        {t.percent === null && <p className="mt-2 text-[13px] text-ink-2" data-testid="turnout-unknown">{t.line}</p>}
                        {t.bar && (
                            <div className="mt-3">
                                {t.bar.marker !== null
                                    ? <LevelBar held={t.bar.held} level={t.bar.level} marker={t.bar.marker} markerLabel={t.quorumLabel ?? 'Quorum'} words="none" barClassName="w-full" />
                                    : <LevelBar share held={t.bar.held} level={t.bar.level} words="none" aria-hidden="true" data-testid="turnout-share" />}
                            </div>
                        )}
                        {t.quorum && (
                            <p className={`mt-2.5 flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] ${t.reached === true ? 'text-ok' : t.reached === false ? 'text-warn' : 'text-mute'}`} data-testid="turnout-quorum">
                                <span aria-hidden="true" className="inline-block h-3 w-[2px] rounded-full bg-risk" />
                                {t.quorum}
                            </p>
                        )}
                    </>
                )}
            </div>

            {mayProject && (
                <div className="min-w-0 md:border-l md:border-line-2 md:pl-8" data-testid="projection">
                    <MonoLabel as="h3" size="sm" tone="accent" weight="bold">If it closed now</MonoLabel>
                    {reveal.state !== 'shown' && (
                        <>
                            <p className="mt-2 text-[13px] leading-[1.5] text-ink-2" data-testid="projection-warning">
                                {willSeal
                                    ? "Reading the running count seals your own ballot. You won't be able to change your vote after."
                                    : "Voters and candidates don't see it until the polls close."}
                            </p>
                            {/* The mark bars the reader from deciding this election (COUNT_SEEN), so the reveal says so before the read. */}
                            <p className="mt-1.5 text-[13px] leading-[1.5] text-warn" data-testid="projection-decide-warning">
                                {PROJECTION_DECIDE_WARNING}
                            </p>
                            <ActionButton
                                variant="ghost"
                                size="sm"
                                className="mt-3 max-md:min-h-11"
                                loading={reveal.state === 'reading'}
                                icon={<i className="fa-solid fa-eye text-[11px]" aria-hidden="true" />}
                                onClick={() => { void read(); }}
                                data-testid="projection-reveal"
                            >
                                {willSeal ? PROJECTION_REVEAL_SEAL_LABEL : PROJECTION_REVEAL_LABEL}
                            </ActionButton>
                            {reveal.state === 'refused' && <p role="alert" className="mt-2.5 text-[12.5px] text-warn" data-testid="projection-refused">{reveal.words}</p>}
                        </>
                    )}
                    {reveal.state === 'shown' && (
                        <>
                            <p className="mt-2 text-[14px] leading-[1.5] text-ink" data-testid="projection-sentence">
                                {projectionSentence(reveal.projection, candidates, thresholdPct)}
                            </p>
                            <p className="mt-2.5 font-mono text-[10.5px] uppercase tracking-[0.08em] text-faint">
                                {`Computed from the same rules the count will use · as of ${clock(reveal.projection.asOf)}`}
                            </p>
                            <ActionButton variant="link" size="sm" className="mt-2" onClick={() => { void read(); }}>Read it again</ActionButton>
                        </>
                    )}
                </div>
            )}
        </section>
    );
}
