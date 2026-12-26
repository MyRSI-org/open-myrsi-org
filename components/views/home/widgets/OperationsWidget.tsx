import React, { useMemo } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useOperationsRead } from '../../../../hooks/useOperationsRead';
import { OperationStatus, PhaseStatus, RSVPStatus, type HydratedOperation } from '../../../../types';
import { ActionButton, MemberAvatar, MemberPeek, SkeletonRows, StatusChip } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { WidgetEmpty, WidgetUnread } from '../widgetKit';
import type { HomeWidgetBodyProps } from '../widgetRegistry';
import { capRows, spanWord } from './rowHelpers';

/**
 * LIVE OPERATIONS (design 1a): the Active and Scheduled operations the viewer can see. The
 * visibility filter is the old OperationsPanel's, verbatim — special ops, the owner and
 * `operations:manage` see everything; otherwise the op's clearance level and every one of its
 * limiting markers must be met. Active first, then the newest.
 *
 * The pulse is the kit's and reserved for the word Live, so the chip is the word only) · the
 * name over a mono line `TYPE · LOCATION · PHASE n OF m` (the current phase when the op carries
 * phases; else `STARTS IN 2H 40M` for a scheduled op) · the crew as three stacked 24px avatars
 * and `+N` · for an Active op the elapsed clock (mono, ok, from the page's `now`; it reads to
 * the minute because the page ticks every 30 s) · for a Scheduled op the viewer has not
 * answered, `RSVP →`; an answer is a choice, not a click, so it OPENS the operation.
 *
 * None is "none scheduled or running" only once the list has landed; a read that failed says so, with Try again.
 */

const parse = (iso: string | null | undefined): number => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(t) ? t : 0;
};

const AVATAR = 'size-6 rounded-full shrink-0 border-2 border-panel bg-well';
const MAX_AVATARS = 3;

function Crew({ op }: { op: HydratedOperation }) {
    const crew = (op.participants ?? []).filter((p) => !p.timeLeft);
    if (crew.length === 0) return null;
    const shown = crew.slice(0, MAX_AVATARS);
    const more = crew.length - shown.length;
    return (
        <span className="flex items-center shrink-0" aria-label={`${crew.length} on the crew`} data-testid="op-crew">
            {/* Each face peeks as the roster's chip does (somebody the roster does not carry: the face alone). */}
            {shown.map((p, i) => (
                <MemberPeek key={p.userId} userId={p.userId} className={i > 0 ? '-ml-[7px]' : undefined}>
                    <MemberAvatar
                        person={{ name: p.user?.name ?? '', avatarUrl: p.user?.avatarUrl }}
                        size={24}
                        className="border-2 border-panel"
                    />
                </MemberPeek>
            ))}
            {more > 0 && <span aria-hidden className={`${AVATAR} -ml-[7px] font-mono text-faint text-[8.5px] leading-5 text-center`}>+{more}</span>}
        </span>
    );
}

/** `PHASE n OF m` when the op carries phases and one is current; null otherwise. */
function phaseWord(op: HydratedOperation): string | null {
    const phases = op.phases ?? [];
    if (phases.length === 0) return null;
    const sorted = [...phases].sort((a, b) => a.sortOrder - b.sortOrder);
    const i = sorted.findIndex((p) => p.status === PhaseStatus.Active);
    if (i < 0) return null;
    return `PHASE ${i + 1} OF ${sorted.length}`;
}

