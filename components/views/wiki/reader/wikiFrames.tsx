import React, { ReactNode } from 'react';
import type { WikiFact, WikiPage, WikiPageDetail } from '../../../../types';
import type { WikiTemplate } from '../../../../lib/wiki/vocab';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import Chip, { type ChipTone } from '../../../shared/ui/surface/Chip';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import { DOCTRINE_STATUS_WORDS, WIKI_FRAME_BADGE, isClassifiedPage, keyedFacts, readingMinutesOf } from './wikiReaderModel';

/**
 * The five frames. A template decides only what sits above the one body: plain is today's layout exactly (the v15 page's
 * header, its classification bands and its body); doctrine a cover with the Doctrine, status and classification chips,
 * title, summary and At a glance; lore a full-bleed cover, a portrait infobox and the serif body with a drop cap, and no
 * out-of-date tap; reference no cover, "Checked … by" with Mark as checked for editors and its tables' filter and Copy;
 * onboarding its reading time and, leading the column, its path (1j: `lead`, WikiPathPanel). The body is the same node in
 * all five (WikiReaderPage). A classified page's stamp carries the capture marking.
 */

const capture = (classified: boolean) => (classified ? { 'data-capture': 'classified' } : {});

// ---- plain: today's exact layout ---------------------------------------------------

/** A level's hue: the two highest sealed, the middle restricted, the lowest a caution of its own, none open. */
const levelTone = (level: number): 'risk' | 'alert' | 'warn' | 'ok' => (level >= 3 ? 'risk' : level === 2 ? 'alert' : level === 1 ? 'warn' : 'ok');
const BAND: Record<ReturnType<typeof levelTone>, string> = {
    risk: 'border-risk/50 text-risk',
    alert: 'border-alert/40 text-alert',
    warn: 'border-warn/40 text-warn',
    ok: 'border-ok/40 text-ok',
};

export interface PlainFrameProps {
    page: WikiPage;
    lastEditorId: number | null;
    date: (iso: string) => string;
    classificationName: string;
    markerCodes: string;
    actions: ReactNode;
    deleteError: string | null;
    body: ReactNode;
}

export function ClassificationBand({ page, classificationName, markerCodes }: Pick<PlainFrameProps, 'page' | 'classificationName' | 'markerCodes'>) {
    return (
        <div data-wiki-band="" {...capture(true)} className={`${BAND[levelTone(page.classificationLevel)]} border-y px-3 py-1 text-center font-mono text-[9.5px] font-semibold uppercase tracking-[0.2em]`}>
            {classificationName}{markerCodes ? ` // ${markerCodes}` : ''}
        </div>
    );
}

export function PlainFrame({ page, lastEditorId, date, classificationName, markerCodes, actions, deleteError, body }: PlainFrameProps) {
    return (
        <article className="space-y-4" data-wiki-frame="plain">
            <header className="flex flex-col md:flex-row md:items-end md:justify-between gap-3 pb-4 border-b border-line-2">
                <div className="flex-1 min-w-0">
                    <h1 className="wk-title text-[24px] sm:text-[26px] font-bold leading-tight tracking-[-0.01em] text-ink">{page.title}</h1>
                    <div className="flex items-center gap-3 mt-2 text-xs text-mute flex-wrap">
                        {lastEditorId !== null && (
                            <MemberChip userId={lastEditorId} density="inline" />
                        )}
                        {page.updatedAt && (
                            <span className="font-mono">{date(page.updatedAt)}</span>
                        )}
                        {page.classificationLevel > 0 && (
                            <Chip tone={levelTone(page.classificationLevel)} size="sm" {...capture(true)}>
                                Level {page.classificationLevel}
                            </Chip>
                        )}
                        {page.limitingMarkers?.map((m) => (
                            <Chip key={m.id} tone="warn" size="sm" {...capture(true)}>{m.code || m.name}</Chip>
                        ))}
                    </div>
                </div>
                {actions}
            </header>

            {deleteError && (
                <p role="alert" className="m-0 text-[13px] text-risk">{deleteError}</p>
            )}

            {page.classificationLevel > 0 && <ClassificationBand page={page} classificationName={classificationName} markerCodes={markerCodes} />}

            {body}

            {page.classificationLevel > 0 && <ClassificationBand page={page} classificationName={classificationName} markerCodes={markerCodes} />}
        </article>
    );
}

