import React from 'react';
import { ActionButton, EmptyNote, MemberChip, MonoLabel, Panel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import type { IntelAdvisoryRow, IntelIndexFigures } from '../../../../lib/intelReads';
import IntelSubjectChip from '../IntelSubjectChip';
import { SEVERITY_TONE, SEVERITY_WORD, markingOf, type IndexFilter, type LevelName } from '../intelScreensModel';
import { IntelSkeleton, IntelUnavailable } from '../intelStates';
import { useIntelTime } from '../useIntelTime';
import { grouped, reviewOverdue, type WaitingLine } from './hubModel';

/**
 * The hub's quieter panels (the situation room, x6): the advisories in force beside the bulletins, This week from the
 * Index's own figures (the header's read), and the one line about owed work an officer gets. Each card carries one accent,
 * its header; figures are mono; a read that failed says so and draws no number.
 */
const TONE_TEXT: Readonly<Record<'risk' | 'warn' | 'info', string>> = { risk: 'text-risk', warn: 'text-warn', info: 'text-info' };
const UNDER_WATCH: IndexFilter['words'] = ['hostile', 'caution', 'watch'];

/**
 * The board's cards are equal in a row: a card fills its column to the row's height, and its body is a column, so the
 * part under its head can take what is left (an empty card's note sits in the middle of it, never a void).
 */
export const HUB_CARD_FILL = 'flex flex-1 flex-col *:flex *:flex-1 *:flex-col';

/** An answered empty in a card: the kit's quiet line, in the middle of what is left of the card when its row stretches it. */
export function HubEmpty({ words, testId }: { words: React.ReactNode; testId: string }) {
    return (
        <div className="my-auto px-4 py-2 md:px-5">
            <EmptyNote density="line" words={words} data-testid={testId} />
        </div>
    );
}

/** A card's head: its name in the accent, the facts beside it quiet, its link at the end. */
export function HubHead({ id, title, facts, level = 'h3', children }: { id: string; title: string; facts?: React.ReactNode; level?: 'h3' | 'h4'; children?: React.ReactNode }) {
    return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-2.5 pt-3.5 md:px-5">
            <MonoLabel as={level} id={id} size="sm" weight="semibold" tone="accent">{title}</MonoLabel>
            {facts != null && <span className="text-[12px] text-mute tabular-nums">{facts}</span>}
            {children != null && <span className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1">{children}</span>}
        </div>
    );
}

export interface AdvisoriesRead { status: 'loading' | 'ready' | 'error'; rows: IntelAdvisoryRow[] | null; count: number | null; retry: () => void }

export function AdvisoriesInForce({ read, shown, now, levels, onAll, reviewsDue, onReviewsDue, onOpenSubject }: {
    read: AdvisoriesRead;
    shown: readonly IntelAdvisoryRow[];
    now: number;
    levels: readonly LevelName[];
    onAll: (() => void) | null;
    /**
     * warrant:manage: how many are past their review date (the board's count on that permission); 'uncounted' when the
     * server could not count them, said in words; null (not this reader's) draws nothing.
     */
    reviewsDue: number | 'uncounted' | null;
    onReviewsDue: (() => void) | null;
    onOpenSubject: (id: string) => void;
}) {
    const { when } = useIntelTime();
    const facts = read.count !== null && read.status === 'ready' ? `${grouped(read.count)} open` : null;
    return (
        <Panel as="section" padding="none" aria-labelledby="hub-advisories" data-hub-advisories="" className={HUB_CARD_FILL}>
            <HubHead id="hub-advisories" title="Advisories in force" facts={facts} level="h4">
                {reviewsDue === 'uncounted' && (
                    <span className="text-[12px] text-mute" data-testid="hub-reviews-uncounted">Reviews due could not be counted</span>
                )}
                {typeof reviewsDue === 'number' && reviewsDue > 0 && onReviewsDue && (
                    <ActionButton variant="link" size="sm" onClick={onReviewsDue} data-testid="hub-reviews-due">{`${grouped(reviewsDue)} due for review`}</ActionButton>
                )}
                {onAll && read.status === 'ready' && (read.rows?.length ?? 0) > 0 && (
                    <ActionButton variant="link" size="sm" onClick={onAll}>All advisories</ActionButton>
                )}
            </HubHead>
            <div className="flex flex-1 flex-col border-t border-line-2">
                {read.status === 'loading' && !read.rows && <IntelSkeleton rows={2} label="Loading the advisories" className="p-3" />}
                {/* A failed read says so beside the rows it still holds, never leaving them as the current list. */}
                {read.status === 'error' && <IntelUnavailable what="the advisories" onRetry={read.retry} className="px-4 py-3 md:px-5" testId="hub-advisories-unavailable" />}
                {read.rows && read.status !== 'error' && shown.length === 0 && (
                    <HubEmpty words="No advisory you can read is open." testId="hub-advisories-none" />
                )}
                {shown.length > 0 && (
                    <ul className="divide-y divide-line-2" aria-label="Open advisories">
                        {shown.map((a) => {
                            const who = a.foreign ? (a.sourceLabel ? `From ${a.sourceLabel}` : 'From a partner') : null;
                            return (
                                <li key={a.id} className="flex flex-col gap-1 px-4 py-3 md:px-5" data-hub-advisory={a.id}>
                                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                                        <span className={cx('text-[12px] font-semibold', TONE_TEXT[SEVERITY_TONE[a.severity]])}>{SEVERITY_WORD[a.severity]}</span>
                                        {a.subject
                                            ? <IntelSubjectChip subject={{ id: a.subject.id, handle: a.subject.handle, kind: a.subject.kind }} density="inline" onOpen={onOpenSubject} />
                                            : <span className="text-[13px] font-semibold text-ink">{a.handle}</span>}
                                        <MonoLabel size="xs" tone="faint" className="ml-auto">{markingOf(a.level, a.markers, levels)}</MonoLabel>
                                    </div>
                                    <p className="line-clamp-2 text-[13px] leading-snug text-ink-2">{a.instruction ?? a.reason}</p>
                                    <p className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-mute">
                                        {who ?? (a.issuedBy ? <MemberChip person={{ id: a.issuedBy.id, name: a.issuedBy.name, avatarUrl: a.issuedBy.avatarUrl }} density="inline" /> : null)}
                                        <span>{`${who || a.issuedBy ? '· ' : ''}issued ${when(a.createdAt)}`}</span>
                                        {a.reviewDueAt && <span className={reviewOverdue(a, now) ? 'text-warn' : undefined}>{`· review ${when(a.reviewDueAt)}`}</span>}
                                    </p>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </div>
        </Panel>
    );
}

export interface FiguresRead { status: 'loading' | 'ready' | 'error'; figures: IntelIndexFigures | null }

/** This week, from the Index's own figures (the header's read): no figure is drawn that the read did not answer. */
export function ThisWeek({ read, onIndex, onPlaces }: {
    read: FiguresRead;
    onIndex: (narrow: Partial<IndexFilter>) => void;
    onPlaces: (() => void) | null;
}) {
    const f = read.status === 'ready' ? read.figures : null;
    const rows: Array<{ key: string; label: string; dot: string; value: string; sub?: string; narrow: Partial<IndexFilter> }> = f ? [
        { key: 'hostile', label: 'Hostile', dot: 'bg-risk', value: grouped(f.hostile), narrow: { words: ['hostile'] } },
        { key: 'watch', label: 'Under watch', dot: 'bg-warn', value: grouped(f.underWatch), sub: `of ${grouped(f.total)}`, narrow: { words: UNDER_WATCH } },
        { key: 'stale', label: 'Going stale', dot: 'bg-info', value: grouped(f.goingStale), narrow: { decaying: true } },
    ] : [];
    // Only who filed (never "By 0 members").
    const by = f ? [
        f.filedWeekMembers > 0 ? `${grouped(f.filedWeekMembers)} ${f.filedWeekMembers === 1 ? 'member' : 'members'}` : null,
        f.filedWeekSources > 0 ? `${grouped(f.filedWeekSources)} partner ${f.filedWeekSources === 1 ? 'source' : 'sources'}` : null,
    ].filter(Boolean).join(' · ') : '';
    return (
        <Panel as="section" padding="none" aria-labelledby="hub-week" data-hub-week="" className={HUB_CARD_FILL}>
            <HubHead id="hub-week" title="This week" />
            <div className="flex-1 border-t border-line-2">
                {read.status === 'loading' && <IntelSkeleton rows={3} label="Loading this week's figures" className="p-3" />}
                {read.status !== 'loading' && !f && (
                    <p className="px-4 py-3 text-[12.5px] text-mute md:px-5" data-testid="hub-week-unavailable">This week's figures could not be read.</p>
                )}
                {f && (
                    <>
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-4 py-3.5 md:px-5">
                            <span className="font-mono text-[26px] font-semibold leading-none text-ink tabular-nums" data-hub-filed="">{grouped(f.filedWeek)}</span>
                            {' '}<span className="text-[13px] text-mute">{f.filedWeek === 1 ? 'record filed' : 'records filed'}</span>
                            {f.filedWeek > 0 && by !== '' && <span className="basis-full text-[12px] text-mute">{`By ${by}`}</span>}
                        </div>
                        <ul className="divide-y divide-line-2 border-t border-line-2">
                            {rows.map((r) => (
                                <li key={r.key}>
                                    <button type="button" onClick={() => onIndex(r.narrow)} className="flex min-h-11 w-full items-center gap-2.5 px-4 py-2 text-left transition-colors duration-150 hover:bg-ghost md:px-5" data-hub-figure={r.key}>
                                        <span aria-hidden="true" className={cx('size-1.5 flex-none rounded-full', r.dot)} />
                                        <span className="flex-1 text-[13px] text-ink-2">{r.label}</span>
                                        <span className="font-mono text-[13px] font-semibold text-ink tabular-nums">{r.value}</span>
                                        {r.sub && <span className="text-[12px] text-mute tabular-nums">{r.sub}</span>}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </>
                )}
            </div>
            {onPlaces && (
                <div className="border-t border-line-2 px-4 py-2 md:px-5">
                    <ActionButton variant="link" size="sm" onClick={onPlaces} data-testid="hub-by-place">Where it's busiest, by place</ActionButton>
                </div>
            )}
        </Panel>
    );
}

/** The one line about owed work: an officer's waiting reports, linking to the Review queue. */
export function WaitingNote({ line, onQueue }: { line: WaitingLine; onQueue: () => void }) {
    return (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-mute" data-testid="hub-waiting">
            {line.kind === 'count'
                ? <><span className="font-mono font-semibold text-ink tabular-nums">{grouped(line.n)}</span>{' '}<span>{line.n === 1 ? 'report waits for an officer.' : 'reports wait for an officer.'}</span></>
                : <span>The reports waiting for an officer could not be counted.</span>}
            <ActionButton variant="link" size="sm" onClick={onQueue}>Review queue</ActionButton>
        </p>
    );
}
