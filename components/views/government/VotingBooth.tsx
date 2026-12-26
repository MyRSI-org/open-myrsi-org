import React, { useMemo, useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import { ActionButton, CheckCards, ChoiceCard, MonoLabel, RankedBallot } from '../../shared/ui';
import { ElectionType } from '../../../types';
import type { GovElectionCandidate } from '../../../lib/governmentReads';
import { requestInboxRefresh } from '../../../lib/inboxRefresh';
import { VOTING_CLOSED_MESSAGE } from './electionView';
import { SECRECY_LINE, ballotRule, FORMER_MEMBER, timeLeftWords } from './elections/electionRecordModel';

/**
 * The booth, phone first: who is standing, what they said, and a ballot to cast. Every method the count runs: one
 * choice (simple majority, plurality, proportional), every one approved (approval), or a ranking, first choice on top
 * (preferential, through the kit's RankedBallot; a candidate may be left unranked).
 *
 * The ballot is BLANK every time it opens, a change of vote included (the app never shows anyone their own past choice),
 * and it lives only while the booth is open: a cast clears it before the page hears of the cast, and nothing of it is
 * kept anywhere else. The secrecy line is the honest one. The server clears the voter's owed vote quietly, so this tab
 * reads its own inbox again (lib/inboxRefresh.ts).
 */
export interface VotingBoothProps {
    electionId: number;
    electionType: string;
    /** The office the seat is in, as its name ("Treasurer"). */
    officeName: string;
    seats: number;
    /** The standing candidates. */
    candidates: readonly GovElectionCandidate[];
    /** When the polls close (ISO), for the days-left word; null with no close set. */
    votingEnd: string | null;
    nowMs: number;
    /** A change of a cast ballot: the booth says so and offers to keep the earlier one. */
    changing?: boolean;
    /** Cast (the server took it). The ballot is already cleared. */
    onCast: () => void;
    /** Keep the earlier ballot (changing only). */
    onKeep?: () => void;
    /** The server said the polls have closed. */
    onPollsClosed?: () => void;
}

const statementOf = (c: GovElectionCandidate) => (c.statement && c.statement.trim() !== ''
    ? <span className="font-serif text-[15.5px] leading-[1.45] text-ink-2">{`"${c.statement}"`}</span>
    : <span className="text-[12.5px] text-faint">No statement given</span>);


const VotingBooth: React.FC<VotingBoothProps> = ({
    electionId, electionType, officeName, seats, candidates, votingEnd, nowMs, changing = false, onCast, onKeep, onPollsClosed,
}) => {
    const { rpcAction } = useData();
    const [single, setSingle] = useState<string | null>(null);
    const [approved, setApproved] = useState<string[]>([]);
    const [ranked, setRanked] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const ranking = electionType === ElectionType.Preferential;
    const approval = electionType === ElectionType.Approval;
    const byKey = useMemo(() => new Map(candidates.map((c) => [String(c.id), c])), [candidates]);
    const name = (c: GovElectionCandidate | undefined) => (c?.person?.name ? c.person.name : FORMER_MEMBER);
    const left = timeLeftWords(votingEnd, nowMs);

    const selections = (): Array<{ candidateId: number; rankOrder?: number }> => {
        if (ranking) return ranked.map((k, i) => ({ candidateId: Number(k), rankOrder: i + 1 }));
        if (approval) return approved.map((k) => ({ candidateId: Number(k) }));
        return single ? [{ candidateId: Number(single) }] : [];
    };
    const ready = selections().length > 0;

    const clear = () => { setSingle(null); setApproved([]); setRanked([]); };

    const cast = async () => {
        const chosen = selections();
        if (chosen.length === 0) {
            setError(ranking ? 'Rank at least one candidate.' : approval ? 'Pick at least one candidate.' : 'Pick a candidate.');
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await rpcAction('gov:cast_election_vote', { electionId, selections: chosen });
            // Nothing of the ballot outlives the cast.
            clear();
            requestInboxRefresh();
            onCast();
        } catch (err) {
            const message = err instanceof Error && err.message ? err.message : 'Your vote was not recorded. Try again.';
            setError(message);
            if (message === VOTING_CLOSED_MESSAGE) onPollsClosed?.();
        } finally {
            setBusy(false);
        }
    };

    const unranked = candidates.filter((c) => !ranked.includes(String(c.id)));

    return (
        <section aria-labelledby={`booth-${electionId}`} className="sf-enter overflow-hidden rounded-xl border border-line bg-panel" data-testid="booth">
            <header className="flex items-center justify-between gap-3 border-b border-line-2 px-4 py-3 sm:px-5">
                <span className="flex items-center gap-2.5">
                    <i className="fa-solid fa-check-to-slot text-[13px] text-accent" aria-hidden="true" />
                    <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id={`booth-${electionId}`}>{changing ? 'Change your vote' : 'Cast your vote'}</MonoLabel>
                </span>
                {left && <MonoLabel size="sm" tone="warn" data-testid="booth-left">{left}</MonoLabel>}
            </header>
            <div className="flex flex-col gap-4 px-4 py-4 sm:px-5">
                <div>
                    <p className="text-[17px] font-semibold text-ink">{officeName}</p>
                    <p className="mt-1 text-[12.5px] text-mute" data-testid="booth-rule">{ballotRule(electionType, seats)}</p>
                    {changing && <p className="mt-1.5 text-[12.5px] text-ink-2" data-testid="booth-blank">This is a new, blank ballot. Your earlier vote stands until you cast this one.</p>}
                </div>

                {!ranking && !approval && (
                    <ChoiceCard
                        name={`ballot-${electionId}`}
                        legend="Choose a candidate"
                        hideLegend
                        columns={1}
                        value={single}
                        onChange={(v) => { setSingle(v); setError(null); }}
                        options={candidates.map((c) => ({ value: String(c.id), title: name(c), sentence: statementOf(c) }))}
                    />
                )}

                {approval && (
                    <CheckCards
                        name={`ballot-${electionId}`}
                        legend="Pick everyone you approve of"
                        hideLegend
                        columns={1}
                        value={approved}
                        onToggle={(v) => { setApproved((a) => (a.includes(v) ? a.filter((x) => x !== v) : [...a, v])); setError(null); }}
                        options={candidates.map((c) => ({ value: String(c.id), title: name(c), sentence: statementOf(c) }))}
                    />
                )}

                {ranking && (
                    <div className="flex flex-col gap-3">
                        {ranked.length > 0 && (
                            <RankedBallot
                                label="Your ranking"
                                choices={ranked.map((k) => ({ key: k, name: name(byKey.get(k)), statement: byKey.get(k)?.statement ?? null }))}
                                onReorder={setRanked}
                                onRemove={(k) => setRanked((r) => r.filter((x) => x !== k))}
                                readOnly={busy}
                            />
                        )}
                        {unranked.length > 0 && (
                            <div className="flex flex-col gap-2" data-testid="booth-unranked">
                                <MonoLabel size="xs" tone="faint">{ranked.length === 0 ? 'Add your first choice' : 'Not ranked'}</MonoLabel>
                                <ul className="flex flex-col gap-2">
                                    {unranked.map((c) => (
                                        <li key={c.id} className="flex items-center gap-3 rounded-[11px] border border-line bg-panel-2 px-3 py-2.5">
                                            <span className="min-w-0 flex-1">
                                                <span className="block text-[14px] font-semibold text-ink">{name(c)}</span>
                                                <span className="mt-0.5 block">{statementOf(c)}</span>
                                            </span>
                                            <ActionButton
                                                variant="ghost"
                                                size="sm"
                                                className="max-md:min-h-11"
                                                disabled={busy}
                                                aria-label={`Rank ${name(c)}`}
                                                onClick={() => { setRanked((r) => [...r, String(c.id)]); setError(null); }}
                                            >
                                                Rank
                                            </ActionButton>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </div>
                )}

                <p className="flex items-start gap-2 border-t border-line-2 pt-3.5 text-[12.5px] leading-[1.5] text-mute" data-testid="booth-secrecy">
                    <i className="fa-solid fa-landmark mt-[3px] text-[11px] text-faint" aria-hidden="true" />
                    <span>{SECRECY_LINE}</span>
                </p>

                {error && (
                    <p role="alert" className="flex items-start gap-1.5 text-[12.5px] text-risk" data-testid="booth-error">
                        <i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />
                        <span>{error}</span>
                    </p>
                )}

                <div className="flex flex-col gap-2 sm:flex-row-reverse">
                    <ActionButton className="w-full sm:flex-1 max-md:min-h-11" loading={busy} disabled={!ready} onClick={() => { void cast(); }} data-testid="booth-cast">
                        Cast it
                    </ActionButton>
                    {changing && onKeep && (
                        <ActionButton variant="ghost" className="w-full sm:w-auto max-md:min-h-11" disabled={busy} onClick={() => { clear(); onKeep(); }}>
                            Keep my vote
                        </ActionButton>
                    )}
                </div>
            </div>
        </section>
    );
};

export default VotingBooth;