// ---- the four template frames ------------------------------------------------------------------------------------

const BADGE_TONE: Record<Exclude<WikiTemplate, 'plain'>, ChipTone> = { doctrine: 'solid', lore: 'info', reference: 'info', onboarding: 'ok' };
/** The head's ground without a cover: the template's own wash. */
const HERO_WASH: Record<Exclude<WikiTemplate, 'plain' | 'reference'>, string> = {
    doctrine: 'bg-linear-to-br from-accent-soft via-panel to-ground',
    lore: 'bg-linear-to-br from-info/15 via-panel to-ground',
    onboarding: 'bg-linear-to-br from-ok/12 via-panel to-ground',
};

export interface TemplateFrameProps {
    template: Exclude<WikiTemplate, 'plain'>;
    page: WikiPage;
    detail: WikiPageDetail | null;
    stamp: string;
    body: ReactNode;
    /** Reference: "Checked … by" and Mark as checked (editors only, when the server will take it). */
    checked?: { at: string | null; byId: number | null; date: (iso: string) => string; onMarkChecked?: () => void; busy?: boolean; error?: string | null };
    /** What leads the column above the body (onboarding: the path, 1j). */
    lead?: ReactNode;
    deleteError: string | null;
    /**
     * The reading column's width and place (the page's). The head spans the whole space beside the tree at every width (its
     * cover or wash never stops short of the edge); its words, the body and the foot keep to this column.
     */
    column: string;
    /** Under the body, in the column: what editors are told, Linked from, the attribution. */
    foot?: ReactNode;
}

function Infobox({ facts, label, title }: { facts: WikiFact[]; label: string; title?: string }) {
    return (
        <section aria-label={label} className="overflow-hidden rounded-[10px] border border-line bg-panel" data-wiki-infobox="">
            <h2 className="m-0 flex items-center gap-2 border-b border-line-2 bg-panel-2 px-3 py-2.5 font-mono text-[9.5px] font-medium uppercase tracking-[0.14em] text-accent">
                <i className="fa-solid fa-circle-info text-[10px]" aria-hidden="true" />{label}
            </h2>
            {title && <p className="m-0 px-3 pt-3 text-[13px] font-semibold text-ink">{title}</p>}
            <dl className="m-0 flex flex-col gap-2.5 px-3 py-3">
                {keyedFacts(facts).map((f) => (
                    <div key={f.key}>
                        <dt className="font-mono text-[9px] font-medium uppercase tracking-[0.12em] text-dim">{f.label}</dt>
                        <dd className="m-0 mt-1 text-[12px] leading-snug text-ink">{f.value}</dd>
                    </div>
                ))}
            </dl>
        </section>
    );
}

