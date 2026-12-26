import React, { useMemo, useState } from 'react';
import type { Rank, StructureReads, StructureUnitRow, User } from '../../../../../types';
import type { ConsoleRead } from '../shell/useConsoleRead';
import { ActionButton, Fact, MemberChip, MonoLabel, Panel, Popover, RankInsignia } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import { ReadersPanel } from './structureParts';
import SectionHead from '../../../../shared/ui/surface/SectionHead';
import {
    andList, blockingPhrases, blockUnknown, deleteCascadeSentence, grouped, moveUnderOptions, plural, siblingSet, treeParentOf,
    unitDeleteWayOut,
} from './structureModel';

/**
 * 2b's pane: one unit — who it is, the four tiles, what reads it, its members, and its delete stated before the
 * click. The keyboard path for its place in the tree: Move up, Move down and Move under, the same writes the drag
 * makes.
 *
 * Controls on other people's permissions are drawn only for those who hold them (hide, never grey): the roster link
 * for Members openers, "Move members here" for admin:user:update.
 */
export interface UnitPaneProps {
    unit: StructureUnitRow;
    units: readonly StructureUnitRow[];
    /** The boot bundle's unit (logo; the edit form's other fields). */
    logoUrl: string | null;
    /** Directory members (Clients and departed out) — names for the lead and the member strip; never counted here. */
    members: readonly User[];
    ranks: readonly Rank[];
    reads: ConsoleRead<StructureReads>;
    busy: boolean;
    onMove: (step: -1 | 1) => void;
    onMoveUnder: (parentId: number | null) => void;
    onEdit: () => void;
    onDelete: () => void;
    deleteError: string | null;
    onOpenRoster: (() => void) | null;
    onMoveMembers: (() => void) | null;
}

const MEMBERS_SHOWN = 4;

