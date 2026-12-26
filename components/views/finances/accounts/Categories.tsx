import React from 'react';
import { Chip, MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { LEDGER_CATEGORIES_IN, LEDGER_CATEGORIES_OUT, LEDGER_CATEGORY_WORDS, LEDGER_UNSORTED_WORD, type LedgerCategory } from '../../../../lib/ledger';
import { CATEGORY_SENTENCE } from './accountsModel';
import RulePanel from './RulePanel';

/**
 * 1f — the ten categories, fixed, read-only: one list in two bands, money in and money out (the correction line
 * closes the out band), each row the category and what it holds, then Unsorted (an entry with none). One chip style
 * for all ten: direction is the band's head, tinted ok / risk on the head only. The drawn source column is left out
 * until Fleet and Logistics write to the ledger (v16.x): today a category is chosen by hand or written by settlement.
 */
const ROW = 'grid grid-cols-1 gap-1.5 px-4 py-3 md:px-[18px] @lg/fin:grid-cols-[148px_minmax(0,1fr)] @lg/fin:items-baseline @lg/fin:gap-5';

function Band({ title, tone, glyph, cats, start }: { title: string; tone: 'ok' | 'risk'; glyph: string; cats: readonly LedgerCategory[]; start: number }) {
    return (
        <li data-category-band={tone}>
            <MonoLabel
                as="h3"
                size="xs"
                tone={tone}
                weight="semibold"
                className={cx('flex items-center gap-2 border-b border-line-2 px-4 py-2.5 tracking-[0.16em] md:px-[18px]', tone === 'ok' ? 'bg-ok/[0.07]' : 'bg-risk/[0.07]')}
            >
                <i className={cx('fa-solid text-[10px]', glyph)} aria-hidden="true" />
                {title}
            </MonoLabel>
            <ul className="divide-y divide-line-2">
                {cats.map((c, i) => (
                    <li key={c} className={cx('sf-enter transition-colors duration-150 hover:bg-ghost/50', ROW)} style={{ '--sf-stagger': `${(start + i) * 30}ms` } as React.CSSProperties} data-category={c}>
                        <Chip className="w-fit">{LEDGER_CATEGORY_WORDS[c]}</Chip>
                        <span className="text-[12.5px] leading-[1.5] text-ink-2">{CATEGORY_SENTENCE[c]}</span>
                    </li>
                ))}
            </ul>
        </li>
    );
}

export default function Categories() {
    const out: LedgerCategory[] = [...LEDGER_CATEGORIES_OUT, 'correction'];
    return (
        <RulePanel
            id="categories"
            icon="fa-tags"
            title="Categories"
            count={LEDGER_CATEGORIES_IN.length + out.length}
            right={<span className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-dim">{`${LEDGER_CATEGORIES_IN.length} in · ${out.length} out`}</span>}
            enter={2}
            bodyClassName="px-0! py-0!"
        >
            <ul className="divide-y divide-line-2" data-categories="">
                <Band title="Money in" tone="ok" glyph="fa-arrow-down" cats={LEDGER_CATEGORIES_IN} start={0} />
                <Band title="Money out" tone="risk" glyph="fa-arrow-up" cats={out} start={LEDGER_CATEGORIES_IN.length} />
                <li className={ROW} data-category="unsorted">
                    <Chip className="w-fit">{LEDGER_UNSORTED_WORD}</Chip>
                    <span className="text-[12.5px] leading-[1.5] text-mute">Entries with no category.</span>
                </li>
            </ul>
        </RulePanel>
    );
}