export function TemplateFrame({ template, page, detail, stamp, body, checked, lead, deleteError, column, foot }: TemplateFrameProps) {
    const classified = isClassifiedPage(page);
    const cover = template === 'reference' ? null : detail?.coverImageUrl ?? null;
    const status = template === 'doctrine' && page.doctrineStatus ? DOCTRINE_STATUS_WORDS[page.doctrineStatus] : null;
    const facts = detail?.facts ?? [];
    const factsLabel = template === 'lore' ? 'In this story' : 'At a glance';
    // An onboarding page's time is its path's (every step it sends this reader), else its own words'.
    const minutes = template === 'onboarding' && detail
        ? (detail.path && detail.path.steps.length > 0 ? detail.path.steps.reduce((n, s) => n + s.minutes, 0) : readingMinutesOf(detail))
        : null;
    const chips = (
        <div className="flex flex-wrap items-center gap-2">
            <Chip tone={BADGE_TONE[template]} size="sm">{WIKI_FRAME_BADGE[template]}</Chip>
            {status && <Chip tone={status.tone} size="sm">{status.words}</Chip>}
            {minutes !== null && <Chip tone="neutral" size="sm">{minutes} min read</Chip>}
            <Chip tone="neutral" size="sm" className="border-line" data-wiki-stamp="" {...capture(classified)}>{stamp}</Chip>
        </div>
    );
    const titleCls = template === 'lore'
        ? 'wk-title m-0 font-serif text-[27px] md:text-[31px] font-normal leading-[1.2] text-ink'
        : 'wk-title m-0 text-[22px] md:text-[26px] font-bold leading-[1.15] tracking-[-0.01em] text-ink';
    const summary = page.summary
        ? <p className={`wk-summary m-0 max-w-[560px] text-[12.5px] md:text-[13px] leading-[1.5] text-ink-2 ${template === 'lore' ? 'font-serif text-[14px]' : ''}`}>{page.summary}</p>
        : null;
    // The head's words keep to the reading column (its gutter inside it), so they stand over the body's at every width.
    const headWords = `flex w-full flex-col gap-2.5 px-4 md:px-5 ${column}`;
    const head = template === 'reference' ? (
        <header className="border-b border-line-2 py-5" data-wiki-head="reference">
            <div className={headWords}>
                {chips}
                <h1 className={titleCls}>{page.title}</h1>
                {summary}
                {checked && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[12px] text-mute" data-wiki-checked="">
                        {checked.at ? (
                            <span className="inline-flex flex-wrap items-center gap-1.5">
                                Checked {checked.date(checked.at)}
                                {checked.byId !== null && <> by <MemberChip userId={checked.byId} density="inline" /></>}
                            </span>
                        ) : <span>Not checked yet</span>}
                        {checked.onMarkChecked && (
                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={checked.busy} icon={<i className="fa-solid fa-check" aria-hidden="true" />} onClick={checked.onMarkChecked}>
                                Mark as checked
                            </ActionButton>
                        )}
                        {checked.error && <span role="alert" className="text-risk">{checked.error}</span>}
                    </div>
                )}
            </div>
        </header>
    ) : (
        <header
            className={`wk-hero ${template === 'lore' ? 'wk-hero-lore' : ''} relative flex flex-col justify-end overflow-hidden border-b border-line-2 py-4 ${cover ? 'bg-ground' : HERO_WASH[template]}`}
            data-wiki-head={template}
        >
            {cover && <img className="wk-hero-img absolute inset-0 size-full object-cover" src={cover} alt="" />}
            {cover && <span aria-hidden="true" className="absolute inset-0 bg-linear-to-b from-ground/15 to-ground/90" />}
            <div className={`relative ${headWords}`}>
                {chips}
                <h1 className={titleCls}>{page.title}</h1>
                {summary}
            </div>
        </header>
    );
    const aside = facts.length > 0
        ? <aside className="wk-aside"><Infobox facts={facts} label={factsLabel} title={template === 'lore' ? page.title : undefined} /></aside>
        : null;
    return (
        <article className={`wk-frame ${template === 'lore' ? 'wk-lore' : ''}`} data-wiki-frame={template}>
            {head}
            <div className={column} data-wiki-column="">
                {deleteError && <p role="alert" className="px-4 pt-3 text-sm text-risk md:px-5">{deleteError}</p>}
                <div className="wk-layout px-4 py-4 md:px-5 md:py-[18px]">
                    <div className="wk-main min-w-0">
                        {lead && <div className="mb-5">{lead}</div>}
                        {body}
                    </div>
                    {aside}
                </div>
                {foot && <div className="px-4 md:px-5">{foot}</div>}
            </div>
        </article>
    );
}
