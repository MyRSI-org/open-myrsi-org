import React, { use, useState } from 'react';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import SubjectChip from '../../../shared/ui/surface/SubjectChip';
import Popover from '../../../shared/ui/surface/Popover';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import { WikiReaderEnvContext } from './wikiReaderEnv';
import { WIKI_LINK_KIND_ICONS, removedWords, wikiLinkShapeOf, withheldWords } from './wikiReaderModel';

/**
 * Links in prose. The body arrives projected for its reader (lib/db/wikiLinks.ts), so a chip draws only what the server sent:
 * a live page as text in the accent, a person through MemberChip, a subject through SubjectChip, every other kind one link
 * chip; a target the reader may not read the uniform "Wiki page · not available to you" (its kind word the only difference, no
 * title, id or nid on it) with its explainer and the door to ask for clearance, the door drawn only for a member who may file
 * it; removed in words; a red link dashed with a plus, its Write it only for `wiki:add_page`. A live or withheld chip carries
 * the capture marking. No hover previews. No editor code here: an operation, an event and a member's record draw this chip too
 * (WikiText.tsx), so the two node views that need tiptap live in wikiNodeViews.tsx.
 */

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const CHIP = 'inline-flex items-center gap-1.5 rounded-[5px] border px-[7px] py-px align-baseline text-[12px] leading-[1.5] not-italic no-underline';
const plainClick = (e: React.MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/** The one redaction: every withheld chip of a kind is the same node, whatever it points at. */
function WithheldChip({ kind }: { kind: string }) {
    const { requestClearance } = use(WikiReaderEnvContext);
    const [open, setOpen] = useState(false);
    const words = withheldWords(kind);
    return (
        <Popover
            label={words}
            open={open}
            onOpenChange={setOpen}
            className="w-64"
            trigger={(p) => (
                <button
                    {...p}
                    type="button"
                    data-wiki-chip="withheld"
                    data-capture="classified"
                    className={`${CHIP} ${FOCUS} cursor-pointer border-dashed border-line-strong bg-ground font-medium text-dim hover:text-ink-2`}
                >
                    <i className="fa-solid fa-lock text-[8px]" aria-hidden="true" />
                    {words}
                </button>
            )}
        >
            <div className="flex flex-col gap-2.5 p-1" data-wiki-redaction="">
                <p className="m-0 text-[12.5px] leading-snug text-ink">{"You don't have access to this record."}</p>
                {requestClearance && (
                    <ActionButton
                        variant="ghost"
                        size="sm"
                        className="self-start max-md:min-h-11"
                        icon={<i className="fa-solid fa-user-shield" aria-hidden="true" />}
                        onClick={() => { setOpen(false); requestClearance(); }}
                    >
                        Request clearance
                    </ActionButton>
                )}
            </div>
        </Popover>
    );
}

/** One live link of a kind with no chip of its own: its glyph, its title and its quiet fact. */
function KindChip({ kind, id, title, meta }: { kind: string; id: string; title: string; meta: string | null }) {
    const { openUnit, openHull } = use(WikiReaderEnvContext);
    const n = Number(id);
    const open = !Number.isInteger(n) ? null
        : kind === 'unit' && openUnit ? () => openUnit(n)
            : kind === 'hull' && openHull ? () => openHull(n)
                : null;
    const inner = (
        <>
            <i className={`fa-solid ${WIKI_LINK_KIND_ICONS[kind] ?? 'fa-link'} text-[9px] text-accent`} aria-hidden="true" />
            <span>{title}</span>
            {meta && <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-dim">{meta}</span>}
        </>
    );
    const cls = `${CHIP} border-line bg-panel font-medium text-ink`;
    return open
        ? <button type="button" data-wiki-chip="live" data-capture="classified" className={`${cls} ${FOCUS} hover:border-line-strong`} onClick={open}>{inner}</button>
        : <span data-wiki-chip="live" data-capture="classified" className={cls}>{inner}</span>;
}

export function WikiLinkChip({ attrs }: { attrs: Record<string, unknown> | null | undefined }) {
    const { openPage, pageHref, writePage } = use(WikiReaderEnvContext);
    const s = wikiLinkShapeOf(attrs);
    if (s.shape === 'withheld') return <WithheldChip kind={s.kind} />;
    if (s.shape === 'removed') return <span data-wiki-chip="removed" className="italic text-faint">{removedWords(s.kind)}</span>;
    if (s.shape === 'red') {
        const red = 'border-b border-dashed border-risk/60 text-risk';
        const label = s.label;
        return writePage
            ? (
                <button type="button" data-wiki-chip="red" className={`${red} ${FOCUS} inline-flex items-baseline gap-1 align-baseline`} aria-label={`Create page: ${label}`} onClick={() => writePage(label)}>
                    {label}<i className="fa-solid fa-plus text-[8px]" aria-hidden="true" />
                </button>
            )
            : <span data-wiki-chip="red" className={red}>{label}</span>;
    }
    if (s.kind === 'page') {
        const cls = `border-b border-accent-line text-accent no-underline hover:border-accent ${FOCUS}`;
        if (!openPage) return <span data-wiki-chip="live" data-capture="classified" className={cls}>{s.title}</span>;
        const id = s.id;
        return (
            <a
                href={pageHref ? pageHref(id) : `?view=wiki&page=${encodeURIComponent(id)}`}
                data-wiki-chip="live"
                data-capture="classified"
                className={cls}
                onClick={(e) => { if (plainClick(e)) { e.preventDefault(); openPage(id); } }}
            >
                {s.title}
            </a>
        );
    }
    if (s.kind === 'member' && Number.isInteger(Number(s.id))) {
        return <span data-wiki-chip="live" data-capture="classified" className="inline-flex align-baseline"><MemberChip userId={Number(s.id)} density="inline" /></span>;
    }
    if (s.kind === 'subject') {
        return (
            <span data-wiki-chip="live" data-capture="classified" className="inline-flex align-baseline">
                <SubjectChip subject={{ id: s.id, handle: s.title, kind: s.meta === 'org' ? 'org' : 'person' }} density="inline" />
            </span>
        );
    }
    return <KindChip kind={s.kind} id={s.id} title={s.title} meta={s.meta} />;
}
