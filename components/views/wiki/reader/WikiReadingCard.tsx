import React, { use } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { WikiReaderEnvContext } from './wikiReaderEnv';
import { WikiLinkChip } from './WikiLinkChip';
import { readingCardFactsOf, readingCardMetaWords, wikiLinkShapeOf } from './wikiReaderModel';

/**
 * A lesson's Required reading card (Wiki Redesign 1q, "a lesson referencing doctrine"). The body arrives projected for its
 * reader (lib/db/wikiReading.ts projectLessonContents): a live card carries its page read live (the title, the template,
 * the doctrine status, the reading minutes and the flagged dot; no owner), so the card shows the page as it is now, never
 * a copy. A card whose page the reader may not read is the link's one uniform redaction (WikiLinkChip: "Wiki page · not
 * available to you", nothing of the page on it); removed and red read in words as a link does. Open goes to the page's
 * address.
 */

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const plainClick = (e: React.MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/** The words under every card: what "live" means here (1q). */
export const READING_CARD_NOT_COPIED = 'Not copied. The title, status and reading time are read live, so a page renamed or flagged since shows here as it is now.';

export function WikiReadingCard({ attrs }: { attrs: Record<string, unknown> | null | undefined }) {
    const { openPage, pageHref } = use(WikiReaderEnvContext);
    const s = wikiLinkShapeOf({ ...(attrs ?? {}), kind: 'page' });
    const facts = s.shape === 'live' ? readingCardFactsOf(attrs) : null;
    return (
        <section
            aria-label="Required reading"
            data-wiki-reading-card={s.shape}
            {...(s.shape === 'live' || s.shape === 'withheld' ? { 'data-capture': 'classified' } : {})}
            className="not-prose my-4 overflow-hidden rounded-[10px] border border-accent-line bg-panel-2"
        >
            <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line-2 bg-accent/5 px-3.5 py-2.5">
                <i className="fa-solid fa-book-open text-[10px] text-accent" aria-hidden="true" />
                {/* Not an h3 or a p: the body's own heading and paragraph rules (index.css .wiki-editor-content) would restyle it. */}
                <div role="heading" aria-level={3} className="m-0 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-accent">Required reading</div>
                <span className="ml-auto font-mono text-[9.5px] uppercase tracking-[0.12em] text-dim">Live from the wiki</span>
            </header>
            {s.shape === 'live' && facts ? (
                <div className="flex items-center gap-3 px-3.5 py-3">
                    <div className="min-w-0 flex-1">
                        <div className="text-[14px] font-semibold leading-snug text-ink wrap-break-word">{s.title}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[12px] leading-normal text-mute" data-wiki-reading-meta="">
                            {readingCardMetaWords(facts).map((w, i) => (
                                <React.Fragment key={w.key}>
                                    {i > 0 && <span aria-hidden="true">·</span>}
                                    <span className={w.tone === 'ok' ? 'text-ok' : w.tone === 'warn' ? 'text-warn' : undefined}>{w.words}</span>
                                </React.Fragment>
                            ))}
                            {facts.flagged && (
                                <span className="inline-flex items-center gap-1.5 text-warn" data-wiki-reading-flagged="">
                                    <span aria-hidden="true">·</span>
                                    <span className="size-1.5 rounded-full bg-warn" aria-hidden="true" />Flagged out of date
                                </span>
                            )}
                        </div>
                    </div>
                    <a
                        href={pageHref ? pageHref(s.id) : `?view=wiki&page=${encodeURIComponent(s.id)}`}
                        onClick={(e) => { if (openPage && plainClick(e)) { e.preventDefault(); openPage(s.id); } }}
                        className={`${FOCUS} inline-flex min-h-9 flex-none items-center rounded-md bg-linear-to-br from-brand-2 to-brand-deep px-3.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-on-brand! no-underline! shadow-accent hover:brightness-110 max-md:min-h-11`}
                    >
                        Open<span className="sr-only">: {s.title}</span>
                    </a>
                </div>
            ) : (
                <div className="flex items-center gap-2 px-3.5 py-3 text-[13px]">
                    <WikiLinkChip attrs={{ ...(attrs ?? {}), kind: 'page' }} />
                </div>
            )}
            {/* The live facts' note: a withheld or missing card shows none of them, so it says nothing of them. */}
            {s.shape === 'live' && facts && <div className="border-t border-line-2 px-3.5 py-2 text-[11px] leading-snug text-dim">{READING_CARD_NOT_COPIED}</div>}
        </section>
    );
}

export function WikiReadingNodeView({ node }: NodeViewProps) {
    return (
        <NodeViewWrapper className="wk-reading" contentEditable={false}>
            <WikiReadingCard attrs={node.attrs as Record<string, unknown>} />
        </NodeViewWrapper>
    );
}
