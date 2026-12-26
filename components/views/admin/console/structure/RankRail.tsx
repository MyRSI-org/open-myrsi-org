import React, { useState } from 'react';
import { useHoldsInput } from '../../../../shared/ui/surface/heldInput';
import type { StructureRankRow, StructureReads } from '../../../../../types';
import type { ConsoleRead } from '../shell/useConsoleRead';
import { imageAddressRefusal } from '../../../../../lib/imageUrl';
import { RANK_ABBREVIATION_MAX, RANK_NAME_MAX } from '../../../../../lib/structure/requirements';
import { ActionButton, Field, ImageField, MonoLabel, Panel, RankInsignia, TextInput } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import { SKELETON_DELAY_MS } from '../../../../shared/ui/surface/useShownAfter';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import { ReadersPanel } from './structureParts';
import { andList, blockingPhrases, blockUnknown, grouped, ordinal, plural, refusalWords } from './structureModel';

/**
 * 2c's rail: the rank open on the ladder. Its place (seniority, holders, the rank below), the keyboard path for that
 * place, what reads it, its words, and its delete stated before the click ("Blocked. 14 members hold Lieutenant." with
 * the way out beside it).
 *
 * The same content is the 390 sheet (RanksPage opens it in the kit Modal, a bottom sheet on a phone).
 */
export interface RankEdits {
    name?: string;
    abbreviation?: string | null;
    iconUrl?: string | null;
}

export interface RankRailProps {
    rank: StructureRankRow;
    ladder: readonly StructureRankRow[];
    reads: ConsoleRead<StructureReads>;
    busy: boolean;
    onMove: (step: -1 | 1) => void;
    onSave: (edits: RankEdits) => Promise<void>;
    onDelete: () => void;
    deleteError: string | null;
    onOpenRoster: (() => void) | null;
}

