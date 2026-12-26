import React, { ReactNode } from 'react';
import type { HydratedOperation } from '../../../../types';
import { MemberChip, MonoLabel, PageBar, StatusChip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { opCode } from '../../../../lib/operations/lanes';
import { typeIconOf } from '../centre/centreModel';
import type { StatusLine } from './shellModel';
import { seriesMarkOf, titleOf } from './shellModel';
import { SERIES_WORDS } from '../../../../lib/opSeries';
import CouldntLoad from '../CouldntLoad';
import { ICON_BUTTON, OP_FOCUS as FOCUS } from './iconButton';

/**
 * The operation's header: the kit PageBar's crumbs (Operations, the way back, › the name), then the name as its author wrote it (the page's one h1, at the record title's
 * size), its code, the status line, the facts, the commander and the RUN deputies as people, the ONE command control (Publish / Go live / Close / Reopen) for those who
 * move the status, and for the staff only the order's pen (before go-live) and the gear. On a phone it is the name, the status and the control (the facts are the
 * Situation tab's; the people are the Command tab's).
 */
export default function OpHeader({ operation, status, facts, control, more, onBack, onEditDetails, onAdminister }: {
    operation: HydratedOperation;
    status: StatusLine;
    facts: string[];
    /** The command control, when the viewer may move the status. */
    control?: ReactNode;
    /** The More menu, when the viewer has anything in it. */
    more?: ReactNode;
    onBack: () => void;
    onEditDetails?: () => void;
    onAdminister?: () => void;
}) {
    const deputies = operation.runDeputies ?? [];
    // Deputies the detail could not read are said, never the commander alone ("Commander" would say there are none).
    const deputiesUnread = operation.runDeputiesUnavailable === true;
    // Before the detail lands the list row carries no deputies at all: not known, so the head never says "Commander" alone.
    const commandWord = deputies.length > 0 || deputiesUnread ? 'Commanders' : Array.isArray(operation.runDeputies) ? 'Commander' : 'Command';
    const seriesMark = seriesMarkOf(operation);
    return (
        <div className="shrink-0 bg-chrome" data-testid="op-header">
            <PageBar icon="fa-sitemap" crumbs={[{ label: 'Operations', onClick: onBack }, { label: titleOf(operation.name) }]} heading={false} data-testid="op-bar" />
            <div className="flex flex-wrap items-start gap-x-3 gap-y-2.5 px-4 pt-4 @min-[40rem]:gap-x-4 @min-[40rem]:px-6 @min-[40rem]:pt-5">
                <span className="hidden @min-[30rem]:grid size-10 shrink-0 place-items-center rounded-[11px] border border-accent-line bg-accent-soft" aria-hidden="true">
                    <i className={cx('fa-solid text-[15px] text-accent', typeIconOf(operation.type))} />
                </span>
                <div className="min-w-0 flex-1 basis-[180px] @min-[40rem]:basis-[340px]">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 min-w-0">
                        <span className="flex min-w-0 items-center gap-1.5">
                            <h1 className="min-w-0 truncate text-[24px] sm:text-[26px] font-bold leading-tight tracking-[-0.01em] text-ink" data-testid="op-title">{titleOf(operation.name)}</h1>
                            {onEditDetails && (
                                <button type="button" onClick={onEditDetails} aria-label="Edit the name, time and place" title="Edit the name, time and place"
                                    className={cx('size-7 shrink-0 grid place-items-center rounded-md text-dim hover:text-ink hover:bg-ghost', FOCUS)}>
                                    <i className="fa-solid fa-pen-to-square text-[12px]" aria-hidden="true" />
                                </button>
                            )}
                        </span>
                        <span className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint @max-[40rem]:hidden">{opCode(operation.id)}</span>
                        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1" data-testid="op-status-line">
                            <StatusChip word={status.word} size="sm" dot={status.word === 'Live'} live={status.word === 'Live'} />
                            {status.rest && <span className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-mute">{status.rest}</span>}
                            {seriesMark && (
                                <span className="inline-flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-[0.1em] text-mute" data-testid="op-series-mark">
                                    <i className="fa-solid fa-repeat text-[9px]" aria-hidden="true" />{seriesMark}
                                </span>
                            )}
                        </span>
                    </div>
                    {operation.series && operation.seriesDetachedAt && (
                        <p className="mt-1.5 flex items-center gap-1.5 text-[12px] leading-snug text-mute" data-testid="op-detached">
                            <i className="fa-solid fa-link-slash text-[10px] text-dim" aria-hidden="true" />{SERIES_WORDS.detached}
                        </p>
                    )}
                    {facts.length > 0 && (
                        <p className="mt-2 font-mono text-[10.5px] uppercase leading-relaxed tracking-[0.08em] text-dim break-words @max-[40rem]:hidden" data-testid="op-facts">{facts.join(' · ')}</p>
                    )}
                </div>
                <div className="flex min-w-0 max-w-full flex-wrap items-start justify-end gap-2.5 @max-[40rem]:order-last @max-[40rem]:basis-full @max-[40rem]:justify-start">
                    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-[11px] border border-line bg-panel px-3 py-2 @max-[40rem]:hidden" data-testid="op-commanders">
                        <MonoLabel size="xs" tone="faint" className="tracking-[0.14em]">{commandWord}</MonoLabel>
                        {operation.owner && (
                            <MemberChip userId={operation.ownerId} person={{ id: operation.ownerId, name: operation.owner.name, avatarUrl: operation.owner.avatarUrl }} density="inline" />
                        )}
                        {deputiesUnread ? (
                            <CouldntLoad what="the deputies" operationId={operation.id} data-testid="op-deputies-unavailable" />
                        ) : deputies.map((d) => (
                            <MemberChip key={d.userId} userId={d.userId} person={{ id: d.userId, name: d.name, avatarUrl: d.avatarUrl }} density="inline" mark="Deputy" />
                        ))}
                    </div>
                    {control}
                </div>
                {more}
                {onAdminister && (
                    <button type="button" onClick={onAdminister} aria-label="Administer" title="Administer" className={ICON_BUTTON} data-testid="op-gear" data-op-home="administer">
                        <i className="fa-solid fa-gear text-[13px]" aria-hidden="true" />
                    </button>
                )}
            </div>
        </div>
    );
}
