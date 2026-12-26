import React from 'react';
import { MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import type { GovElectionRecord } from '../../../../lib/governmentReads';
import { FORMER_MEMBER, countSentence, countTests, firstCountDrawn, rankedCandidates, type TestVerdict } from './electionRecordModel';

/**
 * The count: the verdict in one sentence, the tests in the order the count ran them (each toned by its verdict and
 * carrying its numbers), then the first count, ONE row per candidate: the name, the winner marked, what they said, the
 * votes and the share, a plain bar. Public to every gov:view holder once the count has landed. Results APPEAR: no bar
 * grows and no number counts up (1o, "an election result animating like a game show is the fastest way to make a serious
 * institution look unserious").
 *
 * `between` sits after the tests and before the first count: on a phone the certification (and the runoff) go there, so
 * the verdict and the officer's one act are not under the whole count.
 */
// The rule that fired is info (1h's blue), never the org's accent: in an amber org it would read as a test not met.
const ROW: Readonly<Record<TestVerdict, { frame: string; glyph: string; tone: 'ok' | 'warn' | 'info' | 'mute' }>> = {
    passed: { frame: 'border-ok/25 bg-ok/5', glyph: 'fa-check', tone: 'ok' },
    not_met: { frame: 'border-warn/40 bg-warn/7', glyph: 'fa-xmark', tone: 'warn' },
    fired: { frame: 'border-info/30 bg-info/5', glyph: 'fa-rotate-right', tone: 'info' },
    unknown: { frame: 'border-line bg-panel-2', glyph: 'fa-circle-question', tone: 'mute' },
};
const GLYPH_TONE: Readonly<Record<'ok' | 'warn' | 'info' | 'mute', string>> = { ok: 'text-ok', warn: 'text-warn', info: 'text-info', mute: 'text-mute' };
const pct = (n: number): string => `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
const grouped = (n: number): string => n.toLocaleString('en-GB');

export default function ElectionCount({ record, between }: { record: GovElectionRecord; between?: React.ReactNode }) {
    const tests = countTests(record);
    const sentence = countSentence(record);
    const cands = record.candidates.state === 'ok' ? rankedCandidates(record.candidates.data) : null;
    const ballots = record.turnout?.state === 'ok' ? record.turnout.data.voters : null;
    const status = record.election.status;
    const winnerStands = status === 'Counted' || status === 'Concluded';
    return (
        <section aria-labelledby={`count-${record.election.id}`} className="flex flex-col gap-4 border-b border-line-2 px-4 py-5 sm:px-5" data-testid="election-count">
            <h3 id={`count-${record.election.id}`} className="sr-only">The count</h3>
            {sentence && (
                <p className="text-[17px] font-semibold leading-[1.4] tracking-[-0.01em] text-ink sm:text-[19px]" data-testid="count-sentence">
                    {sentence}
                </p>
            )}
            <div className="flex flex-col gap-2">
                {/* Faint on purpose: a sub-head inside the count's card, under its accent header (the card-header rule). */}
                <MonoLabel as="h4" size="sm" tone="faint" weight="bold">The tests, in order</MonoLabel>
                <ol className="flex flex-col gap-2">
                    {tests.map((t) => {
                        const look = ROW[t.verdict];
                        return (
                            <li key={t.key} data-verdict={t.verdict} data-testid={`count-test-${t.key}`} className={cx('grid grid-cols-[18px_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 rounded-[11px] border px-3.5 py-3 sm:grid-cols-[18px_minmax(0,1.3fr)_minmax(0,1fr)_auto] sm:items-center', look.frame)}>
                                <i className={cx('fa-solid mt-0.5 text-[12px] sm:mt-0', look.glyph, GLYPH_TONE[look.tone])} aria-hidden="true" />
                                <span className="text-[13.5px] font-semibold text-ink">{t.label}</span>
                                <MonoLabel size="xs" tone={look.tone === 'mute' ? 'mute' : look.tone} className="col-start-2 sm:col-start-auto break-words normal-case tracking-[0.04em]">{t.figures}</MonoLabel>
                                <MonoLabel size="xs" tone={look.tone === 'mute' ? 'mute' : look.tone} weight="bold" className="col-start-3 row-start-1 sm:col-start-auto sm:row-start-auto">{t.word}</MonoLabel>
                            </li>
                        );
                    })}
                </ol>
            </div>

            {between}

            {cands && firstCountDrawn(record) && (
                <div className="flex flex-col gap-1.5" data-testid="first-count">
                    {/* Faint on purpose: a sub-head inside the count's card, under its accent header (the card-header rule). */}
                    <MonoLabel as="h4" size="xs" tone="faint" weight="bold">{ballots !== null ? `First count · ${grouped(ballots)} ballot${ballots === 1 ? '' : 's'}` : 'First count'}</MonoLabel>
                    <ul className="flex flex-col">
                        {cands.map((c, i) => {
                            const share = typeof c.percent === 'number' ? c.percent : null;
                            const votes = typeof c.votes === 'number' ? c.votes : null;
                            const won = winnerStands && c.isWinner === true;
                            const top = i === 0;
                            const figure = share === null ? 'Not counted' : votes === null ? pct(share) : `${grouped(votes)} · ${pct(share)}`;
                            return (
                                <li
                                    key={c.id}
                                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 border-t border-line-2 py-2.5 first:border-t-0 sm:grid-cols-[minmax(0,1fr)_7.5rem_minmax(0,34%)]"
                                    data-testid="count-bar"
                                    data-winner={won || undefined}
                                >
                                    <div className="min-w-0">
                                        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                            <span className={cx('break-words text-[14px]', top || won ? 'font-semibold text-ink' : 'text-ink-2')}>{c.person?.name || FORMER_MEMBER}</span>
                                            {won && (
                                                <span className="inline-flex items-center gap-1 font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-ok" data-testid="count-winner">
                                                    <i className="fa-solid fa-award text-[10px]" aria-hidden="true" />
                                                    {status === 'Concluded' ? 'Elected' : 'Won the count'}
                                                </span>
                                            )}
                                        </p>
                                        {c.statement && <p className="mt-0.5 font-serif text-[14px] leading-[1.4] text-ink-2">{`"${c.statement}"`}</p>}
                                    </div>
                                    <span className={cx('text-right font-mono text-[13px] font-semibold tabular-nums', share === null ? 'text-mute' : 'text-ink')} data-testid="count-figure">{figure}</span>
                                    {/* Below sm the bar runs under the name across the whole row, so a long name is never cut. */}
                                    <span aria-hidden="true" className="relative col-span-2 block h-1.5 overflow-hidden rounded-full bg-well sm:col-span-1">
                                        {share !== null && share > 0 && <span className={cx('absolute inset-y-0 left-0 rounded-full', won || top ? 'bg-accent' : 'bg-mute')} style={{ width: `${Math.min(100, share)}%` }} />}
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                </div>
            )}
        </section>
    );
}