export default function RankRail({ rank, ladder, reads, busy, onMove, onSave, onDelete, deleteError, onOpenRoster }: RankRailProps) {
    const at = ladder.findIndex((r) => r.id === rank.id);
    const below = at >= 0 && at < ladder.length - 1 ? ladder[at + 1] : null;
    // A field shows the rank as the server has it until it is typed in (null = untouched): another admin's rename or short
    // name lands here while the rail is open, and a save sends only what was typed here — never a stale copy over theirs.
    const [nameDraft, setNameDraft] = useState<string | null>(null);
    const [shortDraft, setShortDraft] = useState<string | null>(null);
    const [iconDraft, setIconDraft] = useState<{ value: string | null } | null>(null);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const name = nameDraft ?? rank.name;
    const short = shortDraft ?? (rank.abbreviation ?? '');
    const icon = iconDraft ? iconDraft.value : rank.iconUrl;

    const edits: RankEdits = {};
    if (nameDraft !== null && nameDraft.trim() !== rank.name) edits.name = nameDraft.trim();
    if (shortDraft !== null && (shortDraft.trim() || null) !== (rank.abbreviation ?? null)) edits.abbreviation = shortDraft.trim() || null;
    if (iconDraft && (iconDraft.value ?? null) !== (rank.iconUrl ?? null)) edits.iconUrl = iconDraft.value;
    const dirty = Object.keys(edits).length > 0;
    useHoldsInput(dirty && !saving);
    const discard = () => { setNameDraft(null); setShortDraft(null); setIconDraft(null); setSaveError(null); };

    const save = async () => {
        if (name.trim() === '') { setSaveError('A rank needs a name.'); return; }
        const refused = imageAddressRefusal(edits.iconUrl);
        if (refused !== null) { setSaveError(refused); return; }
        setSaving(true);
        setSaveError(null);
        try {
            await onSave(edits);
            // Saved: the fields follow the server again.
            discard();
        } catch (err) {
            setSaveError(refusalWords(err, 'The rank was not saved. Try again.'));
        } finally {
            setSaving(false);
        }
    };

    const data = reads.read.status === 'ok' ? reads.read.data : null;
    const blocked = data ? blockingPhrases(data, rank.name) : rank.holders > 0 || rank.advises > 0
        ? [rank.holders > 0 ? `${plural(rank.holders, 'member holds', 'members hold')} ${rank.name}` : null,
            rank.advises > 0 ? `${plural(rank.advises, 'position names', 'positions name')} it as the minimum` : null].filter((x): x is string => x !== null)
        : [];

    return (
        // RISE as the rail changes to another rank (keyed by the rank): folded under reduced motion.
        <div className="flex flex-col animate-rise" data-testid="rank-rail">
            <section className="border-b border-line-2 px-5 py-5" aria-label="Selected rank">
                <MonoLabel as="div" size="xs" tone="accent" weight="semibold" data-rail-head="">Selected rank</MonoLabel>
                <div className="mt-3 flex items-center gap-3" data-rail-head="">
                    <span className="flex h-[52px] w-[68px] flex-none items-center justify-center rounded-[10px] border border-accent-line bg-accent-soft text-accent" data-rail-insignia="">
                        <RankInsignia src={rank.iconUrl} size="lg" fallback={<i className="fa-solid fa-award text-[18px]" />} />
                    </span>
                    <h2 className="min-w-0 truncate text-[18px] font-semibold text-ink">{rank.name}</h2>
                    {rank.abbreviation && <span className="flex-none rounded-[5px] border border-line px-1.5 py-0.5 font-mono text-[10.5px] text-mute">{rank.abbreviation}</span>}
                </div>
                <dl className="mt-4 grid grid-cols-[104px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[12.5px]">
                    <dt className="text-faint">Seniority</dt>
                    <dd className="text-ink">{at >= 0 ? `${ordinal(at + 1)} of ${grouped(ladder.length)}` : '·'}</dd>
                    <dt className="text-faint">Holders</dt>
                    <dd className="text-ink">{plural(rank.holders, 'member', 'members')}</dd>
                    <dt className="text-faint">Next down</dt>
                    <dd className="text-ink">{below ? <>{below.name}<span className="text-faint"> · from the order</span></> : <span className="text-mute">None · bottom of the ladder</span>}</dd>
                </dl>
                <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label={`Move ${rank.name}`}>
                    {at > 0 && (
                        <ActionButton variant="ghost" size="sm" disabled={busy} onClick={() => onMove(-1)} icon={<i className="fa-solid fa-arrow-up text-[10px]" />} className="max-md:min-h-11">Move up</ActionButton>
                    )}
                    {at >= 0 && at < ladder.length - 1 && (
                        <ActionButton variant="ghost" size="sm" disabled={busy} onClick={() => onMove(1)} icon={<i className="fa-solid fa-arrow-down text-[10px]" />} className="max-md:min-h-11">Move down</ActionButton>
                    )}
                </div>
            </section>

            <div className="border-b border-line-2 px-5 py-5">
                <ReadersPanel reads={reads} noun="rank" label="What reads this rank" compact />
            </div>

            <section className="border-b border-line-2 px-5 py-5" aria-label="Edit">
                <MonoLabel as="h3" size="xs" tone="accent" weight="semibold">Edit</MonoLabel>
                <form className="mt-3 flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
                    {/* 2c draws one Name row; the short name rides beside it rather than adding a row. */}
                    <div className="grid grid-cols-[minmax(0,1fr)_112px] items-start gap-3">
                        <Field label="Name">
                            <TextInput value={name} onChange={(e) => setNameDraft(e.target.value)} maxLength={RANK_NAME_MAX} autoComplete="off" />
                        </Field>
                        <Field label="Short name" hint={`Up to ${RANK_ABBREVIATION_MAX} characters.`}>
                            <TextInput value={short} onChange={(e) => setShortDraft(e.target.value)} maxLength={RANK_ABBREVIATION_MAX} placeholder="Lt Cdr" autoComplete="off" />
                        </Field>
                    </div>
                    <ImageField label="Insignia image" feature="rank" preview="square" fit="contain" value={icon} onChange={(value) => setIconDraft({ value })} />
                    {saveError && <p role="alert" className="text-[12.5px] text-risk">{saveError}</p>}
                    {dirty && (
                        <div className="flex flex-wrap gap-2">
                            <ActionButton type="submit" size="sm" loading={saving} className="max-md:min-h-11">Save rank</ActionButton>
                            <ActionButton variant="ghost" size="sm" onClick={discard} className="max-md:min-h-11">Discard</ActionButton>
                        </div>
                    )}
                </form>
            </section>

            <section className="px-5 py-5" aria-label="Delete">
                <MonoLabel as="h3" size="xs" tone="risk" weight="semibold">Delete</MonoLabel>
                {blocked.length > 0 ? (
                    <Panel tone="danger" padding="sm" className="mt-3" data-testid="rank-delete-blocked">
                        <p className="text-[12.5px] leading-[1.55] text-ink-2">
                            <strong className="font-semibold text-ink">Blocked.</strong>{` ${capitalised(andList(blocked))}. Move them to another rank first.`}
                        </p>
                        {/* No Delete while it is blocked (hide, never grey): the words above say why and the way out. */}
                        {onOpenRoster && rank.holders > 0 && (
                            <div className="mt-3 flex flex-wrap gap-2">
                                <ActionButton variant="ghost" size="sm" onClick={onOpenRoster} className="max-md:min-h-11">{`Move ${grouped(rank.holders)} ${rank.holders === 1 ? 'holder' : 'holders'} in the roster`}</ActionButton>
                            </div>
                        )}
                        {deleteError && <p role="alert" className="mt-2 text-[12.5px] text-risk">{deleteError}</p>}
                    </Panel>
                ) : reads.read.status === 'loading' ? (
                    // Until the readers land nothing is claimed either way (a Discord role may still map to it).
                    <ConsoleSkeleton rows={2} label="Checking what holds it" delay={SKELETON_DELAY_MS} className="mt-3" />
                ) : (
                    <div className={cx('mt-3 flex flex-col gap-3')} data-testid="rank-delete">
                        <p className="text-[12.5px] leading-[1.55] text-mute">
                            {data === null
                                // The readers could not be read, so "nothing names it" is not known — never claimed.
                                ? 'What could hold it couldn’t be read. The delete checks again.'
                                : blockUnknown(data)
                                    ? 'Part of what could hold it couldn’t be counted. The delete checks again.'
                                    : `Nobody holds ${rank.name} and nothing names it. Past record lines keep its name.`}
                        </p>
                        <div>
                            <ActionButton variant="danger" size="sm" loading={busy} onClick={onDelete} className="max-md:min-h-11">{`Delete ${rank.name}`}</ActionButton>
                        </div>
                        {deleteError && <p role="alert" className="text-[12.5px] text-risk">{deleteError}</p>}
                    </div>
                )}
            </section>
        </div>
    );
}

const capitalised = (s: string): string => (s ? `${s.charAt(0).toUpperCase()}${s.slice(1)}` : s);