export default function OperationsWidget({ now }: HomeWidgetBodyProps) {
    const { currentUser, hasPermission } = useAuth();
    const { operations } = useOperations();
    const read = useOperationsRead({ ask: true });
    const { viewOperationDetails } = useNavActions();
    const me = currentUser?.id ?? null;

    const userLevel = currentUser?.clearanceLevel?.level || 0;
    const userMarkers = useMemo(
        () => new Set((currentUser?.limitingMarkers ?? []).map((m) => m.id)),
        [currentUser],
    );

    const visible = useMemo<HydratedOperation[]>(() => operations
        .filter((op) => {
            if (op.status !== OperationStatus.Active && op.status !== OperationStatus.Scheduled) return false;
            if (op.isSpecial || op.ownerId === currentUser?.id || hasPermission('operations:manage')) return true;
            if ((op.clearanceLevel || 0) > userLevel) return false;
            if (op.limitingMarkers && op.limitingMarkers.length > 0) {
                return op.limitingMarkers.every((m) => userMarkers.has(m.id));
            }
            return true;
        })
        .sort((a, b) => {
            const aActive = a.status === OperationStatus.Active ? 0 : 1;
            const bActive = b.status === OperationStatus.Active ? 0 : 1;
            if (aActive !== bActive) return aActive - bActive;
            return parse(b.createdAt) - parse(a.createdAt);
        }),
    [operations, currentUser, userLevel, userMarkers, hasPermission]);

    const { shown, total } = capRows(visible);

    // A refresh that fails keeps the list on hand; with nothing on hand, the read is what is said.
    if (total === 0 && read.state === 'unavailable') return <WidgetUnread words="Operations couldn't be read." onRetry={read.retry} />;
    if (total === 0 && read.state === 'loading') return <SkeletonRows rows={3} bar="h-9" label="Reading operations" delay={SKELETON_DELAY_MS} className="px-[17px] py-4" />;
    if (total === 0) return <WidgetEmpty>No operation is scheduled or running.</WidgetEmpty>;

    return (
        <div className="flex flex-col">
            {read.state === 'unavailable' && <WidgetUnread words="Couldn't refresh." onRetry={read.retry} />}
            {shown.map((op) => {
                const active = op.status === OperationStatus.Active;
                const where = op.locationText || op.location?.name || null;
                const phase = phaseWord(op);
                const start = parse(op.scheduledStart);
                const when = phase
                    ? phase
                    : active
                        ? null
                        : start > 0
                            ? (start > now ? `STARTS IN ${spanWord(start - now)}` : `START PASSED ${spanWord(now - start)} AGO`)
                            : 'NOT YET SCHEDULED';
                const meta = [op.type ? String(op.type).toUpperCase() : null, where ? where.toUpperCase() : null, when].filter(Boolean).join(' · ');
                const started = parse(op.activeStartTime);
                const mine = (op.participants ?? []).find((p) => p.userId === me && !p.timeLeft);
                const unanswered = !active && (!mine || !mine.rsvpStatus || mine.rsvpStatus === RSVPStatus.Pending);
                return (
                    <div key={op.id} data-testid="widget-row" className="flex items-center gap-[13px] px-[17px] py-[14px] border-b border-line-2 last:border-b-0">
                        <StatusChip word={op.status} size="sm" className="shrink-0" />
                        <button
                            type="button"
                            onClick={() => viewOperationDetails(op)}
                            className="flex-1 min-w-0 text-left rounded-md hover:bg-panel-2 transition-colors motion-reduce:transition-none"
                            data-testid="op-open"
                        >
                            <span className="block text-[13px] font-semibold leading-[1.3] text-ink truncate">{op.name}</span>
                            {meta && <span className="block mt-2 font-mono text-[10.5px] leading-[1.4] text-mute truncate">{meta}</span>}
                        </button>
                        <Crew op={op} />
                        {active && started > 0 && (
                            <span className="font-mono text-[12px] leading-none text-ok shrink-0 tabular-nums" data-testid="op-clock" aria-label="Elapsed">{spanWord(Math.max(0, now - started))}</span>
                        )}
                        {unanswered && (
                            <ActionButton variant="ghost" size="sm" onClick={() => viewOperationDetails(op)} className="font-mono uppercase tracking-[0.12em] shrink-0">
                                RSVP →
                            </ActionButton>
                        )}
                    </div>
                );
            })}
        </div>
    );
}