export default function UnitPane({
    unit, units, logoUrl, members, ranks, reads, busy, onMove, onMoveUnder, onEdit, onDelete, deleteError, onOpenRoster, onMoveMembers,
}: UnitPaneProps) {
    const parentId = treeParentOf(units, unit);
    const parent = parentId === null ? null : units.find((u) => u.id === parentId) ?? null;
    const { ids: siblings } = siblingSet(units, unit.id);
    const at = siblings.indexOf(unit.id);
    const [menuOpen, setMenuOpen] = useState(false);

    // The strip names who the roster carries in the unit, the lead first, then by seniority; the COUNT is the server's.
    const rankPlace = useMemo(() => new Map([...ranks].sort((a, b) => (a.sortOrder - b.sortOrder) || (a.id - b.id)).map((r, i) => [r.id, i])), [ranks]);
    const inUnit = useMemo(() => members
        .filter((m) => m.unit?.id === unit.id)
        .sort((a, b) => (Number(b.id === unit.leaderId) - Number(a.id === unit.leaderId))
            || ((rankPlace.get(a.rank?.id ?? -1) ?? 999) - (rankPlace.get(b.rank?.id ?? -1) ?? 999))
            || a.name.localeCompare(b.name)), [members, unit.id, unit.leaderId, rankPlace]);
    const shown = inUnit.slice(0, MEMBERS_SHOWN);
    const more = Math.max(0, unit.members - shown.length);
    const lead = unit.leaderId === null ? null : members.find((m) => m.id === unit.leaderId) ?? null;

    const readsData = reads.read.status === 'ok' ? reads.read.data : null;
    const posts = readsData?.readers.find((r) => r.table === 'unit_posts') ?? null;

    return (
        // RISE as the pane changes to another unit (the pane is keyed by the unit): folded under reduced motion.
        <div className="flex flex-col animate-rise" data-testid="unit-pane">
            <header className="flex flex-wrap items-start gap-x-4 gap-y-3 border-b border-line-2 px-4 py-5 md:px-6">
                <span className="flex size-12 flex-none items-center justify-center overflow-hidden rounded-[12px] border border-accent-line bg-accent-soft text-accent">
                    {logoUrl
                        ? <img src={logoUrl} alt="" className="size-full object-cover" />
                        : <i className="fa-solid fa-people-group text-[17px]" aria-hidden="true" />}
                </span>
                <div className="min-w-0 flex-1 basis-[260px]">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <h2 className="text-[20px] font-semibold leading-tight tracking-[-0.01em] text-ink">{unit.name}</h2>
                        <span className="font-mono text-[11.5px] text-faint">{`${parent ? `under ${parent.name}` : 'top level'} · order ${grouped(unit.sortOrder)}`}</span>
                    </div>
                    {unit.description && <p className="mt-1.5 max-w-[640px] text-[13.5px] leading-[1.55] text-ink-2">{unit.description}</p>}
                    <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label={`Move ${unit.name}`}>
                        {at > 0 && (
                            <ActionButton variant="ghost" size="sm" disabled={busy} onClick={() => onMove(-1)} icon={<i className="fa-solid fa-arrow-up text-[10px]" />} className="max-md:min-h-11">
                                Move up
                            </ActionButton>
                        )}
                        {at >= 0 && at < siblings.length - 1 && (
                            <ActionButton variant="ghost" size="sm" disabled={busy} onClick={() => onMove(1)} icon={<i className="fa-solid fa-arrow-down text-[10px]" />} className="max-md:min-h-11">
                                Move down
                            </ActionButton>
                        )}
                        <Popover
                            label={`Move ${unit.name} under`}
                            role="menu"
                            open={menuOpen}
                            onOpenChange={setMenuOpen}
                            placement="bottom-start"
                            className="max-h-[320px] w-64 overflow-y-auto"
                            trigger={(p) => (
                                <ActionButton variant="ghost" size="sm" disabled={busy} trailing={<i className="fa-solid fa-chevron-down text-[9px]" />} className="max-md:min-h-11" {...p}>
                                    Move under…
                                </ActionButton>
                            )}
                        >
                            <ul className="flex flex-col">
                                {[{ id: null as number | null, name: 'Top level', depth: 0 }, ...moveUnderOptions(units, unit.id).map((r) => ({ id: r.unit.id as number | null, name: r.unit.name, depth: r.depth + 1 }))].map((o) => {
                                    const current = o.id === parentId;
                                    return (
                                        <li key={o.id ?? 'top'}>
                                            <button
                                                type="button"
                                                role="menuitem"
                                                disabled={current}
                                                aria-current={current ? 'true' : undefined}
                                                onClick={() => { setMenuOpen(false); onMoveUnder(o.id); }}
                                                className={cx(
                                                    'flex w-full min-h-9 items-center gap-2 rounded-md pr-2 text-left text-[13px] max-md:min-h-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line',
                                                    current ? 'text-faint' : 'text-ink-2 hover:bg-ghost hover:text-ink',
                                                )}
                                                style={{ paddingLeft: 8 + o.depth * 14 }}
                                            >
                                                <span className="min-w-0 flex-1 truncate">{o.name}</span>
                                                {current && <span className="font-mono text-[10px] text-faint">now</span>}
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </Popover>
                    </div>
                </div>
                <ActionButton variant="ghost" size="sm" onClick={onEdit} className="max-md:min-h-11">Edit details</ActionButton>
            </header>

            <div className="flex flex-col gap-7 px-4 py-5 md:px-6">
                <div className="grid grid-cols-2 gap-3 @[900px]:grid-cols-4" data-testid="unit-tiles">
                    <Fact frame="quiet" size="md" mono label="Members" sub="posted here">{grouped(unit.members)}</Fact>
                    <Fact frame="quiet" label="Unit lead">
                        {lead
                            ? <MemberChip userId={lead.id} person={{ id: lead.id, name: lead.name }} density="inline" className="max-w-full text-[14px] font-semibold" />
                            : <span className="text-[13px] text-mute">{unit.leaderId === null ? 'Nobody yet' : 'Not on your roster'}</span>}
                    </Fact>
                    <Fact frame="quiet" size="md" mono label="Positions here" sub="bound to it">{grouped(unit.positions)}</Fact>
                    <Fact frame="quiet" size="md" mono label="Unit posts" sub={posts && posts.count !== null ? 'deleted with the unit' : reads.read.status === 'loading' ? undefined : 'couldn’t be counted'}>
                        {posts && posts.count !== null ? grouped(posts.count) : '·'}
                    </Fact>
                </div>

                <ReadersPanel reads={reads} noun="unit" label="What reads this unit" />

                <section aria-label="Members" className="flex flex-col gap-3">
                    <SectionHead
                        rule
                        title={`Members · ${grouped(unit.members)}`}
                        right={(onOpenRoster || onMoveMembers) ? (
                            <span className="flex flex-wrap items-center gap-2">
                                {onOpenRoster && <ActionButton variant="ghost" size="sm" onClick={onOpenRoster} className="max-md:min-h-11">Open in roster</ActionButton>}
                                {onMoveMembers && <ActionButton variant="ghost" size="sm" onClick={onMoveMembers} className="max-md:min-h-11">Move members here</ActionButton>}
                            </span>
                        ) : undefined}
                    />
                    {unit.members === 0 ? (
                        <p className="text-[12.5px] text-mute">Nobody is posted here.</p>
                    ) : (
                        <ul className="flex flex-wrap items-center gap-2" data-testid="unit-members">
                            {shown.map((m) => (
                                <li key={m.id} className="flex min-w-0 max-w-full items-center gap-2 rounded-full border border-line bg-panel py-1 pl-1.5 pr-3">
                                    <MemberChip userId={m.id} person={{ id: m.id, name: m.name, rank: m.rank ? { name: m.rank.name } : null }} density="inline" />
                                    {m.rank && <RankInsignia src={m.rank.iconUrl} size="xs" />}
                                    {m.rank && <span className="truncate text-[11.5px] text-faint">{m.rank.name}</span>}
                                </li>
                            ))}
                            {more > 0 && <li className="rounded-full border border-line px-3 py-1.5 text-[12px] text-mute">{`+${grouped(more)} more`}</li>}
                        </ul>
                    )}
                </section>

                <DeleteUnit unit={unit} reads={reads} busy={busy} onDelete={onDelete} error={deleteError} />
            </div>
        </div>
    );
}

/** `text` with its one `phrase` set in weight (2b's "kept but unlinked"), or as it is when the phrase is not in it. */
function emphasised(text: string, phrase: string): React.ReactNode {
    const at = text.indexOf(phrase);
    if (at < 0) return text;
    return <>{text.slice(0, at)}<strong className="font-semibold text-ink">{phrase}</strong>{text.slice(at + phrase.length)}</>;
}

/** The delete, stated before the click. */
function DeleteUnit({ unit, reads, busy, onDelete, error }: { unit: StructureUnitRow; reads: ConsoleRead<StructureReads>; busy: boolean; onDelete: () => void; error: string | null }) {
    const data = reads.read.status === 'ok' ? reads.read.data : null;
    if (reads.read.status === 'loading') return null;
    const blocked = data ? blockingPhrases(data, unit.name) : [];
    const runs = data ? deleteCascadeSentence(data) : null;

    if (blocked.length > 0) {
        return (
            <Panel tone="danger" padding="sm" data-testid="unit-delete-blocked">
                <p className="flex items-start gap-2.5 text-[12.5px] leading-[1.55] text-ink-2">
                    <i className="fa-solid fa-ban mt-[3px] text-[12px] text-risk" aria-hidden="true" />
                    <span>
                        <strong className="font-semibold text-ink">Delete is blocked</strong>
                        {` while ${andList(blocked)}. ${data ? unitDeleteWayOut(data) : 'Move them first.'} When it does run: `}
                        {emphasised(runs ?? '', 'kept but unlinked')}
                        {' Nobody leaves the org.'}
                    </span>
                </p>
                {error && <p role="alert" className="mt-2 text-[12.5px] text-risk">{error}</p>}
            </Panel>
        );
    }
    return (
        <Panel tone="default" padding="sm" data-testid="unit-delete">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                <p className="min-w-0 flex-1 basis-[300px] text-[12.5px] leading-[1.55] text-mute">
                    <MonoLabel size="xs" tone="faint" className="mr-2">Delete</MonoLabel>
                    {data
                        ? `${blockUnknown(data) ? 'Some of what could hold it couldn’t be counted. ' : ''}${runs} Nobody leaves the org.`
                        : 'What a delete would touch couldn’t be read. The delete checks again before anything goes.'}
                </p>
                <ActionButton variant="danger" size="sm" loading={busy} onClick={onDelete} className="max-md:min-h-11">{`Delete ${unit.name}`}</ActionButton>
            </div>
            {error && <p role="alert" className="mt-2 text-[12.5px] text-risk">{error}</p>}
        </Panel>
    );
}

export function UnassignedPane({ count, members, onOpenRoster }: { count: number | null; members: readonly User[]; onOpenRoster: (() => void) | null }) {
    const shown = members.filter((m) => !m.unit).slice(0, 12);
    return (
        <div className="flex flex-col gap-5 px-4 py-5 md:px-6 animate-rise" data-testid="unassigned-pane">
            <header className="flex flex-wrap items-start gap-4">
                <span className="flex size-12 flex-none items-center justify-center rounded-[12px] border border-warn/30 bg-warn/8 text-warn">
                    <i className="fa-solid fa-user-slash text-[16px]" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                    <h2 className="text-[20px] font-semibold leading-tight text-ink">Unassigned</h2>
                    <p className="mt-1.5 max-w-[640px] text-[13.5px] leading-[1.55] text-ink-2">
                        Not a real unit: the members with none. Unit announcements, unit nets and unit-scoped operations skip them until they have one.
                    </p>
                </div>
            </header>
            <section aria-label="Members with no unit" className="flex flex-col gap-3">
                <SectionHead
                    rule
                    title={count === null ? 'Members' : `Members · ${grouped(count)}`}
                    right={onOpenRoster ? <ActionButton variant="ghost" size="sm" onClick={onOpenRoster} className="max-md:min-h-11">Open in roster</ActionButton> : undefined}
                />
                {count === 0 ? (
                    <p className="text-[12.5px] text-mute">Everyone has a unit.</p>
                ) : (
                    <ul className="flex flex-wrap items-center gap-2">
                        {shown.map((m) => (
                            <li key={m.id} className="flex min-w-0 max-w-full items-center gap-2 rounded-full border border-line bg-panel py-1 pl-1.5 pr-3">
                                <MemberChip userId={m.id} person={{ id: m.id, name: m.name }} density="inline" />
                                {m.rank && <RankInsignia src={m.rank.iconUrl} size="xs" />}
                                {m.rank && <span className="truncate text-[11.5px] text-faint">{m.rank.name}</span>}
                            </li>
                        ))}
                        {count !== null && count > shown.length && <li className="rounded-full border border-line px-3 py-1.5 text-[12px] text-mute">{`+${grouped(count - shown.length)} more`}</li>}
                    </ul>
                )}
                {count !== null && count > 0 && <p className="text-[12px] text-faint">{`${plural(count, 'member has', 'members have')} no unit. Give them one from the roster.`}</p>}
            </section>
        </div>
    );
}
